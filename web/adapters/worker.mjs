export { DailyCap } from './daily-cap.mjs';
import { nosInterval } from '../../src/live/nos-interval.mjs';
import { handleCheck, parseRequest } from '../../src/api/check.mjs';
import { capStoreFrom, enforceDailyCap, isCappedPath, DEFAULT_DAILY_LIMIT, normaliseLimit } from './daily-cap.mjs';
const headers={'cache-control':'no-store','x-content-type-options':'nosniff'};
const reply=(data,status)=>Response.json(data,{status,headers});
export default {
 async fetch(request,env) {
  const u=new URL(request.url);
  if(!u.pathname.startsWith('/api/'))return env.ASSETS.fetch(request);
  if(u.pathname!=='/api/check')return reply({error:'NOT_FOUND'},404);
  if(request.method!=='GET')return new Response(null,{status:405,headers:{allow:'GET'}});
  const size=u.searchParams.get('size'), loss=u.searchParams.get('lossBps');
  if(parseRequest(u.href).error||!/^\d{1,6}(?:\.\d{1,2})?$/.test(size??'')||Number(size)<1||Number(size)>500000||!/^\d{1,4}$/.test(loss??'')||Number(loss)>5000)return reply({error:'INVALID_INPUT'},400);
  // Bindings reach the check in its own shape: a top-level apiKey is ignored by the
  // handler, which reads providers.coinGecko. Plan and key stay explicit; the RPC
  // endpoint has no default, so a Worker without one fails closed.
  const deps={
   rpcUrl:env.SOLANA_RPC_URL,
   providers:{coinGecko:{plan:env.COINGECKO_PLAN??'demo',apiKey:env.COINGECKO_API_KEY??null},
     ...(env.ENABLE_NOS_INTERVAL==='1'?{clmmInterval:nosInterval}:{})},
  };
  // Sitewide daily cap: only /api/check is metered, so both replays stay usable
  // when the budget is spent or an upstream provider is unavailable.
  if(isCappedPath(u.pathname)){
   const cap=await enforceDailyCap({
    store:capStoreFrom(env),
    limit:normaliseLimit(env.DAILY_CHECK_LIMIT, DEFAULT_DAILY_LIMIT) ?? NaN,
   });
   if(!cap.allowed){
    const headers={'cache-control':'no-store','retry-after':String(cap.retryAfterSeconds??60)};
    return Response.json({error:cap.reason,limit:cap.limit,used:cap.used,day:cap.day},{status:cap.status,headers});
   }
  }
  try {
   const {body,status}=await handleCheck(u.href,deps);
   return reply(body,status);
  }catch{return reply({error:'LIVE_CHECK_UNAVAILABLE'},503);}
 },
};
