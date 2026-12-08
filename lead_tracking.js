'use strict';
// Pack-level lead tracking. Pure function; source data is loaded only during local encrypted refresh.
function buildLeadTracking({anchorTargets,superTargets,anchorPool,superPool,daily}) {
  const clean=v=>String(v??'').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ').replace(/\s+/g,' ').trim();
  const num=v=>Math.max(0,Number(v)||0);
  const sum=a=>a.reduce((s,n)=>s+n,0);
  const allowed=new Set(['Content QC','Discount & Coupon','Pack Freezing & Upload to Carousel','Pack Freezing & Upload','Done']);
  function classify(title) {
    const t=clean(title), j=t.includes('جوجه'), k=t.includes('کوبیده');
    if(t.includes('پیتزا')) return 2;
    if(j&&k) return 3;
    if(j) return 0;
    if(k) return 1;
    if(/برگر|همبر|قیمه|قورمه|قرمه|خورشت سبزی|خورش سبزی|عدس\s*پلو|لوبیا\s*پلو|زرشک\s*پلو/.test(t)) return 3;
    if(/کباب لقمه|کباب نگینی|کباب یک سیخ|کباب تک سیخ/.test(t)) return 5;
    return 4;
  }
  const out={sourceSchema:'pack_area_v2',jiraSource:daily?.rows?{file:daily.file,modifiedAt:daily.modifiedAt}:null,jiraError:daily?.error||null,hasTargetNow:true,groups:{},warnings:{duplicateTitles:0,conflictingVendors:0,missingArea:0,missingTitle:0,segmentWithoutTitle:0,targetMismatch:0}};
  const groups=[['Anchor',anchorTargets,anchorPool],['Super',superTargets,superPool]];
  const memberships=new Map(), buckets=new Map(), targetNow=new Set();
  const get=(pool,r)=>{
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
        const t=['JoojehTarget','KoobidehTarget','PizzaTarget','OtherTarget'].map(k=>num(r[k]));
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
  for(const r of daily?.rows||[]){
    const id=clean(r.vendorid),st=clean(r.currentstatus),ms=memberships.get(id);
    if(!ms||!allowed.has(st))continue;
    if(ms.size!==1){conflicts.add(id);continue;}
    const z=[...ms.values()][0];
    let count=0;
    for(let i=1;i<=5;i++){
      const t=clean(r[`m41mainproduct${i}title`]);
      if(!t||t==='-')continue;
      count++;
      const key=id+'|'+t;
      if(seen.has(key)){out.warnings.duplicateTitles++;continue;}
      seen.add(key);const category=classify(t);z.counts[category]++;
      if(targetNow.has(id)) z.nowCounts[category]++;
    }
    if(!count)out.warnings.missingTitle++;
    if(clean(r.m41mainproduct5segment)&&clean(r.m41mainproduct5segment)!=='-'&&!clean(r.m41mainproduct5title))out.warnings.segmentWithoutTitle++;
  }
  out.warnings.conflictingVendors=conflicts.size;
  const fields=['target','qc','eligible','covered','capped','review','j','k','p','o','nowQc','nowEligible','nowCovered','nowJ','nowK','nowP','nowO'];
  const zero=()=>Object.fromEntries(fields.map(k=>[k,0]));
  const add=(to,from)=>{for(const k of fields)to[k]+=from[k];};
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
module.exports = { buildLeadTracking };
