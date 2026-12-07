// Raydium CPMM decoding. Every account is verified by the caller: program owner,
// token-program owner, exact vault mint, and pool status. Accrued protocol, fund and
// creator fees are deducted from vault balances before any curve is applied.
//
// No account scanning lives here: pool candidates come from indexed discovery (which
// supplies programId and count without RPC), and only exact accounts are read.

import { CPMM_PROGRAM } from "./rpc.mjs";

const OFF = {
  ammConfig: 8,
  token0Vault: 72,
  token1Vault: 104,
  token0Mint: 168,
  token1Mint: 200,
  status: 329,
  token0Decimals: 331,
  token1Decimals: 332,
  protocol0: 341,
  protocol1: 349,
  fund0: 357,
  fund1: 365,
  creatorFeeOn: 389,
  enableCreatorFee: 390,
  creator0: 397,
  creator1: 405,
};

const b58 = (bytes) => {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = A[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = "1" + out; else break; }
  return out;
};

export function decodePool(address, dataBase64) {
  const buf = Buffer.from(dataBase64, "base64");
  if (buf.length < 341) throw new Error(`pool ${address}: short account data`);
  const u64 = (offset) => (buf.length >= offset + 8 ? buf.readBigUInt64LE(offset) : 0n);
  const creatorFeeOn = buf.length > OFF.creatorFeeOn ? buf[OFF.creatorFeeOn] : 0;
  return {
    address,
    ammConfig: b58(buf.subarray(OFF.ammConfig, OFF.ammConfig + 32)),
    token0Vault: b58(buf.subarray(OFF.token0Vault, OFF.token0Vault + 32)),
    token1Vault: b58(buf.subarray(OFF.token1Vault, OFF.token1Vault + 32)),
    token0Mint: b58(buf.subarray(OFF.token0Mint, OFF.token0Mint + 32)),
    token1Mint: b58(buf.subarray(OFF.token1Mint, OFF.token1Mint + 32)),
    token0Decimals: buf[OFF.token0Decimals],
    token1Decimals: buf[OFF.token1Decimals],
    status: buf[OFF.status],
    enabled: (buf[OFF.status] & 6) === 0,
    creatorFeeOn,
    enableCreatorFee: buf.length > OFF.enableCreatorFee ? buf[OFF.enableCreatorFee] !== 0 : false,
    fees: {
      protocol: [u64(OFF.protocol0), u64(OFF.protocol1)],
      fund: [u64(OFF.fund0), u64(OFF.fund1)],
      creator: [u64(OFF.creator0), u64(OFF.creator1)],
    },
    byteLength: buf.length,
  };
}

export function decodeVault(address, account) {
  if (!account?.data?.[0]) throw new Error(`vault ${address}: no data`);
  const buf = Buffer.from(account.data[0], "base64");
  if (buf.length < 72) throw new Error(`vault ${address}: short data`);
  return { address, mint: b58(buf.subarray(0, 32)), amount: buf.readBigUInt64LE(64), owner: account.owner };
}

export function decodeConfig(account, label = "fee config") {
  if (!account?.data?.[0]) throw new Error(`${label}: no data`);
  if (account.owner !== CPMM_PROGRAM) throw new Error(`${label}: not owned by the CPMM program`);
  const buf = Buffer.from(account.data[0], "base64");
  if (buf.length < 36) throw new Error(`${label}: short data`);
  const u64 = (o) => buf.readBigUInt64LE(o);
  return {
    tradeFeeRaw: u64(12),
    protocolFeeRaw: u64(20),
    fundFeeRaw: u64(28),
    // bps with hundredth precision: 2500 raw = 25.00 bps
    tradeFeeBps: Number(u64(12)) / 100,
    creatorFeeBps: buf.length >= 116 ? Number(u64(108)) / 100 : null,
  };
}
