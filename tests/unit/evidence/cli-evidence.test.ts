import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/cli/program.js";
import { RunWriter } from "../../../src/evidence/run-dir.js";

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
const run = async (args: string[]) => {
  let out = "";
  const code = await runCli(["node", "qoretrail", ...args], { out: (s) => (out += s), err: () => {} });
  return { code, out };
};

describe("evidence list and verify (offline)", () => {
  it("a closed run verifies; a tampered one is reported and exits 1", async () => {
    dir = mkdtempSync(join(tmpdir(), "qt-ev-cli-"));
    const w = new RunWriter(dir, "r1", { tool: "test" });
    w.close({ records: 0 });
    expect((await run(["evidence", "list", dir])).out).toMatch(/r1\s+complete/);
    const ok = await run(["evidence", "verify", dir]);
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/1 of 1 run\(s\) verified/);
    appendFileSync(join(dir, "runs", "r1", "run-end.json"), " ");
    const bad = await run(["evidence", "verify", dir]);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/FAILED/);
  });
  it("an empty directory is an input error", async () => {
    dir = mkdtempSync(join(tmpdir(), "qt-ev-cli-"));
    expect((await run(["evidence", "verify", dir])).code).toBe(2);
  });
});
