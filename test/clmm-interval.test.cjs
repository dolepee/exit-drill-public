const { test } = require('node:test');
const assert = require('node:assert/strict');
const sdk = require('@raydium-io/raydium-sdk-v2');
const { PublicKey } = require('@solana/web3.js');
const BN = require('bn.js');
const data = require('../fixtures/nos-interval/capture.json').result;
const keys = require('../fixtures/nos-interval/capture-request.json').params[0];
async function prepare(overrides = {}) {
  const { prepareClmmInterval } = await import('../src/live/clmm-interval.mjs');
  return prepareClmmInterval({sdk,PublicKey,BN,keys,result:structuredClone(data),poolId:keys[0],inputMint:keys[6],quoteMint:keys[7],...overrides});
}
test('captured NOS pair yields SDK and independently pinned micro-USDC outputs',async()=>{
 const p=await prepare();
 assert.equal(p.slot,478988181);
 assert.equal(p.boundaryTick,-14400);
 assert.equal(p.feeMillionths,4000);
 assert.equal(p.quote({amountInRaw:'3568663570'}).amountOutRaw,'989891444');
 assert.equal(p.quote({amountInRaw:'3568663570',withdrawalBps:5266}).amountOutRaw,'987498243');
});
test('refuses beyond the verified interval and on bad input',async()=>{
 const p=await prepare();
 assert.throws(()=>p.quote({amountInRaw:'250000000000000',withdrawalBps:5266}),/COVERAGE_INCOMPLETE/);
 assert.throws(()=>p.quote({amountInRaw:'1001',withdrawalBps:10000}),/invalid withdrawal/);
 assert.throws(()=>p.quote({amountInRaw:'18446744073709551616'}),/invalid exact input/);
});
test('refuses missing or conflicting snapshot evidence',async()=>{
 const noActive=structuredClone(data); noActive.value[8]=null;
 await assert.rejects(()=>prepare({result:noActive}),/active tick array not captured/);
 const wrongOwner=structuredClone(data); wrongOwner.value[6].owner='11111111111111111111111111111111';
 await assert.rejects(()=>prepare({result:wrongOwner}),/missing or invalid account/);
 await assert.rejects(()=>prepare({inputMint:keys[7],quoteMint:keys[6]}),/unsupported direction/);
 const badSlot=structuredClone(data); badSlot.context.slot=0;
 await assert.rejects(()=>prepare({result:badSlot}),/invalid snapshot/);
});
test('loader uses a bounded address probe, followed by one complete snapshot',async()=>{
 const {loadClmmInterval}=await import('../src/live/clmm-interval.mjs');
 const calls=[];
 const rpc={async call(method,[named,opts]){
   assert.equal(method,'getMultipleAccounts');
   calls.push({named,opts});
   return {result:{context:{slot:data.context.slot},value:named.map(k=>structuredClone(data.value[keys.indexOf(k)]??null))}};
 }};
 const p=await loadClmmInterval({rpc,sdk,BN,PublicKey,poolId:keys[0],inputMint:keys[6],quoteMint:keys[7]});
 assert.equal(calls.length,2); assert.equal(calls[0].named.length,2);
 assert.equal(calls[1].opts.minContextSlot,data.context.slot);
 assert.equal(p.quote({amountInRaw:'3568663570',withdrawalBps:5266}).amountOutRaw,'987498243');
});
