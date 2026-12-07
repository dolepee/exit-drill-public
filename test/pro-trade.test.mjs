import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {handleCheck} from '../src/api/check.mjs';
const evidence=JSON.parse(await readFile(new URL('../fixtures/same-slot-rescue-accounts.json',import.meta.url),'utf8'));
const pool='gyYigqG8vdEMkDNTTVL6at2msbHdTDWyb6bccyR238U';
const mint='3ZLekZYq2qkZiSpnSvabjit34tUkjSwD1JFuW9as9wBG';
const key='offline-fixture-header-value';
const clock=Date.parse('2026-12-06T21:16:00Z');
const sec=Math.floor(clock/1000);
const utc=new Date(clock).toISOString();
const quote='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const tradePrice='2.941321185567580266601888098092';
const swap={from_token_address:mint,to_token_address:quote,price_from_in_usd:tradePrice,price_to_in_usd:'1.001',is_anomalous:false,block_timestamp:new Date(clock-30000).toISOString(),volume_in_usd:'20',tx_hash:'fixture-trade',block_number:evidence.slot};
const cases=[
 {name:'authenticated trade with timestamp after onchain endpoint omitted it',row:swap,expected:'PASS'},
 {name:'exact mint received rather than sent',row:{...swap,from_token_address:quote,to_token_address:mint,price_from_in_usd:'1.001',price_to_in_usd:tradePrice},expected:'PASS'},
 {name:'stale trade',row:{...swap,block_timestamp:new Date(clock-1500000).toISOString()},expected:'COVERAGE_INCOMPLETE'},
 {name:'malformed trade timestamp',row:{...swap,block_timestamp:'unknown'},expected:'COVERAGE_INCOMPLETE'},
 {name:'anomalous market print',row:{...swap,is_anomalous:true},expected:'COVERAGE_INCOMPLETE'},
 {name:'wrong quote mint',row:{...swap,to_token_address:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'},expected:'COVERAGE_INCOMPLETE'},
 {name:'zero trade mark',row:{...swap,price_from_in_usd:'0'},expected:'COVERAGE_INCOMPLETE'},
 {name:'newest valid trade in unsorted response',row:swap,second:{...swap,price_from_in_usd:'8.00',block_timestamp:new Date(clock-120000).toISOString()},expected:'PASS'},
];
for(const fixture of cases) test(fixture.name, async () => {
 const hit={rpc:0,gecko:0,public:0,onchain:0,trades:0};
 const fetchImpl=async (input,init={})=>{
  const u=new URL(input);
  if(u.hostname==='solana.example.invalid'){
   hit.rpc++;
   const q=JSON.parse(init.body);
   assert.equal(q.method,'getMultipleAccounts');
   return Response.json({jsonrpc:'2.0',id:q.id,result:{context:{slot:evidence.slot},value:q.params[0].map(k=>evidence.accounts[k]??null)}});
  }
  if(u.hostname==='api.geckoterminal.com'){hit.public++;assert.equal(new Headers(init.headers).has('x-cg-pro-api-key'),false);return Response.json({}, {status:429});}
  assert.equal(u.hostname,'pro-api.coingecko.com','No unexpected network host');
  assert.equal(new Headers(init.headers).get('x-cg-pro-api-key'),key);
  hit.gecko++;
  const path=u.pathname;
  if(path.endsWith('/pools'))return Response.json({data:[{attributes:{address:pool,reserve_in_usd:'90000'},relationships:{dex:{data:{id:'raydium-cpmm'}}}}]});
  if(path.endsWith('/simple/price'))return Response.json({'usd-coin':{usd:1.0015684,last_updated_at:sec}});
  if(path.includes('/coins/solana/contract/'))return Response.json({}, {status:404});
  if(path.endsWith('/simple/token_price/solana'))return Response.json({});
  if(path.includes('/onchain/simple/networks/solana/token_price/')){
   hit.onchain++;
   assert.ok(path.split('/').at(-1).split(',').includes(mint));
   return Response.json({data:{type:'simple_token_price',attributes:{token_prices:{[mint]:'9.99'},last_trade_timestamp:{}}}});
  }
  if(path.endsWith('/trades')){hit.trades++;assert.ok(path.includes('/pools/'+pool+'/trades'));return Response.json({data:(fixture.second?[fixture.second,fixture.row]:[fixture.row]).map(attributes=>({attributes}))});}
  throw Error('Unexpected fixture endpoint '+path);
 };
 const {body}=await handleCheck('https://example.invalid/api/check?mint='+mint+'&size=1000&lossBps=500',{fetchImpl,rpcUrl:'https://solana.example.invalid',providers:{coinGecko:{plan:'pro',apiKey:key}},now:()=>clock});
 assert.equal(body.verdict,fixture.expected,fixture.name);
 assert.ok(hit.onchain<=1&&hit.trades===1,fixture.name);
 assert.ok(hit.gecko<=6&&hit.rpc<=6&&hit.public<=6,fixture.name);
 if(fixture.expected==='PASS'){
  assert.match(body.marks.token.source,/coingecko.*trade|trade.*coingecko/i);
  assert.equal(body.marks.token.usd,tradePrice);
  assert.equal(body.slot,evidence.slot);
  assert.equal(body.venues.filter(v=>v.status==='verified').length,1);
 }
});
