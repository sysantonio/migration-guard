const el=id=>document.getElementById(id);
const make=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const fmt=n=>n===null||n===undefined?'—':Number(n).toLocaleString('en-US',{maximumFractionDigits:3});
const advice={
 repeat_capture:'Repeat independent captures under comparable load.',
 review_access_path:'Inspect changed access paths and test candidate indexes on a copy.',
 investigate_latency:'Reproduce slowdown and inspect plan and IO.',
 capture_buffers:'Capture BUFFERS for every sample.',
 review_io:'Check cache state, visited rows and index/query changes.',
 review_temp_io:'Inspect sort/hash spills and cardinality.',
 review_estimates:'Review row estimates and statistics.',
 review_tail:'Investigate observed p95 behavior.'
};
let token='',projects=[],rows=[],selected='',generation=0;
function message(s){el('message').textContent=s;}
async function api(path){
 const r=await fetch(path,{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error(r.status===401?'Invalid workspace token.':'Workspace data unavailable.');
 return r.json();
}
function reset(){generation++;token='';projects=[];rows=[];selected='';el('token').value='';
 el('workspace').hidden=true;el('login').hidden=false;el('detail').hidden=true;
 for(const id of ['projects','stats','history','impact','review','trendQuery','trend'])el(id).replaceChildren();}
function status(v){return make('span',v,'verdict '+v);}
function stats(){
 const p=projects.find(x=>x.id===selected),latest=rows[0];
 const items=[['Project',p?.name??'—'],['Recorded reviews',p?.total??0],['Latest result',latest?.verdict??'—'],
  ['Critical queries',p?.queries?.filter(q=>q.critical).length??0]];
 el('stats').replaceChildren(...items.map(([a,b])=>{const n=make('div',undefined,'stat');n.append(make('small',a),make('strong',String(b)));return n;}));
}
function showReview(r){
 const root=el('review');root.replaceChildren();
 const heading=make('p',r.commit+' · '+r.run+' · '+r.recordedAt,'meta');root.append(status(r.verdict),heading);
 if(r.staticReview){const s=r.staticReview;root.append(make('h3','Migration evidence'),make('p',s.verdict+' · '+s.files+' files · '+s.blocking+' blockers · '+s.incomplete+' incomplete'));
  if(s.rules.length)root.append(make('p',s.rules.map(x=>x.rule+' × '+x.count).join(' · ')));}
 if(r.missingQueries.length)root.append(make('p','Missing critical evidence: '+r.missingQueries.join(', '),'INCOMPLETE'));
 for(const q of r.queries){
  root.append(make('h3',q.name+(q.critical?' · critical':'')),status(q.effectiveVerdict),
   make('p',fmt(q.beforeMs)+' → '+fmt(q.afterMs)+' ms · '+q.beforeSamples+'/'+q.afterSamples+' samples · '+q.scanChanges+' scan change(s)'));
  const reasons=[...new Set([...q.reasons,...q.policyReasons])];
  if(reasons.length)root.append(make('p','Reasons: '+reasons.join(', ')));
  if(q.recommendations.length){const list=make('ul');for(const code of q.recommendations)list.append(make('li',advice[code]??code));root.append(list);}
 }
 el('detail').hidden=false;el('detail').scrollIntoView({block:'nearest'});
}
function drawTrend(){
 const select=el('trendQuery'),current=select.value;
 const names=[...new Set(rows.flatMap(r=>r.queries.map(q=>q.name)))].sort();
 select.replaceChildren(...names.map(name=>{const o=make('option',name);o.value=name;return o;}));
 if(names.includes(current))select.value=current;
 const points=rows.flatMap(r=>r.queries.filter(q=>q.name===select.value).map(q=>({r,q}))).slice(0,12).reverse();
 const holder=el('trend');holder.replaceChildren();
 if(!points.length){holder.append(make('p','No recorded workload history.'));return;}
 const cap=Math.max(0.001,...points.map(p=>p.q.afterMs));
 for(const {r,q} of points){const line=make('div',undefined,'trendRow'),m=make('meter');m.min=0;m.max=cap;m.value=q.afterMs;m.setAttribute('aria-label',r.commit.slice(0,12)+' '+fmt(q.afterMs)+' milliseconds');line.append(make('span',r.commit.slice(0,12),'meta'),m,make('span',fmt(q.afterMs)+' ms'));holder.append(line);}
}
function draw(){
 stats();drawTrend();const filter=el('filter').value;
 const displayed=rows.filter(r=>!filter||r.verdict===filter);
 el('history').replaceChildren(...displayed.map(r=>{
  const tr=make('tr'),commit=make('button',r.commit.slice(0,12),'commit');commit.type='button';commit.title=r.commit;
  commit.addEventListener('click',()=>showReview(r));
  const c=make('td');c.append(commit);const v=make('td');v.append(status(r.verdict));
  tr.append(c,v,make('td',String(r.queries.length)),make('td',r.recordedAt.slice(0,16).replace('T',' ')));return tr;
 }));
 if(!displayed.length){const tr=make('tr'),td=make('td','No matching review evidence.');td.colSpan=4;tr.append(td);el('history').append(tr);}
 const holder=el('impact');holder.replaceChildren();const latest=rows[0];
 if(!latest){holder.append(make('p','Import a review to see workload evidence.'));return;}
 if(latest.missingQueries.length)holder.append(make('p','Missing: '+latest.missingQueries.join(', '),'INCOMPLETE'));
 const sorted=[...latest.queries].sort((a,b)=>Number(b.critical)-Number(a.critical)||
  (b.estimatedExtraSecondsPerDay??0)-(a.estimatedExtraSecondsPerDay??0)||b.afterMs-b.beforeMs-(a.afterMs-a.beforeMs));
 const cap=Math.max(0.001,...sorted.map(q=>Math.max(q.beforeMs,q.afterMs)));
 for(const q of sorted){const d=make('div',undefined,'metric'),m=make('meter');
  m.min=0;m.max=cap;m.value=q.afterMs;m.setAttribute('aria-label',q.name+' candidate median milliseconds');
  d.append(make('b',q.name+(q.critical?' · critical':'')),status(q.effectiveVerdict),
    make('span',fmt(q.beforeMs)+' → '+fmt(q.afterMs)+' ms'),make('span',q.estimatedExtraSecondsPerDay===null?'Daily volume unknown':'+'+fmt(q.estimatedExtraSecondsPerDay)+' sec/day'),m);holder.append(d);}
 if(!sorted.length)holder.append(make('p','No performance evidence in the latest review.'));
}
async function load(append=false){
 if(!selected)return;const epoch=++generation,project=selected;el('older').disabled=true;
 try{const before=append&&rows.length?'&before='+rows.at(-1).id:'';
  const next=await api('/api/projects/'+encodeURIComponent(project)+'/reviews?limit=50'+before);
  if(epoch!==generation||project!==selected)return;rows=append?[...rows,...next]:next;draw();el('older').disabled=next.length<50;message('');
 }catch(e){if(epoch===generation)message(e.message);}
}
async function refresh(){
 const epoch=++generation;
 const fetched=await api('/api/projects');if(epoch!==generation)return;projects=fetched;
 if(!projects.some(p=>p.id===selected))selected=projects[0]?.id??'';
 el('projects').replaceChildren(...projects.map(p=>{const o=make('option',p.name);o.value=p.id;return o;}));el('projects').value=selected;
 rows=[];draw();if(selected)await load();else message('Register a project from the dashboard CLI.');
}
el('unlock').addEventListener('submit',async e=>{e.preventDefault();token=el('token').value;el('token').value='';
 try{await refresh();el('login').hidden=true;el('workspace').hidden=false;}catch(e){reset();message(e.message);}});
el('projects').addEventListener('change',()=>{generation++;selected=el('projects').value;rows=[];el('detail').hidden=true;draw();load();});
el('filter').addEventListener('change',draw);el('trendQuery').addEventListener('change',drawTrend);el('refresh').addEventListener('click',()=>refresh().catch(e=>message(e.message)));
el('older').addEventListener('click',()=>load(true));el('closeDetail').addEventListener('click',()=>{el('detail').hidden=true;});
el('lock').addEventListener('click',()=>{reset();message('Workspace locked.');});
