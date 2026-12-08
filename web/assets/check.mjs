import { capMessage } from './cap-message.mjs';
import { tryThisSize } from './try-size.mjs';
const $=id=>document.getElementById(id);
const form=$('live-form');
let active;
let offeredSizeByAction;
function invalidateResult() {
 if(!active&&!offeredSizeByAction)return;
 active?.abort();active=null;offeredSizeByAction=null;
 $('try-current').hidden=true;$('try-stress').hidden=true;
 $('try-panel').hidden=true;$('try-panel').textContent='';
 $('live-status').textContent='Inputs changed';
 $('live-announcement').textContent='Inputs changed. Run the check again for the updated position.';
 $('live-note').textContent=$('live-comparison').hidden
  ? 'Run the check to get an estimate for the updated position.'
  : 'The result below is for your previous inputs. Run the check again for the updated position.';
}
for(const field of ['mint','live-size','live-loss','live-stress'])$(field).addEventListener('input',invalidateResult);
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
$('example').addEventListener('click',()=>{
 invalidateResult();
 $('mint').value='FHiHE9Y9MZhCpC1brBStA66doeZrZjaivh872FVkL3mF';
 $('live-size').value='1000';$('live-loss').value='5';$('live-stress').value='52.66';
 $('live-size').focus();
});
form.addEventListener('submit',async e=>{
 e.preventDefault();active?.abort();active=null;offeredSizeByAction=null;
 const mint=$('mint').value.trim(), size=$('live-size').value.trim(), loss=$('live-loss').value.trim();
 $('live-comparison').hidden=true;$('stress-card').hidden=true;
 $('live-announcement').textContent='';$('live-input-summary').hidden=true;$('live-scenario').hidden=true;$('live-scenario').textContent='';
 $('live-provenance').hidden=true;$('live-provenance').textContent='';
 $('live-details').replaceChildren();$('try-panel').hidden=true;$('try-panel').textContent='';$('try-current').hidden=true;$('try-stress').hidden=true;$('cap-reset').hidden=true;$('live-cap-note').hidden=true;$('live-metrics').replaceChildren();$('live-metrics').hidden=true;$('live-evidence').hidden=true;$('recorded-option').hidden=true;renderCredits({});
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
  if(r.status===429 && (payload?.error==='DAILY_CAP_REACHED'||payload?.error==='VISITOR_LIMIT_REACHED')){
   // Explicit allowance state, not a generic outage: say what happened, when it resets
   // and what still works. The replays are separate recorded snapshots.
   const message=capMessage({retryAfterSeconds:r.headers.get('retry-after'),visitor:payload.error==='VISITOR_LIMIT_REACHED'});
   $('live-status').textContent=message.status;
   $('live-note').textContent=message.note;
   $('cap-reset').textContent=message.reset;
   $('cap-reset').hidden=false;$('recorded-option').hidden=false;$('live-cap-note').hidden=false;
   $('live-metrics').hidden=true;$('live-evidence').hidden=true;renderCredits({});
   return;
  }
  if(['CAP_UNAVAILABLE','CAP_MISCONFIGURED','VISITOR_LIMIT_UNAVAILABLE','VISITOR_LIMIT_MISCONFIGURED'].includes(payload?.error)){
   $('live-status').textContent='Live check paused';
   $('live-note').textContent='The live check is not available right now. The recorded replays below still work.';
   $('recorded-option').hidden=false;return;
  }
  if(!r.ok && r.status!==409)throw Error('The live source did not return a verified result.');
  const d=payload;if(!d)throw Error('The live source did not return a verified result.');
  const states={ROUTE_MISS:'Below limit on checked routes',PASS:'Within limit on a verified route',FAIL:'Below limit on modeled routes',RESCUED:'Alternate route clears',COVERAGE_INCOMPLETE:'Coverage incomplete'};
  if(!Object.hasOwn(states,d.verdict))throw Error('The live result uses an unsupported format.');
  $('live-status').textContent=Object.hasOwn(priceRefusals,d.reason)?'Price data unavailable':'Position check complete';
  const mark=d.marks?.token;
  const source=Object.hasOwn(creditLinks,mark?.source)?creditLinks[mark.source][0]:null;
  const age=Number.isSafeInteger(mark?.ageSeconds)&&mark.ageSeconds>=0?mark.ageSeconds:null;
  const summaries=[source&&age!==null?source+' price was '+age+'s old when checked':null, Number.isSafeInteger(d.slot)?'Solana snapshot slot '+d.slot.toLocaleString('en-US'):null].filter(Boolean);
  $('live-provenance').textContent=summaries.join(' · ');
  $('live-provenance').hidden=!summaries.length;
  $('recorded-option').hidden=d.verdict!=='COVERAGE_INCOMPLETE';
  const unknown=d.coverage?.unknownDepthUnmodelled;
  const intervalOnly=d.modelScope==='ONE_VERIFIED_CLMM_INTERVAL';
  const depthNote=Number.isSafeInteger(unknown)&&unknown>0
   ? 'Depth is unknown for '+unknown+' unmodeled '+(unknown===1?'venue.':'venues.') : '';
  $('live-note').textContent=d.verdict==='COVERAGE_INCOMPLETE'
   ? (Object.hasOwn(priceRefusals,d.reason) ? priceRefusals[d.reason] : intervalOnly ? 'This Raydium pool cannot verify an estimate for this position with the available data.' : depthNote ? 'The checked data cannot establish this exit. '+depthNote : 'The checked data cannot establish this exit. Unsupported routes may still exist.')
   : [intervalOnly?'Current estimate for one Raydium pool only. Other routes were not modeled.':'Current estimate on the checked venues only, before any hypothetical withdrawal.',depthNote].filter(Boolean).join(' ');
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
  const currentSize=sizeLabel(d.positionLimit), stressedSize=sizeLabel(d.scenario?.positionLimit);
  const floor=dollars(d.floor?.usd);
  const setLine=(id, label, value)=>{
   const el=$(id);el.hidden=value==null;el.replaceChildren();
   if(value!=null){const strong=document.createElement('strong');strong.textContent=value;el.append(label+' ',strong);}
  };
  const currentStatus=Object.hasOwn(priceRefusals,d.reason)?'No current estimate':states[d.verdict];
  const s=d.scenario;
  const modeled=Boolean(stress&&s?.status==='MODELED'&&s.hypothetical===true&&s.basis==='USER_SELECTED'&&dollars(s.stressedUsd));
  const stressStatus=modeled?(s.clearsFloor?'Within limit on this pool':'Below limit on this pool'):intervalOnly?'No estimate within the verified price range':'No withdrawal estimate';
  $('current-verdict').textContent=currentStatus;
  $('current-card').dataset.state=d.verdict==='PASS'||d.verdict==='RESCUED'?'pass':d.verdict==='FAIL'||d.verdict==='ROUTE_MISS'?'miss':'unknown';
  setLine('current-proceeds','Estimated proceeds',dollars(chosen?.modeledProceeds?.usd));
  setLine('current-max','Largest modeled position on this pool',currentSize);
  $('stress-card').hidden=!stress;
  $('stress-label').textContent=intervalOnly&&stress?'With '+stress+'% less active liquidity':stress?'After '+stress+'% hypothetical withdrawal':'After hypothetical withdrawal';
  $('stress-verdict').textContent=stressStatus;
  $('stress-card').dataset.state=modeled?(s.clearsFloor?'pass':'miss'):'unknown';
  setLine('stress-proceeds','Estimated proceeds',modeled?dollars(s.stressedUsd):null);
  setLine('stress-max','Largest modeled position on this pool',modeled?stressedSize:null);
  // Offer the modelled size already in hand; applying it never fetches again.
  const offers={current:tryThisSize(d),stress:stress?tryThisSize(d,{after:true}):{ok:false}};
  // Only an over-limit card offers a smaller size; a passing card would only grow.
  const overLimit=which=>{
   if(which==='stress')return modeled&&s.clearsFloor===false;
   const proceeds=Number(chosen?.modeledProceeds?.usd);
   return Number.isFinite(proceeds)&&Number.isFinite(Number(d.floor?.usd))&&proceeds<Number(d.floor.usd);
  };
  const offer=which=>{
   const entry=offers[which];
   $(which==='current'?'try-current':'try-stress').hidden=!(entry.ok&&overLimit(which));
  };
  offer('current');offer('stress');
  offeredSizeByAction=offers;
  const applyOffer=which=>{
   const entry=offeredSizeByAction?.[which];
   if(request!==active||request.signal.aborted||!entry?.ok)return;
   $('live-size').value=entry.sizeUsd;
   $('try-panel').textContent=entry.summary+' '+entry.note;
   $('try-panel').hidden=false;
   $('live-announcement').textContent=entry.summary;
  };
  $('try-current').onclick=()=>applyOffer('current');
  $('try-stress').onclick=()=>applyOffer('stress');
  $('live-comparison').hidden=false;
  if(intervalOnly && stress){$('live-status').textContent='Current and liquidity scenario results';}
  else $('live-status').textContent=stress?(modeled&&!s.clearsFloor?'Withdrawal scenario misses your limit':'Current and withdrawal results'):'Current result';
  $('live-announcement').textContent='Current: '+currentStatus+(stress?(intervalOnly?'. Liquidity scenario: ':'. Withdrawal: ')+stressStatus:'.');
  $('live-scenario').textContent=intervalOnly?'This scenario reduces liquidity inside one verified price range. It is not an observed withdrawal.':modeled?'Withdrawal results apply only to the selected pool. This is your scenario, not a forecast.':'A withdrawal estimate needs a verified pool and a fresh price.';
  $('live-scenario').hidden=!stress;
  $('live-input-summary').textContent='Checked '+dollars(size)+' at a '+loss+'% loss limit'+(floor?' · Minimum proceeds '+floor:'');
  $('live-input-summary').hidden=false;
  for(const [label,value] of [['Solana snapshot slot',d.slot],['Checked token mint',mint]]){
   if(value==null)continue;
   const line=document.createElement('div'), labelNode=document.createElement('dt'), valueNode=document.createElement('dd');
   labelNode.textContent=label;valueNode.textContent=String(value);line.append(labelNode,valueNode);metrics.append(line);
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
