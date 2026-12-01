import { analyzeAgent, type AgentAnalysis } from "./analyze.js";
import { parseQor } from "./policy.js";

/**
 * The worst case of limits you are thinking of applying, computed from the rules' semantics alone.
 * Nothing is read from or sent to the chain.
 */
export function planAgent(perTxQor: string, dailyQor: string, hours: number, now: Date): AgentAnalysis {
  const perTx = parseQor(perTxQor);
  const daily = parseQor(dailyQor);
  if (perTx === null || daily === null) throw new Error("amounts must be QOR values with at most 6 decimals");
  if (!(hours > 0 && hours <= 720)) throw new Error("hours must be between 1 and 720");
  return analyzeAgent(
    {
      address: "(proposed)",
      observedAt: now.toISOString(),
      accountRules: [
        { id: "proposed", enabled: true, perTxLimit: perTx, dailyLimit: daily, allowedDenoms: ["uqor"], allowedEvmCalls: [], denomLimits: [] },
      ],
      keyRules: [],
      keys: [
        {
          scheme: "ed25519",
          pubkeyHex: "00".repeat(32),
          permissions: ["send"],
          expiryUnix: BigInt(Math.floor(now.getTime() / 1000 + hours * 3600)),
          label: "proposed key",
          revoked: false,
          hasSpendRule: false,
        },
      ],
      window: null,
      permissionSchema: null,
    },
    now,
  );
}
