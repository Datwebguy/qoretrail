/** The public testnet REST API. It allows cross-origin reads, so the browser reads the chain directly. */
export const REST = "https://api-testnet.qore.host";
export const ADDRESS = /^qor1[02-9ac-hj-np-z]{38,58}$/;

/** The latest block height, read live. */
export async function latestHeight(): Promise<string> {
  const res = await fetch(`${REST}/cosmos/base/tendermint/v1beta1/blocks/latest`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as { block?: { header?: { height?: string } } };
  const h = j.block?.header?.height;
  if (!h) throw new Error("no height in the response");
  return h;
}
