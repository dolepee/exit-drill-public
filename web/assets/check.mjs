import { capMessage } from './cap-message.mjs';
const $=id=>document.getElementById(id);
const form=$('live-form');
let active;
const creditLinks={
 coingecko:['CoinGecko','https://www.coingecko.com/'],
 'coingecko-pro-pool-trade':['CoinGecko pool trades','https://www.coingecko.com/en/api/'],
 'coingecko-onchain':['CoinGecko Onchain','https://docs.coingecko.com/reference/onchain-simple-price'],
 'geckoterminal-pool-trade':['GeckoTerminal','https://www.geckoterminal.com/'],
};
const priceRefusals={
 STALE_TOKEN_MARK:'The token reference price is too old. No proceeds were estimated.',
 FUTURE_TOKEN_MARK:'The token reference price has an invalid future timestamp. No proceeds were estimated.',
 NO_FRESH_QUOTE_MARK:'No recent USD reference was available for the payout tokens. No proceeds were estimated.'
};
function renderCredits(d){
 const credit=$('live-credit'), sources=[...new Set([d.marks?.token?.source,d.marks?.quote?.source])].filter(s=>Object.hasOwn(creditLinks,s));
 const discovered=d.providers?.some?.(p=>p.provider==='coingecko'&&p.ok===true);
 credit.replaceChildren();
 for(const [i,source] of sources.entries()){
  credit.append(i===0?'Price data by ':' and ');
  const a=document.createElement('a');[a.textContent,a.href]=creditLinks[source];credit.append(a);
 }
 if(discovered){
  if(sources.length)credit.append(' · ');
  credit.append('Pool discovery by ');
  const a=document.createElement('a');a.textContent='CoinGecko API';a.href='https://www.coingecko.com/en/api/';credit.append(a);
 }
 credit.hidden=!sources.length&&!discovered;
}
$('example').addEventListener('click',()=>{$('mint').value='FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF';form.requestSubmit();});
form.addEventListener('submit',async e=>{
 e.preventDefault();active?.abort();
 const mint=$('mint').value.trim(), size=$('live-size').value.trim(), loss=$('live-loss').value.trim();
 $('live-scenario').hidden=true;$('live-scenario').textContent='';
 $('live-provenance').hidden=true;$('live-provenance').textContent='';
 $('live-details').replaceChildren();$('cap-reset').hidden=true;$('live-cap-note').hidden=true;$('live-metrics').replaceChildren();$('live-metrics').hidden=true;$('live-evidence').hidden=true;$('recorded-option').hidden=true;renderCredits({});
 if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)||!/^\d{1,6}(\.\d{1,2})?$/.test(size)||Number(size)<1||Number(size)>500000||!/^\d{1,2}(\.\d{1,2})?$/.test(loss)||Number(loss)>50){
  $('live-status').textContent='Check your inputs';$('live-note').textContent='Use a valid Solana mint, a USD position of $1 to $500,000 and a loss limit between 0% and 50%.';return;
 }
 const stress=$('live-stress').value.trim();
 if(stress&&(!/^\d{1,2}(\.\d{1,2})?$/.test(stress)||Number(stress)<.01||Number(stress)>99)){
  $('live-status').textContent='Check your inputs';$('live-note').textContent='Use 0.01% to 99% for hypothetical withdrawal, or leave it blank.';return;
 }
 const request=active=new AbortController();
 $('live-status').textContent='Checking the pools';$('live-note').textContent='Reading current data. This is not a trade.';
 try{
  const r=await fetch('/api/check?'+new URLSearchParams({mint,size,lossBps:String(Math.round(Number(loss)*100)),...(stress?{stressBps:String(Math.round(Number(stress)*100))}:{})}),{signal:AbortSignal.any([request.signal,AbortSignal.timeout(18000)]),cache:'no-store'});
  let payload=null;try{payload=await r.json();}catch{}
  if(request!==active||request.signal.aborted)return;
  if(r.status===429 && payload?.error==='DAILY_CAP_REACHED'){
   // Explicit allowance state, not a generic outage: say what happened, when it resets
   // and what still works. The replays are separate recorded snapshots.
   const message=capMessage({retryAfterSeconds:r.headers.get('retry-after')});
   $('live-status').textContent=message.status;
   $('live-note').textContent=message.note;
   $('cap-reset').textContent=message.reset;
   $('cap-reset').hidden=false;$('recorded-option').hidden=false;$('live-cap-note').hidden=false;
   $('live-metrics').hidden=true;$('live-evidence').hidden=true;renderCredits({});
   return;
  }
  if(payload?.error==='CAP_UNAVAILABLE'||payload?.error==='CAP_MISCONFIGURED'){
   $('live-status').textContent='Live check paused';
   $('live-note').textContent='The live check is not available right now. The recorded replays below still work.';
   $('recorded-option').hidden=false;return;
  }
  if(!r.ok && r.status!==409)throw Error('The live source did not return a verified result.');
  const d=payload;if(!d)throw Error('The live source did not return a verified result.');
  const states={ROUTE_MISS:'Below limit on checked routes',PASS:'Within limit on a verified route',FAIL:'Below limit on modeled routes',RESCUED:'Alternate route clears',COVERAGE_INCOMPLETE:'Coverage incomplete'};
  if(!Object.hasOwn(states,d.verdict))throw Error('The live result uses an unsupported format.');
  $('live-status').textContent=Object.hasOwn(priceRefusals,d.reason)?'Price data unavailable':states[d.verdict];
  const mark=d.marks?.token;
  const source=Object.hasOwn(creditLinks,mark?.source)?creditLinks[mark.source][0]:null;
  const age=Number.isSafeInteger(mark?.ageSeconds)&&mark.ageSeconds>=0?mark.ageSeconds:null;
  const summaries=[source&&age!==null?source+' price was '+age+'s old when checked':null, Number.isSafeInteger(d.slot)?'Solana snapshot slot '+d.slot.toLocaleString('en-US'):null].filter(Boolean);
  $('live-provenance').textContent=summaries.join(' · ');
  $('live-provenance').hidden=!summaries.length;
  $('recorded-option').hidden=d.verdict!=='COVERAGE_INCOMPLETE';
  const unknown=d.coverage?.unknownDepthUnmodelled;
  const depthNote=Number.isSafeInteger(unknown)&&unknown>0
   ? 'Depth is unknown for '+unknown+' unmodeled '+(unknown===1?'venue.':'venues.') : '';
  $('live-note').textContent=d.verdict==='COVERAGE_INCOMPLETE'
   ? (Object.hasOwn(priceRefusals,d.reason) ? priceRefusals[d.reason] : depthNote ? 'The checked data cannot establish this exit. '+depthNote : 'The checked data cannot establish this exit. Unsupported routes may still exist.')
   : ['Current estimate on the checked venues only, before any hypothetical withdrawal.',depthNote].filter(Boolean).join(' ');
  const venueRows=Array.isArray(d.venues)?d.venues:[];
  const chosen=venueRows.find(v=>v.pool===d.chosen && v.status==='verified');
  const dollars=x=>typeof x==='string' && /^\d+(\.\d+)?$/.test(x)?'$'+Number(x).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):null;
  const sizeLabel=x=>{
   if(x?.status==='CHECK_LIMIT_REACHED')return dollars(x.usd)+' (check limit reached)';
   if(x?.status==='MODELED')return dollars(x.usd);
   if(x?.status==='NO_SIZE_IN_RANGE')return 'No size from $1 to $500,000';
   if(x?.status==='UNAVAILABLE')return 'Could not verify a maximum';
   return null;
  };
  const metrics=$('live-metrics');
  for(const [label,value] of [['Estimated current proceeds',dollars(chosen?.modeledProceeds?.usd)],['Minimum proceeds',dollars(d.floor?.usd)],['Largest modeled position on this pool now',sizeLabel(d.positionLimit)],['Largest modeled position on this pool after withdrawal',sizeLabel(d.scenario?.positionLimit)],['Position size',dollars(size)],['Loss limit',loss+'%'],['Solana snapshot slot',d.slot],['Token mint',mint]]){
   if(value==null)continue;
   const line=document.createElement('div'), labelNode=document.createElement('dt'), valueNode=document.createElement('dd');
   labelNode.textContent=label;valueNode.textContent=String(value);line.append(labelNode,valueNode);metrics.append(line);
  }
  if(stress){
   const s=d.scenario, baseline=dollars(s?.baselineUsd), stressed=dollars(s?.stressedUsd);
   const modeled=s?.status==='MODELED'&&s.hypothetical===true&&s.basis==='USER_SELECTED'&&baseline&&stressed;
   $('live-scenario').textContent=modeled
    ? 'Hypothetical: if '+stress+'% of liquidity leaves the selected pool, estimated proceeds change from '+baseline+' to '+stressed+'. '+(s.clearsFloor?'Within':'Below')+' your minimum on this pool only.'
    : 'No withdrawal estimate for this result. The scenario needs a verified route and a fresh price.';
   $('live-scenario').hidden=false;
  }
  metrics.hidden=false;renderCredits(d);$('live-evidence').hidden=false;
  const decimal=x=>typeof x==='string'&&/^\d+(\.\d+)?$/.test(x)?x:null;
  const at=x=>typeof x==='string'&&!Number.isNaN(Date.parse(x))?new Date(x).toISOString():null;
  const markSource=x=>x==='coingecko'?'CoinGecko market reference':x==='coingecko-onchain'?'CoinGecko onchain reference':x==='coingecko-pro-pool-trade'?'CoinGecko timestamped pool trade':x==='geckoterminal-pool-trade'?'GeckoTerminal pool-trade reference':null;
  const address=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x)?x:null;
  $('live-details').textContent=JSON.stringify({
   tokenMarkSource:markSource(d.marks?.token?.source), tokenUsd:decimal(d.marks?.token?.usd??d.marks?.token?.price), tokenMarkTime:at(d.marks?.token?.at),
   quoteMarkSource:markSource(d.marks?.quote?.source), quoteMint:address(chosen?.quoteMint), quoteUsd:decimal(d.marks?.quote?.usd??d.marks?.quote?.price), quoteMarkTime:at(d.marks?.quote?.at),
   slot:Number.isSafeInteger(d.slot)?d.slot:null,
   venues:venueRows.map(v=>({pool:address(v.pool), quoteMint:address(v.quoteMint),
     status:v.status==='verified'?'verified':'not verified', proceedsUsd:decimal(v.modeledProceeds?.usd)})),
   stress:d.scenario?.status==='MODELED'?{basis:'user-selected hypothetical',withdrawalBps:d.scenario.withdrawalBps,pool:address(d.scenario.pool)}:'No withdrawal modeled', lossBps:Math.round(Number(loss)*100)
  },null,2);
 }catch(err){if(request!==active||request.signal.aborted)return;$('live-status').textContent='Live check unavailable';$('live-note').textContent='There is no current estimate. Try again later.';$('recorded-option').hidden=false;$('live-cap-note').hidden=false;}
});
