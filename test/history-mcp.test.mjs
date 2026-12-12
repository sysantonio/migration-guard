import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
const tool=path=>fileURLToPath(new URL('../'+path,import.meta.url));
test('history projects only safe metrics, rejects duplicate commit/label and lists comparisons',t=>{
  const dir=mkdtempSync(join(tmpdir(),'history-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const report=join(dir,'report.json'),history=join(dir,'private');
  writeFileSync(report,JSON.stringify({schema_version:1,redacted:true,failed:true,before:{median_ms:2,samples:3},
    after:{median_ms:20,samples:3},scan_changes:[{relation:'private_table'}],reasons:['timing'],sql:'private SQL'}));
  const commit='a'.repeat(40);
  const run=(...args)=>spawnSync(process.execPath,[tool('project/history.mjs'),...args],{encoding:'utf8'});
  const args=['record','--dir',history,'--commit',commit,'--report',report,'--query','customer-total'];
  assert.equal(run(...args).status,0);assert.equal(run(...args).status,2);
  assert.doesNotMatch(readFileSync(join(history,commit+'-customer-total.json'),'utf8'),/private/);
  const list=run('list','--dir',history,'--query','customer-total','--json');
  assert.equal(list.status,0);assert.equal(JSON.parse(list.stdout)[0].afterMs,20);
});
test('MCP handshake, discovery, blocked SQL and invalid input over stdio',()=>{
  const requests=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list'},
    {id:3,method:'tools/call',params:{name:'check_sql',arguments:{dialect:'postgres',sql:'DROP TABLE orders;'}}},
    {id:4,method:'tools/call',params:{name:'check_sql',arguments:{dialect:'postgres',sql:'',command:'exec'}}}
  ];
  const run=spawnSync(process.execPath,[tool('mcp/server.mjs')],{input:requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})).join('\n')+'\n',encoding:'utf8',timeout:10000});
  assert.equal(run.status,0,run.stderr);
  const replies=run.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length,4);assert.equal(replies[0].result.protocolVersion,'2025-11-25');
  assert.deepEqual(replies[1].result.tools.map(t=>t.name),['check_sql']);
  const result=JSON.parse(replies[2].result.content[0].text);assert.equal(result.verdict,'BLOCK');
  assert.equal(replies[3].result.isError,true);
});
test('MCP compares real native engine when provided', {skip:!process.env.STM_BINARY},()=>{
  const before=readFileSync(tool('examples/combined/before.json'),'utf8'),after=readFileSync(tool('examples/combined/after.json'),'utf8');
  const requests=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},{method:'notifications/initialized'},
    {id:2,method:'tools/list'},{id:3,method:'tools/call',params:{name:'compare_plans',arguments:{before:[before],after:[after]}}}];
  const run=spawnSync(process.execPath,[tool('mcp/server.mjs'),'--binary',resolve(process.env.STM_BINARY)],
    {input:requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})).join('\n')+'\n',encoding:'utf8',timeout:15000});
  assert.equal(run.status,0,run.stderr);
  const replies=run.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies[1].result.tools.length,2);
  assert.equal(JSON.parse(replies[2].result.content[0].text).verdict,'BLOCK');
});
