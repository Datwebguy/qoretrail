import type { ZodType } from "zod";
import { requestJson, type HttpOptions } from "../core/http.js";
import type { EvidenceLog } from "../core/evidence.js";
import type { CallKind } from "../evidence/transport.js";
import {
  circuitDisableListSchema,
  cosmosTxByHashSchema,
  cosmosTxSearchSchema,
  crossvmMessageResponseSchema,
  crossvmParamsSchema,
  evmParamsSchema,
  latestBlockSchema,
  pendingSchema,
  wasmContractHistorySchema,
  wasmContractInfoSchema,
} from "../schemas/rest.js";

/** Result of observing one remote fact. Missing/unavailable is never converted into a negative value. */
export type Observed<T> =
  | { status: "ok"; value: T; evidenceId: string }
  | { status: "unavailable"; reason: string; evidenceId: string }
  | { status: "unrecognized"; reason: string; evidenceId: string }
  | { status: "http-error"; httpStatus: number; evidenceId: string };

export class RestClient {
  constructor(
    private readonly baseUrl: string,
    private readonly evidence: EvidenceLog,
    private readonly http: HttpOptions,
  ) {}

  private async get<T>(route: string, schema: ZodType<T>, callKind: CallKind = "head"): Promise<Observed<T>> {
    const r = await requestJson(this.evidence, this.http, {
      sourceType: "rest",
      baseUrl: this.baseUrl,
      route,
      callKind,
    });
    if (r.kind === "unavailable")
      return { status: "unavailable", reason: `${r.reason}: ${r.message}`, evidenceId: r.evidenceId };
    if (r.kind === "http-error")
      return { status: "http-error", httpStatus: r.status, evidenceId: r.evidenceId };
    const parsed = schema.safeParse(r.body);
    if (!parsed.success) {
      return {
        status: "unrecognized",
        reason: parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; "),
        evidenceId: r.evidenceId,
      };
    }
    return { status: "ok", value: parsed.data, evidenceId: r.evidenceId };
  }

  latestBlock() {
    return this.get("/cosmos/base/tendermint/v1beta1/blocks/latest", latestBlockSchema);
  }
  evmParams() {
    return this.get("/cosmos/evm/vm/v1/params", evmParamsSchema);
  }
  crossvmParams() {
    return this.get("/qorechain/crossvm/v1/params", crossvmParamsSchema);
  }
  /** Route is `disable_list` (`disabled_list` as a route returns HTTP 501). */
  circuitDisableList() {
    return this.get("/cosmos/circuit/v1/disable_list", circuitDisableListSchema);
  }
  pending() {
    return this.get("/qorechain/crossvm/v1/pending", pendingSchema);
  }
  /** Not-found is HTTP 200 with `found:false` (verified live). */
  message(id: string) {
    return this.get(`/qorechain/crossvm/v1/message/${encodeURIComponent(id)}`, crossvmMessageResponseSchema);
  }
  contractInfo(address: string) {
    return this.get(`/cosmwasm/wasm/v1/contract/${encodeURIComponent(address)}`, wasmContractInfoSchema);
  }
  contractHistory(address: string) {
    return this.get(
      `/cosmwasm/wasm/v1/contract/${encodeURIComponent(address)}/history`,
      wasmContractHistorySchema,
    );
  }
  /** Cosmos tx by (uppercase hex) hash. HTTP 404/500 "not found" is returned as http-error. */
  cosmosTx(hash: string) {
    return this.get(`/cosmos/tx/v1beta1/txs/${encodeURIComponent(hash)}`, cosmosTxByHashSchema, "committed");
  }
  /** Find the Cosmos tx that carried an EVM tx, via its `ethereum_tx.ethereumTxHash` event attribute (verified live). */
  cosmosTxByEthHash(ethHash: string) {
    const q = encodeURIComponent(`ethereum_tx.ethereumTxHash='${ethHash}'`);
    return this.get(
      `/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=2`,
      cosmosTxSearchSchema,
      "committed",
    );
  }
}
