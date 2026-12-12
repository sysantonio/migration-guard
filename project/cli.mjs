import { parseArgs } from 'node:util';
import { projectReview,exitCode } from './repository.mjs';
try {
  const {values}=parseArgs({options:{base:{type:'string'},help:{type:'boolean'}}});
  if(values.help)console.log('node project/cli.mjs [--base FULL_SHA] (committed Git files only)');
  else {const report=projectReview(values.base);console.log(JSON.stringify(report));process.exitCode=exitCode(report);}
} catch {console.error('Project review incomplete: check committed config, history, paths and input limits');process.exitCode=2;}
