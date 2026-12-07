// Same-origin GET /api/check?mint=<base58>&size=<decimal USD>&lossBps=<0..10000>
// Pure handler: no wallet, no signing, no secrets in the response.

import { checkToken } from "../live/check.mjs";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DECIMAL = /^\d+(\.\d{1,6})?$/;

export function parseRequest(url) {
  const params = new URL(url, "http://localhost").searchParams;
  const mint = (params.get("mint") || "").trim();
  const size = (params.get("size") || "").trim();
  const lossBps = (params.get("lossBps") || "").trim();
  if (!MINT.test(mint)) return { error: "mint must be a base58 Solana mint address" };
  if (!DECIMAL.test(size)) return { error: "size must be a positive decimal USD amount" };
  if (!/^\d{1,5}$/.test(lossBps)) return { error: "lossBps must be an integer between 0 and 10000" };
  if (Number(lossBps) > 10_000) return { error: "lossBps must be an integer between 0 and 10000" };
  const stressBps = params.get("stressBps");
  if (stressBps !== null && (!/^\d{1,4}$/.test(stressBps) || Number(stressBps) < 1 || Number(stressBps) > 9900)) return { error: "stressBps must be an integer between 1 and 9900" };
  return { mint, size, lossBps, ...(stressBps === null ? {} : { stressBps }) };
}

export async function handleCheck(url, deps = {}) {
  const parsed = parseRequest(url);
  if (parsed.error) {
    return {
      status: 400,
      body: {
        ok: false,
        verdict: "COVERAGE_INCOMPLETE",
        request: null,
        errors: [parsed.error],
        limitations: ["the request was rejected before any data was read"],
      },
    };
  }
  // Deployment configuration is explicit: the endpoint, plan and key come from the
  // host (env here, bindings in a Worker) or from the caller. Nothing defaults to a
  // public RPC, and no key is invented.
  const config = deploymentConfig();
  const result = await checkToken({ ...parsed, sizeUsd: parsed.size, ...config, ...deps });
  const status = ["STALE_TOKEN_MARK", "FUTURE_TOKEN_MARK", "NO_FRESH_QUOTE_MARK"].includes(result.reason) ? 409 : 200;
  return { status, body: result };
}

function deploymentConfig() {
  if (typeof process === "undefined" || !process.env) return {};
  const providers = {
    coinGecko: {
      plan: process.env.COINGECKO_PLAN ?? "demo",
      apiKey: process.env.COINGECKO_API_KEY ?? null,
    },
  };
  return { rpcUrl: process.env.SOLANA_RPC_URL, providers };
}

/** Vercel/Node adapter: `export default` keeps it same-origin with the web app. */
export default async function handler(req, res) {
  const url = req.url ?? `http://localhost/api/check?${new URLSearchParams(req.query ?? {})}`;
  const { status, body } = await handleCheck(url);
  res.status(status);
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}
