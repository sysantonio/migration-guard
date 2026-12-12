import assert from 'node:assert/strict';
import { Store } from './store.mjs';
import { config,evidence,sha } from './benchmark-fixture.mjs';
const [db,worker]=process.argv.slice(2);
assert.ok(db&&/^[0-3]$/.test(worker),'Internal stress worker expects a disposable database');
const s=new Store(db);
try{
  s.register(config('parallel'));
  let replayed=Number(s.import('parallel',evidence(sha(999999),'shared')).replayed);
  for(let n=0;n<100;n++)s.import('parallel',evidence(sha(100000+Number(worker)*100+n),'run',n));
  console.log(JSON.stringify({worker,replayed,independent:100}));
}finally{s.close();}
