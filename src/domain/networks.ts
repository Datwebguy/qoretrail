import { InputError } from "../core/errors.js";
import { assertHttpUrl, assertPublicHttpUrl } from "../core/http.js";

export interface NetworkConfig {
  label: string;
  alias: "testnet" | "mainnet" | "custom";
  cosmosChainId: string;
  evmChainId: number;
  rest: string;
  consensusRpc: string;
  evmRpc: string;
  /** Whether current QoreChain documentation describes CrossVM as available on this network. Live state always takes precedence. */
  crossVmDocumentedAvailable: boolean;
}

export const NETWORKS: Record<"testnet" | "mainnet", NetworkConfig> = {
  testnet: {
    label: "QoreChain Diana testnet",
    alias: "testnet",
    cosmosChainId: "qorechain-diana",
    evmChainId: 9800,
    rest: "https://api-testnet.qore.host",
    consensusRpc: "https://rpc-testnet.qore.host",
    evmRpc: "https://evm-testnet.qore.host",
    crossVmDocumentedAvailable: true,
  },
  mainnet: {
    label: "QoreChain Vladi mainnet",
    alias: "mainnet",
    cosmosChainId: "qorechain-vladi",
    evmChainId: 9801,
    rest: "https://api.qore.host",
    consensusRpc: "https://rpc.qore.host",
    evmRpc: "https://evm.qore.host",
    crossVmDocumentedAvailable: false,
  },
};

/** Second public testnet node (separate machine and network path). Opt-in via --node 2. */
export const TESTNET_SECOND_NODE = {
  rest: "https://api-testnet-2.qore.host",
  consensusRpc: "https://rpc-testnet-2.qore.host",
  evmRpc: "https://evm-testnet-2.qore.host",
} as const;

export interface EndpointOverrides {
  rest?: string | undefined;
  rpc?: string | undefined;
  evmRpc?: string | undefined;
  /** explicit acknowledgement that custom endpoints may belong to another network */
  allowIdentityOverride?: boolean | undefined;
  useSecondNode?: boolean | undefined;
  /** hosted deployments: block loopback/private destinations (SSRF) */
  hosted?: boolean | undefined;
}

/** Resolve a preset and apply overrides. Never silently switches networks; identity is verified later against the live chain. */
export function resolveNetwork(alias: string, o: EndpointOverrides = {}): NetworkConfig {
  if (alias !== "testnet" && alias !== "mainnet")
    throw new InputError(`Unknown network "${alias}". Use testnet or mainnet.`);
  const base = NETWORKS[alias];
  const second = alias === "testnet" && o.useSecondNode ? TESTNET_SECOND_NODE : undefined;
  if (o.useSecondNode && alias !== "testnet")
    throw new InputError("The second node exists for testnet only.");
  const check = o.hosted ? assertPublicHttpUrl : assertHttpUrl;
  const rest = o.rest ? check(o.rest, "--rest") : (second?.rest ?? base.rest);
  const consensusRpc = o.rpc ? check(o.rpc, "--rpc") : (second?.consensusRpc ?? base.consensusRpc);
  const evmRpc = o.evmRpc ? check(o.evmRpc, "--evm-rpc") : (second?.evmRpc ?? base.evmRpc);
  const custom = Boolean(o.rest || o.rpc || o.evmRpc);
  return {
    ...base,
    alias: custom ? "custom" : base.alias,
    label: custom ? `${base.label} (custom endpoints)` : base.label,
    rest,
    consensusRpc,
    evmRpc,
  };
}
