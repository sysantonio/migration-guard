import { parseArgs } from 'node:util';
import { readJson, readLocal, requireThat } from './files.mjs';
import { MAX_SQL_BYTES } from './ast.mjs';
import { contextualReview } from './review.mjs';

try {
  const { values, positionals } = parseArgs({allowPositionals:true,options:{
    schema:{type:'string'}, wrapped:{type:'boolean'}, 'fail-on':{type:'string',default:'warning'}, help:{type:'boolean'},
  }});
  if (values.help) console.log('node context/cli.mjs --schema SNAPSHOT.json [--wrapped] [--fail-on error|warning] MIGRATION.sql');
  else {
    requireThat(values.schema && positionals.length === 1 &&
      ['warning','error'].includes(values['fail-on']), 'Choose a snapshot, one migration and fail-on');
    const snapshot = readJson(values.schema, 2 * 1024 * 1024);
    const result = await contextualReview(readLocal(positionals[0],MAX_SQL_BYTES),snapshot,values.wrapped ?? false);
    const failed = result.findings.some(f => f.level === 'error' || values['fail-on'] === 'warning');
    console.log(JSON.stringify({...result,failed,verdict:failed?'BLOCK':'PASS'}));
    process.exitCode = Number(failed);
  }
} catch (error) {
  // Do not leak file names, SQL text, AST values or schema identifiers.
  console.error(error.code ? 'Context review incomplete: input unavailable or invalid arguments' :
    'Context review incomplete: ' + error.message);
  process.exitCode = 2;
}
