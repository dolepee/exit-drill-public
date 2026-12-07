import {quoteToUsdRaw,parseUsd} from '/src/usd.mjs';
import {parseDecimal,formatUnits} from '/src/decimal.mjs';
const $=id=>document.getElementById(id);
const toggle=$('verified'), result=$('rescue-result');
const dollars=n=>Number(n)/1e6;
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(dollars(n));
try {
 const r=await fetch('/fixtures/rescue.json');
 if(!r.ok)throw Error('proof unavailable');
 const x=await r.json();
 const floor=parseUsd(x.lossFloorUsd);
 const before=quoteToUsdRaw(BigInt(x.raydiumBaselineRaw),x.quoteTokenUsd);
 const after=quoteToUsdRaw(BigInt(x.raydiumStressedRaw),x.quoteTokenUsd);
 const alt=quoteToUsdRaw(BigInt(x.meteoraMinimumRaw),x.quoteTokenUsd);
 const altBaseline=quoteToUsdRaw(BigInt(x.alternateBaselineRaw),x.quoteTokenUsd);
 if(!(before>=floor&&after<floor&&alt>=floor&&altBaseline>=floor))throw Error('unexpected replay verdict');
 if(x.alternateBaselineRaw!==x.meteoraExpectedRaw)throw Error('alternate baseline disagrees with its expected output');
 const provenance=$('price-provenance');
 if(x.provenance?.referencePriceUsd==='unavailable'||x.provenance?.quoteTokenUsd==='unavailable'){
  provenance.textContent='The raw Solana accounts verify token units. The saved USD reference prices reproduce the scenario, but their original API responses and timestamps were not retained.';
  provenance.hidden=false;
 }
 const mark=parseDecimal(x.referencePriceUsd);
 const size=BigInt(x.inputRaw)*mark.num/(mark.den*1000n);
 $('rescue-slot').textContent=x.slot.toLocaleString('en-US');
 $('rescue-size').textContent=money(size);
 $('rescue-qty').textContent=formatUnits(BigInt(x.inputRaw),9,9);
 $('rescue-floor').textContent=money(floor);
 $('rescue-before').textContent=money(before);
 $('rescue-after').textContent=money(after);
 $('meteora-baseline').textContent=money(altBaseline);
 function show(){
  result.dataset.state=toggle.checked?'pass':'unknown';
  $('meteora-amount').textContent=toggle.checked?money(alt):'Not verified';
  $('route-verdict').textContent=toggle.checked?'Alternate route clears':'Coverage incomplete';
  $('route-note').textContent=toggle.checked?('Raydium falls '+money(floor-after)+' short. The verified Meteora minimum is '+money(alt-floor)+' above your minimum. Only Raydium is shocked, so Meteora reads the same before and after.'):'Raydium misses the floor. Without a verified alternate, we cannot assess the whole exit.';
 }
 toggle.addEventListener('change',show);toggle.disabled=false;show();
}catch{result.dataset.state='unknown';$('route-verdict').textContent='Evidence unavailable';$('route-note').textContent='No substitute figures are shown.';}
