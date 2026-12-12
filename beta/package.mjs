import assert from 'node:assert/strict';
import { cpSync,copyFileSync,mkdirSync,readFileSync,readdirSync,statSync,writeFileSync,existsSync } from 'node:fs';
import { join,dirname,resolve,relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const [destination,engine]=process.argv.slice(2).map(p=>resolve(p));
assert.ok(destination&&engine&&process.platform==='win32'&&process.arch==='x64');
const root=process.cwd();
assert.ok(!existsSync(destination),'Package destination must be new');
mkdirSync(destination,{recursive:true});
for(const entry of ['dashboard','examples','src','project','mcp','test','docs','context','bin','scripts','web',
  'package.json','README.md','SECURITY.md','CHANGELOG.md','beta']){
  if(existsSync(join(root,entry)))cpSync(join(root,entry),join(destination,entry),{recursive:true,
    filter:source=>!source.split(/[\\/]/).includes('node_modules')});
}
for(const name of ['Abrir-beta.cmd','Validar-beta.cmd','LEEME.txt'])copyFileSync(join(root,'beta',name),join(destination,name));
mkdirSync(join(destination,'runtime'),{recursive:true});
copyFileSync(process.execPath,join(destination,'runtime','node.exe'));
const nodeLicense=join(dirname(process.execPath),'LICENSE');
assert.ok(existsSync(nodeLicense),'Node runtime license is required');
copyFileSync(nodeLicense,join(destination,'runtime','LICENSE.txt'));
copyFileSync(join(engine,'target','release','sql-time-machine.exe'),join(destination,'bin','sql-time-machine.exe'));
copyFileSync(join(engine,'THIRD_PARTY.txt'),join(destination,'bin','THIRD_PARTY.txt'));
const git=(cwd)=>execFileSync('git',['rev-parse','HEAD'],{cwd,encoding:'utf8'}).trim();
const guard=git(root),stm=git(engine);
assert.equal(stm,'a43ddceb970205af150107e6315a5962a50a5c7d');
writeFileSync(join(destination,'MANIFEST.txt'),[
 'SQL Change Review local beta 0.5.1 / Windows x64',
 'Migration Guard validation base: 84287e3bfce2e4b863eedf2b2646af82cf3c757a',
 'Packaging commit: '+guard,
 'SQL Time Machine: '+stm,
 'Node.js runtime: '+process.version,
 'Source and binaries bundled for local evaluation. No license change.',
 'No GitHub credentials, production data or cloud deployment.'
].join('\n')+'\n');
function files(dir){
  return readdirSync(dir).sort().flatMap(name=>{
    const p=join(dir,name);
    return statSync(p).isDirectory()?files(p):[p];
  });
}
const sums=files(destination).map(p=>createHash('sha256').update(readFileSync(p)).digest('hex')+'  '+relative(destination,p).replaceAll('\\','/'));
writeFileSync(join(destination,'SHA256SUMS.txt'),sums.join('\n')+'\n');
console.log('Package ready: '+sums.length+' files; runtime '+process.version);
