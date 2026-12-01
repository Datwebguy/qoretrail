/**
 * Signing and broadcasting for the agent flow, on the QoreChain TESTNET only.
 *
 * The call sequence (register key, link an agent key under chain-enforced rules, execute as the agent through a gas
 * wallet) follows the public QoreChain workshop example (github.com/qorechain/build-before-qday, workshop-2/02-pq-agent,
 * Apache-2.0) and the @qorechain/sdk 0.14.0 API. The code below is our own.
 *
 * Secrets: keys are read from a private file (mode 600) and never printed, logged or placed in an error message.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StargateClient } from "@cosmjs/stargate";
import { ed25519 } from "@noble/curves/ed25519";
import {
  EthNativeSigner,
  buildPhantomExecuteCosmos,
  buildPhantomExecuteEvm,
  buildRegisterPqcKeyMsg,
  closeEvmWindowMsg,
  decodeAuthenticatorExecutions,
  deriveUnifiedAccount,
  fetchAuthNonce,
  fetchPqcStatus,
  linkAuthenticatorMsgs,
  resolveEvmAuthDigestVersion,
  msg,
  openEvmWindowMsg,
  revokeAuthenticatorMsg,
  signAuthenticatorLinkEd25519,
  signProofOfPossession,
  type EthTxParams,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { InputError, QoretrailError } from "../core/errors.js";

export const TESTNET_CHAIN_ID = "qorechain-diana";
export const EXPLORER_TX = "https://explore.qore.network/tx/";
const GAS_DEFAULT = 800_000;
const GAS_PRICE_UQOR = 0.15;

export interface TxContext {
  rest: string;
  rpc: string;
  chainId: string;
}

export function assertTestnet(c: TxContext): void {
  if (c.chainId !== TESTNET_CHAIN_ID)
    throw new InputError(`Signing is testnet-only (${TESTNET_CHAIN_ID}). Refusing to sign for ${c.chainId}.`);
}

export function keyFilePath(): string {
  return process.env["QORETRAIL_AGENT_KEYS"] ?? join(homedir(), ".config", "qoretrail-agent", "keys.env");
}

export interface AgentKeys {
  ownerMnemonic: string;
  gasMnemonic: string;
  agentKeyHex: string;
}

/** Reads the private keys file. Refuses a file other users can read. Never echoes its contents. */
export function loadKeys(file = keyFilePath()): AgentKeys {
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new InputError(`No keys file at ${file}. Create throwaway TESTNET keys first (see docs).`);
  }
  if ((st.mode & 0o077) !== 0) throw new InputError(`${file} must be readable only by you (chmod 600).`);
  const env = Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")]),
  );
  const need = (k: string): string => {
    const v = env[k];
    if (!v) throw new InputError(`${file} is missing ${k}.`);
    return v;
  };
  const agentKeyHex = need("AGENT_ED25519_KEY");
  if (!/^[0-9a-f]{64}$/i.test(agentKeyHex)) throw new InputError("AGENT_ED25519_KEY must be 32 bytes of hex.");
  return { ownerMnemonic: need("OWNER_MNEMONIC"), gasMnemonic: need("GAS_MNEMONIC"), agentKeyHex };
}

export interface Actors {
  owner: UnifiedAccount;
  gas: UnifiedAccount;
  agent: { sk: Uint8Array; pk: Uint8Array; pkHex: string; wallet: { publicKey: Uint8Array; signMessage(m: Uint8Array): Promise<{ signature: Uint8Array }> } };
}

export async function deriveActors(keys: AgentKeys): Promise<Actors> {
  const [owner, gas] = await Promise.all([deriveUnifiedAccount(keys.ownerMnemonic, 0), deriveUnifiedAccount(keys.gasMnemonic, 0)]);
  const sk = Uint8Array.from(Buffer.from(keys.agentKeyHex, "hex"));
  const pk = ed25519.getPublicKey(sk);
  return {
    owner,
    gas,
    agent: { sk, pk, pkHex: Buffer.from(pk).toString("hex"), wallet: { publicKey: pk, signMessage: async (m) => ({ signature: ed25519.sign(m, sk) }) } },
  };
}

export const toUqor = (qor: string): bigint => {
  if (!/^\d+(\.\d{1,6})?$/.test(qor)) throw new InputError(`Amount in QOR, e.g. 1 or 0.5 (got "${qor}").`);
  const [i = "0", f = ""] = qor.split(".");
  return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
};

async function getJson(url: string): Promise<unknown | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
  return r.status === 200 ? ((await r.json()) as unknown) : null;
}

export async function uqorBalance(c: TxContext, address: string): Promise<bigint> {
  const b = (await getJson(`${c.rest}/cosmos/bank/v1beta1/balances/${address}`)) as { balances?: Array<{ denom: string; amount: string }> } | null;
  return BigInt(b?.balances?.find((x) => x.denom === "uqor")?.amount ?? "0");
}

type Msgs = EthTxParams["messages"];
export interface Broadcast {
  hash: string;
  code: number;
  rawLog: string;
  height: string | undefined;
}

/** Signs with the account's keys and broadcasts. `classical` is only for the one-time ML-DSA key registration. */
async function broadcast(c: TxContext, acc: UnifiedAccount, messages: Msgs, memo: string, mode: "hybrid" | "classical"): Promise<Broadcast> {
  assertTestnet(c);
  const a = (await getJson(`${c.rest}/cosmos/auth/v1beta1/accounts/${acc.cosmos}`)) as { account?: { base_account?: Record<string, string> } & Record<string, string> } | null;
  const base = a?.account?.base_account ?? a?.account ?? {};
  const signer = new EthNativeSigner(acc, { signMode: mode, rest: c.rest });
  const transport = await StargateClient.connect(c.rpc);
  try {
    const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(GAS_DEFAULT * GAS_PRICE_UQOR)) }], gas: String(GAS_DEFAULT) };
    const res = await signer.signAndBroadcast(transport, {
      chainId: c.chainId,
      accountNumber: BigInt(base["account_number"] ?? 0),
      sequence: BigInt(base["sequence"] ?? 0),
      memo,
      messages,
      fee,
    } as EthTxParams);
    return { hash: res.transactionHash, code: res.code, rawLog: res.rawLog ?? "", height: res.height?.toString() };
  } finally {
    transport.disconnect();
  }
}

export async function registerPqKey(c: TxContext, acc: UnifiedAccount): Promise<{ already: boolean; tx?: Broadcast }> {
  const st = await fetchPqcStatus({ rest: c.rest, address: acc.cosmos });
  if (st.registered) return { already: true };
  const pop = signProofOfPossession({ chainId: c.chainId, account: acc.cosmos, keypair: acc.pqc });
  const m = buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, proofOfPossession: pop });
  return { already: false, tx: await broadcast(c, acc, [m] as Msgs, "register ML-DSA-87 key", "classical") };
}

export async function sendQor(c: TxContext, from: UnifiedAccount, to: string, uqor: bigint): Promise<Broadcast> {
  const m = msg.bank.send({ fromAddress: from.cosmos, toAddress: to, amount: [{ denom: "uqor", amount: uqor.toString() }] });
  return broadcast(c, from, [m] as Msgs, "fund gas wallet", "hybrid");
}

export interface LinkPolicy {
  perTxUqor: bigint;
  dailyUqor: bigint;
  hours: number;
  label: string;
  allowedEvmCalls?: string[];
  permissions?: string[];
}

export async function linkAgent(c: TxContext, a: Actors, p: LinkPolicy): Promise<Broadcast> {
  if (!(p.hours > 0 && p.hours <= 720)) throw new InputError("--hours must be between 1 and 720 (30 days).");
  const proof = signAuthenticatorLinkEd25519({ chainId: c.chainId, account: a.owner.cosmos, privateKey: a.agent.sk });
  const msgs = linkAuthenticatorMsgs({
    owner: a.owner.cosmos,
    chainId: c.chainId,
    ...proof,
    permissions: p.permissions ?? ["send"],
    expiryUnix: Math.floor(Date.now() / 1000) + p.hours * 3600,
    label: p.label,
    spendingRule: {
      id: "agent",
      enabled: true,
      perTxLimit: p.perTxUqor,
      dailyLimit: p.dailyUqor,
      allowedDenoms: ["uqor"],
      ...(p.allowedEvmCalls ? { allowedEvmCalls: p.allowedEvmCalls } : {}),
    },
  });
  return broadcast(c, a.owner, msgs as Msgs, `link agent ${p.label}`, "hybrid");
}

export async function revokeAgent(c: TxContext, a: Actors): Promise<Broadcast> {
  const m = revokeAuthenticatorMsg({ owner: a.owner.cosmos, scheme: "ed25519", pubkey: a.agent.pk });
  return broadcast(c, a.owner, [m] as Msgs, "revoke agent", "hybrid");
}

export interface PaymentResult {
  to: string;
  uqor: string;
  outcome: "paid" | "refused_in_block" | "refused_before_inclusion" | "rejected";
  reason: string;
  txHash?: string;
  height?: string;
  /** The raw tx_response events, kept so the outcome can be decoded and sealed. */
  events?: unknown[];
  msgResponses?: unknown[];
}

/**
 * The agent pays from the owner's account. The agent signs only a payment request; the gas wallet submits it and pays
 * the fee. The chain, not this code, enforces every limit: nothing here checks an amount.
 */
export async function agentPay(
  c: TxContext,
  a: Actors,
  to: string,
  uqor: bigint,
  memo: string,
  readTx: (hash: string) => Promise<{ code: number; events: unknown[]; msgResponses: unknown[] } | null>,
  lane: "cosmos" | "evm" = "cosmos",
): Promise<PaymentResult> {
  const base = { to, uqor: uqor.toString() };
  const { nonce } = await fetchAuthNonce({ rest: c.rest, address: a.owner.cosmos, pubkey: a.agent.pk });
  if (lane === "evm" && !/^0x[0-9a-fA-F]{40}$/.test(to)) throw new InputError("an EVM payment needs a 0x recipient address");
  const m =
    lane === "evm"
      ? await buildPhantomExecuteEvm({
          wallet: a.agent.wallet,
          relayer: a.gas.cosmos,
          chainId: c.chainId,
          account: a.owner.cosmos,
          to,
          // EVM values have 18 decimals; native uqor has 6.
          value: (uqor * 10n ** 12n).toString(),
          gasLimit: 100_000,
          nonce,
          digestVersion: await resolveEvmAuthDigestVersion({ rest: c.rest }),
        })
      : await buildPhantomExecuteCosmos({
          wallet: a.agent.wallet,
          relayer: a.gas.cosmos,
          chainId: c.chainId,
          account: a.owner.cosmos,
          to,
          amount: `${uqor}uqor`,
          nonce,
        });
  let res: Broadcast;
  try {
    res = await broadcast(c, a.gas, [m] as Msgs, memo, "hybrid");
  } catch (e) {
    const text = String((e as Error)?.message ?? e);
    const why = /: ([^:()]*(revoked|expired|not permitted|unbound)[^()]*)\)/.exec(text)?.[1] ?? text.slice(0, 200);
    return { ...base, outcome: "refused_before_inclusion", reason: why };
  }
  if (res.code !== 0) return { ...base, outcome: "rejected", reason: `code ${res.code}: ${res.rawLog.slice(0, 200)}`, txHash: res.hash };
  const tx = await readTx(res.hash);
  if (!tx) return { ...base, outcome: "rejected", reason: "the transaction was accepted but could not be read back", txHash: res.hash };
  const [x] = decodeAuthenticatorExecutions({ msgResponses: tx.msgResponses as never, events: tx.events as never }, [m] as never);
  const out = { ...base, txHash: res.hash, ...(res.height ? { height: res.height } : {}), events: tx.events, msgResponses: tx.msgResponses };
  if (x && !x.success) return { ...out, outcome: "refused_in_block", reason: x.reason || x.vmError || "execution failed" };
  if (!x) return { ...out, outcome: "rejected", reason: "no authenticated execution found in the transaction" };
  return { ...out, outcome: "paid", reason: "" };
}

export { QoretrailError };

export interface WindowScope {
  blocks: number;
  maxTxs: number;
  /** uqor: the value PLUS the maximum fee of every admitted transaction. */
  maxValueUqor: bigint;
  nativeOnly: boolean;
  allowedTargets: string[];
}

/** Opens the owner's scoped EVM window: the chain bounds the account's EVM spending by blocks, transactions, value and targets. */
export async function openWindow(c: TxContext, owner: UnifiedAccount, w: WindowScope): Promise<Broadcast> {
  const m = openEvmWindowMsg({
    sender: owner.cosmos,
    blocks: w.blocks,
    maxTxs: w.maxTxs,
    maxValue: w.maxValueUqor.toString(),
    nativeOnly: w.nativeOnly,
    ...(w.allowedTargets.length ? { allowedTargets: w.allowedTargets } : {}),
  });
  return broadcast(c, owner, [m] as Msgs, "open scoped EVM window", "hybrid");
}

export async function closeWindow(c: TxContext, owner: UnifiedAccount): Promise<Broadcast> {
  return broadcast(c, owner, [closeEvmWindowMsg(owner.cosmos)] as Msgs, "close EVM window", "hybrid");
}
