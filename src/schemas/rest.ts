import { z } from "zod";

/**
 * Runtime schemas for external responses. Required fields are only those QoreTrail needs;
 * unknown extra fields are tolerated (live params already carry many undocumented fields),
 * but a structurally different shape fails closed as SCHEMA_UNRECOGNIZED -> UNKNOWN.
 */
export const evmParamsSchema = z
  .object({
    params: z
      .object({
        active_static_precompiles: z.array(z.string()),
      })
      .loose(),
  })
  .loose();

export const bridgePinSchema = z
  .object({
    target: z.string(),
    code_id: z.string().optional(),
    history_len: z.string().optional(),
    svm_code_hash: z.string().nullable().optional(),
    svm_deploy_slot: z.string().optional(),
  })
  .loose();

/** CrossVM params are returned unwrapped (no `params` envelope) on the live REST endpoint. */
export const crossvmParamsSchema = z
  .object({
    enabled: z.boolean(),
    bridge_allowed_targets: z.array(z.string()),
    bridge_target_pins: z.array(bridgePinSchema).optional(),
    max_message_size: z.string().optional(),
    max_queue_size: z.number().optional(),
    queue_timeout_blocks: z.string().optional(),
    record_retention_blocks: z.string().optional(),
    max_pending_per_sender: z.number().optional(),
  })
  .loose();

/** REST route is `disable_list`; the JSON response key is `disabled_list` (verified live 2026-12-01). */
export const circuitDisableListSchema = z
  .object({
    disabled_list: z.array(z.string()),
  })
  .loose();

export const latestBlockSchema = z.object({
  block: z.object({
    header: z.object({ chain_id: z.string(), height: z.string(), time: z.string().optional() }),
  }),
});

export const crossvmMessageResponseSchema = z
  .object({
    message: z.record(z.string(), z.unknown()).nullable(),
    found: z.boolean(),
  })
  .loose();

export const pendingSchema = z
  .object({
    messages: z.array(z.record(z.string(), z.unknown())),
    count: z.number().optional(),
  })
  .loose();

export const wasmContractInfoSchema = z
  .object({
    address: z.string().optional(),
    contract_info: z.object({ code_id: z.string(), admin: z.string().optional() }).loose(),
  })
  .loose();

export const wasmContractHistorySchema = z
  .object({
    entries: z.array(z.object({ code_id: z.string() }).loose()),
    pagination: z.object({ next_key: z.string().nullable().optional() }).loose().optional(),
  })
  .loose();

export type EvmParams = z.infer<typeof evmParamsSchema>;
export type CrossvmParams = z.infer<typeof crossvmParamsSchema>;
export type BridgePin = z.infer<typeof bridgePinSchema>;

export const eventAttrSchema = z
  .object({ key: z.string(), value: z.string().nullable().optional(), index: z.boolean().optional() })
  .loose();
export const cosmosEventSchema = z.object({ type: z.string(), attributes: z.array(eventAttrSchema) }).loose();
export const cosmosTxResponseSchema = z
  .object({
    height: z.string(),
    txhash: z.string(),
    code: z.number().optional(),
    codespace: z.string().optional(),
    gas_used: z.string().optional(),
    timestamp: z.string().optional(),
    /** Hex-encoded TxMsgData (stored Msg responses). */
    data: z.string().optional(),
    events: z.array(cosmosEventSchema).default([]),
  })
  .loose();
export const cosmosTxByHashSchema = z.object({ tx_response: cosmosTxResponseSchema }).loose();
export const cosmosTxSearchSchema = z
  .object({ tx_responses: z.array(cosmosTxResponseSchema), total: z.string().optional() })
  .loose();
export type CosmosTxResponse = z.infer<typeof cosmosTxResponseSchema>;
export type CosmosEvent = z.infer<typeof cosmosEventSchema>;
