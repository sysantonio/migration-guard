// Deterministic generated evidence: no SQL, plans or customer data.
export function config(id,queries=8){
  return {id,name:'Validation '+id,requireStatic:true,queries:Array.from({length:queries},(_,i)=>({
    name:'query-'+i,critical:true,minSamples:3,maxPercent:20,minMs:5,failOnScan:true,executionsPerDay:10000
  }))};
}
export function evidence(commit,run,index=0,queries=8){
  const regress=index%10===0;
  const list=Array.from({length:queries},(_,i)=>({
    name:'query-'+i,beforeMs:10+i,afterMs:regress?40+i:10+i,
    beforeSamples:3,afterSamples:3,scanChanges:regress?1:0,
    reasons:regress?['timing','scan_change']:[],verdict:regress?'BLOCK':'PASS',
    deltaReadBlocks:regress?100:0,deltaTempBlocks:0
  }));
  return {commit,run,staticReport:{schemaVersion:1,head:commit,base:null,files:1,matched:1,blocking:0,
    findings:[],incomplete:[],policyIssues:[],verdict:'PASS',failed:false},
    performanceReport:{schemaVersion:1,verdict:regress?'BLOCK':'PASS',failed:regress,queries:list}};
}
export function sha(i){return i.toString(16).padStart(40,'0');}
