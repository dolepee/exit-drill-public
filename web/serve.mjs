import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, sep, extname } from 'node:path';
await import('./stage.mjs');
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const port = Number(process.env.PORT || 8754);
const host = process.env.HOST || '127.0.0.1';
const mime = { '.html':'text/html;charset=utf-8', '.svg':'image/svg+xml', '.mjs':'text/javascript;charset=utf-8', '.json':'application/json;charset=utf-8', '.css':'text/css;charset=utf-8' };
const routes = new Map();
const middleware = process.env.EXIT_DRILL_API_MODULE;
if (middleware) {
 const backend=await import(new URL(middleware, import.meta.url));
 if(typeof backend.checkExit !== 'function')throw Error('Live API module must export checkExit');
 routes.set('/api/check',backend.checkExit);
}
function json(res,status,value) {
 res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
 res.end(JSON.stringify(value));
}
createServer(async (req,res)=>{
 try {
  const u=new URL(req.url,'http://localhost');
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,{'allow':'GET, HEAD'});res.end();return;}
  if(u.pathname==='/api/check'){
   if(req.method!=='GET'){res.writeHead(405,{'allow':'GET'});res.end();return;}
   const check=routes.get(u.pathname);
   if(!check){json(res,503,{error:'LIVE_CHECK_UNAVAILABLE'});return;}
   const params={mint:u.searchParams.get('mint'),size:u.searchParams.get('size'),lossBps:u.searchParams.get('lossBps'),stressBps:u.searchParams.get('stressBps')};
   if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(params.mint??'')||!/^\d{1,6}(?:\.\d{1,2})?$/.test(params.size??'')||Number(params.size)<1||Number(params.size)>500000||!/^\d{1,4}$/.test(params.lossBps??'')||Number(params.lossBps)>5000){json(res,400,{error:'INVALID_INPUT'});return;}
   const result=await check(params);
   if(result?.body && Number.isInteger(result.status)){
    json(res,result.status,result.body);return;
   }
   json(res,200,result);return;
  }
  let route=decodeURIComponent(u.pathname);
  if(route.includes('\\')||route.split('/').some(p=>p.startsWith('.'))){res.writeHead(404);res.end();return;}
  if(route.endsWith('/'))route+='index.html';
  const path=resolve(root,'.'+route);
  const type=mime[extname(path)];
  if(!path.startsWith(resolve(root)+sep)||!type){res.writeHead(404);res.end();return;}
  const file=await stat(path).catch(()=>null);
  if(!file?.isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'content-type':type,'content-length':file.size,'x-content-type-options':'nosniff','referrer-policy':'no-referrer'});
  if(req.method==='HEAD'){res.end();return;}
  createReadStream(path).pipe(res);
 }catch{if(!res.headersSent)json(res,503,{error:'LIVE_CHECK_UNAVAILABLE'});else res.end();}
}).listen(port,host,()=>console.log('Exit Drill http://'+host+':'+port));
