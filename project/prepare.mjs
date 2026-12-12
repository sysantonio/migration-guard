import { lstatSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { safePath,rootCheck,requireThat,digest } from './repository.mjs';
import { check } from '../src/check.mjs';
function read(path) {
  safePath(path);
  let prefix='.';
  for(const part of path.split('/')) {
    prefix+='/'+part;
    requireThat(!lstatSync(prefix).isSymbolicLink(),'Symlinks are not supported');
  }
  const s=lstatSync(path);
  requireThat(s.isFile()&&s.size<=4*1024*1024,'Expected a bounded regular file');
  return readFileSync(path);
}
try {
  const {values}=parseArgs({options:{source:{type:'string'},sql:{type:'string'},dialect:{type:'string'},help:{type:'boolean'}}});
  if (values.help) console.log('node project/prepare.mjs --source MIGRATION.php|py --sql REVIEWED.sql --dialect postgres|mysql');
  else {
    rootCheck();
    const source=values.source;
    requireThat(typeof source==='string'&&/\.(php|py)$/i.test(source)&&['postgres','mysql'].includes(values.dialect),
      'Choose a migration source and explicit dialect');
    const original=read(source),rendered=read(values.sql);
    requireThat(check(new TextDecoder('utf-8',{fatal:true}).decode(rendered),values.dialect).statements>0,
      'Reviewed SQL must contain statements');
    const attestation={version:1,sourceSha256:digest(original),sqlSha256:digest(rendered)};
    const files=[[source+'.review.sql',rendered],[source+'.review.json',JSON.stringify(attestation,null,2)+'\n']];
    const written=[];
    try { for(const [path,data] of files) {writeFileSync(path,data,{flag:'wx'});written.push(path);} }
    catch(error) {for(const path of written)unlinkSync(path);throw error;}
    console.log('Created reviewed SQL and byte-bound attestation. Review semantic equivalence before committing.');
  }
} catch(error) {console.error('Preparation incomplete: '+(error.code?'Check files; existing sidecars are never overwritten':error.message));process.exitCode=2;}
