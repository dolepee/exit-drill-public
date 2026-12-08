import test from 'node:test';
import assert from 'node:assert/strict';
import {checkExit} from './nos-fixture.mjs';
const mint='nosXBVoaCTtYdLvKY6Csb4AC8JCdQKKAaWYtx2ZMoo7';
test('regular checker returns one scoped NOS result and exact expected amounts',async()=>{
 const {body}=await checkExit({mint,size:'1000',lossBps:'500',stressBps:'5266'});
 assert.equal(body.verdict,'PASS');assert.equal(body.modelScope,'ONE_VERIFIED_CLMM_INTERVAL');
 assert.equal(body.coverage.complete,false);
 assert.equal(body.venues[0].modeledProceeds.quoteRaw,'989891444');
 assert.equal(body.scenario.stressedQuoteRaw,'987498243');
 assert.equal(body.scenario.clearsFloor,true);assert.equal(body.scenario.kind,'ACTIVE_LIQUIDITY');
 assert.equal(body.evidence.calls,2);
});
test('the normal checker distinguishes a route miss from no coverage and leaves other tokens unchanged',async()=>{
 const floor={mint,size:'1000',lossBps:'110',stressBps:'5266'};
 const flip=(await checkExit(floor)).body;
 assert.equal(flip.verdict,'PASS');assert.equal(flip.scenario.clearsFloor,false);
 const miss=(await checkExit({...floor,lossBps:'50'})).body;
 assert.equal(miss.verdict,'ROUTE_MISS');
 const oversized=(await checkExit({...floor,size:'500000'})).body;
 assert.equal(oversized.verdict,'COVERAGE_INCOMPLETE');assert.equal(oversized.modelScope,'ONE_VERIFIED_CLMM_INTERVAL');assert.equal(oversized.chosen,null);
 const other=(await checkExit({...floor,mint:'FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF'})).body;
 assert.equal(other.verdict,'COVERAGE_INCOMPLETE');assert.equal(other.modelScope,undefined);
});
