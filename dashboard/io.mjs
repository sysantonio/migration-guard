import { lstatSync,openSync,fstatSync,readSync,closeSync } from 'node:fs';
import { constants } from 'node:fs';
import { uniqueKeys } from '../src/policy.mjs';
import { need } from './model.mjs';
export function readJson(path,limit=2*1024*1024){
  need(typeof path==='string'&&path.length>0,'Supply an input file');
  const s=lstatSync(path);need(s.isFile()&&!s.isSymbolicLink()&&s.size<=limit,'Expected a bounded regular JSON file');
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    need(fstatSync(fd).isFile(),'Expected a regular file');
    const bytes=Buffer.alloc(limit+1);let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,null);if(!n)break;offset+=n;}
    need(offset<=limit,'JSON exceeds limit');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset));
    const input=JSON.parse(text);uniqueKeys(text);return input;
  }catch{throw Error('Invalid bounded UTF-8 JSON input');}finally{closeSync(fd);}
}
