// One Solana RPC snapshot per check. Read-only, single endpoint, no wallet.
// The endpoint is always supplied by the deployment: there is no public default,
// so a misconfigured Worker fails closed instead of silently using a rate-limited
// shared node.

export class RpcError extends Error {
  constructor(message, url) {
    super(`solana: ${message}`);
    this.name = "RpcError";
    this.url = url;
  }
}

export function makeRpc({ url, fetchImpl = fetch } = {}) {
  if (!url) throw new RpcError("no RPC endpoint configured", null);
  let calls = 0;
  async function call(method, params) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++calls, method, params }),
    });
    if (!res.ok) throw new RpcError(`${method} http ${res.status}`, url);
    const body = await res.json();
    if (body.error) throw new RpcError(`${method} ${body.error.message}`, url);
    return { result: body.result, slot: body.result?.context?.slot ?? body.result?.slot ?? null };
  }
  return { call, url, get calls() { return calls; } };
}

export const CPMM_PROGRAM = "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
