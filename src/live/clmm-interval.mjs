import { createHash } from 'node:crypto';

export const CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const CLOCK = 'SysvarC1ock11111111111111111111111111111111';
const SYSVAR_OWNER = 'Sysvar1111111111111111111111111111111111111';
const U64 = (1n << 64n) - 1n;
const u64 = /^\d{1,20}$/;
const discriminator = name => createHash('sha256').update('account:' + name).digest().subarray(0, 8);

function requireCoverage(condition, reason) {
  if (!condition) throw new Error('COVERAGE_INCOMPLETE: ' + reason);
}
function same(key, value) { return key?.toBase58() === value; }

/** Key order maps a single getMultipleAccounts result to the request. The caller
 * must provide one complete response, not fill gaps with other RPC slots.
 * Deliberately only mint A in, legacy SPL, static input fee, and a strict bound
 * inside one verified interval. The scenario reduces active liquidity in that
 * interval, not vault balances and not a particular LP's position.
 */
export function prepareClmmInterval({ sdk, BN, PublicKey, keys, result, poolId, inputMint, quoteMint }) {
  const slot = result?.context?.slot;
  requireCoverage(Array.isArray(keys) && Array.isArray(result?.value) && Number.isSafeInteger(slot) && slot > 0 && keys.length === result.value.length && keys.length <= 24 && new Set(keys).size === keys.length, 'invalid snapshot');
  const entries = new Map(keys.map((key, index) => [key, result.value[index]]));
  const pk = value => new PublicKey(value);
  const program = pk(CLMM_PROGRAM);
  const poolKey = pk(poolId);
  const read = (key, owner, min, max = min) => {
    const entry = entries.get(key);
    requireCoverage(entry?.owner === owner && entry.executable === false && entry?.data?.[1] === 'base64' && typeof entry.data[0] === 'string', 'missing or invalid account ' + key);
    const raw = Buffer.from(entry.data[0], 'base64');
    requireCoverage(raw.length >= min && raw.length <= max, 'invalid account size');
    return raw;
  };
  const decode = (key, name, layout) => {
    const raw = read(key, CLMM_PROGRAM, layout.span);
    requireCoverage(raw.subarray(0, 8).equals(discriminator(name)), 'wrong ' + name + ' account');
    return layout.decode(raw);
  };
  const a = decode(poolId, 'PoolState', sdk.PoolInfoLayout);
  requireCoverage(same(a.mintA, inputMint) && same(a.mintB, quoteMint) && inputMint !== quoteMint, 'unsupported direction or pair');
  requireCoverage(a.status === 0 && a.feeOn === 0 && a.tickSpacing > 0 && a.liquidity.gtn(0), 'unsupported fee mode or pool state');
  requireCoverage(Object.values(a.dynamicFeeInfo).every(v => BN.isBN(v) ? v.isZero() : v === 0), 'dynamic fee unsupported');
  const c = decode(a.configId.toBase58(), 'AmmConfig', sdk.ClmmConfigLayout);
  requireCoverage(same(sdk.getPdaAmmConfigId(program, c.index).publicKey, a.configId.toBase58()), 'wrong fee config PDA');
  requireCoverage(c.tickSpacing === a.tickSpacing && Number.isInteger(c.tradeFeeRate) && c.tradeFeeRate >= 0 && c.tradeFeeRate < 1_000_000, 'invalid fee configuration');
  for (const [mint, vault, decimals] of [[inputMint,a.vaultA,a.mintDecimalsA],[quoteMint,a.vaultB,a.mintDecimalsB]]) {
    const m = read(mint, SPL, 82);
    const v = read(vault.toBase58(), SPL, 165);
    requireCoverage(m.readUInt8(44) === decimals && m.readUInt8(45) === 1 && v.readUInt8(108) === 1 && v.subarray(0, 32).equals(pk(mint).toBuffer()) && v.subarray(32,64).equals(poolKey.toBuffer()), 'unsupported mint or vault');
  }
  const quoteVaultAmount = read(a.vaultB.toBase58(), SPL, 165).readBigUInt64LE(64);
  const bitmap = decode(sdk.getPdaExBitmapAccount(program,poolKey).publicKey.toBase58(), 'TickArrayBitmapExtension', sdk.TickArrayBitmapExtensionLayout);
  requireCoverage(same(bitmap.poolId,poolId), 'wrong bitmap pool');
  const current = sdk.TickArrayUtil.getTickArrayStartIndex(a.tickCurrent,a.tickSpacing);
  const activeKey = sdk.getPdaTickArrayAddress(program,poolKey,current).publicKey.toBase58();
  const tickArrays = Object.create(null);
  for (const [key, entry] of entries) {
    if (entry?.owner !== CLMM_PROGRAM || entry?.data?.[1] !== 'base64' || typeof entry.data[0] !== 'string') continue;
    if (Buffer.from(entry.data[0], 'base64').subarray(0, 8).equals(discriminator('TickArrayState'))) {
      const ta = decode(key,'TickArrayState',sdk.TickArrayLayout);
      requireCoverage(same(ta.poolId,poolId) && same(sdk.getPdaTickArrayAddress(program,poolKey,ta.startTickIndex).publicKey,key), 'wrong tick array address');
      const initialized = ta.ticks.map((t,index)=>({t,index})).filter(({t})=>!t.liquidityGross.isZero());
      requireCoverage(initialized.length === ta.initializedTickCount &&
        ta.ticks.every(t => t.ordersAmount.isZero() && t.partFilledOrdersRemaining.isZero()) &&
        initialized.every(({t,index}) => t.tick === ta.startTickIndex + index*a.tickSpacing && t.liquidityNet.abs().lte(t.liquidityGross)),
        'unsupported or invalid tick data');
      tickArrays[ta.startTickIndex] = {...ta,address:pk(key)};
    }
  }
  const active = tickArrays[current];
  requireCoverage(active && same(active.address,activeKey), 'active tick array not captured');
  const ticksBelow = active.ticks.filter(t=>!t.liquidityGross.isZero() && t.tick <= a.tickCurrent).map(t=>t.tick);
  const boundaryTick = Math.max(active.startTickIndex,...ticksBelow);
  const limit = sdk.TickUtil.getSqrtPriceAtTick(boundaryTick);
  requireCoverage(a.sqrtPriceX64.gt(limit),'pool sits on or below the verified lower boundary');
  const timestamp = Number(read(CLOCK,SYSVAR_OWNER,40).readBigInt64LE(32));
  requireCoverage(Number.isSafeInteger(timestamp) && timestamp > 0,'missing snapshot timestamp');

  function quote({ amountInRaw, withdrawalBps = 0 }) {
    requireCoverage(typeof amountInRaw === 'string' && u64.test(amountInRaw) && BigInt(amountInRaw) > 0n && BigInt(amountInRaw) <= U64, 'invalid exact input');
    requireCoverage(Number.isInteger(withdrawalBps) && withdrawalBps >= 0 && withdrawalBps <= 9900, 'invalid withdrawal assumption');
    const liquidity = a.liquidity.muln(10_000-withdrawalBps).divn(10_000);
    requireCoverage(liquidity.gtn(0),'insufficient remaining liquidity');
    let q;
    try {
      q = sdk.PoolUtils.getOutputAmountAndRemainAccounts({ accInfo:{...a,liquidity},programId:program,id:poolKey,mintA:{address:inputMint},ammConfig:c }, bitmap,tickArrays,pk(inputMint),new BN(amountInRaw),timestamp,limit);
    } catch { requireCoverage(false,'necessary tick data or liquidity unavailable'); }
    requireCoverage(q.allTrade && q.executionPrice.gt(limit) && q.executionPrice.lt(a.sqrtPriceX64) && q.expectedAmountOut.gtn(0) && BigInt(q.expectedAmountOut.toString()) <= quoteVaultAmount, 'outside verified interval or vault');
    return { slot, timestamp, amountInRaw, amountOutRaw:q.expectedAmountOut.toString(), inputFeeRaw:q.feeAmount.toString(), endSqrtPriceX64:q.executionPrice.toString(), boundaryTick, withdrawalBps };
  }
  return { poolId, slot, timestamp, boundaryTick, mintDecimals:a.mintDecimalsA, quoteDecimals:a.mintDecimalsB, feeMillionths:c.tradeFeeRate, quote };
}

/** Two bounded, read-only RPC calls. The first discovers addresses only; every
 * value used to quote is re-read and verified in the second batch. */
export async function loadClmmInterval({ rpc, sdk, BN, PublicKey, poolId, inputMint, quoteMint }) {
  const program = new PublicKey(CLMM_PROGRAM);
  const poolKey = new PublicKey(poolId);
  const bitmapKey = sdk.getPdaExBitmapAccount(program,poolKey).publicKey.toBase58();
  const { result: probe } = await rpc.call('getMultipleAccounts', [[poolId,bitmapKey], { encoding:'base64',commitment:'confirmed' }]);
  const minContextSlot = probe?.context?.slot;
  requireCoverage(Number.isSafeInteger(minContextSlot) && minContextSlot > 0 && probe.value?.length === 2,'invalid discovery snapshot');
  const discover = (entry,name,layout) => {
    requireCoverage(entry?.owner === CLMM_PROGRAM && entry.executable === false && entry.data?.[1] === 'base64' && typeof entry.data[0] === 'string','invalid discovery account');
    const raw=Buffer.from(entry.data[0],'base64');
    requireCoverage(raw.length === layout.span && raw.subarray(0,8).equals(discriminator(name)),'invalid discovery data');
    return layout.decode(raw);
  };
  const a=discover(probe.value[0],'PoolState',sdk.PoolInfoLayout);
  const bm=discover(probe.value[1],'TickArrayBitmapExtension',sdk.TickArrayBitmapExtensionLayout);
  requireCoverage(same(a.mintA,inputMint) && same(a.mintB,quoteMint) && same(bm.poolId,poolId),'unsupported discovery pair');
  const current=sdk.TickArrayUtil.getTickArrayStartIndex(a.tickCurrent,a.tickSpacing);
  const directed=sdk.TickArrayBitmapUtil.findTickArrayAddress({programId:program,poolId:poolKey,tickSpacing:a.tickSpacing,poolBitmap:a.tickArrayBitmap,tickArrayBitmap:bm,findInfo:{type:'zeroForOne',count:2,tickArrayCurrent:a.tickCurrent}}).map(k=>k.toBase58());
  const keys=[...new Set([poolId,a.configId.toBase58(),a.vaultA.toBase58(),a.vaultB.toBase58(),bitmapKey,inputMint,quoteMint,CLOCK,sdk.getPdaTickArrayAddress(program,poolKey,current).publicKey.toBase58(),...directed])];
  const {result}=await rpc.call('getMultipleAccounts',[keys,{encoding:'base64',commitment:'confirmed',minContextSlot}]);
  requireCoverage(Number.isSafeInteger(result?.context?.slot) && result.context.slot >= minContextSlot,'final snapshot older than discovery');
  return prepareClmmInterval({sdk,BN,PublicKey,keys,result,poolId,inputMint,quoteMint});
}
