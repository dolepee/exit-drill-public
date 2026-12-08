import {createRequire} from 'node:module';
import {handleCheck} from '../src/api/check.mjs';
import {nosInterval} from '../src/live/nos-interval.mjs';
const req=createRequire(import.meta.url);
const sample=req('../fixtures/nos-interval/capture.json').result;
const capturedKeys=req('../fixtures/nos-interval/capture-request.json').params[0];
const [poolId,mint,quoteMint]=[capturedKeys[0],capturedKeys[6],capturedKeys[7]];
const fixtureNow=1796732126000;
const fixtureAt=new Date(fixtureNow).toISOString();
export async function checkExit({mint:chosen,size,lossBps,stressBps}){
 const rpc={calls:0,async call(method,[keys]) {
   if(method!=='getMultipleAccounts')throw new Error('Unexpected method');
   this.calls++;
   return {result:{context:{slot:sample.context.slot},value:keys.map(k=>structuredClone(sample.value[capturedKeys.indexOf(k)]??null))}};
 }};
 const fetchImpl=async(input)=>{
   const u=new URL(input);
   if(u.hostname!=='pro-api.coingecko.com')throw Error('Network disabled for this fixture');
   if(u.pathname.includes('/coins/solana/contract/'))
     return Response.json({id:'nosana',symbol:'nos',last_updated:fixtureAt,market_data:{current_price:{usd:0.2802169440309251}}});
   if(u.pathname.endsWith('/simple/price'))return Response.json({'usd-coin':{usd:1,last_updated_at:fixtureNow/1000}});
   if(u.pathname.endsWith('/pools'))return Response.json({data:[{attributes:{address:poolId,reserve_in_usd:'503749.82'},relationships:{dex:{data:{id:'raydium-clmm'}}}}]});
   return Response.json({}, { status:404 });
 };
 const result=await handleCheck('/api/check?'+new URLSearchParams({mint:chosen,size,lossBps,...(stressBps==null?{}:{stressBps})}),{
   rpc,now:()=>fixtureNow,fetchImpl,providers:{coinGecko:{plan:'pro',apiKey:'offline-fixture'},discovery:{raydium:false,geckoterminal:false},
     clmmInterval:nosInterval},
 });
 return result;
}
