/**
 * Plain views of an account's agent permissions, decoupled from the SDK types so the analyzer is a pure function.
 * Semantics follow the QoreChain SDK 0.14.0 documentation:
 * - a zero (or empty) limit means "no limit of that kind";
 * - a denom_limits entry replaces the rule-level limits for the denom it names;
 * - the first enabled account-wide rule governs every linked key that has no rule of its own;
 * - daily limits count per UTC calendar day (a fixed day, not a rolling window).
 */
export interface DenomLimitView {
  denom: string;
  perTxLimit: string;
  dailyLimit: string;
}

export interface RuleView {
  id: string;
  enabled: boolean;
  perTxLimit: bigint;
  dailyLimit: bigint;
  allowedDenoms: string[];
  /** "0x<target>" (any function) or "0x<target>/0x<selector>" (that function only). */
  allowedEvmCalls: string[];
  denomLimits: DenomLimitView[];
}

export interface KeyView {
  scheme: string;
  pubkeyHex: string;
  permissions: string[];
  expiryUnix: bigint;
  label: string;
  revoked: boolean;
  hasSpendRule: boolean;
}

export interface WindowView {
  found: boolean;
  live: boolean;
  remainingBlocks: bigint;
  remainingTxs: bigint;
  /** uqor, fees included. */
  remainingValue: bigint;
  nativeOnly: boolean;
  allowedTargets: string[];
}

/** The chain's own list of permissions and the message types each one allows (`permission_schema`). */
export interface PermissionSchemaView {
  permissions: string[];
  /** permission -> message type URLs it allows. */
  messages: Record<string, string[]>;
}

export interface AgentSnapshot {
  address: string;
  observedAt: string;
  accountRules: RuleView[];
  keyRules: Array<{ pubkeyHex: string; rule: RuleView }>;
  keys: KeyView[];
  window: WindowView | null;
  /** Null when the schema could not be read; permissions are then reported as not analysed. */
  permissionSchema: PermissionSchemaView | null;
}
