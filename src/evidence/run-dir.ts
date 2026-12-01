import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalize, sha256Hex } from "./canonical.js";
import { verifyId } from "./seal.js";
import { evidenceLinkSchema, evidenceRecordSchema, type EvidenceLink, type EvidenceRecord } from "./types.js";

export const DEFAULT_MAX_RUN_BYTES = 200 * 1024 * 1024;
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function assertRunId(id: string): void {
  if (!RUN_ID_RE.test(id)) throw new Error(`invalid run id: ${JSON.stringify(id)}`);
}

/**
 * Writes one run directory (Architecture v2 §7). Write order: a raw blob is written before
 * any record that cites it; run-end.json and the manifest are written last, so a run without
 * run-end.json is incomplete.
 */
export class RunWriter {
  readonly dir: string;
  private bytes = 0;
  private closed = false;
  private readonly blobs = new Set<string>();
  private readonly recordIds = new Set<string>();

  constructor(
    root: string,
    readonly runId: string,
    meta: Record<string, unknown>,
    private readonly maxBytes = DEFAULT_MAX_RUN_BYTES,
  ) {
    assertRunId(runId);
    this.dir = join(root, "runs", runId);
    if (existsSync(this.dir)) throw new Error(`run ${runId} already exists`);
    mkdirSync(join(this.dir, "raw"), { recursive: true });
    this.write("run-start.json", canonicalize({ runId, ...meta }) + "\n");
  }

  private write(rel: string, data: string | Uint8Array, append = false): void {
    if (this.closed) throw new Error(`run ${this.runId} is closed`);
    const size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    if (this.bytes + size > this.maxBytes)
      throw new Error(`run ${this.runId} would exceed its size bound of ${this.maxBytes} bytes`);
    (append ? appendFileSync : writeFileSync)(join(this.dir, rel), data);
    this.bytes += size;
  }

  /** Stores raw bytes content-addressed; returns sha256 and the blob ref. */
  putBlob(
    data: Uint8Array,
    headers?: Record<string, string>,
  ): { sha256: string; bytes: number; blobRef: string; headersSha256?: string } {
    const sha = sha256Hex(data);
    if (!this.blobs.has(sha)) {
      this.write(`raw/${sha}`, data);
      this.blobs.add(sha);
    }
    let headersSha256: string | undefined;
    if (headers) {
      const h = canonicalize(headers);
      headersSha256 = sha256Hex(h);
      if (!this.blobs.has(headersSha256)) {
        this.write(`raw/${headersSha256}.headers`, h);
        this.blobs.add(headersSha256);
      }
    }
    return {
      sha256: sha,
      bytes: data.byteLength,
      blobRef: `raw/${sha}`,
      ...(headersSha256 ? { headersSha256 } : {}),
    };
  }

  appendRecord(rec: EvidenceRecord): void {
    if (rec.raw) {
      if (!this.blobs.has(rec.raw.sha256))
        throw new Error(`record ${rec.id} cites blob ${rec.raw.sha256} that was not written first`);
      if (rec.raw.headersSha256 && !this.blobs.has(rec.raw.headersSha256))
        throw new Error(`record ${rec.id} cites headers blob not written first`);
    }
    this.write("records.jsonl", canonicalize(rec) + "\n", true);
    this.recordIds.add(rec.id);
  }

  appendLink(link: EvidenceLink): void {
    for (const end of [link.from.recordId, link.to.recordId])
      if (!this.recordIds.has(end))
        throw new Error(`link ${link.id} references record ${end} not written in this run`);
    this.write("links.jsonl", canonicalize(link) + "\n", true);
  }

  /** Writes run-end.json and MANIFEST.json(.sha256). After this the run is complete and read-only. */
  close(summary: Record<string, unknown>): void {
    this.write("run-end.json", canonicalize({ runId: this.runId, ...summary }) + "\n");
    const manifest = canonicalize({
      runId: this.runId,
      files: listFiles(this.dir)
        .filter((f) => !f.startsWith("MANIFEST"))
        .map((f) => ({ path: f, sha256: sha256Hex(readFileSync(join(this.dir, f))) })),
    });
    this.write("MANIFEST.json", manifest + "\n");
    this.write("MANIFEST.sha256", sha256Hex(manifest + "\n") + "  MANIFEST.json\n");
    this.closed = true;
  }
}

function listFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(dir, name)).isDirectory()) out.push(...listFiles(join(dir, name), rel));
    else out.push(rel);
  }
  return out;
}

export interface RunSummary {
  runId: string;
  complete: boolean;
}

export function listRuns(root: string): RunSummary[] {
  const runs = join(root, "runs");
  if (!existsSync(runs)) return [];
  return readdirSync(runs)
    .sort()
    .map((runId) => ({ runId, complete: existsSync(join(runs, runId, "run-end.json")) }));
}

/** Verifies a run: completeness, manifest hashes, blob hashes, record/link schemas and ids. */
export function verifyRun(root: string, runId: string): { ok: boolean; problems: string[] } {
  assertRunId(runId);
  const dir = join(root, "runs", runId);
  const problems: string[] = [];
  if (!existsSync(dir)) return { ok: false, problems: ["run not found"] };
  if (!existsSync(join(dir, "run-end.json"))) problems.push("incomplete: run-end.json missing");
  const mPath = join(dir, "MANIFEST.json");
  if (existsSync(mPath)) {
    const mText = readFileSync(mPath, "utf8");
    const want = readFileSync(join(dir, "MANIFEST.sha256"), "utf8").split(/\s+/)[0];
    if (sha256Hex(mText) !== want) problems.push("MANIFEST.json hash mismatch");
    const m = JSON.parse(mText) as { files: { path: string; sha256: string }[] };
    for (const f of m.files) {
      const p = join(dir, f.path);
      if (!existsSync(p)) problems.push(`missing file ${f.path}`);
      else if (sha256Hex(readFileSync(p)) !== f.sha256) problems.push(`hash mismatch ${f.path}`);
    }
  } else if (problems.length === 0) problems.push("MANIFEST.json missing");
  const rawDir = join(dir, "raw");
  if (existsSync(rawDir))
    for (const name of readdirSync(rawDir)) {
      const sha = name.replace(/\.headers$/, "");
      if (sha256Hex(readFileSync(join(rawDir, name))) !== sha)
        problems.push(`blob ${name} does not match its address`);
    }
  for (const [file, schema] of [
    ["records.jsonl", evidenceRecordSchema],
    ["links.jsonl", evidenceLinkSchema],
  ] as const) {
    const p = join(dir, file);
    if (!existsSync(p)) continue;
    readFileSync(p, "utf8")
      .split("\n")
      .filter(Boolean)
      .forEach((line, i) => {
        try {
          const obj = schema.parse(JSON.parse(line)) as { id: string } & Record<string, unknown>;
          if (!verifyId(obj)) problems.push(`${file}:${i + 1} id does not match content`);
          const raw = (obj as { raw?: { sha256: string } }).raw;
          if (raw && !existsSync(join(rawDir, raw.sha256)))
            problems.push(`${file}:${i + 1} cites missing blob`);
        } catch (e) {
          problems.push(`${file}:${i + 1} invalid: ${(e as Error).message.split("\n")[0]}`);
        }
      });
  }
  return { ok: problems.length === 0, problems };
}

/** Deletes a run and logs the deletion to deletions.jsonl at the evidence root. */
export function deleteRun(root: string, runId: string, reason: string, now = new Date().toISOString()): void {
  assertRunId(runId);
  const dir = join(root, "runs", runId);
  if (!existsSync(dir)) throw new Error(`run ${runId} not found`);
  const manifest = existsSync(join(dir, "MANIFEST.sha256"))
    ? readFileSync(join(dir, "MANIFEST.sha256"), "utf8").split(/\s+/)[0]
    : null;
  appendFileSync(
    join(root, "deletions.jsonl"),
    canonicalize({ runId, deletedAt: now, reason, manifestSha256: manifest }) + "\n",
  );
  rmSync(dir, { recursive: true, force: true });
}
