import { cp, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url));
const target=join(root,'dist');
await mkdir(target,{recursive:true});
for(const name of ['index.html','assets','check','method','rescue'])await cp(join(root,'web',name),join(target,name),{recursive:true});
await mkdir(join(target,'fixtures'),{recursive:true});
await cp(join(root,'fixtures','historical-replay.json'),join(target,'fixtures','historical-replay.json'));
await mkdir(join(target,"src"),{recursive:true});
for(const name of ["cpmm.mjs","decimal.mjs","sizing.mjs","usd.mjs"])await cp(join(root,"src",name),join(target,"src",name));
const {readFile,writeFile}=await import('node:fs/promises');
const snapshot=JSON.parse(await readFile(join(root,'fixtures','same-slot-rescue-accounts.json'),'utf8'));
const { proof, slot }=snapshot;
if(!Number.isSafeInteger(slot)||!proof?.meteoraMinimumRaw)throw Error('Same-slot evidence missing');
const projected={slot};
for(const key of ['referencePriceUsd','quoteTokenUsd','inputRaw','lossFloorUsd','raydiumBaselineRaw','raydiumStressedRaw','meteoraExpectedRaw','meteoraMinimumRaw','alternateBaselineRaw']) {
 if(typeof proof[key]!=='string'||!/^\d+(\.\d+)?$/.test(proof[key]))throw Error('Invalid rescue proof: '+key);
 projected[key]=proof[key];
}
if(proof.alternateBaselineRaw!==proof.meteoraExpectedRaw)throw Error('Alternate baseline must equal its expected output under a Raydium-only shock');
projected.shockScope=proof.shockScope;
projected.alternateUnaffected=proof.alternateUnaffected===true;
projected.provenance=Object.fromEntries(Object.entries(proof.provenance??{}).map(([k,v])=>[k,v.status]));
await writeFile(join(target,'fixtures','rescue.json'),JSON.stringify(projected));
