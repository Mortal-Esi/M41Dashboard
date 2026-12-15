'use strict';
const fs = require('fs');
const path = require('path');
const LEAD_INPUT_FILE = 'Lead_Tracking_Inputs.xlsx';
const clean = v => String(v ?? '').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ').replace(/\s+/g,' ').trim();
const sum = a => a.reduce((s,n)=>s+n,0);
const num = v => Math.max(0,Number(v)||0);
const titlePresent = v => !/^(?:|[-–—]+|[0۰٠]+)$/.test(clean(v));
const allowed = new Set(['Content QC','Discount & Coupon','Pack Freezing & Upload to Carousel','Pack Freezing & Upload','Done']);
const categories = ['Joojeh','Koobideh','Pizza','Other Anchor','Non-Anchor'];
const targetKeys = ['JoojehTarget','KoobidehTarget','PizzaTarget','OtherTarget'];
const common = ['City','CityID','MarketingAreaName','MarketingAreaID'];
const actions = new Set(['Target Now','Backup','Pause - Goal Reached']);
const schema = {'Target-Anchor':[...common,'TargetPacks',...targetKeys],'Target-Super':[...common,'TargetDeals'],'Lead Pool-Anchor':[...common,'VendorID','Action'],'Lead Pool-Super':[...common,'VendorID','Action']};
function classify(title) {
  const t=clean(title), j=t.includes('جوجه');
  const explicitK=t.includes('کوبیده')||/کباب\s*(?:لقمه|نگینی)/.test(t);
  const singleK=!j&&/کباب\s*[([]?\s*(?:یک|تک|[۱١1])\s*سیخ/.test(t);
  if(t.includes('پیتزا')) return 2;
  if(j&&explicitK) return 3;
  if(j) return 0;
  if(explicitK||singleK) return 1;
  if(/برگر|همبر|قیمه|قورمه|قرمه|خورشت سبزی|خورش سبزی|عدس\s*پلو|لوبیا\s*پلو|زرشک\s*پلو/.test(t)) return 3;
  return 4;
}
function readLeadInputs(dir, xlsx) {
  const file=path.join(dir,LEAD_INPUT_FILE);
  if(!fs.existsSync(file)) throw new Error('Missing '+LEAD_INPUT_FILE+' beside update_dashboard.js. Download the input snapshot first.');
  const XLSX=xlsx||require('xlsx');
  const wb=XLSX.readFile(file);
  const rows={}, vendorIDs=new Set();
  for(const [tab,required] of Object.entries(schema)) {
    if(!wb.Sheets[tab]) throw new Error('Missing input tab: '+tab);
    const matrix=XLSX.utils.sheet_to_json(wb.Sheets[tab],{header:1,defval:null,raw:true,blankrows:false});
    const hdr=(matrix[0]||[]).map(v=>String(v??'').trim());
    for(const k of required) if(hdr.filter(h=>h===k).length!==1) throw new Error(tab+': required unique header '+k);
    const keys=new Set();
    rows[tab]=matrix.slice(1).filter(r=>r.some(v=>v!==null&&v!==undefined&&String(v).trim()!=='')).map((r,i)=>{
      const x=Object.fromEntries(required.map(k=>[k,r[hdr.indexOf(k)]??null]));
      const fail=reason=>{throw new Error(tab+' row '+(i+2)+': '+reason);};
      if(!clean(x.City)||!/^\d+$/.test(clean(x.CityID))||!/^\d+$/.test(clean(x.MarketingAreaID))) fail('missing City or invalid CityID / MarketingAreaID');
      if(tab.startsWith('Target-')) {
        const key=clean(x.CityID)+'|'+clean(x.MarketingAreaID);
        if(keys.has(key)) fail('duplicate target area'); keys.add(key);
        for(const k of required.slice(4)) {
          if(x[k]===null||String(x[k]).trim()===''||!Number.isInteger(Number(x[k]))||Number(x[k])<0) fail('invalid '+k);
          x[k]=Number(x[k]);
        }
        if(tab==='Target-Anchor'&&x.TargetPacks!==sum(targetKeys.map(k=>x[k]))) fail('TargetPacks does not match category targets');
      } else {
        const id=clean(x.VendorID);
        if(!/^\d+$/.test(id)) fail('invalid VendorID');
        if(vendorIDs.has(id)) fail('duplicate VendorID across lead pools'); vendorIDs.add(id);
        x.Action=clean(x.Action); if(!actions.has(x.Action)) fail('invalid Action');
      }
      return x;
    });
    if(!rows[tab].length) throw new Error('Empty input tab: '+tab);
  }
  const meta=wb.Sheets.README?XLSX.utils.sheet_to_json(wb.Sheets.README,{header:1,defval:null,raw:true}):[];
  const metaValue=k=>(meta.find(r=>String(r[0]??'').trim()===k)||[])[1];
  return {anchorTargets:rows['Target-Anchor'],superTargets:rows['Target-Super'],anchorPool:rows['Lead Pool-Anchor'],superPool:rows['Lead Pool-Super'],inputSource:{file:LEAD_INPUT_FILE,modifiedAt:fs.statSync(file).mtime.toISOString(),snapshotDate:String(metaValue('Snapshot date')||''),sourceModifiedAt:String(metaValue('Source modified (UTC)')||'')}};
}
function createdMs(v) {
  if(v===null||v===undefined||v==='') return -Infinity;
  if(typeof v==='number'||/^\d+(?:\.\d+)?$/.test(String(v).trim())) {
    const n=Number(v); if(n>0&&n<100000) return (n-25569)*86400000;
  }
  const ms=Date.parse(String(v)); return Number.isFinite(ms)?ms:-Infinity;
}
function issueNum(r){return Number(String(r.issuekey??'').match(/\d+$/)?.[0]||0);}
function buildLeadTracking({anchorTargets,superTargets,anchorPool,superPool,daily,inputSource}) {
  const dailyRows=daily?.rows||[];
  let latest=-Infinity;
  for(const r of dailyRows) latest=Math.max(latest,createdMs(r.created));
  const out={sourceSchema:'pack_area_v2',logicVersion:3,inputSource:inputSource||null,jiraSource:daily?.rows?{file:daily.file,modifiedAt:daily.modifiedAt,latestCreated:Number.isFinite(latest)?new Date(latest).toISOString():null}:null,jiraError:daily?.error||null,hasTargetNow:true,groups:{},warnings:{duplicateTitles:0,conflictingVendors:0,missingArea:0,missingTitle:0,segmentWithoutTitle:0,targetMismatch:0}};
  const groups=[['Anchor',anchorTargets,anchorPool],['Super',superTargets,superPool]];
  const memberships=new Map(), buckets=new Map(), targetNow=new Set();
  const get=(pool,source)=>{
    const r=Object.fromEntries(Object.entries(source).map(([k,v])=>[k.trim(),v]));
    const city=clean(r.City),cityId=clean(r.CityID),areaId=clean(r.MarketingAreaID);
    if(!city||!areaId||areaId==='-') return null;
    const key=[pool,cityId||city,areaId].join('|');
    if(!buckets.has(key)) buckets.set(key,{pool,city,cityId,areaId,area:clean(r.MarketingAreaName)||areaId,targets:[0,0,0,0],target:0,counts:[0,0,0,0,0,0],nowCounts:[0,0,0,0,0,0]});
    return buckets.get(key);
  };
  for(const [pool,targets,leads] of groups){
    for(const r of targets||[]){
      const z=get(pool,r);if(!z)continue;
      if(pool==='Anchor'){
        const t=targetKeys.map(k=>num(r[k]));
        if(sum(t)!==num(r.TargetPacks))out.warnings.targetMismatch++;
        z.target+=sum(t);t.forEach((v,i)=>z.targets[i]+=v);
      }else z.target+=num(r.TargetDeals);
    }
    for(const r of leads||[]){
      const id=clean(r.VendorID);if(!/^\d+$/.test(id))continue;
      const z=get(pool,r);if(!z){out.warnings.missingArea++;continue;}
      if(!memberships.has(id))memberships.set(id,new Map());
      memberships.get(id).set([pool,z.cityId||z.city,z.areaId].join('|'),z);
      if(clean(r.Action).toLowerCase()==='target now') targetNow.add(id);
    }
  }
  const seen=new Set(), conflicts=new Set();
  // Newest qualifying issue per vendor/title; all distinct pack titles remain eligible.
  const ordered=dailyRows.filter(r=>allowed.has(clean(r.currentstatus))).sort((a,b)=>{const aMs=createdMs(a.created), bMs=createdMs(b.created);return aMs===bMs?issueNum(b)-issueNum(a):bMs>aMs?1:-1;});
  for(const r of ordered){
    const id=clean(r.vendorid),ms=memberships.get(id);
    if(!ms)continue;
    if(ms.size!==1){conflicts.add(id);continue;}
    const z=[...ms.values()][0];
    let count=0;
    for(let i=1;i<=5;i++){
      const t=clean(r['m41mainproduct'+i+'title']);
      if(!titlePresent(t))continue;
      count++;
      const key=id+'|'+t;
      if(seen.has(key)){out.warnings.duplicateTitles++;continue;}
      seen.add(key);const category=classify(t);z.counts[category]++;
      if(targetNow.has(id)) z.nowCounts[category]++;
    }
    if(!count)out.warnings.missingTitle++;
    if(titlePresent(r.m41mainproduct5segment)&&!titlePresent(r.m41mainproduct5title))out.warnings.segmentWithoutTitle++;
  }
  out.warnings.conflictingVendors=conflicts.size;
  const fields=['target','qc','eligible','covered','capped','review','j','k','p','o','nowQc','nowEligible','nowCovered','nowJ','nowK','nowP','nowO'];
  const zero=()=>({...Object.fromEntries(fields.map(k=>[k,0])),targets:[0,0,0,0]});
  const add=(to,from)=>{for(const k of fields)to[k]+=from[k];from.targets.forEach((v,i)=>to.targets[i]+=v);};
  for(const [pool] of groups){
    const areas=[],cities=new Map(),total=zero();
    for(const z of buckets.values()){
      if(z.pool!==pool)continue;
      const qc=sum(z.counts),eligible=sum(z.counts.slice(0,4));if(!qc&&!z.target)continue;
      const [j,k,p]=z.counts.slice(0,3).map((v,i)=>Math.min(v,z.targets[i]));
      const o=Math.min(z.targets[3],Math.max(0,eligible-j-k-p));
      const covered=pool==='Anchor'?j+k+p+o:qc;
      const nowQc=sum(z.nowCounts),nowEligible=sum(z.nowCounts.slice(0,4));
      const [nowJ,nowK,nowP]=z.nowCounts.slice(0,3).map((v,i)=>Math.min(v,z.targets[i]));
      const nowO=Math.min(z.targets[3],Math.max(0,nowEligible-nowJ-nowK-nowP));
      const nowCovered=pool==='Anchor'?nowJ+nowK+nowP+nowO:nowQc;
      const a={...z,qc,eligible,covered,capped:Math.min(z.target,covered),review:z.counts[5],j,k,p,o,nowQc,nowEligible,nowCovered,nowJ,nowK,nowP,nowO};
      areas.push(a);if(!cities.has(z.city))cities.set(z.city,{city:z.city,...zero()});add(cities.get(z.city),a);add(total,a);
    }
    out.groups[pool]={total,cities:[...cities.values()].sort((a,b)=>b.target-a.target||a.city.localeCompare(b.city)),areas:areas.sort((a,b)=>a.city.localeCompare(b.city)||b.target-a.target)};
  }
  return out;
}
module.exports={buildLeadTracking,readLeadInputs,classify,LEAD_INPUT_FILE};
