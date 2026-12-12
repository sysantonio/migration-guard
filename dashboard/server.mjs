import { createServer } from 'node:http';
import { createHash,timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { need,LABEL } from './model.mjs';
const files=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.mjs',['app.mjs','text/javascript; charset=utf-8']],
  ['/style.css',['style.css','text/css; charset=utf-8']]]);
const digest=s=>createHash('sha256').update(s).digest();
export function createDashboard(store,token){
  need(typeof token==='string'&&token.length>=32&&token.length<=256&&!/\s/.test(token),'Set SCR_ADMIN_TOKEN to a random secret of at least 32 characters');
  const expected=digest(token);
  const staticFiles=new Map([...files].map(([route,[file,type]])=>[route,[readFileSync(new URL('./web/'+file,import.meta.url)),type]]));
  const send=(res,status,value,type='application/json; charset=utf-8')=>{
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
    res.end(type.startsWith('application/json')?JSON.stringify(value):value);
  };
  const server=createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192},(req,res)=>{
    const port=server.address()?.port,host='127.0.0.1:'+port,origin='http://'+host;
    if(req.headers.host!==host||req.headers.origin!==undefined&&req.headers.origin!==origin||
      req.headers['sec-fetch-site']==='cross-site')return send(res,403,{error:'Forbidden'});
    if(req.method!=='GET')return send(res,405,{error:'Read-only dashboard'});
    try{
      const url=new URL(req.url,origin);
      if(url.origin!==origin)return send(res,400,{error:'Invalid URL'});
      if(staticFiles.has(url.pathname)){
        const [bytes,type]=staticFiles.get(url.pathname);return send(res,200,bytes,type);
      }
      if(!url.pathname.startsWith('/api/'))return send(res,404,{error:'Not found'});
      const auth=req.headers.authorization;
      if(typeof auth!=='string'||!auth.startsWith('Bearer ')||!timingSafeEqual(digest(auth.slice(7)),expected))
        return send(res,401,{error:'Authentication required'});
      if(url.pathname==='/api/projects')return send(res,200,store.projects());
      const list=/^\/api\/projects\/([a-z][a-z0-9_-]{0,47})\/reviews$/.exec(url.pathname);
      if(list&&LABEL.test(list[1])){
        const limit=Number(url.searchParams.get('limit')??50),before=Number(url.searchParams.get('before')??Number.MAX_SAFE_INTEGER);
        return send(res,200,store.reviews(list[1],limit,before));
      }
      const one=/^\/api\/reviews\/([1-9][0-9]{0,15})$/.exec(url.pathname);
      if(one)return send(res,200,store.review(Number(one[1])));
      return send(res,404,{error:'Not found'});
    }catch{return send(res,400,{error:'Invalid request or unavailable record'});}
  });
  server.maxRequestsPerSocket=100;
  return server;
}
