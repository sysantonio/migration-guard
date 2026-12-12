import { createSign } from 'node:crypto';
import { readFileSync,lstatSync } from 'node:fs';
import { need,SHA,adviceText } from './model.mjs';
const CHECK='SQL Change Review';
const ROOT='https://api.github.com';
const encoded=x=>Buffer.from(JSON.stringify(x)).toString('base64url');

export function jwt(appId,key,now=Math.floor(Date.now()/1000)){
  need(typeof appId==='string'&&/^[1-9][0-9]{0,20}$/.test(appId),'Invalid GitHub App ID');
  const input=encoded({alg:'RS256',typ:'JWT'})+'.'+encoded({iat:now-60,exp:now+540,iss:appId});
  return input+'.'+createSign('RSA-SHA256').update(input).end().sign(key).toString('base64url');
}
export async function request(method,path,token,body){
  need(path.startsWith('/')&&!path.startsWith('//')&&!/[\r\n]/.test(path),'Invalid API path');
  const response=await fetch(ROOT+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28',
      'Content-Type':'application/json','User-Agent':'sql-change-review/0.5'},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  need(response.ok,'GitHub API request failed ('+response.status+')');
  const reader=response.body?.getReader();
  if(!reader)return {};
  let size=0;const chunks=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
    need(size<=4*1024*1024,'GitHub response exceeds limit');chunks.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function configured(){
  const path=process.env.SCR_GITHUB_PRIVATE_KEY;
  need(path,'Set SCR_GITHUB_PRIVATE_KEY to a private PEM file');
  const stat=lstatSync(path);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=64*1024,'Invalid private key file');
  if(process.platform!=='win32')need((stat.mode&0o077)===0,'Private key must be owner-only (chmod 600)');
  return {appId:process.env.SCR_GITHUB_APP_ID,key:readFileSync(path)};
}
function output(review){
  const summary=[
    '## '+review.verdict+' · SQL Change Review',
    'Commit: '+review.commit,
    'Static review: '+(review.staticReview?.verdict??'not supplied'),
    'Missing critical workloads: '+(review.missingQueries.join(', ')||'none'),
    '',
    '| Workload | Before ms | After ms | Result |',
    '|---|---:|---:|---|',
    ...review.queries.map(q=>'| '+q.name+' | '+q.beforeMs.toFixed(3)+' | '+q.afterMs.toFixed(3)+' | '+q.effectiveVerdict+' |'),
    '',
    ...review.queries.flatMap(q=>q.recommendations.map(code=>'- '+q.name+': '+adviceText[code])),
    '',
    'Projected evidence from a trusted collector. Not an independent production safety guarantee.'
  ].join('\n');
  return {title:review.verdict+' — '+review.queries.length+' measured workloads',summary};
}
async function installation(config,options={}){
  need(config.repository&&config.repositoryId&&config.installationId,'Project must have explicit GitHub App binding');
  const credentials=options.credentials??configured();
  const api=options.request??request;
  const appId=credentials.appId;
  const access=await api('POST','/app/installations/'+config.installationId+'/access_tokens',jwt(appId,credentials.key),{
    repository_ids:[config.repositoryId],permissions:{checks:'write',pull_requests:'read'}
  });
  need(typeof access.token==='string'&&access.token.length>=20&&access.token.length<=8192&&!/[\r\n]/.test(access.token),'Invalid installation token');
  return {api,appId,token:access.token,path:'/repos/'+config.repository.split('/').map(encodeURIComponent).join('/')};
}
export async function currentPullRequest(config,number,options={}){
  need(Number.isSafeInteger(number)&&number>0,'Invalid PR number');
  const {api,token,path}=await installation(config,options);
  const pr=await api('GET',path+'/pulls/'+number,token);
  need(pr.state==='open'&&pr.number===number&&pr.base?.repo?.id===config.repositoryId&&
    pr.base.repo.full_name.toLowerCase()===config.repository.toLowerCase()&&
    typeof pr.head?.sha==='string'&&/^[a-f0-9]{40}$/.test(pr.head.sha)&&typeof pr.base?.sha==='string'&&/^[a-f0-9]{40}$/.test(pr.base.sha),
    'PR is unavailable or repository/revision binding failed');
  return {commit:pr.head.sha,base:pr.base.sha,pr:number};
}
export async function publishCheck(config,review,options={}){
  need(config.repository&&config.repositoryId&&config.installationId&&review.project===config.id&&review.pr&&review.base&&
    SHA.test(review.commit)&&SHA.test(review.base),'Project and review must have an explicit GitHub App / PR binding');
  need(review.commit.length===40&&review.base.length===40,'GitHub check requires SHA-1 revision IDs');
  const {api,appId,token,path}=await installation(config,options);
  const pr=await api('GET',path+'/pulls/'+review.pr,token);
  need(pr.state==='open'&&pr.number===review.pr&&pr.base?.repo?.id===config.repositoryId&&
    pr.base.repo.full_name.toLowerCase()===config.repository.toLowerCase()&&
    pr.head?.sha===review.commit&&pr.base?.sha===review.base,'PR revision changed; collect new evidence');
  const external='scr:'+config.id+':'+review.pr+':'+review.commit;
  const result=await api('GET',path+'/commits/'+review.commit+'/check-runs?check_name='+encodeURIComponent(CHECK)+'&filter=all&per_page=100',token);
  need(Array.isArray(result.check_runs)&&Number.isSafeInteger(result.total_count)&&result.total_count<=100,'Check list incomplete');
  const own=result.check_runs.filter(c=>String(c.app?.id)===appId&&c.external_id===external);
  need(own.length<=1,'Multiple owned checks; review manually');
  // A second revision check narrows the race window; head_sha still pins the check to the measured revision.
  const current=await api('GET',path+'/pulls/'+review.pr,token);
  need(current.state==='open'&&current.head?.sha===review.commit&&current.base?.sha===review.base,'PR revision changed; collect new evidence');
  const conclusion={PASS:'success',BLOCK:'failure',SKIP:'neutral',INCOMPLETE:'action_required'}[review.verdict];
  need(conclusion,'Unknown review verdict');
  const payload={name:CHECK,external_id:external,status:'completed',conclusion,output:output(review)};
  const check=own.length?await api('PATCH',path+'/check-runs/'+own[0].id,token,payload):
    await api('POST',path+'/check-runs',token,{...payload,head_sha:review.commit});
  need(Number.isSafeInteger(check.id)&&check.head_sha===review.commit,'Unexpected check response');
  return {checkId:check.id,updated:own.length===1,commit:review.commit,verdict:review.verdict};
}
