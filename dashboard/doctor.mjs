// Offline preflight: no install, repository changes or credentials.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
const {values}=parseArgs({options:{binary:{type:'string'},json:{type:'boolean'}}});
function probe(command,args){
  const r=spawnSync(command,args,{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']});
  return !r.error&&r.status===0;
}
const checks={
  node24:Number(process.versions.node.split('.')[0])>=24,
  git:probe('git',['--version']),
  docker_cli:probe('docker',['--version']),
  sqlite:false,
  engine:values.binary?probe(values.binary,['--version']):null
};
try{const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(':memory:');checks.sqlite=db.prepare('SELECT 1 AS n').get().n===1;db.close();}catch{}
const result={dashboardReady:checks.node24&&checks.sqlite&&checks.git,checks,
  note:'Docker CLI and optional engine probes do not establish daemon access or real agent/GitHub App connectivity.'};
console.log(values.json?JSON.stringify(result):JSON.stringify(result,null,2));
process.exitCode=result.dashboardReady?0:2;
