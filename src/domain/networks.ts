import { InputError } from "../core/errors.js";
import { assertHttpUrl, assertPublicHttpUrl } from "../core/url.js";

export interface NetworkConfig {
  label: string;
  alias: "testnet" | "mainnet" | "custom";
  cosmosChainId: string;
  evmChainId: number;
  rest: string;
  consensusRpc: string;
}

export const NETWORKS: Record<"testnet" | "mainnet", NetworkConfig> = {
  testnet: {
    label: "QoreChain Diana testnet",
    alias: "testnet",
    cosmosChainId: "qorechain-diana",
    evmChainId: 9800,
    rest: "https://api-testnet.qore.host",
    consensusRpc: "https://rpc-testnet.qore.host",
  },
  mainnet: {
    label: "QoreChain Vladi mainnet",
    alias: "mainnet",
    cosmosChainId: "qorechain-vladi",
    evmChainId: 9801,
    rest: "https://api.qore.host",
    consensusRpc: "https://rpc.qore.host",
  },
};

export interface EndpointOverrides {
  rest?: string | undefined;
  rpc?: string | undefined;
  /** hosted deployments: block loopback/private destinations (SSRF) */
  hosted?: boolean | undefined;
}

/** Resolve a preset and apply endpoint overrides. Never silently switches networks. Signing is testnet-only regardless. */
export function resolveNetwork(alias: string, o: EndpointOverrides = {}): NetworkConfig {
  if (alias !== "testnet" && alias !== "mainnet")
    throw new InputError(`Unknown network "${alias}". Use testnet or mainnet.`);
  const base = NETWORKS[alias];
  const check = o.hosted ? assertPublicHttpUrl : assertHttpUrl;
  const rest = o.rest ? check(o.rest, "--rest") : base.rest;
  const consensusRpc = o.rpc ? check(o.rpc, "--rpc") : base.consensusRpc;
  const custom = Boolean(o.rest || o.rpc);
  return {
    ...base,
    alias: custom ? "custom" : base.alias,
    label: custom ? `${base.label} (custom endpoints)` : base.label,
    rest,
    consensusRpc,
  };
}
