import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { analyzeAgent } from "../agent/analyze.js";
import { readAgentSnapshot } from "../agent/chain.js";
import { sealAnalysis, toJson } from "../agent/evidence.js";
import { MemoryNonceStore, verifyIntent, type SignedIntent } from "../agent/intent.js";
import { planAgent } from "../agent/plan.js";
import { checkPolicy, validatePolicy } from "../agent/policy.js";
import { renderAnalysis } from "../agent/render.js";
import { packageVersion } from "../core/version.js";
import { resolveNetwork } from "../domain/networks.js";
import { TransportEvidence } from "../evidence/transport.js";

/**
 * A read-only tool server for AI agents and coding assistants (Model Context Protocol, stdio).
 * It reads agent permissions from the chain and answers questions about them. It holds no keys and never signs.
 */
const ADDRESS = /^qor1[02-9ac-hj-np-z]{38,58}$/;
const NETWORK = {
  type: "string",
  enum: ["testnet", "mainnet"],
  description: "Which QoreChain network to read. Default: testnet.",
} as const;

const TOOLS = [
  {
    name: "qoretrail_inspect",
    description:
      "Read a QoreChain account's agent keys, spending rules and EVM window from the chain and work out the worst case an agent holding those keys could do: the most it could move per payment, per UTC day and until expiry, what it can reach, and findings. Read-only.",
    inputSchema: {
      type: "object",
      properties: { address: { type: "string", description: "A qor1... account address" }, network: NETWORK },
      required: ["address"],
      additionalProperties: false,
    },
  },
  {
    name: "qoretrail_plan",
    description:
      "Before linking an agent key: the worst case of limits you are considering. Nothing is read from or sent to the chain.",
    inputSchema: {
      type: "object",
      properties: {
        perPaymentQor: { type: "string", description: 'Limit per payment in QOR, e.g. "1"' },
        perDayQor: { type: "string", description: 'Limit per UTC day in QOR, e.g. "3"' },
        hours: { type: "number", description: "How long the key lasts, 1 to 720 hours" },
      },
      required: ["perPaymentQor", "perDayQor", "hours"],
      additionalProperties: false,
    },
  },
  {
    name: "qoretrail_check_policy",
    description:
      "Compare a live account with a written policy and report every violation. Policy fields (all optional): maxPerPaymentQor, maxPerDayQor, maxWorstCaseQor, maxExpiryDays, allowedPermissions, forbidUnbounded, requireActiveKey.",
    inputSchema: {
      type: "object",
      properties: { address: { type: "string" }, policy: { type: "object" }, network: NETWORK },
      required: ["address", "policy"],
      additionalProperties: false,
    },
  },
  {
    name: "qoretrail_verify_request",
    description:
      "Check a signed payment request (from `qoretrail agent intent sign`) against the account's linked keys on the chain: signature, key linked and active, expiry, one-time nonce and optional recipient allowlist. Accepts it only if every check passes.",
    inputSchema: {
      type: "object",
      properties: {
        request: {
          type: "object",
          properties: { text: { type: "string" }, signatureHex: { type: "string" } },
          required: ["text", "signatureHex"],
        },
        allowedRecipients: {
          type: "array",
          items: { type: "string" },
          description: "Optional qor1 addresses the payment may go to",
        },
        network: NETWORK,
      },
      required: ["request"],
      additionalProperties: false,
    },
  },
] as const;

const text = (t: string, isError = false) => ({
  content: [{ type: "text" as const, text: t }],
  ...(isError ? { isError: true } : {}),
});
const json = (v: unknown) => JSON.stringify(toJson(v), null, 2);

export async function runMcp(): Promise<void> {
  const nonces = new MemoryNonceStore();
  const server = new Server(
    { name: "qoretrail", version: packageVersion() },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(
    ListToolsRequestSchema,
    async () => ({ tools: TOOLS as unknown as Array<Record<string, unknown>> }) as never,
  );
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const a = (req.params.arguments ?? {}) as Record<string, unknown>;
    try {
      const network = resolveNetwork(a["network"] === "mainnet" ? "mainnet" : "testnet", {});
      const sink = new TransportEvidence({
        network: {
          label: network.label,
          cosmosChainId: network.cosmosChainId,
          evmChainId: network.evmChainId,
        },
        clientVersion: packageVersion(),
        transport: "network",
      });
      const now = () => new Date();
      const read = async (address: string) => {
        if (typeof address !== "string" || !ADDRESS.test(address))
          throw new Error("address must be a qor1... account address");
        return readAgentSnapshot({ rest: network.rest, address, sink, now });
      };
      switch (req.params.name) {
        case "qoretrail_inspect": {
          const r = await read(a["address"] as string);
          const analysis = analyzeAgent(r.snapshot, now());
          const rec = sealAnalysis(sink, analysis, r.recordIds, now());
          return text(
            renderAnalysis(analysis, {
              rest: network.rest,
              readNotes: r.notes,
              transportRecords: r.recordIds.length,
              analysisRecordId: rec.id,
              analysisStatus: rec.verification.status,
            }) +
              "\n\n" +
              json(analysis),
          );
        }
        case "qoretrail_plan": {
          const p = planAgent(String(a["perPaymentQor"]), String(a["perDayQor"]), Number(a["hours"]), now());
          return text(json(p));
        }
        case "qoretrail_check_policy": {
          const parsed = validatePolicy(a["policy"]);
          if (parsed.errors.length) return text(`policy: ${parsed.errors.join("; ")}`, true);
          const r = await read(a["address"] as string);
          return text(json(checkPolicy(analyzeAgent(r.snapshot, now()), parsed.policy, now())));
        }
        case "qoretrail_verify_request": {
          const signed = a["request"] as SignedIntent;
          if (typeof signed?.text !== "string" || typeof signed?.signatureHex !== "string")
            throw new Error("request must have text and signatureHex");
          const account = /^account: (\S+)$/m.exec(signed.text)?.[1];
          if (!account) throw new Error("the request does not name an account");
          const r = await read(account);
          const allowed = Array.isArray(a["allowedRecipients"])
            ? (a["allowedRecipients"] as string[])
            : undefined;
          const verdict = verifyIntent(signed, {
            analysis: analyzeAgent(r.snapshot, now()),
            chainId: network.cosmosChainId,
            now: now(),
            nonces,
            ...(allowed ? { allowedRecipients: allowed } : {}),
          });
          return text(json(verdict));
        }
        default:
          return text(`unknown tool ${req.params.name}`, true);
      }
    } catch (e) {
      return text(e instanceof Error ? e.message : String(e), true);
    }
  });
  await server.connect(new StdioServerTransport());
}
