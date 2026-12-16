'use strict';
// Local-only impression history. No passwords, raw snapshots or keys are published.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const DIR = path.resolve(__dirname, '..', 'M41Dashboard-impression-history');
const fail = msg => { throw new Error(msg); };

function yesterdayTehran(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) fail('Invalid generatedAt');
  const parts = new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
  const get = t => parts.find(p => p.type === t).value;
  const day = new Date([get('year'),get('month'),get('day')].join('-')+'T00:00:00Z');
  day.setUTCDate(day.getUTCDate()-1);
  return day.toISOString().slice(0,10);
}
function archiveSnapshot(data, ref = null) {
  const day = yesterdayTehran(data.generatedAt);
  const declared = data.dedicatedSupply?.impressionSnapshotDate;
  if (declared && declared !== day) fail('Snapshot date conflicts with generatedAt: '+declared+' vs '+day);
  const imp = data.impression;
  if (!imp?.byCity || !imp.overall || !Array.isArray(imp.timeSlots)) fail('Missing impression module');
  const known = new Map();
  for (const c of Object.values(data.packDistribution?.byCity || {}))
    for (const a of Object.values(c.areas || {}))
      for (const p of a.packs || []) if (p.packId != null) {
        const id=String(p.packId), k=typeof p.kitchen==='boolean'?p.kitchen:null;
        if(known.has(id) && known.get(id)!==k) fail('Conflicting Kitchen classification: '+id);
        known.set(id,k);
      }
  const packs = [], seen = new Set();
  for (const [city,c] of Object.entries(imp.byCity))
    for (const [area,a] of Object.entries(c.areas || {}))
      for (const p of a.packs || []) {
        const id = String(p.packId);
        if (p.packId == null || seen.has(id)) fail('Missing or duplicate PackID: '+id);
        seen.add(id);
        if (!Number.isFinite(p.total) || p.total <= 0) fail('Invalid impression count: '+id);
        packs.push({packId:id,vendorId:String(p.vendorId),vendorName:p.vendorName,city,area,
          kitchen:known.get(id) ?? null,dealType:p.dealType,total:p.total,bySlot:p.bySlot});
      }
  if(!packs.length || packs.reduce((s,p)=>s+p.total,0)!==imp.overall.total) fail('Impression total does not reconcile');
  const snapshot = {schema:1,date:day,dateBasis:'assumed_yesterday_from_refresh_in_tehran',
    generatedAt:data.generatedAt,sourceCommit:ref,timeSlots:imp.timeSlots,packs,
    conversionVendors:imp.conversion?.vendors || []};
  fs.mkdirSync(DIR,{recursive:true});
  const stamp = new Date(data.generatedAt).toISOString().replace(/[:.]/g,'-');
  const file = path.join(DIR,day+'_'+stamp+'.json');
  if (fs.existsSync(file)) {
    const old=JSON.parse(fs.readFileSync(file,'utf8'));
    if(JSON.stringify(old.packs)!==JSON.stringify(packs) ||
       JSON.stringify(old.conversionVendors)!==JSON.stringify(snapshot.conversionVendors)) fail('Conflicting snapshot: '+file);
  } else fs.writeFileSync(file,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
  console.log('Local impression archive: '+file+' | '+packs.length+' packs | date assumed '+day);
  return snapshot;
}
function decryptEnvelope(env, config) {
  if (env.v!==3 || env.kdf?.name!=='PBKDF2' || env.kdf.hash!=='SHA-256') fail('Unsupported encrypted format; expected v3');
  const salt=Buffer.from(env.kdf.salt,'base64');
  const entries=typeof config==='string'?[['',config]]:Object.entries(config||{});
  function decrypt(key,iv,ct) {
    const bytes=Buffer.from(ct,'base64');
    const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64'));
    d.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([d.update(bytes.subarray(0,-16)),d.final()]);
  }
  for(const [name,pw] of entries) {
    if(typeof pw!=='string') continue;
    const user=String(name).trim().toLowerCase();
    const id=crypto.createHmac('sha256',salt).update('user:'+user).digest('base64').slice(0,22);
    const slot=env.slots.find(s=>user?s.id===id:!s.id);
    if(!slot) continue;
    const ks=user?Buffer.concat([salt,Buffer.from(':'+user)]):salt;
    const kek=crypto.pbkdf2Sync(pw.normalize('NFC'),ks,env.kdf.iterations,32,'sha256');
    let key;
    try{key=decrypt(kek,slot.iv,slot.ct);}catch{continue;}
    return JSON.parse(zlib.gunzipSync(decrypt(key,env.iv,env.data)).toString('utf8'));
  }
  fail('No current local account could decrypt this historical snapshot. Do not send passwords in chat.');
}
function recover(ref) {
  if(!/^[a-f0-9]{7,40}$/i.test(ref)) fail('Use a Git commit SHA');
  const full=execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{cwd:__dirname,encoding:'utf8'}).trim();
  const raw=execFileSync('git',['show',full+':dashboard_data.enc'],{cwd:__dirname,encoding:'utf8',maxBuffer:128*1024*1024});
  const config=require(path.join(__dirname,'password.local.js'));
  return archiveSnapshot(decryptEnvelope(JSON.parse(raw),config),full);
}
function loadDay(day) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail('Use YYYY-MM-DD');
  const files=fs.readdirSync(DIR).filter(f=>f.startsWith(day+'_')&&f.endsWith('.json')).sort();
  if(!files.length) fail('No archived snapshot for '+day);
  return JSON.parse(fs.readFileSync(path.join(DIR,files.at(-1)),'utf8'));
}
function aggregate(s) {
  const map=new Map();
  function add(name,p) {
    const x=map.get(name)||{impressions:0,seenPacks:0};
    x.impressions+=p.total;x.seenPacks++;map.set(name,x);
  }
  for(const p of s.packs) {
    if(p.kitchen===false){add('ALL NON-KITCHEN',p);add(p.city,p);}
    else if(p.kitchen===null)add('UNCLASSIFIED',p);
  }
  return map;
}
function compare(a,b) {
  if(a.date===b.date) fail('Choose different snapshot dates');
  const x=aggregate(a),y=aggregate(b),empty={impressions:0,seenPacks:0};
  const rows=[...new Set([...x.keys(),...y.keys()])].map(city=>{
    const p=x.get(city)||empty,q=y.get(city)||empty;
    return {city,impressions14:p.impressions,impressions15:q.impressions,
      delta:q.impressions-p.impressions,growthPct:p.impressions?Math.round((q.impressions/p.impressions-1)*10000)/100:null,
      seenPacks14:p.seenPacks,seenPacks15:q.seenPacks};
  }).sort((p,q)=>q.delta-p.delta).map(({impressions14,impressions15,seenPacks14,seenPacks15,...r})=>
    ({city:r.city,impressionsBefore:impressions14,impressionsAfter:impressions15,delta:r.delta,growthPct:r.growthPct,seenPacksBefore:seenPacks14,seenPacksAfter:seenPacks15}));
  console.log(JSON.stringify({before:{date:a.date,generatedAt:a.generatedAt,sourceCommit:a.sourceCommit},
    after:{date:b.date,generatedAt:b.generatedAt,sourceCommit:b.sourceCommit},
    dateBasis:a.dateBasis,nonKitchen:rows},null,2));
}
if(require.main===module) {
  try {
    const [cmd,...args]=process.argv.slice(2);
    if(cmd==='recover' && args.length>=1) for(const ref of args) recover(ref);
    else if(cmd==='compare' && args.length===2) compare(loadDay(args[0]),loadDay(args[1]));
    else if(cmd==='archive-current' && args.length===0) archiveSnapshot(JSON.parse(fs.readFileSync(path.join(__dirname,'dashboard_data.json'),'utf8')));
    else fail('Usage: node impression_history.js recover <SHA> [SHA...] | compare <YYYY-MM-DD> <YYYY-MM-DD> | archive-current');
  } catch(e) {console.error('Impression history: '+e.message);process.exitCode=1;}
}
module.exports={archiveSnapshot,decryptEnvelope,yesterdayTehran,aggregate,compare};
