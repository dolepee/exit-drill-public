import { positionCheck, maxNotionalRaw, minProceedsRaw } from '/src/sizing.mjs';
import { parseUsd } from '/src/usd.mjs';
import { formatUnits } from '/src/decimal.mjs';
const $=id=>document.getElementById(id);
const f=$('replay-form'), size=$('size'), limit=$('loss'), fee=$('fee');
const fixedFees=new Set(['25','50']);
const p=new URL(location.href).searchParams;
for(const [input,key] of [[size,'size'],[limit,'loss'],[fee,'fee']]) if(p.has(key)&&p.get(key).length<16)input.value=p.get(key);
if(!fixedFees.has(fee.value))fee.value='25';
let data;
const read=async()=>{const r=await fetch('/fixtures/historical-replay.json');if(!r.ok)throw Error('Replay evidence is unavailable. Reload to try again.');return await r.json();};
function amount(n){
 const x=Number(n)/1e6;
 return new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}).format(x);
}
function bar(id,val,max){$(id).style.width=(max>0?Math.min(100,100*Number(val)/Number(max)):0)+'%';}
function render(){
 if(!data)return false;
 try{
  const s=size.value.trim(), l=limit.value.trim();if(!/^\d{1,6}(\.\d{1,2})?$/.test(s)||!/^\d{1,2}(\.\d{1,2})?$/.test(l))throw Error('Enter a position between $1 and $500,000 and a loss limit of 0% to 50%. Use at most two decimals.');
  const notionalRawUsd=parseUsd(s), loss=BigInt(Math.round(Number(l)*100));
  if(notionalRawUsd<1000000n||notionalRawUsd>500000000000n||loss>5000n)throw Error('Position must be $1 to $500,000 and loss limit must be 0% to 50%.');
  if(!fixedFees.has(fee.value))throw Error('Choose an available fee assumption.');
  const inputs=(r)=>({notionalRawUsd,mark:data.marks.primary.price,reserveToken:BigInt(r.tokenRaw),reserveUsd:BigInt(r.quoteRaw),feeBps:BigInt(fee.value),limitBps:loss});
  const before=positionCheck(inputs(data.reserves.before)), after=positionCheck(inputs(data.reserves.after));
  const floor=minProceedsRaw(notionalRawUsd,loss), ok=after.passes;
  const cap=maxNotionalRaw(inputs(data.reserves.after));const capCents=cap/10000n*10000n;
  $('before').textContent=amount(before.proceeds)+' USDC';
  $('after').textContent=amount(after.proceeds)+' USDC';
  $('floor').textContent=amount(floor)+' USDC';
  $('after-bar').className=ok?'good':'bad';
  const max=[before.proceeds,after.proceeds,floor,notionalRawUsd].reduce((a,b)=>a>b?a:b);
  bar('before-bar',before.proceeds,max);bar('after-bar',after.proceeds,max);bar('floor-bar',floor,max);
  $('result').textContent=ok?'Within your limit':'Below your limit';
  $('result').closest('aside').dataset.state=ok?'pass':'fail';
  $('gap').textContent=ok?`${amount(after.proceeds-floor)} USDC above your minimum in this pool.`:`${amount(floor-after.proceeds)} USDC short of your minimum in this pool.`;
  $('cap').textContent=capCents>0n?("$"+amount(capCents)):'No size found';
  const otherFee=fee.value==='25'?50n:25n;
  const otherCap=maxNotionalRaw({...inputs(data.reserves.after),feeBps:otherFee})/10000n*10000n;
  $('fee-sensitivity').textContent='At '+otherFee+' bps instead: '+(otherCap>0n?'$'+amount(otherCap):'no size found')+'.';
  $('quantity').textContent=formatUnits(after.tokenRaw,9,4)+' wNEAR simulated';
  $('error').hidden=true;return true;
 }catch(e){$('error').textContent=e.message;$('error').hidden=false;$('result').textContent='Check your inputs';$('gap').textContent='No result for the current inputs.';$('fee-sensitivity').textContent='';for(const id of ['before','after','floor','cap','quantity'])$(id).textContent='—';for(const id of ['before-bar','after-bar','floor-bar'])bar(id,0n,1n);return false;}
}
function replayURL(){const u=new URL(location.href);u.search=new URLSearchParams({size:size.value,loss:limit.value,fee:fee.value});return u;}
f.addEventListener('submit',e=>{e.preventDefault();if(render())history.replaceState(null,'',replayURL());});
for(const b of f.querySelectorAll('[data-size]'))b.addEventListener('click',()=>{size.value=b.dataset.size;f.requestSubmit();});
$('share').addEventListener('click',async()=>{if(!render())return;const u=replayURL();history.replaceState(null,'',u);try{await navigator.clipboard.writeText(u.href);$('share').textContent='Link copied';}catch{$('share').textContent='Link is in the address bar';}});
try{data=await read();render();}catch(e){$('error').textContent=e.message;$('error').hidden=false;$('result').textContent='Replay unavailable';$('gap').textContent='No numbers were substituted.';}
