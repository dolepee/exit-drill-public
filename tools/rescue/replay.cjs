const {Connection,PublicKey}=require('@solana/web3.js'); const BN=require('bn.js');const DLMM=require('@meteora-ag/dlmm');
const {execFile}=require('child_process');const {promisify}=require('util');const fs=require('fs');const run=promisify(execFile);const ep='https://api.mainnet-beta.solana.com';
let rpc=[];const snap=JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'../../fixtures/same-slot-rescue-accounts.json')));
const connection=new Connection(ep,{commitment:'confirmed',disableRetryOnRateLimit:true,fetch:async (_, opt)=>{ const rq=JSON.parse(opt.body);if(rq.method!=='getMultipleAccounts')throw Error(rq.method);let values=rq.params[0].map(k=>{if(!(k in snap.accounts))throw Error('missing '+k);return snap.accounts[k]});let b={jsonrpc:'2.0',id:rq.id,result:{context:{slot:snap.slot},value:values}};let stdout=JSON.stringify(b);rpc.push({request:JSON.parse(opt.body),response:b});return new Response(stdout,{headers:{'content-type':'application/json'}});}});
(async()=>{const pool=new PublicKey('FhdW3Y6Ea6hXKbkGkt5YSAVtDNd5qJ8USevMaPyEr45S');const m='3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG';const u='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const d=await DLMM.create(connection,pool);let x=d.tokenX.publicKey.toBase58(),y=d.tokenY.publicKey.toBase58(); if(![x,y].includes(m)||![x,y].includes(u))throw Error('bad mint');
let dir=x===m;let ar=await d.getBinArrayForSwap(dir);let input=new BN(snap.proof.inputRaw);let at=Number(d.clock.unixTimestamp.toString())*1000; const old=Date.now; Date.now=()=>at; let q;try{q=d.swapQuote(input,dir,new BN(snap.proof.quoteSlippageBps),ar);}finally{Date.now=old;}
let result={sdk:'1.9.14',pool:String(pool),x,y,dir,input:input.toString(),out:q.outAmount.toString(),min:q.minOutAmount.toString(),lastBin:q.endPrice?.toString(),slots:rpc.map(a=>a.response.result?.context?.slot).filter(Boolean),rpc};if(q.outAmount.toString()!==snap.proof.meteoraExpectedRaw || q.minOutAmount.toString()!==snap.proof.meteoraMinimumRaw) throw Error('Meteora output drift'); delete result.rpc; console.log(result);})().catch(e=>{console.error(e);process.exitCode=1;});
function checkPrimary() {
 const r=snap.raydium, a=snap.accounts, z=snap.proof;
 const decode=k=>Buffer.from(a[k].data[0],'base64');
 const state=decode(snap.raydium_id), fee=decode(r.config).readBigUInt64LE(12);
 if(a[snap.raydium_id].owner!=='CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'||(state[329]&6)||state[390]) throw Error('Unsupported primary pool');
 const i=r.mints.indexOf('3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG');
 if(i<0||r.mints[1-i]!=='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v') throw Error('Pool mints mismatch');
 const v=r.vaults.map((k,j)=>decode(k).readBigUInt64LE(64)-[341,357,397].reduce((s,o)=>s+state.readBigUInt64LE(o+8*j),0n));
 const [x,y]=[v[i],v[1-i]], input=BigInt(z.inputRaw), net=input-(input*fee+999999n)/1000000n;
 const simulate=(X,Y)=>Y*net/(X+net), drop=k=>k-k*BigInt(z.withdrawalRatio.num)/BigInt(z.withdrawalRatio.den);
 const before=simulate(x,y), after=simulate(drop(x),drop(y));
 if(before!==BigInt(z.raydiumBaselineRaw)||after!==BigInt(z.raydiumStressedRaw))throw Error('Raydium replay drift');
 const [p1,p2]=z.quoteTokenUsd.split('.'), usdNumerator=BigInt(p1+p2), usdDenominator=10n**BigInt(p2.length);
 const [f1,f2]=z.lossFloorUsd.split('.'); const floorRawUsd=BigInt(f1+f2.padEnd(6,'0'));
 const clears=k=>k*usdNumerator>=floorRawUsd*usdDenominator;
 if(!clears(before)||clears(after)||!clears(BigInt(z.meteoraMinimumRaw)))throw Error('Rescue does not clear the USD floor');
 console.log({raydiumBeforeRaw:before.toString(),raydiumStressedRaw:after.toString(),usdFloor:z.lossFloorUsd,verifiedAlternate:'RESCUED',withoutVerifiedAlternate:'COVERAGE_INCOMPLETE'});
}
checkPrimary();
