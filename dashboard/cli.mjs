import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { readJson } from './io.mjs';
import { need } from './model.mjs';
import { createDashboard } from './server.mjs';
import { publishCheck } from './github.mjs';

process.umask(0o077);
const defaultDb=join(homedir(),'.sql-change-review','dashboard.sqlite');
const help=`SQL Change Review dashboard (Node.js 24+)
  register --config PROJECT.json [--db PATH]
  import --project ID --commit SHA --run LABEL [--base SHA] [--pr NUMBER]
         [--static-report JSON] [--performance-report JSON] [--query LABEL] [--db PATH]
  list [--project ID] [--db PATH]
  serve [--port 8754] [--db PATH]     (SCR_ADMIN_TOKEN required)
  github-publish --review NUMBER [--db PATH]  (GitHub App credentials required)
`;
let store;
try{
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    config:{type:'string'},db:{type:'string',default:defaultDb},project:{type:'string'},commit:{type:'string'},
    run:{type:'string'},base:{type:'string'},pr:{type:'string'},'static-report':{type:'string'},
    'performance-report':{type:'string'},query:{type:'string'},port:{type:'string',default:'8754'},
    review:{type:'string'},help:{type:'boolean'}
  }});
  if(values.help||!positionals.length)console.log(help);
  else{
    need(positionals.length===1,'Choose one dashboard command');
    const command=positionals[0];
    store=new Store(values.db);
    let result;
    if(command==='register')result=store.register(readJson(values.config,64*1024));
    else if(command==='import'){
      const input={commit:values.commit,base:values.base??null,pr:values.pr===undefined?null:Number(values.pr),run:values.run};
      if(values['static-report'])input.staticReport=readJson(values['static-report']);
      if(values['performance-report'])input.performanceReport=readJson(values['performance-report']);
      if(values.query!==undefined)input.query=values.query;
      result=store.import(values.project,input);
    }else if(command==='list')result=values.project?store.reviews(values.project):store.projects();
    else if(command==='github-publish'){
      const review=store.review(Number(values.review));
      need(store.isLatestForRevision(review),'A newer review exists for this PR revision');
      result=await publishCheck(store.project(review.project),review);
    }else if(command==='serve'){
      const port=Number(values.port);need(Number.isInteger(port)&&port>=1024&&port<=65535,'Invalid port');
      const connection=store;
      const server=createDashboard(connection,process.env.SCR_ADMIN_TOKEN);
      server.listen(port,'127.0.0.1',()=>console.log('Private dashboard: http://127.0.0.1:'+port));
      server.on('error',()=>{console.error('Dashboard could not bind local port');process.exitCode=2;connection.close();});
      for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>{connection.close();process.exitCode=0;}));
      store=undefined; // server owns connection
    }else throw Error('Unknown command');
    if(result!==undefined)console.log(JSON.stringify(result,null,2));
  }
}catch(error){
  console.error('Dashboard incomplete: '+(error.code?'Check arguments, database and input files':error.message));
  process.exitCode=2;
}finally{if(store)store.close();}
