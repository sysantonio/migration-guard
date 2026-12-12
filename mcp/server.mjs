// Local stdio MCP server. Handshake-era protocol only; no HTTP, network, or repository execution.
import { readFileSync,lstatSync,mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { isAbsolute,join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { check } from '../src/check.mjs';
import { uniqueKeys } from '../src/policy.mjs';

const MAX_FRAME=4*1024*1024,MAX_SQL=256*1024;
const supported=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const {values}=parseArgs({options:{binary:{type:'string'}}});
const binary=values.binary;
if(binary!==undefined && (!isAbsolute(binary)||!lstatSync(binary).isFile()))throw Error('Choose an absolute trusted executable path');
const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version;
const annotation={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const tools=[
  {name:'check_sql',description:'Analyze supplied PostgreSQL or MySQL SQL text without executing it. Returns bounded findings.',
    annotations:annotation,inputSchema:{type:'object',additionalProperties:false,required:['dialect','sql'],properties:{
      dialect:{enum:['postgres','mysql']},sql:{type:'string',maxLength:MAX_SQL},wrapped:{type:'boolean'},failOn:{enum:['error','warning']}
    }}},
  ...(binary?[{name:'compare_plans',description:'Compare saved PostgreSQL EXPLAIN JSON text groups with a trusted local SQL Time Machine executable; never executes SQL.',
    annotations:annotation,inputSchema:{type:'object',additionalProperties:false,required:['before','after'],properties:{
      before:{type:'array',minItems:1,maxItems:8,items:{type:'string'}},after:{type:'array',minItems:1,maxItems:8,items:{type:'string'}},
      minSamples:{type:'integer',minimum:1,maximum:8},maxPercent:{type:'number',minimum:0,maximum:100000},
      minMs:{type:'number',minimum:0,maximum:86400000},failOnScan:{type:'boolean'}
    }}}]:[])
];
const valid=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
function requireThat(ok){if(!ok)throw Error('Invalid or incomplete tool input');}
const content=object=>({content:[{type:'text',text:JSON.stringify(object)}]});
function sql(args){
  requireThat(valid(args,['dialect','sql','wrapped','failOn'])&&['postgres','mysql'].includes(args.dialect)&&
    typeof args.sql==='string'&&Buffer.byteLength(args.sql)<=MAX_SQL&&
    (args.wrapped===undefined||typeof args.wrapped==='boolean')&&
    ['error','warning'].includes(args.failOn??'warning'));
  const r=check(args.sql,args.dialect,args.wrapped??false);
  requireThat(r.statements>0);
  const blocking=r.findings.filter(f=>f.level==='error'||(args.failOn??'warning')==='warning').length;
  return {verdict:blocking?'BLOCK':'PASS',statements:r.statements,blocking,total:r.findings.length,
    findings:r.findings.slice(0,100),truncated:r.findings.length>100};
}
function plans(args){
  requireThat(valid(args,['before','after','minSamples','maxPercent','minMs','failOnScan']));
  const {before,after,minSamples=1,maxPercent=20,minMs=5,failOnScan=true}=args;
  requireThat([before,after].every(g=>Array.isArray(g)&&g.length>=1&&g.length<=8&&g.every(s=>typeof s==='string'))&&
    Number.isInteger(minSamples)&&minSamples>=1&&minSamples<=8&&Number.isFinite(maxPercent)&&maxPercent>=0&&maxPercent<=100000&&
    Number.isFinite(minMs)&&minMs>=0&&minMs<=86400000&&typeof failOnScan==='boolean');
  requireThat([...before,...after].reduce((n,s)=>n+Buffer.byteLength(s),0)<=MAX_FRAME);
  // Reusing the exact same measurement is not independent evidence.
  requireThat(new Set([...before,...after]).size===before.length+after.length);
  const dir=mkdtempSync(join(tmpdir(),'sql-review-mcp-'));
  try{
    const argv=['--json','--redact','--min-samples',String(minSamples),'--max-percent',String(maxPercent),'--min-ms',String(minMs)];
    if(failOnScan)argv.push('--fail-on-scan');
    for(const [side,group] of [['before',before],['after',after]])for(const [i,s] of group.entries()){
      const path=join(dir,side+'-'+i+'.json');writeFileSync(path,s,{mode:0o600,flag:'wx'});argv.push('--'+side,path);
    }
    const result=spawnSync(binary,argv,{shell:false,encoding:'utf8',timeout:10000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']});
    requireThat(!result.error&&[0,1].includes(result.status));
    const r=JSON.parse(result.stdout);
    requireThat(r.schema_version===1&&r.redacted===true&&typeof r.failed==='boolean'&&Number(r.failed)===result.status&&
      r.before.samples===before.length&&r.after.samples===after.length&&Array.isArray(r.reasons));
    return {verdict:r.failed?'BLOCK':'PASS',beforeMs:r.before.median_ms,afterMs:r.after.median_ms,
      beforeSamples:r.before.samples,afterSamples:r.after.samples,reasons:r.reasons,scanChanges:r.scan_changes.length};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
let initialized=false,ready=false;
const send=message=>process.stdout.write(JSON.stringify(message)+'\n');
function handle(line){
  let r;
  try {const s=new TextDecoder('utf-8',{fatal:true}).decode(line);r=JSON.parse(s);uniqueKeys(s);}
  catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}
  const id=r?.id;
  const respond=result=>{if(id!==undefined)send({jsonrpc:'2.0',id,result});};
  const err=(code,message)=>{if(id!==undefined)send({jsonrpc:'2.0',id,error:{code,message}});};
  if(!r||Array.isArray(r)||r.jsonrpc!=='2.0'||typeof r.method!=='string'||
    (id!==undefined&&typeof id!=='string'&&!(Number.isSafeInteger(id)))) {
    send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});return;
  }
  if(r.method==='initialize'){
    if(id===undefined||initialized||typeof r.params?.protocolVersion!=='string')return err(-32602,'Invalid initialization');
    initialized=true;
    return respond({protocolVersion:supported.includes(r.params.protocolVersion)?r.params.protocolVersion:supported[0],
      capabilities:{tools:{}},serverInfo:{name:'sql-change-review',version}});
  }
  if(r.method==='notifications/initialized'&&id===undefined){if(initialized)ready=true;return;}
  if(r.method==='ping')return respond({});
  if(id===undefined)return; // Notifications never execute tools or get responses.
  if(!ready)return err(-32002,'Server not initialized');
  if(r.method==='tools/list')return respond({tools});
  if(r.method==='tools/call'){
    if(!tools.some(t=>t.name===r.params?.name))return err(-32602,'Unknown tool');
    try{return respond(content(r.params.name==='check_sql'?sql(r.params.arguments):plans(r.params.arguments)));}
    catch{return respond({...content({verdict:'INCOMPLETE',message:'Review input, limits and trusted engine configuration'}),isError:true});}
  }
  return err(-32601,'Method not found');
}
// Bound memory before decoding. A malformed oversized frame closes the transport.
let pending=Buffer.alloc(0);
for await(const chunk of process.stdin){
  let start=0;
  while(start<chunk.length){
    const end=chunk.indexOf(10,start);
    const piece=chunk.subarray(start,end===-1?chunk.length:end);
    if(pending.length+piece.length>MAX_FRAME){process.stderr.write('MCP frame exceeds limit\n');process.exit(2);}
    pending=Buffer.concat([pending,piece]);
    if(end===-1)break;
    if(pending.length)handle(pending);
    pending=Buffer.alloc(0);start=end+1;
  }
}
