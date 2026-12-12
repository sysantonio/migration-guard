import { existsSync, lstatSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { CONFIG,POLICY,WORKFLOW,ADAPTERS,rootCheck,safePath,validateConfig,requireThat } from './repository.mjs';

function detect() {
  const choices=[];
  if (existsSync('artisan') && existsSync('database/migrations')) choices.push(['laravel','database/migrations']);
  if (existsSync('prisma/migrations')) choices.push(['prisma','prisma/migrations']);
  if (existsSync('manage.py')) choices.push(['django','.']);
  if (existsSync('src/main/resources/db/migration')) choices.push(['flyway','src/main/resources/db/migration']);
  if (!choices.length && existsSync('migrations')) choices.push(['sql','migrations']);
  return choices;
}
export function configuration({adapter,path,dialect,wrapped=false,failOn='warning'}) {
  const choices=detect();
  if (!adapter) {
    requireThat(choices.length===1,'Framework detection is ambiguous; supply --adapter and --path');
    adapter=choices[0][0];
  }
  requireThat(ADAPTERS.includes(adapter),'Unsupported adapter');
  path??=choices.find(([a])=>a===adapter)?.[1];
  requireThat(path,'Supply the migration directory with --path');
  safePath(path,true);
  let prefix='.';
  if(path!=='.')for(const part of path.split('/')){
    prefix+='/'+part;
    const stat=lstatSync(prefix);
    requireThat(!stat.isSymbolicLink(),'Migration scope cannot contain symlinks');
  }
  const scope=lstatSync(path);
  requireThat(scope.isDirectory()||scope.isFile(),'Migration scope must exist as a regular file or directory');
  return validateConfig({version:1,adapter,path:safePath(path,true),dialect,wrapped,failOn,policy:POLICY});
}
export function workflow(ref) {
  requireThat(/^[a-f0-9]{40}$/.test(ref)||['v0.4.0','v0.5.0'].includes(ref),'Pin a reviewed 40-character Action SHA or versioned release');
  return `name: SQL Change Review
on: [pull_request]
permissions:
  contents: read
jobs:
  sql-change-review:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          fetch-depth: 0
          ref: \${{ github.event.pull_request.head.sha }}
          persist-credentials: false
      - uses: sysantonio/migration-guard/project@${ref}
        id: review
        with:
          base: \${{ github.event.pull_request.base.sha }}
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9
        if: always() && steps.review.outputs.report != ''
        with:
          name: sql-change-review
          path: \${{ steps.review.outputs.report }}
          if-no-files-found: error
          retention-days: 14
`;
}
function directory(path) {
  let prefix='.';
  for (const part of path.split('/')) {
    prefix+='/'+part;
    if (!existsSync(prefix)) mkdirSync(prefix);
    const stat=lstatSync(prefix);
    requireThat(stat.isDirectory()&&!stat.isSymbolicLink(),'Unsafe workflow directory');
  }
}
try {
  const {values}=parseArgs({options:{adapter:{type:'string'},path:{type:'string'},dialect:{type:'string'},
    wrapped:{type:'boolean'},'fail-on':{type:'string'},'action-ref':{type:'string',default:'v0.5.0'},
    'dry-run':{type:'boolean'},help:{type:'boolean'}}});
  if (values.help) console.log('node project/init.mjs --dialect postgres|mysql [--adapter sql|prisma|flyway|laravel|django] [--path DIRECTORY] [--wrapped] [--fail-on error|warning] [--action-ref SHA] [--dry-run]');
  else {
    rootCheck();
    const config=configuration({adapter:values.adapter,path:values.path,dialect:values.dialect,
      wrapped:values.wrapped??false,failOn:values['fail-on']??'warning'});
    const files={
      [CONFIG]:JSON.stringify(config,null,2)+'\n',
      [POLICY]:'{"version":1,"rules":{},"exceptions":[]}\n',
      [WORKFLOW]:workflow(values['action-ref']),
    };
    if (values['dry-run']) console.log(JSON.stringify(files,null,2));
    else {
      for (const path of Object.keys(files)) {
        try { lstatSync(path); throw Error('Refusing to overwrite an existing setup file'); }
        catch(error) { if (error.code!=='ENOENT') throw error; }
      }
      directory('.github/workflows');
      const written=[];
      try {
        for (const [path,content] of Object.entries(files)) {
          writeFileSync(path,content,{flag:'wx'});
          written.push(path);
        }
      } catch(error) { for(const path of written) unlinkSync(path); throw error; }
      console.log('Created '+Object.keys(files).join(', ')+'. Review and commit these to your trusted default branch before opening migration PRs.');
    }
  }
} catch(error) { console.error('Setup incomplete: '+(error.code?'Check arguments and local files':error.message)); process.exitCode=2; }
