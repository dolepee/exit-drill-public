const canonical='exit-drill.dolepee.com';
export default {async fetch(request,env){
 const u=new URL(request.url);
 if(!u.pathname.startsWith('/api/'))return env.ASSETS.fetch(request);
 if(u.pathname!=='/api/check')return new Response(null,{status:404});
 if(request.method!=='GET')return new Response(null,{status:405,headers:{allow:'GET'}});
 if(u.hostname!==canonical)return new Response(null,{status:403});
 try{return await env.EXIT_DRILL_BACKEND.fetch(request);}catch{return Response.json({error:'LIVE_CHECK_UNAVAILABLE'},{status:503,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});}
}};
