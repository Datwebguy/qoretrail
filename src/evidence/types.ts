import { z } from "zod";

/** Evidence Architecture v2 §2. */
export const EVIDENCE_CLASSES = [
  "live_observation",
  "historical_observation",
  "simulation",
  "source_documented",
  "inference",
  "unknown",
  "test_fixture",
] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];

export const AVAILABILITY = [
  "ok",
  "unavailable",
  "unsupported",
  "not_found",
  "unrecognized",
  "rejected_input",
] as const;
export type Availability = (typeof AVAILABILITY)[number];

export const VERIFY_STATUS = ["verified", "failed", "unverified", "inconclusive"] as const;
export type VerifyStatus = (typeof VERIFY_STATUS)[number];

export const SOURCE_KINDS = [
  "rest",
  "evm-jsonrpc",
  "consensus-rpc",
  "sdk",
  "official-source",
  "official-doc",
  "governance",
  "fixture",
] as const;

export const RECORD_SCHEMA_VERSION = "1.0.0";

const checkSchema = z
  .object({
    name: z.string().min(1),
    /** null = applicable but not executed */
    passed: z.boolean().nullable(),
    detail: z.string(),
    evidenceIds: z.array(z.string()).optional(),
  })
  .strict();
export type Check = z.infer<typeof checkSchema>;

export const evidenceRecordSchema = z
  .object({
    id: z.string().regex(/^ev_[0-9a-f]{64}$/),
    schemaVersion: z.literal(RECORD_SCHEMA_VERSION),
    class: z.enum(EVIDENCE_CLASSES),
    subject: z.string().min(1),
    createdAt: z.string(),
    network: z
      .object({
        label: z.string(),
        cosmosChainId: z.string().optional(),
        evmChainId: z.number().int().optional(),
        identityRecordId: z.string().optional(),
      })
      .strict(),
    source: z
      .object({
        kind: z.enum(SOURCE_KINDS),
        endpoint: z.string(),
        method: z.string(),
        request: z.unknown().optional(),
        clientVersion: z.string(),
        serverHints: z.record(z.string(), z.string()).optional(),
      })
      .strict(),
    chain: z
      .object({
        cosmosHeight: z.string().optional(),
        cosmosBlockHash: z.string().optional(),
        evmBlockNumber: z.string().optional(),
        evmBlockHash: z.string().optional(),
        queriedAt: z
          .object({
            kind: z.enum(["head", "height", "block_tag", "committed_record"]),
            value: z.string().optional(),
          })
          .strict(),
      })
      .strict()
      .optional(),
    identifiers: z
      .object({
        evmTxHash: z.string().optional(),
        cosmosTxHash: z.string().optional(),
        msgIndex: z.number().int().optional(),
        msgTypeUrl: z.string().optional(),
        crossvmMessageId: z.string().optional(),
        contract: z.string().optional(),
        eventType: z.string().optional(),
        eventIndex: z.number().int().optional(),
      })
      .strict()
      .optional(),
    observedAt: z.string(),
    availability: z.enum(AVAILABILITY),
    error: z
      .object({
        code: z.string(),
        httpStatus: z.number().int().optional(),
        rpcCode: z.number().int().optional(),
        message: z.string(),
      })
      .strict()
      .optional(),
    raw: z
      .object({
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        bytes: z.number().int().nonnegative(),
        contentType: z.string().optional(),
        blobRef: z.string(),
        headersSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        truncated: z.literal(false),
      })
      .strict()
      .optional(),
    value: z.unknown().optional(),
    valueSchema: z.string(),
    derivation: z
      .object({ rule: z.string(), premises: z.array(z.string()).min(1), ruleSources: z.array(z.string()) })
      .strict()
      .optional(),
    inference: z
      .object({ rule: z.string(), premises: z.array(z.string()).min(1), statement: z.string() })
      .strict()
      .optional(),
    verification: z
      .object({
        status: z.enum(VERIFY_STATUS),
        method: z.string(),
        checks: z.array(checkSchema),
        verifiedAt: z.string().optional(),
      })
      .strict(),
    freshness: z.object({ policy: z.string(), staleAt: z.string().optional() }).strict(),
    lifecycle: z
      .object({
        supersedes: z.string().optional(),
        correctionReason: z.string().optional(),
        conflictsWith: z.array(z.string()).optional(),
      })
      .strict(),
    redaction: z.object({ applied: z.boolean(), rules: z.array(z.string()) }).strict(),
  })
  .strict();
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;

export const LINK_RELATIONS = [
  "evm_tx_is_cosmos_tx",
  "cosmos_tx_contains_msg",
  "msg_has_exec_outcome",
  "msg_emits_event",
  "event_identifies_crossvm_message",
  "crossvm_request_has_response",
  "state_read_before",
  "state_read_after",
] as const;
export const LINK_BASES = [
  "exact_attribute_match",
  "exact_identifier_match",
  "same_committed_record",
  "height_ordering",
] as const;

export const evidenceLinkSchema = z
  .object({
    id: z.string().regex(/^ln_[0-9a-f]{64}$/),
    relation: z.enum(LINK_RELATIONS),
    from: z.object({ recordId: z.string(), ref: z.string() }).strict(),
    to: z.object({ recordId: z.string(), ref: z.string() }).strict(),
    basis: z.enum(LINK_BASES),
    checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() }).strict()).min(1),
  })
  .strict();
export type EvidenceLink = z.infer<typeof evidenceLinkSchema>;

/** Unsealed record input: everything except id and the layer-computed fields. */
export type RecordDraft = Omit<
  EvidenceRecord,
  "id" | "schemaVersion" | "verification" | "class" | "lifecycle"
> & {
  lifecycle?: EvidenceRecord["lifecycle"];
};
