import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { readJson } from './io.mjs';
import { need } from './model.mjs';
import { createDashboard } from './server.mjs';
import { publishCheck,currentPullRequest } from './github.mjs';
import { projectReview } from '../project/repository.mjs';
import { resolve } from 'node:path';

process.umask(0o077);
const defaultDb=join(homedir(),'.sql-change-review','dashboard.sqlite');
const help=`SQL Change Review dashboard (Node.js 24+)
  register --config PROJECT.json [--db PATH]
  import --project ID --commit SHA --run LABEL [--base SHA] [--pr NUMBER]
         [--static-report JSON] [--performance-report JSON] [--query LABEL] [--db PATH]
  list [--project ID] [--db PATH]
  serve [--port 8754] [--db PATH]     (SCR_ADMIN_TOKEN required)
  collect-pr --project ID --pr NUMBER --checkout DIR --run LABEL [--performance-report JSON] [--query LABEL] [--publish] [--db PATH]
  github-publish --review NUMBER [--db PATH]  (GitHub App credentials required)
`;
let store;
try{
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    config:{type:'string'},db:{type:'string',default:defaultDb},project:{type:'string'},commit:{type:'string'},
    run:{type:'string'},base:{type:'string'},pr:{type:'string'},'static-report':{type:'string'},
    'performance-report':{type:'string'},query:{type:'string'},port:{type:'string',default:'8754'},
    review:{type:'string'},checkout:{type:'string'},publish:{type:'boolean'},help:{type:'boolean'}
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
    else if(command==='collect-pr'){
      const config=store.project(values.project);
      const identity=await currentPullRequest(config,Number(values.pr));
      need(typeof values.checkout==='string'&&values.checkout.length>0,'Supply a trusted local Git checkout');
      const original=process.cwd();
      const performanceReport=values['performance-report']?readJson(resolve(values['performance-report'])):undefined;
      let staticReport;
      try{process.chdir(resolve(values.checkout));staticReport=projectReview(identity.base);}finally{process.chdir(original);}
      need(staticReport.head===identity.commit,'Local checkout must be the exact PR head; fetch the base revision too');
      const input={...identity,run:values.run,staticReport};
      if(performanceReport!==undefined)input.performanceReport=performanceReport;
      if(values.query!==undefined)input.query=values.query;
      result=store.import(config.id,input);
      if(values.publish){
        need(store.isLatestForRevision(result),'A newer review exists for this PR revision');
        result={review:result,github:await publishCheck(config,result)};
      }
    }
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
