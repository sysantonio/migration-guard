import { DatabaseSync } from 'node:sqlite';
import { mkdirSync,lstatSync,openSync,closeSync,constants } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { projectConfig,assess,need,LABEL } from './model.mjs';
function safeDatabase(path){
  if(path===':memory:')return path;
  const full=resolve(path),dir=dirname(full);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const parent=lstatSync(dir);
  need(parent.isDirectory()&&!parent.isSymbolicLink(),'Database directory must be a regular directory');
  if(process.platform!=='win32')need((parent.mode&0o077)===0,'Choose an owner-only database directory (chmod 700)');
  try{const fd=openSync(full,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW??0),0o600);closeSync(fd);}
  catch(error){if(error.code!=='EEXIST')throw error;}
  const s=lstatSync(full);
  need(s.isFile()&&!s.isSymbolicLink(),'Database must be a regular file');
  if(process.platform!=='win32')need((s.mode&0o077)===0,'Database file must be owner-only (chmod 600)');
  return full;
}
const stringify=x=>JSON.stringify(x);
export class Store{
  constructor(path){
    path=safeDatabase(path);
    this.db=new DatabaseSync(path,{timeout:5000});
    try{
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    const version=this.db.prepare('PRAGMA user_version').get().user_version;
    need(version===0||version===1,'Unsupported dashboard database version');
    if(version===0){
      this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, config TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reviews(
        id INTEGER PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),
        commit_sha TEXT NOT NULL,run_key TEXT NOT NULL,verdict TEXT NOT NULL,
        body TEXT NOT NULL,digest TEXT NOT NULL,recorded_at TEXT NOT NULL,
        UNIQUE(project_id,commit_sha,run_key));
      CREATE INDEX IF NOT EXISTS review_project_time ON reviews(project_id,id DESC);
      PRAGMA user_version=1; COMMIT;`);
    }
    this.db.exec('PRAGMA journal_mode=WAL;');
    }catch(error){this.db.close();throw error;}
  }
  close(){this.db.close();}
  register(raw){
    const c=projectConfig(raw);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.db.prepare('SELECT config FROM projects WHERE id=?').get(c.id);
      if(old){need(old.config===stringify(c),'Project exists with different config; choose a new project ID');}
      else{
        need(this.db.prepare('SELECT count(*) AS n FROM projects').get().n<200,'Workspace supports at most 200 projects');
        this.db.prepare('INSERT INTO projects(id,config,created_at) VALUES(?,?,?)').run(c.id,stringify(c),new Date().toISOString());
      }
      this.db.exec('COMMIT');return c;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  project(id){
    need(typeof id==='string'&&LABEL.test(id),'Invalid project ID');
    const row=this.db.prepare('SELECT config FROM projects WHERE id=?').get(id);
    need(row,'Project not found');return JSON.parse(row.config);
  }
  import(id,input){
    const config=this.project(id),review=assess(config,input),body=stringify(review),
      digest=createHash('sha256').update(body).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.db.prepare('SELECT id,digest,recorded_at FROM reviews WHERE project_id=? AND commit_sha=? AND run_key=?')
        .get(id,review.commit,review.run);
      if(old){need(old.digest===digest,'Conflicting evidence for existing commit/run');this.db.exec('COMMIT');
        return {id:old.id,recordedAt:old.recorded_at,replayed:true,...review};}
      const recordedAt=new Date().toISOString();
      const saved=this.db.prepare('INSERT INTO reviews(project_id,commit_sha,run_key,verdict,body,digest,recorded_at) VALUES(?,?,?,?,?,?,?)')
        .run(id,review.commit,review.run,review.verdict,body,digest,recordedAt);
      this.db.exec('COMMIT');return {id:Number(saved.lastInsertRowid),recordedAt,replayed:false,...review};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  projects(){
    return this.db.prepare(`SELECT p.config,
      (SELECT count(*) FROM reviews r WHERE r.project_id=p.id) AS total,
      (SELECT r.verdict FROM reviews r WHERE r.project_id=p.id ORDER BY r.id DESC LIMIT 1) AS latest
      FROM projects p ORDER BY p.id LIMIT 200`).all().map(row=>({...JSON.parse(row.config),total:row.total,latest:row.latest}));
  }
  reviews(id,limit=50,before=Number.MAX_SAFE_INTEGER){
    this.project(id);need(Number.isSafeInteger(limit)&&limit>=1&&limit<=100&&Number.isSafeInteger(before)&&before>0,'Invalid pagination');
    return this.db.prepare('SELECT id,recorded_at,body FROM reviews WHERE project_id=? AND id<? ORDER BY id DESC LIMIT ?').all(id,before,limit)
      .map(row=>({id:row.id,recordedAt:row.recorded_at,...JSON.parse(row.body)}));
  }
  isLatestForRevision(review){
    const latest=this.db.prepare("SELECT id FROM reviews WHERE project_id=? AND commit_sha=? AND json_extract(body,'$.pr') IS ? AND json_extract(body,'$.base') IS ? ORDER BY id DESC LIMIT 1").get(review.project,review.commit,review.pr,review.base);
    return latest?.id===review.id;
  }
  review(id){
    need(Number.isSafeInteger(id)&&id>0,'Invalid review ID');
    const row=this.db.prepare('SELECT id,recorded_at,body FROM reviews WHERE id=?').get(id);
    need(row,'Review not found');return {id:row.id,recordedAt:row.recorded_at,...JSON.parse(row.body)};
  }
}
