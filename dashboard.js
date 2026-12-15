/* ============================================================
   STATE
   ============================================================ */
let DATA = null;
let currentPanel = 'overview';
let drill = { overview:{city:null,area:null}, vendorCoverage:{city:null,area:null,vendorId:null}, packDistribution:{city:null,area:null}, rating:{city:null}, coverageModel:{city:null}, kitchen:{city:null,area:null}, orderShare:{city:null}, impression:{city:null,area:null}, cpoBudget:{city:null,area:null}, delivery:{city:null,area:null,vendorId:null}, coverageHistory:{city:null,area:null} };
let impressionConversionSort = 'totalImpression'; // 'totalImpression' | 'conversion'
let orderWindow = 'mtd';
let deliveryDate = null; // set to the latest available date on first render of the Delivery tab
let superTypeFilter = 'all'; // 'all' or a group key from SUPER_TYPE_GROUPS
const charts = {};

const BUCKET_ORDER = ['0-2','2-4','4-6','6-8','8-10'];
const DEAL_TYPES = ['Super','Good','Basic','Weak','Not Food'];
const DEAL_COLORS = { Super:'#3DDC97', Good:'#4C8CFF', Basic:'#F2B84B', Weak:'#E45A5A', 'Not Food':'#4A5266' };
const DEAL_CLASS = { Super:'Super', Good:'Good', Basic:'Basic', Weak:'Weak', 'Not Food':'Not' };
const STATUS_COLORS = { Elite:'#3DDC97', Healthy:'#4C8CFF', Moderate:'#F2B84B', Low:'#E45A5A' };

const SUPER_TYPE_LABELS = { 1: 'Restaurant', 2: 'Cafe', 3: 'Juice' };
function superTypeGroups(){
  const ids = DATA.meta.superTypeIds || [];
  const groups = [];
  [1,2,3].forEach(id => { if(ids.includes(id)) groups.push({ key:String(id), label:SUPER_TYPE_LABELS[id], ids:[id] }); });
  const otherIds = ids.filter(id => ![1,2,3].includes(id));
  if(otherIds.length) groups.push({ key:'other', label:'Non-Food', ids:otherIds });
  return groups;
}

function fmt(n){ return Number(n||0).toLocaleString('en-US'); }
function pct1(n){ return (Number(n||0)).toFixed(1)+'%'; }
function shareToPct(n){ return (Number(n||0)*100).toFixed(1)+'%'; }
function toman(n){ return fmt(Math.round(n||0)) + ' T'; }
// Compact K/M/B formatting for large numbers (budgets, impressions) — full
// precision under 1000, otherwise 1 decimal (0 decimals once 3 digits before it).
function fmtCompact(n){
  n = Number(n||0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if(abs < 1000) return sign + Math.round(abs).toLocaleString('en-US');
  const units = [[1e9,'B'],[1e6,'M'],[1e3,'K']];
  for(const [v, suffix] of units){
    if(abs >= v){
      const scaled = abs / v;
      const str = scaled >= 100 ? Math.round(scaled).toString() : scaled.toFixed(1).replace(/\.0$/,'');
      return sign + str + suffix;
    }
  }
  return sign + Math.round(abs).toLocaleString('en-US');
}
function tomanCompact(n){ return fmtCompact(n) + ' T'; }

/* ============================================================
   LOAD + DECRYPT DATA
   ============================================================
   The published file is dashboard_data.enc, written by encrypt.js. It's
   fetched as-is and only decrypted in-browser once the viewer enters a
   valid username + password. v2/v3 files (JSON envelope): gzipped data
   encrypted with a random data key (AES-GCM), that key encrypted once per
   person under PBKDF2-SHA256. In v3 each person's key is derived from
   password AND username, and their slot is found by a salted hash of the
   username (slot.id) — the file never lists usernames. v1 files (older encrypt.js, CryptoJS passphrase format)
   are still read so a refresh made with an old checkout doesn't break
   the live page.
   ============================================================ */
const SESSION_KEY = 'm41_dash_key';
// Older versions cached the plaintext password here — drop it.
try { sessionStorage.removeItem('m41_dash_pw'); } catch(e){}

function b64ToBytes(b64){
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for(let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes){
  let s = '';
  for(let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

let encFilePromise = null;
function fetchEncFile(){
  // Cached so a mistyped password doesn't re-download the whole file.
  if(!encFilePromise){
    encFilePromise = fetch('./dashboard_data.enc?v=' + Date.now())
      .then(r => { if(!r.ok) throw new Error('HTTP '+r.status); return r.text(); })
      .then(t => t.trim())
      .catch(err => { encFilePromise = null; throw err; });
  }
  return encFilePromise;
}

async function gcmDecrypt(keyBytes, ivB64, ctB64){
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name:'AES-GCM', iv:b64ToBytes(ivB64) }, key, b64ToBytes(ctB64)));
}

async function slotIdFor(saltBytes, username){
  const key = await crypto.subtle.importKey('raw', saltBytes, { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('user:' + username)));
  return bytesToB64(mac).slice(0, 22);
}

async function unwrapDataKey(env, username, password){
  const salt = b64ToBytes(env.kdf.salt);
  const user = env.v >= 3 ? username : '';
  // v3: only the slot whose id matches this username; no username → shared-password slots.
  const id = user ? await slotIdFor(salt, user) : null;
  const slots = env.slots.filter(s => user ? s.id === id : !s.id);
  const kdfSalt = user ? new Uint8Array([...salt, ...new TextEncoder().encode(':' + user)]) : salt;
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  // Derived even when no slot matched, so a wrong username takes as long as a wrong password.
  const kek = new Uint8Array(await crypto.subtle.deriveBits(
    { name:'PBKDF2', hash:env.kdf.hash, salt:kdfSalt, iterations:env.kdf.iterations }, baseKey, 256));
  for(const slot of slots){
    try { return await gcmDecrypt(kek, slot.iv, slot.ct); } catch(e){ /* wrong password */ }
  }
  throw new Error('WRONG_PASSWORD');
}

async function decryptPayload(env, dataKey){
  const gz = await gcmDecrypt(dataKey, env.iv, env.data);
  const text = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text);
}

function decryptLegacy(ciphertext, password){
  let plaintext = '';
  try { plaintext = CryptoJS.AES.decrypt(ciphertext, password).toString(CryptoJS.enc.Utf8); } catch(e){}
  if(!plaintext) throw new Error('WRONG_PASSWORD');
  return JSON.parse(plaintext);
}

async function unlockWithPassword(username, password){
  if(!window.crypto || !crypto.subtle) throw new Error('this page must be opened over https://');
  const text = await fetchEncFile();
  if(!text.startsWith('{')) return { json: decryptLegacy(text, password), dataKey: null };
  const env = JSON.parse(text);
  const dataKey = await unwrapDataKey(env, username, password);
  return { json: await decryptPayload(env, dataKey), dataKey };
}

async function unlockWithCachedKey(keyB64){
  const text = await fetchEncFile();
  if(!text.startsWith('{')) throw new Error('LEGACY_FORMAT');
  // Fails (and falls back to the password prompt) once the data is refreshed,
  // since each encryption run uses a fresh data key.
  return decryptPayload(JSON.parse(text), b64ToBytes(keyB64));
}

function unlockDashboard(json){
  DATA = json;
  document.getElementById('generatedAt').textContent =
    'Generated ' + new Date(json.generatedAt).toLocaleString('en-US', {dateStyle:'medium', timeStyle:'short'});
  document.body.classList.remove('locked');
  document.getElementById('lockScreen').style.display = 'none';
  renderFilterBar();
  render();
}

function attemptUnlock(username, password){
  const btn = document.getElementById('lockSubmit');
  const errEl = document.getElementById('lockError');
  btn.disabled = true;
  btn.textContent = 'Unlocking…';
  errEl.textContent = '';
  // Let the browser paint "Unlocking…" before the (partly synchronous)
  // decrypt/parse work starts, so the click never looks like it did nothing.
  setTimeout(() => {
    unlockWithPassword(username, password)
      .then(({ json, dataKey }) => {
        // Cache the per-file data key, never the password itself.
        if(dataKey){ try { sessionStorage.setItem(SESSION_KEY, bytesToB64(dataKey)); } catch(e){} }
        unlockDashboard(json);
      })
      .catch(err => {
        btn.disabled = false;
        btn.textContent = 'Unlock';
        errEl.textContent = err.message === 'WRONG_PASSWORD'
          ? 'Incorrect username or password — try again.'
          : 'Could not load dashboard data (' + err.message + ').';
      });
  }, 20);
}

function submitLogin(){
  const user = document.getElementById('lockUsername').value.trim().toLowerCase();
  const pw = document.getElementById('lockPassword').value;
  if(!pw) return;
  if(!user){ document.getElementById('lockUsername').focus(); }
  attemptUnlock(user, pw);
}
document.getElementById('lockSubmit').addEventListener('click', submitLogin);
['lockUsername','lockPassword'].forEach(id => document.getElementById(id).addEventListener('keydown', (e) => {
  if(e.key !== 'Enter') return;
  if(id === 'lockUsername' && !document.getElementById('lockPassword').value){ document.getElementById('lockPassword').focus(); return; }
  submitLogin();
}));

// If this browser already unlocked this exact data file this session, skip the prompt.
(function(){
  let cached = null;
  try { cached = sessionStorage.getItem(SESSION_KEY); } catch(e){}
  if(!cached) return;
  unlockWithCachedKey(cached)
    .then(unlockDashboard)
    .catch(() => { try { sessionStorage.removeItem(SESSION_KEY); } catch(e){} });
})();

/* ============================================================
   GLOBAL FILTER BAR (Vendor Type) — applies to all tabs except Coverage Model
   ============================================================ */
function renderFilterBar(){
  const groups = superTypeGroups();
  const host = document.getElementById('filterBarHost');
  if(!groups.length){ host.innerHTML = ''; return; }
  host.innerHTML = `
    <div class="filter-bar" id="superTypeFilterBar">
      <span class="flabel">Vendor Type</span>
      <span class="filter-chip ${superTypeFilter==='all'?'active':''}" data-super="all">All</span>
      ${groups.map(g => `<span class="filter-chip ${superTypeFilter===g.key?'active':''}" data-super="${g.key}">${g.label}</span>`).join('')}
    </div>`;
  host.querySelectorAll('.filter-chip').forEach(el => {
    el.addEventListener('click', () => {
      superTypeFilter = el.dataset.super;
      drill.vendorCoverage = {city:null, area:null, vendorId:null};
      drill.packDistribution = {city:null, area:null};
      drill.impression = {city:null, area:null};
      renderFilterBar();
      render();
    });
  });
}
function filterBarVisible(){
  document.getElementById('filterBarHost').style.display = (currentPanel === 'coverageModel' || currentPanel === 'kitchen' || currentPanel === 'cpoBudget' || currentPanel === 'coverageHistory' || currentPanel === 'leads' || currentPanel === 'dedicatedSupply') ? 'none' : '';
}
function matchesSuperType(item){
  if(superTypeFilter === 'all') return true;
  const groups = superTypeGroups();
  const g = groups.find(g => g.key === superTypeFilter);
  if(!g) return true;
  return g.ids.includes(Number(item.superTypeId));
}

/* ============================================================
   TABS
   ============================================================ */
document.getElementById('tabs').addEventListener('click', e => {
  const tab = e.target.closest('.tab');
  if(!tab) return;
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  tab.classList.add('active');
  currentPanel = tab.dataset.panel;
  render();
});

/* ============================================================
   RENDER DISPATCH
   ============================================================ */
const PANEL_RENDERERS = {
  overview: () => renderOverview(), vendorCoverage: () => renderVendorCoverage(), packDistribution: () => renderPackDistribution(),
  impression: () => renderImpression(), rating: () => renderRating(), orderShare: () => renderOrderShare(),
  kitchen: () => renderKitchen(), cpoBudget: () => renderCpoBudget(), coverageModel: () => renderCoverageModel(),
  delivery: () => renderDelivery(), coverageHistory: () => renderCoverageHistory(), leads: () => renderLeads(),
};
// A bug or an unexpected data shape in one tab shows an error box naming the
// problem instead of a blank tab (or freezing every other tab with it).
function renderError(what, err){
  console.error(what, err);
  return `<div class="empty-state" style="text-align:left; border:1px solid var(--deal-weak); border-radius:var(--radius)">
    <b style="color:var(--deal-weak)">This ${escapeHtml(what)} could not be shown.</b><br><br>
    Error: <code>${escapeHtml(err && err.message || String(err))}</code><br>
    <span class="dim">Tab: ${escapeHtml(currentPanel)} · data generated ${escapeHtml(DATA && DATA.generatedAt || '?')}. Send this text to whoever maintains the dashboard.</span>
  </div>`;
}
function render(){
  if(!DATA) return;
  filterBarVisible();
  const root = document.getElementById('root');
  const fn = PANEL_RENDERERS[currentPanel];
  try { root.innerHTML = fn ? fn() : ''; }
  catch(err){ root.innerHTML = renderError('tab', err); return; }
  try { attachHandlers(); }
  catch(err){ root.insertAdjacentHTML('beforeend', renderError('tab\'s charts or controls', err)); }
}

/* ============================================================
   Recompute helpers for client-side SuperType filtering
   ============================================================ */
function recomputeVendorBlock(vendors){
  const total = vendors.length;
  const segA = vendors.filter(v=>v.segment==='A').length;
  const segB = vendors.filter(v=>v.segment==='B').length;
  const kitchen = vendors.filter(v=>v.kitchen).length;
  const discSub = vendors.filter(v=>v.discountSubsidy).length;
  const coupSub = vendors.filter(v=>v.couponSubsidy).length;
  const p = (n,d) => d ? Math.round(n/d*1000)/10 : 0;
  return {
    total, segmentA:segA, segmentA_pct:p(segA,total), segmentB:segB, segmentB_pct:p(segB,total),
    topCriticalInA: vendors.filter(v=>v.segment==='A'&&v.topCritical).length,
    kitchen, kitchen_pct:p(kitchen,total),
    discountSubsidy:discSub, discountSubsidy_pct:p(discSub,total),
    couponSubsidy:coupSub, couponSubsidy_pct:p(coupSub,total),
    vendors,
  };
}
function recomputePackBlock(packs){
  const total = packs.length;
  const p = (n,d) => d ? Math.round(n/d*1000)/10 : 0;
  const dealTypeCounts = {}, dealTypePcts = {};
  DEAL_TYPES.forEach(dt => { const c = packs.filter(x=>x.dealType===dt).length; dealTypeCounts[dt]=c; dealTypePcts[dt]=p(c,total); });
  const kitchen = packs.filter(x=>x.kitchen).length;
  const discSub = packs.filter(x=>x.discountSubsidy).length;
  const coupSub = packs.filter(x=>x.couponSubsidy).length;
  const k0 = packs.filter(x=>!x.kitchen);
  const avgDiscount = k0.length ? Math.round(k0.reduce((s,x)=>s+x.snappDiscountToman,0)/k0.length) : 0;
  const activePacks = packs.filter(x=>x.isActive);
  const activeWithImpression = activePacks.filter(x=>x.hasImpression).length;
  return {
    total, dealTypeCounts, dealTypePcts, kitchen, kitchen_pct:p(kitchen,total),
    discountSubsidy:discSub, discountSubsidy_pct:p(discSub,total),
    couponSubsidy:coupSub, couponSubsidy_pct:p(coupSub,total),
    avgSnappDiscountToman: avgDiscount,
    activePackCount: activePacks.length,
    availability_pct: p(activeWithImpression, activePacks.length),
    packs,
  };
}
// Availability split: of the active packs (Activity 1, not deleted) in each
// group, what share got at least one impression yesterday.
function availabilitySplit(packs){
  const one = (ps) => { const act = ps.filter(x=>x.isActive); const hit = act.filter(x=>x.hasImpression).length; return { active:act.length, withImpression:hit, pct: act.length ? Math.round(hit/act.length*1000)/10 : 0 }; };
  return { total: one(packs), nonKitchen: one(packs.filter(x=>!x.kitchen)), kitchen: one(packs.filter(x=>x.kitchen)) };
}
function availabilityCards(packs){
  const a = availabilitySplit(packs);
  const card = (label, v, cls) => `<div class="stat-card ${cls}"><div class="label">${label}</div><div class="value small">${pct1(v.pct)}</div><div class="sub">${fmt(v.withImpression)} / ${fmt(v.active)} active packs</div></div>`;
  return card('Availability — Total', a.total, 'seg-a') + card('Availability — Non-Kitchen', a.nonKitchen, 'seg-b') + card('Availability — Kitchen', a.kitchen, 'purple');
}
function packsOfBlock(block){
  if(block.packs) return block.packs;
  if(block.areas) return Object.values(block.areas).flatMap(a => a.packs || []);
  return Object.values(block.byCity || {}).flatMap(c => Object.values(c.areas).flatMap(a => a.packs || []));
}

// Rating buckets for Total / Non-Kitchen / Kitchen, from per-pack rows.
function ratingKitchenSection(rows){
  if(!rows.length) return '';
  if(rows[0].kitchen === undefined){
    return `<div class="section-note">Kitchen / Non-Kitchen split needs fresh data — re-run <code>node update_dashboard.js</code>.</div>`;
  }
  const groups = [['Total', rows], ['Non-Kitchen', rows.filter(r=>!r.kitchen)], ['Kitchen', rows.filter(r=>r.kitchen)]];
  return `
    <div class="section-title">Kitchen vs. Non-Kitchen</div>
    <div class="table-wrap" style="margin-bottom:22px">
      <table>
        <thead><tr><th>Group</th><th>Packs</th><th>Avg Rate</th><th>Rated</th><th>No Rating</th>${BUCKET_ORDER.map(b=>`<th>${b}</th>`).join('')}</tr></thead>
        <tbody>
          ${groups.map(([label, rs]) => { const v = recomputeRatingBlock(rs); return `<tr${label==='Total'?' style="font-weight:600"':''}>
            <td>${label==='Kitchen'?'<span class="badge kit" style="margin-left:0">Kitchen</span>':escapeHtml(label)}</td>
            <td style="font-family:var(--mono)">${fmt(rs.length)}</td>
            <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${v.ratedCount ? v.avgRate.toFixed(2) : '—'}</td>
            <td>${fmt(v.ratedCount)} <span class="dim">(${pct1(v.ratedCount_pct)})</span></td>
            <td style="color:var(--warn)">${fmt(v.noRatingCount)} <span class="dim">(${pct1(v.noRatingCount_pct)})</span></td>
            ${BUCKET_ORDER.map(b => `<td>${fmt(v.buckets[b]||0)} <span class="dim">(${pct1(v.bucketPcts[b]||0)})</span></td>`).join('')}
          </tr>`; }).join('')}
        </tbody>
      </table>
    </div>`;
}

function recomputeRatingBlock(rows){
  const p = (n,d) => d ? Math.round(n/d*1000)/10 : 0;
  const rated = rows.filter(r=>r.bucket!==null);
  const totalAll = rows.length;
  const noRating = totalAll - rated.length;
  const buckets = {}, bucketPcts = {};
  BUCKET_ORDER.forEach(b => { const c = rated.filter(r=>r.bucket===b).length; buckets[b]=c; bucketPcts[b]=p(c,rated.length); });
  return {
    avgRate: rated.length ? Math.round((rated.reduce((s,r)=>s+r.rate,0)/rated.length)*100)/100 : 0,
    ratedCount: rated.length, ratedCount_pct: p(rated.length,totalAll),
    noRatingCount: noRating, noRatingCount_pct: p(noRating,totalAll),
    buckets, bucketPcts,
  };
}

/* ============================================================
   MODULE 0: OVERVIEW (cross-module summary — City -> Marketing Area)
   ============================================================ */
function overviewCoverageStatus(city, area){
  const cm = DATA.coverageModel;
  if(!cm) return null;
  if(area == null){
    const scopes = cm.cityCoverage && cm.cityCoverage[city];
    return scopes && scopes['All Areas'] ? scopes['All Areas'].status : null;
  }
  const areas = cm.coverageResult && cm.coverageResult[city];
  return areas && areas[area] ? areas[area].status : null;
}
function overviewStatusBadge(status){
  return status ? `<span class="badge status-${escapeAttr(status)}">${escapeHtml(status)}</span>` : '<span class="dim">—</span>';
}

const TC_SEGMENT_ORDER = ['Highly Engaged','Moderate Engaged','Low Engaged','No Order'];
const TC_SEGMENT_BADGE = { 'Highly Engaged':'status-Elite', 'Moderate Engaged':'status-Moderate', 'Low Engaged':'status-Low', 'No Order':'seg-Unknown' };
function tcSegmentBadge(seg){
  return `<span class="badge ${TC_SEGMENT_BADGE[seg] || 'seg-Unknown'}">${escapeHtml(seg)}</span>`;
}
// Pro / Non-Pro split of MotherVendors rows (one row per vendor), for the
// current Yesterday/MTD window and Vendor Type filter.
function proSplit(rows){
  const f = orderWindow === 'yesterday' ? { m41:'m41Y', plat:'platY' } : { m41:'m41Mtd', plat:'platMtd' };
  const g = { pro:{ vendors:0, ordered:0, m41:0, plat:0 }, nonPro:{ vendors:0, ordered:0, m41:0, plat:0 } };
  rows.filter(matchesSuperType).forEach(r => {
    const x = r.isPro ? g.pro : g.nonPro;
    x.vendors++;
    if(r[f.m41] > 0) x.ordered++;
    x.m41 += r[f.m41];
    x.plat += r[f.plat];
  });
  return g;
}
// Data generated before IsPro was exported has no isPro field — every row would
// silently count as Non-Pro, so the section is hidden instead.
function hasProData(){
  const os = DATA.orderShare;
  for(const c of Object.values(os.byCity)) for(const a of Object.values(c.areas)) if(a.rows.length) return 'isPro' in a.rows[0];
  return false;
}
function proEngagementCell(x){
  return x.plat ? shareToPct(x.m41 / x.plat) : '<span class="dim">—</span>';
}
function proSplitTable(split){
  const total = split.pro.m41 + split.nonPro.m41;
  const row = (label, x, cls) => `<tr>
    <td><span class="badge ${cls}">${label}</span></td>
    <td style="font-family:var(--mono)">${fmt(x.vendors)}</td>
    <td style="font-family:var(--mono)">${fmt(x.ordered)} <span class="dim">(${pct1(x.vendors ? x.ordered/x.vendors*100 : 0)})</span></td>
    <td style="font-family:var(--mono)">${fmt(x.m41)}</td>
    <td style="font-family:var(--mono); color:var(--seg-b)">${pct1(total ? x.m41/total*100 : 0)}</td>
    <td style="font-family:var(--mono)">${fmt(x.plat)}</td>
    <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${proEngagementCell(x)}</td>
  </tr>`;
  return `<div class="table-wrap" style="margin-bottom:16px">
    <table>
      <thead><tr><th>Group</th><th>Vendors</th><th>Ordered Vendors</th><th>M4O Orders</th><th>Share of M4O Orders</th><th>Platform Orders</th><th>Vendor Engagement</th></tr></thead>
      <tbody>${row('Pro', split.pro, 'status-Elite')}${row('Non-Pro', split.nonPro, 'seg-Unknown')}</tbody>
    </table>
  </div>`;
}
function proBreakdownTable(labelHeader, entries){
  return `<div class="table-wrap">
    <table>
      <thead><tr><th>${labelHeader}</th><th>Pro Vendors</th><th>Pro M4O Orders</th><th>Pro Engagement</th><th>Non-Pro Vendors</th><th>Non-Pro M4O Orders</th><th>Non-Pro Engagement</th><th>Pro Share of M4O Orders</th></tr></thead>
      <tbody>
        ${entries.map(([label, g]) => {
          const total = g.pro.m41 + g.nonPro.m41;
          return `<tr>
            <td>${escapeHtml(label)}</td>
            <td style="font-family:var(--mono)">${fmt(g.pro.vendors)}</td>
            <td style="font-family:var(--mono)">${fmt(g.pro.m41)}</td>
            <td style="font-family:var(--mono); color:var(--seg-a)">${proEngagementCell(g.pro)}</td>
            <td style="font-family:var(--mono)">${fmt(g.nonPro.vendors)}</td>
            <td style="font-family:var(--mono)">${fmt(g.nonPro.m41)}</td>
            <td style="font-family:var(--mono)">${proEngagementCell(g.nonPro)}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${total ? pct1(g.pro.m41/total*100) : '<span class="dim">—</span>'}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
  </div>`;
}
function proSectionNote(){
  return `<div class="section-note">From MotherVendors' IsPro flag (${orderWindow === 'yesterday' ? 'yesterday' : 'month to date'}). "Vendor Engagement" = M4O orders ÷ all platform orders of those vendors; "Share of M4O Orders" = that group's slice of all M4O orders.</div>`;
}

function tcEngagedCell(total, noOrder){
  if(!total) return '<span class="dim">—</span>';
  const engaged = total - noOrder;
  return `${fmt(engaged)} / ${fmt(total)} <span class="dim">(${pct1(engaged/total*100)})</span>`;
}

function renderOverview(){
  const d = drill.overview;
  const filtered = superTypeFilter !== 'all';
  const win = orderWindow;
  const vcAll = DATA.vendorCoverage, pdAll = DATA.packDistribution, rtAll = DATA.rating, osAll = DATA.orderShare, cpoAll = cpoNonKitchen(); // budget/CPO here are Non-Kitchen only, same as the CPO Budget tab
  const cpoSummaryMode = !!(cpoAll && cpoAll.sourceSchema === 'city_group_summary_v2');
  const cpoCostTitle = cpoSummaryMode ? 'Estimated Cost (Non-Kitchen)' : 'Total Budget (Non-Kitchen)';

  function vendorPackRateForCity(city){
    const vcCity = vcAll[city];
    const pdCity = pdAll.byCity[city];
    const rtCity = rtAll.byCity[city];
    if(!filtered){
      return { vendors: vcCity ? vcCity.total : 0, packs: pdCity ? pdCity.total : 0, avgRate: rtCity ? rtCity.avgRate : 0 };
    }
    const vendors = vcCity ? recomputeVendorBlock(Object.values(vcCity.areas).flatMap(a=>a.vendors).filter(matchesSuperType)).total : 0;
    const packs = pdCity ? recomputePackBlock(Object.values(pdCity.areas).flatMap(a=>a.packs).filter(matchesSuperType)).total : 0;
    const avgRate = rtCity ? recomputeRatingBlock(Object.values(rtCity.areas).flatMap(a=>a.rows).filter(matchesSuperType)).avgRate : 0;
    return { vendors, packs, avgRate };
  }
  function ordersForCity(city){
    const cdata = osAll.byCity[city];
    if(!cdata) return { m41Orders:0, platformOrders:0, share:0, m4oCitiesShare:undefined };
    if(!filtered){
      const w = win==='yesterday' ? cdata.yesterday : cdata.mtd;
      return { m41Orders:w.m41Orders, platformOrders:w.platformOrders, share: w.platformOrders?w.m41Orders/w.platformOrders:0, m4oCitiesShare:w.m4oCitiesShare };
    }
    const field = win === 'yesterday' ? { m41:'m41Y', plat:'platY' } : { m41:'m41Mtd', plat:'platMtd' };
    const rows = Object.values(cdata.areas).flatMap(a=>a.rows).filter(matchesSuperType);
    const m41 = rows.reduce((s,r)=>s+r[field.m41],0);
    const plat = rows.reduce((s,r)=>s+r[field.plat],0);
    return { m41Orders:m41, platformOrders:plat, share: plat?m41/plat:0, m4oCitiesShare: undefined };
  }

  if(!d.city){
    const cities = DATA.meta.cities;
    const rows = cities.map(city => {
      const vpr = vendorPackRateForCity(city);
      const ord = ordersForCity(city);
      const cpo = cpoAll ? (cpoAll.byCity[city] || null) : null;
      const status = overviewCoverageStatus(city, null);
      return { city, ...vpr, ...ord, cpo, status };
    }).filter(r => r.vendors > 0 || r.packs > 0).sort((a,b)=> b.vendors - a.vendors);

    const totalVendors = rows.reduce((s,r)=>s+r.vendors,0);
    const totalPacks = rows.reduce((s,r)=>s+r.packs,0);
    const overallRate = !filtered ? rtAll.avgRate
      : recomputeRatingBlock(cities.flatMap(c => rtAll.byCity[c] ? Object.values(rtAll.byCity[c].areas).flatMap(a=>a.rows) : []).filter(matchesSuperType)).avgRate;
    const totalM41 = rows.reduce((s,r)=>s+r.m41Orders,0);
    const totalPlat = rows.reduce((s,r)=>s+r.platformOrders,0);
    const overallShare = totalPlat ? totalM41/totalPlat : 0;
    const overallAreaShare = !filtered ? (win==='yesterday'?osAll.overallYesterday.m4oCitiesShare:osAll.overallMtd.m4oCitiesShare) : undefined;
    const overallAllCitiesShare = !filtered ? (win==='yesterday'?osAll.overallYesterday.allCitiesShare:osAll.overallMtd.allCitiesShare) : undefined;
    const totalBudget = cpoAll ? (cpoSummaryMode ? cpoAll.overall.all.estimatedTotalCost : cpoAll.overall.all.totalBudget) : null;
    const overallCpo = cpoAll ? cpoAll.overall.all.cpo : null;
    const tc = DATA.topCriticalEngagement;
    const tcByCity = DATA.topCriticalEngagementByCity || {};

    return `
      ${breadcrumb(['All Cities'])}
      <div class="section-note">A cross-module summary — vendors, packs, rating, order share, M41 Eng monthly engagement, budget and coverage together, per city and Marketing Area. Budget and CPO exclude Kitchen vendors (numerator and denominator), matching the CPO Budget tab.${cpoSummaryMode ? ' Costs are estimates from rounded CPO × orders, and no Marketing Area breakdown exists in the CPO source.' : ''}${!filtered ? '' : ' Budget, CPO, Coverage and M41 Eng figures are never affected by the Vendor Type filter — their source data has no per-row Vendor Type.'}</div>
      <div class="flex-between">
        <div class="section-title" style="margin:0">Overview</div>
        <div class="toggle-group">
          <div class="toggle-btn ${win==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
          <div class="toggle-btn ${win==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
        </div>
      </div>
      <div class="stat-row">
        <div class="stat-card"><div class="label">Total Vendors</div><div class="value">${fmt(totalVendors)}</div></div>
        <div class="stat-card"><div class="label">Total Packs</div><div class="value">${fmt(totalPacks)}</div></div>
        <div class="stat-card accent"><div class="label">Avg Rate</div><div class="value">${overallRate.toFixed(2)}</div></div>
        <div class="stat-card"><div class="label">M4O Orders</div><div class="value small">${fmt(totalM41)}</div></div>
        <div class="stat-card purple"><div class="label">Vendor Engagement</div><div class="value small">${shareToPct(overallShare)}</div></div>
        ${overallAreaShare !== undefined ? `<div class="stat-card seg-b"><div class="label">Order Share (M4O Cities)</div><div class="value small">${overallAreaShare!==null?shareToPct(overallAreaShare):'<span class="dim">—</span>'}</div></div>` : ''}
        ${overallAllCitiesShare !== undefined ? `<div class="stat-card"><div class="label">Order Share (All Cities)</div><div class="value small">${overallAllCitiesShare!==null?shareToPct(overallAllCitiesShare):'<span class="dim">—</span>'}</div></div>` : ''}
        ${tc ? `<div class="stat-card"><div class="label">Top Critical Highly Engaged (${escapeHtml(tc.month)})</div><div class="value small">${tc.rate===null?'—':shareToPct(tc.rate)}</div><div class="sub">${fmt(tc.numerator)} / ${fmt(tc.denominator)} highly engaged vendors</div></div>` : ''}
        ${totalBudget !== null ? `<div class="stat-card"><div class="label">${cpoCostTitle}</div><div class="value small">${tomanCompact(totalBudget)}</div></div>` : ''}
        ${overallCpo !== null ? `<div class="stat-card accent"><div class="label">CPO (Non-Kitchen)</div><div class="value small">${tomanCompact(overallCpo)}</div></div>` : ''}
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>City</th><th>Vendors</th><th>Packs</th><th>Avg Rate</th><th>M4O Orders</th><th>Vendor Engagement</th><th>Order Share (M4O Cities)</th><th>TC Highly Engaged (M41 Eng)</th><th>${cpoCostTitle}</th><th>CPO (Non-Kitchen)</th><th>Coverage</th></tr></thead>
          <tbody>
            ${rows.map(r => `<tr class="clickable" data-action="ov-city" data-city="${escapeAttr(r.city)}">
              <td>${escapeHtml(r.city)}</td>
              <td style="font-family:var(--mono)">${fmt(r.vendors)}</td>
              <td style="font-family:var(--mono)">${fmt(r.packs)}</td>
              <td style="font-family:var(--mono); color:var(--accent)">${r.avgRate.toFixed(2)}</td>
              <td style="font-family:var(--mono)">${fmt(r.m41Orders)}</td>
              <td style="font-family:var(--mono); color:var(--purple)">${r.platformOrders?shareToPct(r.share):'<span class="dim">—</span>'}</td>
              <td style="font-family:var(--mono); color:var(--seg-b)">${r.m4oCitiesShare!==undefined && r.m4oCitiesShare!==null?shareToPct(r.m4oCitiesShare):'<span class="dim">—</span>'}</td>
              <td style="font-family:var(--mono)">${tcByCity[r.city] ? (tcByCity[r.city].rate===null?'—':shareToPct(tcByCity[r.city].rate)) : '<span class="dim">—</span>'}</td>
              <td style="font-family:var(--mono)">${r.cpo?tomanCompact(cpoSummaryMode ? r.cpo.estimatedTotalCost : r.cpo.totalBudget):'<span class="dim">—</span>'}</td>
              <td style="font-family:var(--mono); color:var(--accent)">${r.cpo&&r.cpo.cpo!==null?tomanCompact(r.cpo.cpo):'<span class="dim">—</span>'}</td>
              <td>${overviewStatusBadge(r.status)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${overviewProSection('Pro vs Non-Pro Vendors', 'City',
        Object.values(osAll.byCity).flatMap(c => Object.values(c.areas).flatMap(a => a.rows)),
        rows.map(r => r.city).filter(c => osAll.byCity[c]).map(c => [c, Object.values(osAll.byCity[c].areas).flatMap(a => a.rows)]))}`;
  }

  // City drilled in — Marketing Areas
  const city = d.city;
  const vcCity = vcAll[city];
  const areaNames = vcCity ? Object.keys(vcCity.areas) : [];
  const rows = areaNames.map(area => {
    const vArea = vcCity.areas[area];
    const vendors = filtered ? recomputeVendorBlock(vArea.vendors.filter(matchesSuperType)).total : vArea.total;
    const pdCityData = pdAll.byCity[city];
    const pdArea = pdCityData && pdCityData.areas[area];
    const packs = pdArea ? (filtered ? recomputePackBlock(pdArea.packs.filter(matchesSuperType)).total : pdArea.total) : 0;
    const rtCityData = rtAll.byCity[city];
    const rtArea = rtCityData && rtCityData.areas[area];
    const avgRate = rtArea ? (filtered ? recomputeRatingBlock(rtArea.rows.filter(matchesSuperType)).avgRate : rtArea.avgRate) : 0;
    const osCityData = osAll.byCity[city];
    const osArea = osCityData && osCityData.areas[area];
    let m41Orders=0, platformOrders=0, share=0, areaM4OShare;
    if(osArea){
      if(!filtered){
        const w = win==='yesterday'?osArea.yesterday:osArea.mtd;
        m41Orders=w.m41Orders; platformOrders=w.platformOrders; share= platformOrders?m41Orders/platformOrders:0; areaM4OShare=w.areaM4OShare;
      } else {
        const field = win === 'yesterday' ? { m41:'m41Y', plat:'platY' } : { m41:'m41Mtd', plat:'platMtd' };
        const matched = osArea.rows.filter(matchesSuperType);
        m41Orders = matched.reduce((s,r)=>s+r[field.m41],0);
        platformOrders = matched.reduce((s,r)=>s+r[field.plat],0);
        share = platformOrders ? m41Orders/platformOrders : 0;
      }
    }
    const cpoCityData = cpoAll && cpoAll.byCity[city];
    const cpoArea = cpoCityData && cpoCityData.areas && cpoCityData.areas[area] ? cpoCityData.areas[area] : null;
    const status = overviewCoverageStatus(city, area);
    return { area, vendors, packs, avgRate, m41Orders, platformOrders, share, areaM4OShare, cpo: cpoArea, status };
  }).filter(r => r.vendors > 0 || r.packs > 0).sort((a,b)=> b.vendors - a.vendors);

  const tcVendors = [];
  const tcByArea = {};
  for (const groups of Object.values(DATA.m41Engagement?.byArea || {})) {
    const tc = groups['Top Critical'];
    if (tc?.area) tcByArea[tc.area] = tc;
  }

  return `
    ${breadcrumb(['All Cities', city], ['ov-city-null'])}
    <div class="flex-between">
      <div class="section-title" style="margin:0">Marketing Areas (${rows.length})</div>
      <div class="toggle-group">
        <div class="toggle-btn ${win==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${win==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    ${cpoSummaryMode ? '<div class="section-note">Cost and CPO are only available at city level in the current CPO_Budget_MTD source. Area cells are intentionally unavailable.</div>' : ''}
    <div class="table-wrap">
      <table>
        <thead><tr><th>Area</th><th>Vendors</th><th>Packs</th><th>Avg Rate</th><th>M4O Orders</th><th>Vendor Engagement</th><th>M4O Share of Total Platform Orders (Area)</th><th>TC Highly Engaged (M41 Eng)</th><th>${cpoCostTitle}</th><th>CPO (Non-Kitchen)</th><th>Coverage</th></tr></thead>
        <tbody>
          ${rows.map(r => `<tr>
            <td>${escapeHtml(r.area)}</td>
            <td style="font-family:var(--mono)">${fmt(r.vendors)}</td>
            <td style="font-family:var(--mono)">${fmt(r.packs)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${r.avgRate.toFixed(2)}</td>
            <td style="font-family:var(--mono)">${fmt(r.m41Orders)}</td>
            <td style="font-family:var(--mono); color:var(--purple)">${r.platformOrders?shareToPct(r.share):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${r.areaM4OShare!==undefined?shareToPct(r.areaM4OShare):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${tcByArea[r.area] && tcByArea[r.area].rate!==null ? shareToPct(tcByArea[r.area].rate) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${r.cpo?tomanCompact(cpoSummaryMode ? r.cpo.estimatedTotalCost : r.cpo.totalBudget):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${r.cpo&&r.cpo.cpo!==null?tomanCompact(r.cpo.cpo):'<span class="dim">—</span>'}</td>
            <td>${overviewStatusBadge(r.status)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    ${osAll.byCity[city] ? overviewProSection(`Pro vs Non-Pro Vendors — ${city}`, 'Area',
      Object.values(osAll.byCity[city].areas).flatMap(a => a.rows),
      rows.map(r => r.area).filter(a => osAll.byCity[city].areas[a]).map(a => [a, osAll.byCity[city].areas[a].rows])) : ''}
    ${overviewTopCriticalSection(city, tcVendors)}`;
}

function overviewProSection(title, labelHeader, allRows, entries){
  if(!hasProData()) return '';
  const split = proSplit(allRows);
  if(!split.pro.vendors && !split.nonPro.vendors) return '';
  const breakdown = entries.map(([label, rs]) => [label, proSplit(rs)]).filter(([, g]) => g.pro.vendors || g.nonPro.vendors);
  return `
    <div class="section-title">${escapeHtml(title)}</div>
    ${proSectionNote()}
    ${proSplitTable(split)}
    ${proBreakdownTable(labelHeader, breakdown)}`;
}

function overviewTopCriticalSection(city, tcVendors){
  if(!DATA.topCriticalVendorsByCity) return '';
  if(!tcVendors.length){
    return `<div class="section-title">Top Critical Vendors</div><div class="section-note">No Top Critical vendors in ${escapeHtml(city)}.</div>`;
  }
  const count = seg => tcVendors.filter(v => v.segment === seg).length;
  const total = tcVendors.length;
  const noOrder = count('No Order');
  const rank = seg => { const i = TC_SEGMENT_ORDER.indexOf(seg); return i < 0 ? TC_SEGMENT_ORDER.length : i; };
  const sorted = [...tcVendors].sort((a,b) => rank(a.segment) - rank(b.segment) || b.m41Orders30d - a.m41Orders30d);
  return `
    <div class="section-title">Top Critical Vendors (${total})</div>
    <div class="stat-row">
      <div class="stat-card accent"><div class="label">Engagement Rate</div><div class="value small">${pct1((total - noOrder)/total*100)}</div><div class="sub">${fmt(total - noOrder)} / ${fmt(total)} ordered M4O</div></div>
      <div class="stat-card seg-a"><div class="label">Highly Engaged</div><div class="value small">${fmt(count('Highly Engaged'))}</div></div>
      <div class="stat-card warn"><div class="label">Moderate</div><div class="value small">${fmt(count('Moderate Engaged'))}</div></div>
      <div class="stat-card"><div class="label">Low</div><div class="value small">${fmt(count('Low Engaged'))}</div></div>
      <div class="stat-card"><div class="label">No Order</div><div class="value small">${fmt(noOrder)}</div></div>
    </div>
    <div class="section-note">Last 30 days, from the TC Eng sheet. Each vendor's average daily M4O orders is compared to its tier's daily target: Highly = at or above it, Moderate = just under, Low = well under, No Order = none.</div>
    <input class="search-box" id="ovTcSearch" placeholder="Filter Top Critical vendors by name…">
    <div class="table-wrap">
      <table id="ovTcTable">
        <thead><tr><th>Vendor</th><th>Marketing Area</th><th>Tier</th><th>Engagement</th><th>M4O Orders (30d)</th><th>Platform Orders (30d)</th><th>M4O Share</th><th>Daily M4O / Target</th></tr></thead>
        <tbody>
          ${sorted.map(v => `<tr data-name="${escapeHtml((v.name||'').toLowerCase())}">
            <td>${escapeHtml(v.name)}</td>
            <td>${escapeHtml(v.area)}</td>
            <td>${escapeHtml(v.tier)}</td>
            <td>${tcSegmentBadge(v.segment)}</td>
            <td style="font-family:var(--mono)">${fmt(v.m41Orders30d)}</td>
            <td style="font-family:var(--mono)">${fmt(v.platformOrders30d)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${pct1(v.m41Share_pct)}</td>
            <td style="font-family:var(--mono)">${v.dailyM41.toFixed(1)} / ${fmt(v.dailyTarget)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/* ============================================================
   MODULE 1: VENDOR COVERAGE
   ============================================================ */
function renderVendorCoverage(){
  const d = drill.vendorCoverage;
  const vc = DATA.vendorCoverage;
  const filtered = superTypeFilter !== 'all';

  if(d.vendorId){
    return renderVendorDetail(d);
  }

  if(!d.city){
    let cities;
    if(!filtered){
      cities = Object.entries(vc).sort((a,b)=>b[1].total-a[1].total);
    } else {
      cities = Object.entries(vc).map(([city, cdata]) => {
        const allVendors = Object.values(cdata.areas).flatMap(a=>a.vendors);
        const matched = allVendors.filter(matchesSuperType);
        return [city, recomputeVendorBlock(matched)];
      }).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const totalVendors = cities.reduce((s,[,v])=>s+v.total,0);
    const totalA = cities.reduce((s,[,v])=>s+v.segmentA,0);
    const totalB = cities.reduce((s,[,v])=>s+v.segmentB,0);
    const totalTC = cities.reduce((s,[,v])=>s+v.topCriticalInA,0);
    const totalKitchen = cities.reduce((s,[,v])=>s+v.kitchen,0);
    const totalDiscSub = cities.reduce((s,[,v])=>s+v.discountSubsidy,0);
    const totalCoupSub = cities.reduce((s,[,v])=>s+v.couponSubsidy,0);

    return `
      ${breadcrumb(['All Cities'])}
      <div class="stat-row">
        <div class="stat-card"><div class="label">Total Vendors</div><div class="value">${fmt(totalVendors)}</div></div>
        <div class="stat-card seg-a"><div class="label">Segment A</div><div class="value">${fmt(totalA)}<span class="pct-tag">${pct1(totalVendors?totalA/totalVendors*100:0)}</span></div></div>
        <div class="stat-card seg-b"><div class="label">Segment B</div><div class="value">${fmt(totalB)}<span class="pct-tag">${pct1(totalVendors?totalB/totalVendors*100:0)}</span></div></div>
        <div class="stat-card accent"><div class="label">Top Critical (in A)</div><div class="value">${fmt(totalTC)}</div></div>
        <div class="stat-card purple"><div class="label">Kitchen Vendors</div><div class="value">${fmt(totalKitchen)}<span class="pct-tag">${pct1(totalVendors?totalKitchen/totalVendors*100:0)}</span></div></div>
        <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(totalDiscSub)}<span class="pct-tag">${pct1(totalVendors?totalDiscSub/totalVendors*100:0)}</span></div></div>
        <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(totalCoupSub)}<span class="pct-tag">${pct1(totalVendors?totalCoupSub/totalVendors*100:0)}</span></div></div>
      </div>
      <div class="section-title">Cities</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => cityCard(city,v)).join('')}
      </div>`;
  }

  if(d.city && !d.area){
    const cdata = vc[d.city];
    let areas;
    if(!filtered){
      areas = Object.entries(cdata.areas).sort((a,b)=>b[1].total-a[1].total);
    } else {
      areas = Object.entries(cdata.areas).map(([area, adata]) => {
        const matched = adata.vendors.filter(matchesSuperType);
        return [area, recomputeVendorBlock(matched)];
      }).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const cBlock = filtered ? recomputeVendorBlock(areas.flatMap(([,v])=>v.vendors)) : cdata;
    return `
      ${breadcrumb(['All Cities', d.city], ['vc-city-null', null])}
      <div class="stat-row">
        <div class="stat-card"><div class="label">Total Vendors</div><div class="value">${fmt(cBlock.total)}</div></div>
        <div class="stat-card seg-a"><div class="label">Segment A</div><div class="value">${fmt(cBlock.segmentA)}<span class="pct-tag">${pct1(cBlock.segmentA_pct)}</span></div></div>
        <div class="stat-card seg-b"><div class="label">Segment B</div><div class="value">${fmt(cBlock.segmentB)}<span class="pct-tag">${pct1(cBlock.segmentB_pct)}</span></div></div>
        <div class="stat-card accent"><div class="label">Top Critical (in A)</div><div class="value">${fmt(cBlock.topCriticalInA)}</div></div>
        <div class="stat-card purple"><div class="label">Kitchen Vendors</div><div class="value">${fmt(cBlock.kitchen)}<span class="pct-tag">${pct1(cBlock.kitchen_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(cBlock.discountSubsidy)}<span class="pct-tag">${pct1(cBlock.discountSubsidy_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(cBlock.couponSubsidy)}<span class="pct-tag">${pct1(cBlock.couponSubsidy_pct)}</span></div></div>
      </div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => areaCard(area,v)).join('')}
      </div>`;
  }

  const rawArea = vc[d.city].areas[d.area];
  const adata = filtered ? recomputeVendorBlock(rawArea.vendors.filter(matchesSuperType)) : rawArea;
  const vendors = [...adata.vendors].sort((a,b)=> (b.topCritical - a.topCritical) || a.segment.localeCompare(b.segment));
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['vc-city-null', 'vc-area-null', null])}
    <div class="stat-row">
      <div class="stat-card"><div class="label">Vendors</div><div class="value">${fmt(adata.total)}</div></div>
      <div class="stat-card seg-a"><div class="label">Segment A</div><div class="value">${fmt(adata.segmentA)}<span class="pct-tag">${pct1(adata.segmentA_pct)}</span></div></div>
      <div class="stat-card seg-b"><div class="label">Segment B</div><div class="value">${fmt(adata.segmentB)}<span class="pct-tag">${pct1(adata.segmentB_pct)}</span></div></div>
      <div class="stat-card accent"><div class="label">Top Critical (in A)</div><div class="value">${fmt(adata.topCriticalInA)}</div></div>
      <div class="stat-card purple"><div class="label">Kitchen</div><div class="value">${fmt(adata.kitchen)}<span class="pct-tag">${pct1(adata.kitchen_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(adata.discountSubsidy)}<span class="pct-tag">${pct1(adata.discountSubsidy_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(adata.couponSubsidy)}<span class="pct-tag">${pct1(adata.couponSubsidy_pct)}</span></div></div>
    </div>
    <div class="flex-between">
      <input class="search-box" id="vendorSearch" placeholder="Filter vendors by name…" style="margin-bottom:0">
      <div class="toggle-group">
        <div class="toggle-btn ${orderWindow==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${orderWindow==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="section-note">Entry Date is the vendor's earliest coupon start date. Market Share = vendor's share of all platform orders in its area. M4O Area Share = vendor's share of all Meal4One orders placed with vendors in its area.</div>
    <div class="table-wrap">
      <table id="vendorTable">
        <thead><tr><th>Vendor</th><th>Segment</th><th>Top Critical</th><th>Kitchen</th><th>Entry Date</th><th>M4O Orders</th><th>Platform Orders</th><th>M4O Share</th><th>Market Share</th><th>M4O Area Share</th></tr></thead>
        <tbody>
          ${vendors.map(v => {
            const orders = orderWindow === 'yesterday' ? v.ordersYesterday : v.ordersMtd;
            const platform = orderWindow === 'yesterday' ? v.platformOrdersYesterday : v.platformOrdersMtd;
            const marketShare = orderWindow === 'yesterday' ? v.vendorMarketShare : v.vendorMarketShareMtd;
            const areaShare = orderWindow === 'yesterday' ? v.m4oAreaShare : v.m4oAreaShareMtd;
            return `<tr class="clickable" data-action="vc-vendor" data-vendor-id="${v.id}" data-name="${escapeHtml(v.name.toLowerCase())}">
            <td>${escapeHtml(v.name)}</td>
            <td><span class="badge seg-${escapeAttr(v.segment)}">${escapeHtml(v.segment)}</span></td>
            <td>${v.topCritical ? '<span class="badge tc">TC</span>' : '<span class="dim">—</span>'}</td>
            <td>${v.kitchen ? '<span class="badge kit">Kitchen</span>' : '<span class="dim">—</span>'}</td>
            <td>${v.entryDate ? escapeHtml(v.entryDate) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${fmt(orders)}</td>
            <td style="font-family:var(--mono)">${fmt(platform)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${platform ? shareToPct(orders/platform) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--purple)">${marketShare !== null ? shareToPct(marketShare) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${areaShare !== null ? shareToPct(areaShare) : '<span class="dim">—</span>'}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderVendorDetail(d){
  const vc = DATA.vendorCoverage;
  const area = vc[d.city].areas[d.area];
  const v = area.vendors.find(x => String(x.id) === String(d.vendorId));
  if(!v) return `<div class="empty-state">Vendor not found.</div>`;
  const orderWin = orderWindow === 'yesterday' ? { orders: v.ordersYesterday, platform: v.platformOrdersYesterday, marketShare: v.vendorMarketShare } : { orders: v.ordersMtd, platform: v.platformOrdersMtd, marketShare: v.vendorMarketShareMtd };
  return `
    ${breadcrumb(['All Cities', d.city, d.area, v.name], ['vc-city-null', 'vc-area-null', 'vc-vendor-null', null])}
    <div class="detail-panel">
      <div class="dname">${escapeHtml(v.name)}
        <span class="badge seg-${escapeAttr(v.segment)}" style="margin-left:8px">${escapeHtml(v.segment)}</span>
        ${v.topCritical ? '<span class="badge tc">Top Critical</span>' : ''}
        ${v.kitchen ? '<span class="badge kit">Kitchen</span>' : ''}
      </div>
      <div class="detail-grid">
        <div class="detail-item"><div class="dlabel">City / Area</div><div class="dvalue" style="font-size:13px">${escapeHtml(d.city)} — ${escapeHtml(d.area)}</div></div>
        <div class="detail-item"><div class="dlabel">Entry Date</div><div class="dvalue">${v.entryDate ? escapeHtml(v.entryDate) : '—'}</div></div>
        <div class="detail-item"><div class="dlabel">Discount Subsidy</div><div class="dvalue">${v.discountSubsidy ? 'Yes' : 'No'}</div></div>
        <div class="detail-item"><div class="dlabel">Coupon Subsidy</div><div class="dvalue">${v.couponSubsidy ? 'Yes' : 'No'}</div></div>
      </div>
    </div>
    <div class="flex-between">
      <div class="section-title" style="margin:0">Order Stats</div>
      <div class="toggle-group">
        <div class="toggle-btn ${orderWindow==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${orderWindow==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="stat-row">
      <div class="stat-card"><div class="label">M4O Orders</div><div class="value">${fmt(orderWin.orders)}</div></div>
      <div class="stat-card"><div class="label">Platform Orders</div><div class="value">${fmt(orderWin.platform)}</div></div>
      <div class="stat-card accent"><div class="label">M4O Share</div><div class="value">${orderWin.platform ? shareToPct(orderWin.orders/orderWin.platform) : '—'}</div></div>
      <div class="stat-card purple"><div class="label">Market Share (Area)</div><div class="value small">${orderWin.marketShare !== null ? shareToPct(orderWin.marketShare) : '—'}</div><div class="sub">Vendor's share of all platform orders in its area</div></div>
    </div>`;
}

function cityCard(city, v){
  const other = v.total - v.segmentA - v.segmentB;
  const pctA = v.total ? (v.segmentA/v.total*100) : 0;
  const pctB = v.total ? (v.segmentB/v.total*100) : 0;
  const pctO = v.total ? (other/v.total*100) : 0;
  return `<div class="list-card" data-action="vc-city" data-city="${escapeAttr(city)}">
    <div class="name">${escapeHtml(city)}</div>
    <div class="row"><span>Total vendors</span><b>${fmt(v.total)}</b></div>
    <div class="row"><span>Segment A</span><b>${fmt(v.segmentA)}<span class="pct">${pct1(v.segmentA_pct)}</span></b></div>
    <div class="row"><span>Segment B</span><b>${fmt(v.segmentB)}<span class="pct">${pct1(v.segmentB_pct)}</span></b></div>
    <div class="bar"><div class="a" style="width:${pctA}%"></div><div class="b" style="width:${pctB}%"></div><div class="o" style="width:${pctO}%"></div></div>
    <div class="row"><span>Top Critical in A</span><b style="color:var(--accent)">${fmt(v.topCriticalInA)}</b></div>
    <div class="row"><span>Kitchen</span><b>${fmt(v.kitchen)}<span class="pct">${pct1(v.kitchen_pct)}</span></b></div>
  </div>`;
}
function areaCard(area, v){
  const other = v.total - v.segmentA - v.segmentB;
  const pctA = v.total ? (v.segmentA/v.total*100) : 0;
  const pctB = v.total ? (v.segmentB/v.total*100) : 0;
  const pctO = v.total ? (other/v.total*100) : 0;
  return `<div class="list-card" data-action="vc-area" data-area="${escapeAttr(area)}">
    <div class="name">${escapeHtml(area)}</div>
    <div class="row"><span>Vendors</span><b>${fmt(v.total)}</b></div>
    <div class="row"><span>Segment A / B</span><b>${v.segmentA} / ${v.segmentB}</b></div>
    <div class="bar"><div class="a" style="width:${pctA}%"></div><div class="b" style="width:${pctB}%"></div><div class="o" style="width:${pctO}%"></div></div>
    <div class="row"><span>Top Critical in A</span><b style="color:var(--accent)">${fmt(v.topCriticalInA)}</b></div>
    <div class="row"><span>Kitchen</span><b>${fmt(v.kitchen)}<span class="pct">${pct1(v.kitchen_pct)}</span></b></div>
  </div>`;
}

/* ============================================================
   MODULE 2: PACK DISTRIBUTION
   ============================================================ */
function renderPackDistribution(){
  const d = drill.packDistribution;
  const pd = DATA.packDistribution;
  const filtered = superTypeFilter !== 'all';

  if(!d.city){
    let cities;
    if(!filtered){
      cities = Object.entries(pd.byCity).sort((a,b)=>b[1].total-a[1].total);
    } else {
      cities = Object.entries(pd.byCity).map(([city, cdata]) => {
        const allPacks = Object.values(cdata.areas).flatMap(a=>a.packs);
        const matched = allPacks.filter(matchesSuperType);
        return [city, recomputePackBlock(matched)];
      }).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const overall = filtered ? recomputePackBlock(cities.flatMap(([,v])=>v.packs)) : pd;
    return `
      ${breadcrumb(['All Cities'])}
      <div class="stat-row">
        <div class="stat-card"><div class="label">Total Packs</div><div class="value">${fmt(overall.total)}</div></div>
        ${DEAL_TYPES.map(dt => `<div class="stat-card"><div class="label">${dt}</div><div class="value" style="color:${DEAL_COLORS[dt]}">${fmt(overall.dealTypeCounts[dt]||0)}<span class="pct-tag">${pct1(overall.dealTypePcts[dt]||0)}</span></div></div>`).join('')}
        <div class="stat-card purple"><div class="label">Kitchen Packs</div><div class="value small">${fmt(overall.kitchen)}<span class="pct-tag">${pct1(overall.kitchen_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(overall.discountSubsidy)}<span class="pct-tag">${pct1(overall.discountSubsidy_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(overall.couponSubsidy)}<span class="pct-tag">${pct1(overall.couponSubsidy_pct)}</span></div></div>
        <div class="stat-card accent"><div class="label">Avg Snapp Discount (non-Kitchen)</div><div class="value small">${toman(overall.avgSnappDiscountToman)}</div></div>
        ${availabilityCards(filtered ? overall.packs : packsOfBlock(pd))}
      </div>
      <div class="chart-row">
        <div class="chart-box"><h3>Deal Type Distribution</h3><canvas id="dealTypeChart"></canvas></div>
        <div class="chart-box"><h3>Top Cities by Pack Count</h3><canvas id="cityPackChart"></canvas></div>
      </div>
      <div class="section-title">Cities</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => packCityCard(city,v)).join('')}
      </div>`;
  }

  if(d.city && !d.area){
    const cdata = pd.byCity[d.city];
    let areas;
    if(!filtered){
      areas = Object.entries(cdata.areas).sort((a,b)=>b[1].total-a[1].total);
    } else {
      areas = Object.entries(cdata.areas).map(([area, adata]) => [area, recomputePackBlock(adata.packs.filter(matchesSuperType))]).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const cBlock = filtered ? recomputePackBlock(areas.flatMap(([,v])=>v.packs)) : cdata;
    return `
      ${breadcrumb(['All Cities', d.city], ['pd-city-null', null])}
      <div class="stat-row">
        <div class="stat-card"><div class="label">Total Packs</div><div class="value">${fmt(cBlock.total)}</div></div>
        ${DEAL_TYPES.map(dt => `<div class="stat-card"><div class="label">${dt}</div><div class="value" style="color:${DEAL_COLORS[dt]}">${fmt(cBlock.dealTypeCounts[dt]||0)}<span class="pct-tag">${pct1(cBlock.dealTypePcts[dt]||0)}</span></div></div>`).join('')}
        <div class="stat-card purple"><div class="label">Kitchen</div><div class="value small">${fmt(cBlock.kitchen)}<span class="pct-tag">${pct1(cBlock.kitchen_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(cBlock.discountSubsidy)}<span class="pct-tag">${pct1(cBlock.discountSubsidy_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(cBlock.couponSubsidy)}<span class="pct-tag">${pct1(cBlock.couponSubsidy_pct)}</span></div></div>
        <div class="stat-card accent"><div class="label">Avg Snapp Discount (non-Kitchen)</div><div class="value small">${toman(cBlock.avgSnappDiscountToman)}</div></div>
        ${availabilityCards(filtered ? cBlock.packs : packsOfBlock(cdata))}
      </div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => packAreaCard(area,v)).join('')}
      </div>`;
  }

  const rawArea = pd.byCity[d.city].areas[d.area];
  const adata = filtered ? recomputePackBlock(rawArea.packs.filter(matchesSuperType)) : rawArea;
  const packs = [...adata.packs].sort((a,b)=> b.snappDiscountToman - a.snappDiscountToman);
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['pd-city-null', 'pd-area-null', null])}
    <div class="stat-row">
      <div class="stat-card"><div class="label">Packs</div><div class="value">${fmt(adata.total)}</div></div>
      ${DEAL_TYPES.map(dt => `<div class="stat-card"><div class="label">${dt}</div><div class="value small" style="color:${DEAL_COLORS[dt]}">${fmt(adata.dealTypeCounts[dt]||0)}<span class="pct-tag">${pct1(adata.dealTypePcts[dt]||0)}</span></div></div>`).join('')}
      <div class="stat-card purple"><div class="label">Kitchen</div><div class="value small">${fmt(adata.kitchen)}<span class="pct-tag">${pct1(adata.kitchen_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Discount Subsidy</div><div class="value small">${fmt(adata.discountSubsidy)}<span class="pct-tag">${pct1(adata.discountSubsidy_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Coupon Subsidy</div><div class="value small">${fmt(adata.couponSubsidy)}<span class="pct-tag">${pct1(adata.couponSubsidy_pct)}</span></div></div>
      <div class="stat-card accent"><div class="label">Avg Snapp Discount (non-Kitchen)</div><div class="value small">${toman(adata.avgSnappDiscountToman)}</div></div>
      ${availabilityCards(adata.packs)}
    </div>
    <input class="search-box" id="packSearch" placeholder="Filter packs by title or vendor…">
    <div class="table-wrap">
      <table id="packTable">
        <thead><tr><th>Pack</th><th>Vendor</th><th>Kitchen</th><th>Deal Type</th><th>Discount Sub.</th><th>Coupon Sub.</th><th>Price</th><th>Snapp Discount</th></tr></thead>
        <tbody>
          ${packs.map(p => `<tr data-name="${escapeHtml((p.title+' '+p.vendorName).toLowerCase())}">
            <td>${escapeHtml(p.title||'—')}</td>
            <td>${escapeHtml(p.vendorName)}</td>
            <td>${p.kitchen ? '<span class="badge kit">Kitchen</span>' : '<span class="dim">—</span>'}</td>
            <td><span class="badge deal-${DEAL_CLASS[p.dealType]||'Not'}">${escapeHtml(p.dealType)}</span></td>
            <td>${p.discountSubsidy ? '<span class="badge sub-d">Yes</span>' : '<span class="dim">—</span>'}</td>
            <td>${p.couponSubsidy ? '<span class="badge sub-c">Yes</span>' : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${toman(p.price)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${toman(p.snappDiscountToman)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function packCityCard(city, v){
  return `<div class="list-card" data-action="pd-city" data-city="${escapeAttr(city)}">
    <div class="name">${escapeHtml(city)}</div>
    <div class="row"><span>Total packs</span><b>${fmt(v.total)}</b></div>
    <div class="row"><span>Super</span><b style="color:${DEAL_COLORS.Super}">${fmt(v.dealTypeCounts.Super||0)}<span class="pct">${pct1(v.dealTypePcts.Super||0)}</span></b></div>
    <div class="row"><span>Good</span><b style="color:${DEAL_COLORS.Good}">${fmt(v.dealTypeCounts.Good||0)}<span class="pct">${pct1(v.dealTypePcts.Good||0)}</span></b></div>
    <div class="row"><span>Kitchen</span><b>${fmt(v.kitchen)}<span class="pct">${pct1(v.kitchen_pct)}</span></b></div>
    <div class="row"><span>Avg SF Discount</span><b style="color:var(--accent)">${toman(v.avgSnappDiscountToman)}</b></div>
  </div>`;
}
function packAreaCard(area, v){
  return `<div class="list-card" data-action="pd-area" data-area="${escapeAttr(area)}">
    <div class="name">${escapeHtml(area)}</div>
    <div class="row"><span>Packs</span><b>${fmt(v.total)}</b></div>
    <div class="row"><span>Super / Good</span><b>${v.dealTypeCounts.Super||0} / ${v.dealTypeCounts.Good||0}</b></div>
    <div class="row"><span>Basic / Weak</span><b>${v.dealTypeCounts.Basic||0} / ${v.dealTypeCounts.Weak||0}</b></div>
    <div class="row"><span>Kitchen</span><b>${fmt(v.kitchen)}<span class="pct">${pct1(v.kitchen_pct)}</span></b></div>
    <div class="row"><span>Avg SF Discount</span><b style="color:var(--accent)">${toman(v.avgSnappDiscountToman)}</b></div>
  </div>`;
}

/* ============================================================
   MODULE: IMPRESSION (yesterday, per pack, half-hour buckets)
   ============================================================ */
function recomputeImpressionBlock(packs){
  const total = packs.reduce((s,x)=>s+x.total,0);
  const bySlot = new Array(34).fill(0);
  packs.forEach(x => x.bySlot.forEach((v,i)=>{ bySlot[i]+=v; }));
  const vendorCount = new Set(packs.map(x=>x.vendorId)).size;
  const p = (n,d) => d ? Math.round(n/d*1000)/10 : 0;
  const kitchenTotal = packs.filter(x=>x.kitchen).reduce((s,x)=>s+x.total,0);
  const segATotal = packs.filter(x=>x.segment==='A').reduce((s,x)=>s+x.total,0);
  const segBTotal = packs.filter(x=>x.segment==='B').reduce((s,x)=>s+x.total,0);
  const dealTypeTotals = {}, dealTypePcts = {};
  DEAL_TYPES.forEach(dt => { const t = packs.filter(x=>x.dealType===dt).reduce((s,x)=>s+x.total,0); dealTypeTotals[dt]=t; dealTypePcts[dt]=p(t,total); });
  return {
    total, packCount: packs.length, vendorCount, avgPerPack: packs.length ? Math.round(total/packs.length) : 0,
    bySlot,
    kitchenTotal, kitchenTotal_pct: p(kitchenTotal,total),
    nonKitchenTotal: total-kitchenTotal, nonKitchenTotal_pct: p(total-kitchenTotal,total),
    segATotal, segATotal_pct: p(segATotal,total), segBTotal, segBTotal_pct: p(segBTotal,total),
    dealTypeTotals, dealTypePcts, packs,
  };
}

function renderImpression(){
  const d = drill.impression;
  const imp = DATA.impression;
  if(!imp){
    return `<div class="empty-state">No Impression data available. Re-run <code>node update_dashboard.js</code> to generate it.</div>`;
  }
  const filtered = superTypeFilter !== 'all';

  if(!d.city){
    let cities;
    if(!filtered){
      cities = Object.entries(imp.byCity).sort((a,b)=>b[1].total-a[1].total);
    } else {
      cities = Object.entries(imp.byCity).map(([city, cdata]) => {
        const allPacks = Object.values(cdata.areas).flatMap(a=>a.packs);
        return [city, recomputeImpressionBlock(allPacks.filter(matchesSuperType))];
      }).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const overall = filtered ? recomputeImpressionBlock(cities.flatMap(([,v])=>v.packs)) : imp.overall;

    return `
      ${breadcrumb(['All Cities'])}
      <div class="stat-row">
        <div class="stat-card accent"><div class="label">Total Impressions</div><div class="value">${fmtCompact(overall.total)}</div></div>
        <div class="stat-card"><div class="label">Packs w/ Impressions</div><div class="value small">${fmt(overall.packCount)}</div></div>
        <div class="stat-card"><div class="label">Vendors w/ Impressions</div><div class="value small">${fmt(overall.vendorCount)}</div></div>
        <div class="stat-card"><div class="label">Avg / Pack</div><div class="value small">${fmtCompact(overall.avgPerPack)}</div></div>
        <div class="stat-card purple"><div class="label">Kitchen Share</div><div class="value small">${pct1(overall.kitchenTotal_pct)}</div></div>
        <div class="stat-card seg-a"><div class="label">Segment A Share</div><div class="value small">${pct1(overall.segATotal_pct)}</div></div>
        <div class="stat-card seg-b"><div class="label">Segment B Share</div><div class="value small">${pct1(overall.segBTotal_pct)}</div></div>
      </div>
      <div class="chart-box"><h3>Impressions by Time of Day (half-hour trend)</h3><canvas id="impTimeChart"></canvas></div>
      ${!filtered ? renderImpressionSegmentComparison() : ''}
      <div class="section-title">Impressions by Deal Type</div>
      <div class="stat-row">
        ${DEAL_TYPES.map(dt => `<div class="stat-card"><div class="label">${dt}</div><div class="value small" style="color:${DEAL_COLORS[dt]}">${fmtCompact(overall.dealTypeTotals[dt]||0)}<span class="pct-tag">${pct1(overall.dealTypePcts[dt]||0)}</span></div></div>`).join('')}
      </div>
      <div class="section-title">Cities</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => impressionCityCard(city,v)).join('')}
      </div>
      ${!filtered ? renderImpressionConversion() : '<div class="section-note">Impression → Order Conversion is only available for the unfiltered (All) Vendor Type view.</div>'}`;
  }

  if(d.city && !d.area){
    const cdata = imp.byCity[d.city];
    let areas;
    if(!filtered){
      areas = Object.entries(cdata.areas).sort((a,b)=>b[1].total-a[1].total);
    } else {
      areas = Object.entries(cdata.areas).map(([area, adata]) => [area, recomputeImpressionBlock(adata.packs.filter(matchesSuperType))]).filter(([,v]) => v.total > 0).sort((a,b)=>b[1].total-a[1].total);
    }
    const cBlock = filtered ? recomputeImpressionBlock(areas.flatMap(([,v])=>v.packs)) : cdata;
    const areaConv = (!filtered && imp.conversion.byArea[d.city]) ? imp.conversion.byArea[d.city] : null;
    return `
      ${breadcrumb(['All Cities', d.city], ['imp-city-null', null])}
      <div class="stat-row">
        <div class="stat-card accent"><div class="label">Total Impressions</div><div class="value">${fmtCompact(cBlock.total)}</div></div>
        <div class="stat-card"><div class="label">Packs w/ Impressions</div><div class="value small">${fmt(cBlock.packCount)}</div></div>
        <div class="stat-card"><div class="label">Vendors w/ Impressions</div><div class="value small">${fmt(cBlock.vendorCount)}</div></div>
        <div class="stat-card"><div class="label">Avg / Pack</div><div class="value small">${fmtCompact(cBlock.avgPerPack)}</div></div>
        <div class="stat-card purple"><div class="label">Kitchen Share</div><div class="value small">${pct1(cBlock.kitchenTotal_pct)}</div></div>
      </div>
      <div class="chart-box"><h3>Impressions by Time of Day (half-hour trend)</h3><canvas id="impTimeChart"></canvas></div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => impressionAreaCard(area,v)).join('')}
      </div>
      ${areaConv ? `
      <div class="section-title">Order-to-Impression by Marketing Area</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Area</th><th>Vendors</th><th>Impressions</th><th>M4O Orders</th><th>M4O Conversion</th></tr></thead>
          <tbody>
            ${Object.entries(areaConv).sort((a,b)=>b[1].totalImpression-a[1].totalImpression).map(([area,c]) => `<tr>
              <td>${escapeHtml(area)}</td>
              <td>${fmt(c.vendorCount)}</td>
              <td style="font-family:var(--mono)">${fmtCompact(c.totalImpression)}</td>
              <td style="font-family:var(--mono)">${fmt(c.ordersYesterday)}</td>
              <td style="font-family:var(--mono); color:var(--accent)">${c.conversion!==null?(c.conversion*100).toFixed(3)+'%':'<span class="dim">—</span>'}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>` : ''}`;
  }

  const rawArea = imp.byCity[d.city].areas[d.area];
  const adata = filtered ? recomputeImpressionBlock(rawArea.packs.filter(matchesSuperType)) : rawArea;
  const packs = [...adata.packs].sort((a,b)=> b.total - a.total);
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['imp-city-null', 'imp-area-null', null])}
    <div class="stat-row">
      <div class="stat-card accent"><div class="label">Total Impressions</div><div class="value">${fmtCompact(adata.total)}</div></div>
      <div class="stat-card"><div class="label">Packs w/ Impressions</div><div class="value small">${fmt(adata.packCount)}</div></div>
      <div class="stat-card"><div class="label">Vendors w/ Impressions</div><div class="value small">${fmt(adata.vendorCount)}</div></div>
      <div class="stat-card"><div class="label">Avg / Pack</div><div class="value small">${fmtCompact(adata.avgPerPack)}</div></div>
    </div>
    <div class="chart-box"><h3>Impressions by Time of Day (half-hour trend)</h3><canvas id="impTimeChart"></canvas></div>
    <input class="search-box" id="impPackSearch" placeholder="Filter packs by title or vendor…">
    <div class="table-wrap">
      <table id="impPackTable">
        <thead><tr><th>Pack</th><th>Vendor</th><th>Kitchen</th><th>Deal Type</th><th>Total Impressions</th></tr></thead>
        <tbody>
          ${packs.map(pk => `<tr data-name="${escapeHtml((pk.title+' '+pk.vendorName).toLowerCase())}">
            <td>${escapeHtml(pk.title||'—')}</td>
            <td>${escapeHtml(pk.vendorName)}</td>
            <td>${pk.kitchen ? '<span class="badge kit">Kitchen</span>' : '<span class="dim">—</span>'}</td>
            <td><span class="badge deal-${DEAL_CLASS[pk.dealType]||'Not'}">${escapeHtml(pk.dealType)}</span></td>
            <td style="font-family:var(--mono); color:var(--accent)">${fmtCompact(pk.total)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function impressionCityCard(city, v){
  return `<div class="list-card" data-action="imp-city" data-city="${escapeAttr(city)}">
    <div class="name">${escapeHtml(city)}</div>
    <div class="row"><span>Total impressions</span><b>${fmtCompact(v.total)}</b></div>
    <div class="row"><span>Packs w/ impressions</span><b>${fmt(v.packCount)}</b></div>
    <div class="row"><span>Vendors w/ impressions</span><b>${fmt(v.vendorCount)}</b></div>
    <div class="row"><span>Avg / pack</span><b>${fmtCompact(v.avgPerPack)}</b></div>
  </div>`;
}
function impressionAreaCard(area, v){
  return `<div class="list-card" data-action="imp-area" data-area="${escapeAttr(area)}">
    <div class="name">${escapeHtml(area)}</div>
    <div class="row"><span>Total impressions</span><b>${fmtCompact(v.total)}</b></div>
    <div class="row"><span>Packs w/ impressions</span><b>${fmt(v.packCount)}</b></div>
    <div class="row"><span>Vendors w/ impressions</span><b>${fmt(v.vendorCount)}</b></div>
  </div>`;
}

const IMPRESSION_CONVERSION_MIN_IMPRESSIONS = 100; // floor for conversion-ranked views, to avoid 1-2 packs of noise showing 500%+ "conversion"
const IMPRESSION_SEGMENT_ORDER = ['Kitchen','TopCritical','Critical','Other'];
const IMPRESSION_SEGMENT_LABELS = { Kitchen:'Kitchen', TopCritical:'Non-Kitchen — Top Critical', Critical:'Non-Kitchen — Critical', Other:'Non-Kitchen — Other (Important + Ordinary)' };

function renderImpressionSegmentComparison(){
  const bySegment = DATA.impression.conversion.bySegment;
  const total = DATA.impression.overall.total;
  return `
    <div class="section-title">Kitchen vs. Non-Kitchen (Top Critical / Critical / Other)</div>
    <div class="table-wrap" style="margin-bottom:22px">
      <table>
        <thead><tr><th>Segment</th><th>Vendors</th><th>Impressions</th><th>Share of Total</th><th>M4O Orders</th><th>M4O Conversion</th></tr></thead>
        <tbody>
          ${IMPRESSION_SEGMENT_ORDER.filter(k=>bySegment[k]).map(k => { const c = bySegment[k]; return `<tr>
            <td>${escapeHtml(IMPRESSION_SEGMENT_LABELS[k])}</td>
            <td>${fmt(c.vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmtCompact(c.totalImpression)}</td>
            <td style="font-family:var(--mono); color:var(--purple)">${total?shareToPct(c.totalImpression/total):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${fmt(c.ordersYesterday)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${c.conversion!==null?(c.conversion*100).toFixed(3)+'%':'<span class="dim">—</span>'}</td>
          </tr>`; }).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderImpressionConversion(){
  const vendors = DATA.impression.conversion.vendors;
  const byCity = DATA.impression.conversion.byCity;
  const sortKey = impressionConversionSort;
  const pool = sortKey === 'totalImpression' ? vendors : vendors.filter(v => v.totalImpression >= IMPRESSION_CONVERSION_MIN_IMPRESSIONS);
  const sorted = [...pool].sort((a,b) => (b[sortKey] ?? -1) - (a[sortKey] ?? -1));
  const top = sorted.slice(0, 50);
  return `
    <div class="section-title">Order-to-Impression by City</div>
    <div class="table-wrap" style="margin-bottom:22px">
      <table>
        <thead><tr><th>City</th><th>Vendors</th><th>Impressions</th><th>M4O Orders</th><th>M4O Conversion</th></tr></thead>
        <tbody>
          ${Object.entries(byCity).sort((a,b)=>b[1].totalImpression-a[1].totalImpression).map(([city,c]) => `<tr class="clickable" data-action="imp-city" data-city="${escapeAttr(city)}">
            <td>${escapeHtml(city)}</td>
            <td>${fmt(c.vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmtCompact(c.totalImpression)}</td>
            <td style="font-family:var(--mono)">${fmt(c.ordersYesterday)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${c.conversion!==null?(c.conversion*100).toFixed(3)+'%':'<span class="dim">—</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="flex-between">
      <div class="section-title" style="margin:0">Order-to-Impression by Vendor (Yesterday)</div>
      <div class="toggle-group">
        <div class="toggle-btn ${sortKey==='totalImpression'?'active':''}" data-impsort="totalImpression">Most Seen</div>
        <div class="toggle-btn ${sortKey==='conversion'?'active':''}" data-impsort="conversion">Best M4O Conversion</div>
      </div>
    </div>
    <div class="section-note">Conversion = M4O Orders (yesterday) ÷ Total Impressions (yesterday). Platform-wide orders aren't shown here: impressions only cover the Meal4One carousel, so a platform-order ratio wouldn't mean anything. ${sortKey !== 'totalImpression' ? `Conversion rankings only include vendors with ≥ ${fmt(IMPRESSION_CONVERSION_MIN_IMPRESSIONS)} impressions (${fmt(pool.length)} of ${fmt(vendors.length)}), so a couple of stray orders on a barely-seen vendor can't fake a 500%+ "conversion rate". ` : ''}Top ${Math.min(50, sorted.length)} vendors by the selected sort, out of ${fmt(pool.length)}.</div>
    <input class="search-box" id="impConvSearch" placeholder="Filter vendors by name…">
    <div class="table-wrap">
      <table id="impConvTable">
        <thead><tr><th>Vendor</th><th>City</th><th>Area</th><th>Segment</th><th>Packs</th><th>Total Impressions</th><th>M4O Orders</th><th>M4O Conversion</th></tr></thead>
        <tbody>
          ${top.map(v => `<tr data-name="${escapeHtml(v.name.toLowerCase())}">
            <td>${escapeHtml(v.name)} ${v.kitchen ? '<span class="badge kit">Kitchen</span>' : ''}</td>
            <td>${escapeHtml(v.city)}</td>
            <td>${escapeHtml(v.area)}</td>
            <td><span class="badge seg-${escapeAttr(v.segment)}">${escapeHtml(v.segment)}</span></td>
            <td>${fmt(v.packCount)}</td>
            <td style="font-family:var(--mono)">${fmtCompact(v.totalImpression)}</td>
            <td style="font-family:var(--mono)">${fmt(v.ordersYesterday)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${v.conversion !== null ? (v.conversion*100).toFixed(3)+'%' : '<span class="dim">—</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/* ============================================================
   MODULE 3: RATING (per city AND per Marketing Area, SuperType-filterable)
   ============================================================ */
function renderRating(){
  const d = drill.rating;
  const r = DATA.rating;
  const filtered = superTypeFilter !== 'all';

  if(!d.city){
    let cities;
    if(!filtered){
      cities = Object.entries(r.byCity).sort((a,b)=>b[1].avgRate-a[1].avgRate);
    } else {
      cities = Object.entries(r.byCity).map(([city, cdata]) => {
        const allRows = Object.values(cdata.areas).flatMap(a=>a.rows);
        const matched = allRows.filter(matchesSuperType);
        return [city, recomputeRatingBlock(matched)];
      }).filter(([,v]) => (v.ratedCount + v.noRatingCount) > 0).sort((a,b)=>b[1].avgRate-a[1].avgRate);
    }
    const overall = filtered ? recomputeRatingBlock(cities.flatMap(([city])=>r.byCity[city].rows.filter(matchesSuperType))) : r;

    return `
      ${breadcrumb(['All Cities'])}
      <div class="stat-row">
        <div class="stat-card accent"><div class="label">Overall Avg Rate</div><div class="value">${overall.avgRate.toFixed(2)}</div></div>
        <div class="stat-card"><div class="label">Rated Packs</div><div class="value small">${fmt(overall.ratedCount)}<span class="pct-tag">${pct1(overall.ratedCount_pct)}</span></div></div>
        <div class="stat-card warn"><div class="label">No Rating</div><div class="value small">${fmt(overall.noRatingCount)}<span class="pct-tag">${pct1(overall.noRatingCount_pct)}</span></div></div>
        ${BUCKET_ORDER.map(b => `<div class="stat-card"><div class="label">${b}</div><div class="value small">${fmt(overall.buckets[b]||0)}<span class="pct-tag">${pct1(overall.bucketPcts[b]||0)}</span></div></div>`).join('')}
      </div>
      <div class="section-note">Percentages for 0-2…8-10 are of rated packs only; No Rating packs (Rate=0) are excluded from the average and bucket %s.</div>
      ${ratingKitchenSection(filtered ? cities.flatMap(([city])=>r.byCity[city].rows.filter(matchesSuperType)) : (r.rows || Object.values(r.byCity).flatMap(c=>c.rows)))}
      <div class="chart-row">
        <div class="chart-box"><h3>Rate Distribution (all cities, rated only)</h3><canvas id="ratingBucketChart"></canvas></div>
        <div class="chart-box"><h3>Avg Rate by City</h3><canvas id="cityRateChart"></canvas></div>
      </div>
      <div class="section-title">Cities</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>City</th><th>Avg Rate</th><th>Rated</th><th>No Rating</th><th>0-2</th><th>2-4</th><th>4-6</th><th>6-8</th><th>8-10</th></tr></thead>
          <tbody>
            ${cities.map(([city,v]) => `<tr class="clickable" data-action="rt-city" data-city="${escapeAttr(city)}">
              <td>${escapeHtml(city)}</td>
              <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${v.avgRate.toFixed(2)}</td>
              <td>${fmt(v.ratedCount)} <span class="dim">(${pct1(v.ratedCount_pct)})</span></td>
              <td style="color:var(--warn)">${fmt(v.noRatingCount)} <span class="dim">(${pct1(v.noRatingCount_pct)})</span></td>
              ${BUCKET_ORDER.map(b => `<td>${fmt(v.buckets[b]||0)} <span class="dim">(${pct1(v.bucketPcts[b]||0)})</span></td>`).join('')}
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  // City drilled in — show per Marketing Area
  const cdata = r.byCity[d.city];
  let areas;
  if(!filtered){
    areas = Object.entries(cdata.areas).sort((a,b)=>b[1].avgRate-a[1].avgRate);
  } else {
    areas = Object.entries(cdata.areas).map(([area, adata]) => [area, recomputeRatingBlock(adata.rows.filter(matchesSuperType))]).filter(([,v]) => (v.ratedCount+v.noRatingCount) > 0).sort((a,b)=>b[1].avgRate-a[1].avgRate);
  }
  const cBlock = filtered ? recomputeRatingBlock(areas.flatMap(([area])=>cdata.areas[area].rows.filter(matchesSuperType))) : cdata;

  return `
    ${breadcrumb(['All Cities', d.city], ['rt-city-null'])}
    <div class="stat-row">
      <div class="stat-card accent"><div class="label">Avg Rate</div><div class="value">${cBlock.avgRate.toFixed(2)}</div></div>
      <div class="stat-card"><div class="label">Rated Packs</div><div class="value small">${fmt(cBlock.ratedCount)}<span class="pct-tag">${pct1(cBlock.ratedCount_pct)}</span></div></div>
      <div class="stat-card warn"><div class="label">No Rating</div><div class="value small">${fmt(cBlock.noRatingCount)}<span class="pct-tag">${pct1(cBlock.noRatingCount_pct)}</span></div></div>
      ${BUCKET_ORDER.map(b => `<div class="stat-card"><div class="label">${b}</div><div class="value small">${fmt(cBlock.buckets[b]||0)}<span class="pct-tag">${pct1(cBlock.bucketPcts[b]||0)}</span></div></div>`).join('')}
    </div>
    ${ratingKitchenSection(filtered ? cdata.rows.filter(matchesSuperType) : cdata.rows)}
    <div class="section-title">Marketing Areas (${areas.length})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Area</th><th>Avg Rate</th><th>Rated</th><th>No Rating</th><th>0-2</th><th>2-4</th><th>4-6</th><th>6-8</th><th>8-10</th></tr></thead>
        <tbody>
          ${areas.map(([area,v]) => `<tr>
            <td>${escapeHtml(area)}</td>
            <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${v.avgRate.toFixed(2)}</td>
            <td>${fmt(v.ratedCount)} <span class="dim">(${pct1(v.ratedCount_pct)})</span></td>
            <td style="color:var(--warn)">${fmt(v.noRatingCount)} <span class="dim">(${pct1(v.noRatingCount_pct)})</span></td>
            ${BUCKET_ORDER.map(b => `<td>${fmt(v.buckets[b]||0)} <span class="dim">(${pct1(v.bucketPcts[b]||0)})</span></td>`).join('')}
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

/* ============================================================
   MODULE 4: ORDER SHARE & ENGAGEMENT
   ============================================================ */
function renderOrderShareByVendorTypeOnly(label){
  const os = DATA.orderShare;
  const vt = os.byVendorType && os.byVendorType[label];
  if(!vt){
    return `<div class="empty-state">No order data available for ${escapeHtml(label)} vendors. Re-run <code>node update_dashboard.js</code> to generate it.</div>`;
  }
  const orders = orderWindow === 'yesterday' ? 'ordersYesterday' : 'ordersMtd';
  const cities = Object.entries(vt.byCity || {}).sort((a,b)=> b[1][orders] - a[1][orders]);
  return `
    <div class="flex-between">
      <div class="breadcrumb" style="margin-bottom:0">Order share window</div>
      <div class="toggle-group">
        <div class="toggle-btn ${orderWindow==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${orderWindow==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="section-note">The Order sheet that powers the rest of this tab (platform-order totals, market share) only covers Restaurant vendors. For ${escapeHtml(label)}, the M4O order counts below come from the main data sheet instead — there's no platform-order total for this type there, so a market-share % isn't available (not a bug — the source sheet just doesn't have it yet).</div>
    <div class="stat-row">
      <div class="stat-card"><div class="label">${escapeHtml(label)} Vendors</div><div class="value">${fmt(vt.vendorCount)}</div></div>
      <div class="stat-card seg-a"><div class="label">Ordered This Month</div><div class="value small">${fmt(vt.orderedVendorCount)}<span class="pct-tag">${pct1(vt.vendorCount ? vt.orderedVendorCount/vt.vendorCount*100 : 0)}</span></div></div>
      <div class="stat-card"><div class="label">M4O Orders (Yesterday)</div><div class="value">${fmt(vt.ordersYesterday)}</div></div>
      <div class="stat-card accent"><div class="label">M4O Orders (MTD)</div><div class="value">${fmt(vt.ordersMtd)}</div></div>
    </div>
    <div class="section-title">Cities (${orderWindow === 'yesterday' ? 'Yesterday' : 'Month to Date'})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>City</th><th>Vendors</th><th>M4O Orders</th></tr></thead>
        <tbody>
          ${cities.map(([city,v]) => `<tr>
            <td>${escapeHtml(city)}</td>
            <td style="font-family:var(--mono)">${fmt(v.vendorCount)}</td>
            <td style="font-family:var(--mono); font-weight:600">${fmt(v[orders])}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderOrderShare(){
  const os = DATA.orderShare;
  const filtered = superTypeFilter !== 'all';
  const tc = DATA.topCriticalEngagement;
  const orderedV = os.orderedVendorsPct[orderWindow];
  const orderedP = os.orderedPacksPct[orderWindow];
  const d = drill.orderShare;

  // The Order sheet backing this tab's stats/cities table below only has
  // Restaurant (SuperTypeID 1) rows — filtering to Cafe/Juice/Non-Food would
  // otherwise show real-looking zeros instead of "no data here". Route those
  // filters to the MainData-sourced M4O Orders by Vendor Type breakdown,
  // which is the only order-count source covering every vendor type.
  const activeGroup = filtered ? superTypeGroups().find(g => g.key === superTypeFilter) : null;
  if(activeGroup && !activeGroup.ids.includes(1)){
    return renderOrderShareByVendorTypeOnly(activeGroup.label);
  }

  let overall, cities;
  if(!filtered){
    overall = orderWindow === 'yesterday' ? os.overallYesterday : os.overallMtd;
    cities = Object.entries(os.byCity)
      .map(([city,v]) => [city, orderWindow==='yesterday' ? v.yesterday : v.mtd, v.vendorCount])
      .sort((a,b)=> b[1].m41Orders - a[1].m41Orders);
  } else {
    const field = orderWindow === 'yesterday' ? { m41:'m41Y', plat:'platY' } : { m41:'m41Mtd', plat:'platMtd' };
    cities = Object.entries(os.byCity).map(([city, cdata]) => {
      const allRows = Object.values(cdata.areas).flatMap(a=>a.rows);
      const matched = allRows.filter(matchesSuperType);
      const m41 = matched.reduce((s,r)=>s+r[field.m41],0);
      const plat = matched.reduce((s,r)=>s+r[field.plat],0);
      const vendorCount = matched.length;
      return [city, { m41Orders:m41, platformOrders:plat }, vendorCount];
    }).filter(([,v,vc]) => vc > 0).sort((a,b)=>b[1].m41Orders-a[1].m41Orders);
    const totalM41 = cities.reduce((s,[,v])=>s+v.m41Orders,0);
    const totalPlat = cities.reduce((s,[,v])=>s+v.platformOrders,0);
    overall = { m41Orders: totalM41, platformOrders: totalPlat, share: totalPlat ? totalM41/totalPlat : 0 };
  }

  if(d.city){
    return renderOrderShareCityDrill(d.city);
  }

  return `
    <div class="flex-between">
      <div class="breadcrumb" style="margin-bottom:0">Order share window</div>
      <div class="toggle-group">
        <div class="toggle-btn ${orderWindow==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${orderWindow==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="section-note">Three definitions, narrowest to widest denominator — "Vendor Engagement" is M4O orders ÷ platform orders of only the vendors that carry Meal4One packs; "Order Share (M4O Cities)" is M4O orders ÷ every Restaurant order in the cities M4O operates in (from "All Order"); "Order Share (All Cities)" is the same but across every city on Snapp Food, M4O or not — overall only, since dividing one city by a project-wide total wouldn't mean anything.</div>
    <div class="stat-row">
      <div class="stat-card"><div class="label">M4O Orders</div><div class="value">${fmt(overall.m41Orders)}</div></div>
      ${(() => {
        // Every Restaurant order on Snapp Food, all cities ("All Order" sheet) —
        // the denominator of Order Share (All Cities). Absent under a Vendor Type filter.
        const allPlat = overall.allOrders || null;
        return allPlat
          ? `<div class="stat-card"><div class="label">Total Platform Orders</div><div class="value">${fmt(allPlat)}</div><div class="sub">All Restaurant orders on Snapp Food, every city</div></div>`
          : `<div class="stat-card"><div class="label">Platform Orders (M4O vendors only)</div><div class="value">${fmt(overall.platformOrders)}</div></div>`;
      })()}
      <div class="stat-card accent"><div class="label">Vendor Engagement</div><div class="value">${shareToPct(overall.share)}</div><div class="sub">M4O orders ÷ all orders placed with M4O vendors</div></div>
      ${overall.m4oCitiesShare !== undefined ? `<div class="stat-card seg-b"><div class="label">Order Share (M4O Cities)</div><div class="value">${overall.m4oCitiesShare!==null?shareToPct(overall.m4oCitiesShare):'<span class="dim">—</span>'}</div><div class="sub">M4O orders ÷ all Restaurant orders in M4O's own cities</div></div>` : ''}
      ${overall.allCitiesShare !== undefined ? `<div class="stat-card purple"><div class="label">Order Share (All Cities)</div><div class="value">${overall.allCitiesShare!==null?shareToPct(overall.allCitiesShare):'<span class="dim">—</span>'}</div><div class="sub">M4O orders ÷ all Restaurant orders on Snapp Food, every city</div></div>` : ''}
      ${tc ? `<div class="stat-card"><div class="label">Top Critical Highly Engaged (${escapeHtml(tc.month)})</div><div class="value">${tc.rate===null?'—':shareToPct(tc.rate)}</div><div class="sub">${tc.numerator} / ${tc.denominator} highly engaged vendors</div></div>` : ''}
      ${overall.ordersPerOrderedVendor !== undefined ? `<div class="stat-card"><div class="label">Orders / Ordered Vendor (O/V)</div><div class="value small">${overall.ordersPerOrderedVendor.toFixed(1)}</div><div class="sub">${fmt(overall.orderedVendorCount)} vendors placed at least 1 order</div></div>` : ''}
    </div>
    ${overall.allCitiesShare === undefined ? '<div class="section-note">"Order Share (M4O/All Cities)" and O/V are only available for the unfiltered (All) Vendor Type view.</div>' : ''}
    ${DATA.m41Engagement?.month ? `<div class="section-note">M41 Eng: ${escapeHtml(DATA.m41Engagement.month)} monthly snapshot. Highly Engaged is defined by the source; legacy Moderate/Low/No Order segments and vendor-level thresholds are unavailable.</div>` : ''}
    <div class="section-title">Ordered vs. Unordered</div>
    <div class="stat-row">
      <div class="stat-card seg-a"><div class="label">Vendors Ordered</div><div class="value small">${fmt(orderedV.ordered)}<span class="pct-tag">${pct1(orderedV.ordered_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Vendors Unordered</div><div class="value small">${fmt(orderedV.unordered)}<span class="pct-tag">${pct1(orderedV.unordered_pct)}</span></div></div>
      <div class="stat-card seg-a"><div class="label">Packs Ordered</div><div class="value small">${fmt(orderedP.ordered)}<span class="pct-tag">${pct1(orderedP.ordered_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Packs Unordered</div><div class="value small">${fmt(orderedP.unordered)}<span class="pct-tag">${pct1(orderedP.unordered_pct)}</span></div></div>
    </div>
    <div class="section-note">A pack is "ordered" if its vendor received at least one Meal4One order in the selected window. (Ordered/Unordered totals are not affected by the Vendor Type filter.)</div>
    ${os.byVendorType ? `
    <div class="section-title">M4O Orders by Vendor Type</div>
    <div class="section-note">Source: the main data sheet's per-vendor order columns, which cover every vendor type — unlike the Order sheet above (Restaurant only), which is why the rest of this tab has no Cafe/Juice/Non-Food breakdown. There's no platform order total for these types here, so only M4O order counts are shown, not a market-share %.</div>
    <div class="table-wrap" style="margin-bottom:22px">
      <table>
        <thead><tr><th>Vendor Type</th><th>Vendors</th><th>Ordered Vendors (MTD)</th><th>M4O Orders (Yesterday)</th><th>M4O Orders (MTD)</th></tr></thead>
        <tbody>
          ${['Restaurant','Cafe','Juice','Non-Food'].filter(t => os.byVendorType[t]).map(t => {
            const v = os.byVendorType[t];
            return `<tr>
            <td>${escapeHtml(t)}</td>
            <td style="font-family:var(--mono)">${fmt(v.vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.orderedVendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.ordersYesterday)}</td>
            <td style="font-family:var(--mono); font-weight:600">${fmt(v.ordersMtd)}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>` : ''}
    <div class="chart-row">
      <div class="chart-box"><h3>M4O Orders by City</h3><canvas id="m41ByCityChart"></canvas></div>
      <div class="chart-box"><h3>Vendor Engagement, by City</h3><canvas id="shareByCityChart"></canvas></div>
    </div>
    <div class="section-title">Cities (${orderWindow === 'yesterday' ? 'Yesterday' : 'Month to Date'})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>City</th><th>Vendors</th><th>M4O Orders</th><th>Platform Orders (M4O vendors)</th><th>O/V</th><th>Order Share (M4O Cities)</th><th>Vendor Engagement</th></tr></thead>
        <tbody>
          ${cities.map(([city,v,vendorCount]) => {
            const cdata = os.byCity[city];
            const win = orderWindow === 'yesterday' ? cdata.yesterday : cdata.mtd;
            return `<tr class="clickable" data-action="os-city" data-city="${escapeAttr(city)}">
            <td>${escapeHtml(city)}</td>
            <td>${fmt(vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.m41Orders)}</td>
            <td style="font-family:var(--mono)">${fmt(v.platformOrders)}</td>
            <td style="font-family:var(--mono)">${win.ordersPerOrderedVendor !== undefined ? win.ordersPerOrderedVendor.toFixed(1) : '—'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${win.m4oCitiesShare !== null && win.m4oCitiesShare !== undefined ? shareToPct(win.m4oCitiesShare) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${v.platformOrders ? shareToPct(v.m41Orders/v.platformOrders) : '—'}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    ${DATA.m41Engagement?.month ? `<div class="section-note">M41 Eng: ${escapeHtml(DATA.m41Engagement.month)} monthly snapshot. Highly Engaged is defined by the source; legacy Moderate/Low/No Order segments and vendor-level thresholds are unavailable.</div>` : ''}
    <div class="section-title">Ordered vs. Unordered</div>
    <div class="stat-row">
      <div class="stat-card seg-a"><div class="label">Vendors Ordered</div><div class="value small">${fmt(orderedV.ordered)}<span class="pct-tag">${pct1(orderedV.ordered_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Vendors Unordered</div><div class="value small">${fmt(orderedV.unordered)}<span class="pct-tag">${pct1(orderedV.unordered_pct)}</span></div></div>
      <div class="stat-card seg-a"><div class="label">Packs Ordered</div><div class="value small">${fmt(orderedP.ordered)}<span class="pct-tag">${pct1(orderedP.ordered_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Packs Unordered</div><div class="value small">${fmt(orderedP.unordered)}<span class="pct-tag">${pct1(orderedP.unordered_pct)}</span></div></div>
    </div>
    <div class="section-note">A pack is "ordered" if its vendor received at least one Meal4One order in the selected window. (Ordered/Unordered totals are not affected by the Vendor Type filter.)</div>
    ${os.byVendorType ? `
    <div class="section-title">M4O Orders by Vendor Type</div>
    <div class="section-note">Source: the main data sheet's per-vendor order columns, which cover every vendor type — unlike the Order sheet above (Restaurant only), which is why the rest of this tab has no Cafe/Juice/Non-Food breakdown. There's no platform order total for these types here, so only M4O order counts are shown, not a market-share %.</div>
    <div class="table-wrap" style="margin-bottom:22px">
      <table>
        <thead><tr><th>Vendor Type</th><th>Vendors</th><th>Ordered Vendors (MTD)</th><th>M4O Orders (Yesterday)</th><th>M4O Orders (MTD)</th></tr></thead>
        <tbody>
          ${['Restaurant','Cafe','Juice','Non-Food'].filter(t => os.byVendorType[t]).map(t => {
            const v = os.byVendorType[t];
            return `<tr>
            <td>${escapeHtml(t)}</td>
            <td style="font-family:var(--mono)">${fmt(v.vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.orderedVendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.ordersYesterday)}</td>
            <td style="font-family:var(--mono); font-weight:600">${fmt(v.ordersMtd)}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>` : ''}
    <div class="chart-row">
      <div class="chart-box"><h3>M4O Orders by City</h3><canvas id="m41ByCityChart"></canvas></div>
      <div class="chart-box"><h3>Vendor Engagement, by City</h3><canvas id="shareByCityChart"></canvas></div>
    </div>
    <div class="section-title">Cities (${orderWindow === 'yesterday' ? 'Yesterday' : 'Month to Date'})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>City</th><th>Vendors</th><th>M4O Orders</th><th>Platform Orders (M4O vendors)</th><th>O/V</th><th>Order Share (M4O Cities)</th><th>Vendor Engagement</th></tr></thead>
        <tbody>
          ${cities.map(([city,v,vendorCount]) => {
            const cdata = os.byCity[city];
            const win = orderWindow === 'yesterday' ? cdata.yesterday : cdata.mtd;
            return `<tr class="clickable" data-action="os-city" data-city="${escapeAttr(city)}">
            <td>${escapeHtml(city)}</td>
            <td>${fmt(vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.m41Orders)}</td>
            <td style="font-family:var(--mono)">${fmt(v.platformOrders)}</td>
            <td style="font-family:var(--mono)">${win.ordersPerOrderedVendor !== undefined ? win.ordersPerOrderedVendor.toFixed(1) : '—'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${win.m4oCitiesShare !== null && win.m4oCitiesShare !== undefined ? shareToPct(win.m4oCitiesShare) : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--accent); font-weight:600">${v.platformOrders ? shareToPct(v.m41Orders/v.platformOrders) : '—'}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    ${DATA.m41Engagement?.month ? `
    <div class="section-title">M41 Eng by City — ${escapeHtml(DATA.m41Engagement.month)}</div>
    <div class="section-note">Monthly source-defined Highly Order Engaged vendor rate; Secure Order Share = Secure M41 Orders / Total M41 Orders. This is not the previous 30-day engagement segmentation.</div>
    <div class="table-wrap"><table>
      <thead><tr><th>City</th><th>Group</th><th>Vendors</th><th>Highly Engaged</th><th>Highly Engaged Rate</th><th>M41 Orders</th><th>Secure Orders</th><th>Secure Share</th></tr></thead>
      <tbody>${Object.entries(DATA.m41Engagement.byCity).flatMap(([city,groups])=>Object.values(groups).map(v=>`
        <tr><td>${escapeHtml(city)}</td><td>${escapeHtml(v.group)}</td><td>${fmt(v.total)}</td><td>${fmt(v.highly)}</td>
        <td>${v.rate===null?'—':shareToPct(v.rate)}</td><td>${fmt(v.m41Orders)}</td><td>${fmt(v.secureOrders)}</td>
        <td>${v.secureShare===null?'—':shareToPct(v.secureShare)}</td></tr>`)).join('')}</tbody>
    </table></div>` : ''}`;
}

function renderOrderShareCityDrill(city){
  const os = DATA.orderShare;
  const cdata = os.byCity[city];
  const win = orderWindow;
  const filtered = superTypeFilter !== 'all';

  let cityWin, areas;
  if(!filtered){
    cityWin = win === 'yesterday' ? cdata.yesterday : cdata.mtd;
    areas = Object.entries(cdata.areas)
      .map(([area, adata]) => [area, win === 'yesterday' ? adata.yesterday : adata.mtd, adata.vendorCount])
      .sort((a,b)=> b[1].m41Orders - a[1].m41Orders);
  } else {
    const field = win === 'yesterday' ? { m41:'m41Y', plat:'platY' } : { m41:'m41Mtd', plat:'platMtd' };
    areas = Object.entries(cdata.areas).map(([area, adata]) => {
      const matched = adata.rows.filter(matchesSuperType);
      const m41 = matched.reduce((s,r)=>s+r[field.m41],0);
      const plat = matched.reduce((s,r)=>s+r[field.plat],0);
      return [area, { m41Orders:m41, platformOrders:plat }, matched.length];
    }).filter(([,,vc]) => vc > 0).sort((a,b)=> b[1].m41Orders - a[1].m41Orders);
    const totalM41 = areas.reduce((s,[,v])=>s+v.m41Orders,0);
    const totalPlat = areas.reduce((s,[,v])=>s+v.platformOrders,0);
    cityWin = { m41Orders: totalM41, platformOrders: totalPlat };
  }

  return `
    ${breadcrumb(['All Cities', city], ['os-city-null'])}
    <div class="flex-between">
      <div class="breadcrumb" style="margin-bottom:0">Order share window</div>
      <div class="toggle-group">
        <div class="toggle-btn ${win==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${win==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="stat-row">
      <div class="stat-card"><div class="label">M4O Orders</div><div class="value">${fmt(cityWin.m41Orders)}</div></div>
      <div class="stat-card"><div class="label">Platform Orders (M4O vendors)</div><div class="value">${fmt(cityWin.platformOrders)}</div></div>
      <div class="stat-card accent"><div class="label">Vendor Engagement</div><div class="value">${cityWin.platformOrders ? shareToPct(cityWin.m41Orders/cityWin.platformOrders) : '—'}</div></div>
      ${cityWin.m4oCitiesShare !== undefined ? `<div class="stat-card seg-b"><div class="label">Order Share (M4O Cities)</div><div class="value">${cityWin.m4oCitiesShare!==null?shareToPct(cityWin.m4oCitiesShare):'<span class="dim">—</span>'}</div></div>` : ''}
      ${cityWin.ordersPerOrderedVendor !== undefined ? `<div class="stat-card"><div class="label">Orders / Ordered Vendor (O/V)</div><div class="value small">${cityWin.ordersPerOrderedVendor.toFixed(1)}</div><div class="sub">${fmt(cityWin.orderedVendorCount)} vendors ordered</div></div>` : ''}
    </div>
    ${cityWin.m4oCitiesShare === undefined ? '<div class="section-note">"Order Share (M4O Cities)" and O/V are only available for the unfiltered (All) Vendor Type view.</div>' : ''}
    <div class="section-title">Marketing Areas (${areas.length})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Area</th><th>Vendors</th><th>M4O Orders</th><th>Platform Orders (M4O vendors)</th><th>O/V</th><th>Share of City's M4O Orders</th><th>M4O Share of Total Platform Orders (Area)</th></tr></thead>
        <tbody>
          ${areas.map(([area,v,vendorCount]) => `<tr>
            <td>${escapeHtml(area)}</td>
            <td>${fmt(vendorCount)}</td>
            <td style="font-family:var(--mono)">${fmt(v.m41Orders)}</td>
            <td style="font-family:var(--mono)">${fmt(v.platformOrders)}</td>
            <td style="font-family:var(--mono)">${v.ordersPerOrderedVendor !== undefined ? v.ordersPerOrderedVendor.toFixed(1) : '—'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${cityWin.m41Orders ? shareToPct(v.m41Orders/cityWin.m41Orders) : '—'}</td>
            <td style="font-family:var(--mono); color:var(--purple)">${v.areaM4OShare !== undefined ? shareToPct(v.areaM4OShare) : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="section-note">"Share of City's M4O Orders" = this area's Meal4One orders ÷ the city's total Meal4One orders. "M4O Share of Total Platform Orders (Area)" = this area's Meal4One orders ÷ all platform orders in that area (M4O and non-M4O vendors combined).</div>`;
}

/* ============================================================
   MODULE 5: COVERAGE MODEL (live, includes "All Cities")
   ============================================================ */
/* ============================================================
   MODULE: KITCHEN (dedicated view of Kitchen==1 vendors/packs)
   ============================================================ */
function renderKitchen(){
  const k = DATA.kitchen;
  if(!k){
    return `<div class="empty-state">No Kitchen data available. Re-run <code>node update_dashboard.js</code> to generate it.</div>`;
  }
  const d = drill.kitchen;
  const o = k.overall;
  const nk = k.nonKitchenOverall;
  const win = orderWindow;

  if(!d.city){
    const cities = Object.entries(k.byCity).sort((a,b)=>b[1].vendorCount-a[1].vendorCount);
    const orders = win==='yesterday' ? 'ordersYesterday' : 'ordersMtd';
    const platform = win==='yesterday' ? 'platformOrdersYesterday' : 'platformOrdersMtd';
    const m4oShare = win==='yesterday' ? 'm4oShareYesterday' : 'm4oShareMtd';
    const shareOfAll = win==='yesterday' ? 'shareOfAllM4OYesterday' : 'shareOfAllM4OMtd';
    const totalVendors = o.vendorCount + nk.vendorCount;
    const totalPacks = o.packCount + nk.packCount;
    return `
      ${breadcrumb(['All Cities'])}
      <div class="section-note">Kitchen vendors (Kitchen == 1) have a structurally different cost/discount model from regular vendors — this tab compares them directly against Non-Kitchen vendors.</div>
      <div class="flex-between">
        <div class="section-title" style="margin:0">Kitchen vs. Non-Kitchen</div>
        <div class="toggle-group">
          <div class="toggle-btn ${win==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
          <div class="toggle-btn ${win==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
        </div>
      </div>
      <div class="table-wrap" style="margin-bottom:22px">
        <table>
          <thead><tr><th>Metric</th><th style="color:var(--purple)">Kitchen</th><th>Non-Kitchen</th></tr></thead>
          <tbody>
            <tr><td>Vendors</td><td style="font-family:var(--mono)">${fmt(o.vendorCount)} <span class="dim">(${pct1(o.vendorCount/totalVendors*100)})</span></td><td style="font-family:var(--mono)">${fmt(nk.vendorCount)} <span class="dim">(${pct1(nk.vendorCount/totalVendors*100)})</span></td></tr>
            <tr><td>Packs</td><td style="font-family:var(--mono)">${fmt(o.packCount)} <span class="dim">(${pct1(o.packCount/totalPacks*100)})</span></td><td style="font-family:var(--mono)">${fmt(nk.packCount)} <span class="dim">(${pct1(nk.packCount/totalPacks*100)})</span></td></tr>
            <tr><td>Avg Rate</td><td style="font-family:var(--mono); color:var(--accent)">${o.avgRate.toFixed(2)}</td><td style="font-family:var(--mono); color:var(--accent)">${nk.avgRate.toFixed(2)}</td></tr>
            <tr><td>Rated Packs</td><td style="font-family:var(--mono)">${fmt(o.ratedPackCount)}</td><td style="font-family:var(--mono)">${fmt(nk.ratedPackCount)}</td></tr>
            <tr><td>Avg Snapp Discount</td><td>${o.avgSnappDiscountToman !== null ? toman(o.avgSnappDiscountToman) : '<span class="dim">N/A — see note below</span>'}</td><td style="font-family:var(--mono); color:var(--accent)">${toman(nk.avgSnappDiscountToman)}</td></tr>
            <tr><td>M4O Orders (${win==='yesterday'?'Yesterday':'MTD'})</td><td style="font-family:var(--mono)">${fmt(o[orders])}</td><td style="font-family:var(--mono)">${fmt(nk[orders])}</td></tr>
            <tr><td>Platform Orders (${win==='yesterday'?'Yesterday':'MTD'})</td><td style="font-family:var(--mono)">${fmt(o[platform])}</td><td style="font-family:var(--mono)">${fmt(nk[platform])}</td></tr>
            <tr><td>Vendor Engagement</td><td style="font-family:var(--mono); color:var(--purple)">${shareToPct(o[m4oShare])}</td><td style="font-family:var(--mono); color:var(--purple)">${shareToPct(nk[m4oShare])}</td></tr>
            <tr><td>Share of ALL M4O Orders (project-wide)</td><td style="font-family:var(--mono); color:var(--seg-b)">${shareToPct(o[shareOfAll])}</td><td style="font-family:var(--mono); color:var(--seg-b)">${shareToPct(nk[shareOfAll])}</td></tr>
            ${DATA.impression ? `<tr><td>Share of Total Impressions (yesterday)</td><td style="font-family:var(--mono); color:var(--purple)">${pct1(DATA.impression.overall.kitchenTotal_pct)}</td><td style="font-family:var(--mono); color:var(--purple)">${pct1(DATA.impression.overall.nonKitchenTotal_pct)}</td></tr>` : ''}
            ${DATA.cpoBudget && DATA.cpoBudget.overall.kitchen ? `<tr><td>Total Budget (MTD)</td><td style="font-family:var(--mono)">${tomanCompact(DATA.cpoBudget.overall.kitchen.total.totalBudget)} <span class="dim">(${pct1(DATA.cpoBudget.overall.kitchen.total.totalBudget_pct)})</span></td><td style="font-family:var(--mono)">${tomanCompact(DATA.cpoBudget.overall.nonKitchen.total.totalBudget)} <span class="dim">(${pct1(DATA.cpoBudget.overall.nonKitchen.total.totalBudget_pct)})</span></td></tr>
            <tr><td>CPO (MTD)</td><td style="font-family:var(--mono); color:var(--accent)">${DATA.cpoBudget.overall.kitchen.total.cpo!==null?tomanCompact(DATA.cpoBudget.overall.kitchen.total.cpo):'<span class="dim">—</span>'}</td><td style="font-family:var(--mono); color:var(--accent)">${DATA.cpoBudget.overall.nonKitchen.total.cpo!==null?tomanCompact(DATA.cpoBudget.overall.nonKitchen.total.cpo):'<span class="dim">—</span>'}</td></tr>` : ''}
            ${cpoKitchenSummaryRows()}
          </tbody>
        </table>
      </div>
      <div class="section-note">"Avg Snapp Discount" for Kitchen is N/A here because Kitchen packs use a structurally different pricing/discount model than regular packs — averaging them together (or even as a separate like-for-like average) isn't a meaningful comparison. See the README for details. The current CPO source reports Non-Kitchen only, so Kitchen cost cannot be inferred.${!DATA.impression || !DATA.cpoBudget ? ' Impression/Budget rows above need node update_dashboard.js re-run to appear.' : ''}</div>
      <div class="section-title">Kitchen Cities</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => `<div class="list-card" data-action="kt-city" data-city="${escapeAttr(city)}">
          <div class="name">${escapeHtml(city)}</div>
          <div class="row"><span>Kitchen vendors</span><b>${fmt(v.vendorCount)}</b></div>
          <div class="row"><span>Kitchen packs</span><b>${fmt(v.packCount)}</b></div>
        </div>`).join('')}
      </div>`;
  }

  if(d.city && !d.area){
    const cdata = k.byCity[d.city];
    const areas = Object.entries(cdata.areas).sort((a,b)=>b[1].vendorCount-a[1].vendorCount);
    return `
      ${breadcrumb(['All Cities', d.city], ['kt-city-null'])}
      <div class="stat-row">
        <div class="stat-card purple"><div class="label">Kitchen Vendors</div><div class="value">${fmt(cdata.vendorCount)}</div></div>
        <div class="stat-card purple"><div class="label">Kitchen Packs</div><div class="value">${fmt(cdata.packCount)}</div></div>
      </div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => `<div class="list-card" data-action="kt-area" data-area="${escapeAttr(area)}">
          <div class="name">${escapeHtml(area)}</div>
          <div class="row"><span>Kitchen vendors</span><b>${fmt(v.vendorCount)}</b></div>
          <div class="row"><span>Kitchen packs</span><b>${fmt(v.packCount)}</b></div>
        </div>`).join('')}
      </div>`;
  }

  const adata = k.byCity[d.city].areas[d.area];
  const vendors = [...adata.vendors].sort((a,b)=> (win==='yesterday'?b.ordersYesterday-a.ordersYesterday:b.ordersMtd-a.ordersMtd));
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['kt-city-null', 'kt-area-null'])}
    <div class="flex-between">
      <div class="section-title" style="margin:0">Vendors (${adata.vendorCount})</div>
      <div class="toggle-group">
        <div class="toggle-btn ${win==='yesterday'?'active':''}" data-window="yesterday">Yesterday</div>
        <div class="toggle-btn ${win==='mtd'?'active':''}" data-window="mtd">Month to Date</div>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Vendor</th><th>Segment</th><th>Packs</th><th>Avg Rate</th><th>M4O Orders</th><th>Platform Orders</th><th>M4O Share</th></tr></thead>
        <tbody>
          ${vendors.map(v => {
            const orders = win==='yesterday' ? v.ordersYesterday : v.ordersMtd;
            const platform = win==='yesterday' ? v.platformOrdersYesterday : v.platformOrdersMtd;
            const share = win==='yesterday' ? v.m4oShareYesterday : v.m4oShareMtd;
            return `<tr>
            <td>${escapeHtml(v.name)}</td>
            <td><span class="badge seg-${escapeAttr(v.segment)}">${escapeHtml(v.segment)}</span></td>
            <td>${fmt(v.packCount)}</td>
            <td>${v.avgRate !== null ? v.avgRate.toFixed(2) : '<span class="dim">No rating</span>'}</td>
            <td style="font-family:var(--mono)">${fmt(orders)}</td>
            <td style="font-family:var(--mono)">${fmt(platform)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${share !== null ? shareToPct(share) : '<span class="dim">—</span>'}</td>
          </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

/* ============================================================
   MODULE: CPO BUDGET (month-to-date, Gregorian month, updated daily)
   ============================================================ */
const CPO_SEGMENT_COLORS = { Kitchen:'#B389F2', TopCritical:'#FF5A36', Critical:'#F2B84B', Other:'#4C8CFF' };

// Derived here from subsidyBudget / m4oOrders (present at every level) so it
// also works on data files exported before this metric existed.
function subsidyCpo(m){ return m.m4oOrders ? m.subsidyBudget / m.m4oOrders : null; }

// The CPO Budget tab reports Non-Kitchen vendors only: Kitchen vendors are
// dropped from every numerator AND every denominator (budget shares, order
// shares, CPOs). Rebuilt here from the per-vendor rows, so the Overview and
// Kitchen tabs keep using the all-vendor figures from update_dashboard.js.
let cpoNkCache = null, cpoNkCacheFor = null;
function cpoNonKitchen(){
  const src = DATA.cpoBudget;
  if(!src) return null;
  if(src.sourceSchema === 'city_group_summary_v2') return src;
  if(cpoNkCacheFor === src) return cpoNkCache;
  const vendorsOf = (areas) => Object.values(areas).flatMap(a => a.vendors.filter(v => !v.kitchen));
  const all = Object.values(src.byCity).flatMap(c => vendorsOf(c.areas));
  const sum = (rows, k) => rows.reduce((s,r) => s + (r[k]||0), 0);
  const pctOf = (n, d) => d ? Math.round(n/d*1000)/10 : 0;
  function metrics(rows, ref){
    const subsidyBudget = sum(rows,'subsidyBudget'), freeDeliveryBudget = sum(rows,'freeDeliveryBudget');
    const totalBudget = sum(rows,'totalBudget'), m4oOrders = sum(rows,'m4oOrders'), totalSold = sum(rows,'totalSold');
    ref = ref || { totalBudget, m4oOrders };
    return {
      vendorCount: rows.length, subsidyBudget, freeDeliveryBudget, totalBudget, m4oOrders, totalSold,
      subsidyBudget_pct: pctOf(subsidyBudget, ref.totalBudget),
      freeDeliveryBudget_pct: pctOf(freeDeliveryBudget, ref.totalBudget),
      totalBudget_pct: pctOf(totalBudget, ref.totalBudget),
      m4oOrders_pct: pctOf(m4oOrders, ref.m4oOrders),
      cpo: m4oOrders ? totalBudget / m4oOrders : null,
      freeDeliveryCpo: m4oOrders ? freeDeliveryBudget / m4oOrders : null,
    };
  }
  const total = metrics(all);
  const ref = { totalBudget: total.totalBudget, m4oOrders: total.m4oOrders };
  const segOf = (vc) => vc === 'TopCritical' ? 'TopCritical' : vc === 'Critical' ? 'Critical' : 'Other';
  const bySegment = {};
  for(const key of ['TopCritical','Critical','Other']){
    const rows = all.filter(v => segOf(v.vendorClass) === key);
    if(rows.length) bySegment[key] = metrics(rows, ref);
  }
  const byCity = {};
  for(const [city, c] of Object.entries(src.byCity)){
    const areas = {};
    for(const [area, a] of Object.entries(c.areas)){
      const vendors = a.vendors.filter(v => !v.kitchen);
      if(vendors.length) areas[area] = { ...metrics(vendors, ref), vendors };
    }
    const cityVendors = vendorsOf(c.areas);
    if(cityVendors.length) byCity[city] = { ...metrics(cityVendors, ref), areas };
  }
  cpoNkCache = { overall:{ all: total, nonKitchen:{ total, bySegment } }, byCity };
  cpoNkCacheFor = src;
  return cpoNkCache;
}

function cpoRow(label, m){
  return `<tr>
    <td>${escapeHtml(label)}</td>
    <td style="font-family:var(--mono)">${fmt(m.vendorCount)}</td>
    <td style="font-family:var(--mono)">${tomanCompact(m.subsidyBudget)}<span class="pct-tag">${pct1(m.subsidyBudget_pct)}</span></td>
    <td style="font-family:var(--mono)">${tomanCompact(m.freeDeliveryBudget)}<span class="pct-tag">${pct1(m.freeDeliveryBudget_pct)}</span></td>
    <td style="font-family:var(--mono); font-weight:600">${tomanCompact(m.totalBudget)}<span class="pct-tag">${pct1(m.totalBudget_pct)}</span></td>
    <td style="font-family:var(--mono)">${fmt(m.m4oOrders)}<span class="pct-tag">${pct1(m.m4oOrders_pct)}</span></td>
    <td style="font-family:var(--mono)">${fmt(m.totalSold)}</td>
    <td style="font-family:var(--mono); color:var(--accent)">${m.cpo!==null ? tomanCompact(m.cpo) : '<span class="dim">—</span>'}</td>
    <td style="font-family:var(--mono); color:var(--seg-b)">${m.freeDeliveryCpo!==null ? tomanCompact(m.freeDeliveryCpo) : '<span class="dim">—</span>'}</td>
    <td style="font-family:var(--mono); color:var(--purple)">${subsidyCpo(m)!==null ? tomanCompact(subsidyCpo(m)) : '<span class="dim">—</span>'}</td>
  </tr>`;
}

function renderCpoBudget(){
  const cpo = cpoNonKitchen();
  if(!cpo){
    return `<div class="empty-state">No CPO Budget data available. Re-run <code>node update_dashboard.js</code> to generate it.</div>`;
  }
  if(cpo.sourceSchema === 'city_group_summary_v2') return renderCpoBudgetSummary(cpo);
  const d = drill.cpoBudget;

  if(!d.city){
    const nk = cpo.overall.nonKitchen;
    const seg = nk.bySegment;
    const cities = Object.entries(cpo.byCity).sort((a,b)=>b[1].totalBudget-a[1].totalBudget);
    return `
      ${breadcrumb(['All Cities'])}
      <div class="section-note">Non-Kitchen vendors only — Kitchen vendors are excluded from every figure on this tab, numerators and denominators alike (see the Kitchen tab for them). Month-to-date (Gregorian calendar month, updated daily). Every budget figure shows its share of the Non-Kitchen total budget next to it.</div>
      <div class="stat-row">
        <div class="stat-card accent"><div class="label">Total Budget</div><div class="value">${tomanCompact(cpo.overall.all.totalBudget)}</div></div>
        <div class="stat-card"><div class="label">Subsidy Budget</div><div class="value small">${tomanCompact(cpo.overall.all.subsidyBudget)}<span class="pct-tag">${pct1(cpo.overall.all.subsidyBudget_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Free Delivery Budget</div><div class="value small">${tomanCompact(cpo.overall.all.freeDeliveryBudget)}<span class="pct-tag">${pct1(cpo.overall.all.freeDeliveryBudget_pct)}</span></div></div>
        <div class="stat-card"><div class="label">CPO</div><div class="value small">${cpo.overall.all.cpo!==null?tomanCompact(cpo.overall.all.cpo):'—'}</div></div>
        <div class="stat-card seg-b"><div class="label">Free Delivery CPO</div><div class="value small">${cpo.overall.all.freeDeliveryCpo!==null?tomanCompact(cpo.overall.all.freeDeliveryCpo):'—'}</div></div>
        <div class="stat-card purple"><div class="label">Subsidy CPO</div><div class="value small">${subsidyCpo(cpo.overall.all)!==null?tomanCompact(subsidyCpo(cpo.overall.all)):'—'}</div></div>
      </div>
      <div class="section-note">CPO = Total Budget ÷ M4O Orders. Free Delivery CPO = Free Delivery Budget ÷ M4O Orders. Subsidy CPO = Subsidy Budget ÷ M4O Orders. Total Budget is exactly Subsidy + Free Delivery, so CPO = Subsidy CPO + Free Delivery CPO.</div>
      <div class="chart-row">
        <div class="chart-box"><h3>Total Budget by Segment</h3><canvas id="cpoSegmentChart"></canvas></div>
        <div class="chart-box"><h3>Total Budget by City</h3><canvas id="cpoCityChart"></canvas></div>
      </div>
      <div class="chart-row">
        <div class="chart-box"><h3>M4O Order Share by Segment</h3><canvas id="cpoSegmentOrdersChart"></canvas></div>
        <div class="chart-box"><h3>M4O Order Share by City</h3><canvas id="cpoCityOrdersChart"></canvas></div>
      </div>
      <div class="section-title">By Segment</div>
      <div class="section-note">Three buckets: Top Critical, Critical, and Other (Important + Ordinary).</div>
      <div class="table-wrap" style="margin-bottom:22px">
        <table>
          <thead><tr><th>Segment</th><th>Vendors</th><th>Subsidy Budget</th><th>Free Delivery Budget</th><th>Total Budget</th><th>M4O Orders</th><th>Total Sold</th><th>CPO</th><th>Free Delivery CPO</th><th>Subsidy CPO</th></tr></thead>
          <tbody>
            ${cpoRow('Top Critical', seg.TopCritical || {vendorCount:0,subsidyBudget:0,freeDeliveryBudget:0,totalBudget:0,m4oOrders:0,totalSold:0,subsidyBudget_pct:0,freeDeliveryBudget_pct:0,totalBudget_pct:0,m4oOrders_pct:0,cpo:null,freeDeliveryCpo:null})}
            ${cpoRow('Critical', seg.Critical || {vendorCount:0,subsidyBudget:0,freeDeliveryBudget:0,totalBudget:0,m4oOrders:0,totalSold:0,subsidyBudget_pct:0,freeDeliveryBudget_pct:0,totalBudget_pct:0,m4oOrders_pct:0,cpo:null,freeDeliveryCpo:null})}
            ${cpoRow('Other (Important + Ordinary)', seg.Other || {vendorCount:0,subsidyBudget:0,freeDeliveryBudget:0,totalBudget:0,m4oOrders:0,totalSold:0,subsidyBudget_pct:0,freeDeliveryBudget_pct:0,totalBudget_pct:0,m4oOrders_pct:0,cpo:null,freeDeliveryCpo:null})}
            ${cpoRow('Total (Non-Kitchen)', nk.total)}
          </tbody>
        </table>
      </div>
      <div class="section-title">Cities &amp; Marketing Areas</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => cpoCityCard(city,v)).join('')}
      </div>`;
  }

  if(d.city && !d.area){
    const cdata = cpo.byCity[d.city];
    const areas = Object.entries(cdata.areas).sort((a,b)=>b[1].totalBudget-a[1].totalBudget);
    return `
      ${breadcrumb(['All Cities', d.city], ['cpo-city-null', null])}
      <div class="stat-row">
        <div class="stat-card accent"><div class="label">Total Budget</div><div class="value">${tomanCompact(cdata.totalBudget)}<span class="pct-tag">${pct1(cdata.totalBudget_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Subsidy Budget</div><div class="value small">${tomanCompact(cdata.subsidyBudget)}<span class="pct-tag">${pct1(cdata.subsidyBudget_pct)}</span></div></div>
        <div class="stat-card"><div class="label">Free Delivery Budget</div><div class="value small">${tomanCompact(cdata.freeDeliveryBudget)}<span class="pct-tag">${pct1(cdata.freeDeliveryBudget_pct)}</span></div></div>
        <div class="stat-card"><div class="label">CPO</div><div class="value small">${cdata.cpo!==null?tomanCompact(cdata.cpo):'—'}</div></div>
        <div class="stat-card seg-b"><div class="label">Free Delivery CPO</div><div class="value small">${cdata.freeDeliveryCpo!==null?tomanCompact(cdata.freeDeliveryCpo):'—'}</div></div>
        <div class="stat-card purple"><div class="label">Subsidy CPO</div><div class="value small">${subsidyCpo(cdata)!==null?tomanCompact(subsidyCpo(cdata)):'—'}</div></div>
      </div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => cpoAreaCard(area,v)).join('')}
      </div>`;
  }

  const adata = cpo.byCity[d.city].areas[d.area];
  const vendors = [...adata.vendors].sort((a,b)=> b.totalBudget - a.totalBudget);
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['cpo-city-null', 'cpo-area-null', null])}
    <div class="stat-row">
      <div class="stat-card accent"><div class="label">Total Budget</div><div class="value">${tomanCompact(adata.totalBudget)}<span class="pct-tag">${pct1(adata.totalBudget_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Subsidy Budget</div><div class="value small">${tomanCompact(adata.subsidyBudget)}<span class="pct-tag">${pct1(adata.subsidyBudget_pct)}</span></div></div>
      <div class="stat-card"><div class="label">Free Delivery Budget</div><div class="value small">${tomanCompact(adata.freeDeliveryBudget)}<span class="pct-tag">${pct1(adata.freeDeliveryBudget_pct)}</span></div></div>
      <div class="stat-card"><div class="label">CPO</div><div class="value small">${adata.cpo!==null?tomanCompact(adata.cpo):'—'}</div></div>
    </div>
    <input class="search-box" id="cpoVendorSearch" placeholder="Filter vendors by name…">
    <div class="table-wrap">
      <table id="cpoVendorTable">
        <thead><tr><th>Vendor</th><th>Vendor Class</th><th>Tier</th><th>New Class</th><th>M4O Orders</th><th>Total Sold</th><th>Total Budget</th><th>CPO</th><th>Free Delivery CPO</th><th>Subsidy CPO</th></tr></thead>
        <tbody>
          ${vendors.map(v => `<tr data-name="${escapeHtml(v.name.toLowerCase())}">
            <td>${escapeHtml(v.name)}</td>
            <td><span class="badge vc-${escapeAttr((v.vendorClass||'Unknown').replace(' ',''))}">${escapeHtml(v.vendorClass)}</span></td>
            <td><span class="badge seg-${escapeAttr(v.vendorTier)}">${escapeHtml(v.vendorTier)}</span></td>
            <td>${escapeHtml(v.newVendorClass)}</td>
            <td style="font-family:var(--mono)">${fmt(v.m4oOrders)}</td>
            <td style="font-family:var(--mono)">${fmt(v.totalSold)}</td>
            <td style="font-family:var(--mono); font-weight:600">${tomanCompact(v.totalBudget)}</td>
            <td style="font-family:var(--mono); color:var(--accent)">${v.cpo!==null?tomanCompact(v.cpo):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--seg-b)">${v.freeDeliveryCpo!==null?tomanCompact(v.freeDeliveryCpo):'<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono); color:var(--purple)">${subsidyCpo(v)!==null?tomanCompact(subsidyCpo(v)):'<span class="dim">—</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function cpoCityCard(city, v){
  return `<div class="list-card" data-action="cpo-city" data-city="${escapeAttr(city)}">
    <div class="name">${escapeHtml(city)}</div>
    <div class="row"><span>Total budget</span><b>${tomanCompact(v.totalBudget)}<span class="pct">${pct1(v.totalBudget_pct)}</span></b></div>
    <div class="row"><span>M4O orders</span><b>${fmt(v.m4oOrders)}<span class="pct">${pct1(v.m4oOrders_pct)}</span></b></div>
    <div class="row"><span>CPO</span><b style="color:var(--accent)">${v.cpo!==null?tomanCompact(v.cpo):'—'}</b></div>
    <div class="row"><span>Vendors</span><b>${fmt(v.vendorCount)}</b></div>
  </div>`;
}
function cpoAreaCard(area, v){
  return `<div class="list-card" data-action="cpo-area" data-area="${escapeAttr(area)}">
    <div class="name">${escapeHtml(area)}</div>
    <div class="row"><span>Total budget</span><b>${tomanCompact(v.totalBudget)}<span class="pct">${pct1(v.totalBudget_pct)}</span></b></div>
    <div class="row"><span>M4O orders</span><b>${fmt(v.m4oOrders)}<span class="pct">${pct1(v.m4oOrders_pct)}</span></b></div>
    <div class="row"><span>CPO</span><b style="color:var(--accent)">${v.cpo!==null?tomanCompact(v.cpo):'—'}</b></div>
  </div>`;
}

function renderCoverageModel(){
  const cm = DATA.coverageModel || { cityCoverage:{}, coverageResult:{} };
  const cityNames = Object.keys(cm.cityCoverage || {});
  if(!cityNames.length){
    return `<div class="empty-state">No Coverage Model data available.<br>Check that COVERAGE_SPREADSHEET_ID is set in update_dashboard.js.</div>`;
  }
  const d = drill.coverageModel;

  // Sort with "All Cities" first
  const sortedCities = [...cityNames].sort((a,b) => a === 'All Cities' ? -1 : b === 'All Cities' ? 1 : 0);

  if(!d.city){
    return `
      ${breadcrumb(['All Cities'])}
      <div class="section-note">Coverage model scores are read live from a separate Google Sheet, alongside the main data sheet.</div>
      <div class="section-title">Cities</div>
      <div class="card-grid">
        ${sortedCities.map(city => coverageCityCard(city, cm.cityCoverage[city])).join('')}
      </div>`;
  }

  const cityData = cm.cityCoverage[d.city];
  const areaData = (cm.coverageResult && cm.coverageResult[d.city]) || {};
  const allScope = cityData['All Areas'];
  const topScope = cityData['Top Areas'];
  const areas = Object.entries(areaData).sort((a,b)=> (b[1].totalUsers||0) - (a[1].totalUsers||0));

  return `
    ${breadcrumb(['All Cities', d.city], ['cm-city-null'])}
    <div class="chart-row">
      ${coverageScopeCard('All Marketing Areas', allScope)}
      ${coverageScopeCard('Top Marketing Areas', topScope)}
    </div>
    ${areas.length ? `
    <div class="section-title">Coverage by Marketing Area (${areas.length})</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Area</th><th>Status</th><th>Total Users</th><th>Elite</th><th>Healthy</th><th>Moderate</th><th>Low</th><th>Clusters</th><th>Avg Products/Cluster</th><th>Avg Super/Cluster</th></tr></thead>
        <tbody>
          ${areas.map(([area,v]) => `<tr>
            <td>${escapeHtml(area)}</td>
            <td><span class="badge status-${escapeAttr(v.status)}">${escapeHtml(v.status)}</span></td>
            <td style="font-family:var(--mono)">${fmt(v.totalUsers)}</td>
            <td>${fmt(v.elite.users)} <span class="dim">(${v.elite.pct}%)</span></td>
            <td>${fmt(v.healthy.users)} <span class="dim">(${v.healthy.pct}%)</span></td>
            <td>${fmt(v.moderate.users)} <span class="dim">(${v.moderate.pct}%)</span></td>
            <td>${fmt(v.low.users)} <span class="dim">(${v.low.pct}%)</span></td>
            <td>${fmt(v.totalClusters)}</td>
            <td>${v.avgProductsPerCluster.toFixed(1)}</td>
            <td>${v.avgSuperPerCluster.toFixed(1)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>` : `<div class="section-note">No per-area breakdown available for this selection.</div>`}`;
}

function coverageCityCard(city, scopes){
  const all = scopes['All Areas'];
  if(!all) return '';
  return `<div class="list-card" data-action="cm-city" data-city="${escapeAttr(city)}">
    <div class="name">${escapeHtml(city)} ${all.status ? `<span class="badge status-${escapeAttr(all.status)}" style="margin-left:6px">${escapeHtml(all.status)}</span>` : ''}</div>
    <div class="row"><span>Total users</span><b>${fmt(all.totalUsers)}</b></div>
    <div class="row"><span>Elite</span><b style="color:${STATUS_COLORS.Elite}">${all.elite.pct}%</b></div>
    <div class="row"><span>Healthy</span><b style="color:${STATUS_COLORS.Healthy}">${all.healthy.pct}%</b></div>
    <div class="row"><span>Moderate</span><b style="color:${STATUS_COLORS.Moderate}">${all.moderate.pct}%</b></div>
  </div>`;
}
function coverageScopeCard(title, scope){
  if(!scope) return `<div class="chart-box"><h3>${title}</h3><div class="empty-state" style="padding:20px">No data</div></div>`;
  return `<div class="chart-box">
    <h3>${escapeHtml(title)} ${scope.status ? `<span class="badge status-${escapeAttr(scope.status)}" style="margin-left:6px">${escapeHtml(scope.status)}</span>` : ''}</h3>
    <div style="font-size:12px; color:var(--text-faint); margin-bottom:14px">Total users: <b style="color:var(--text); font-family:var(--mono)">${fmt(scope.totalUsers)}</b></div>
    ${progressRow('Elite', scope.elite.pct, STATUS_COLORS.Elite)}
    ${progressRow('Healthy', scope.healthy.pct, STATUS_COLORS.Healthy)}
    ${progressRow('Moderate', scope.moderate.pct, STATUS_COLORS.Moderate)}
  </div>`;
}
function progressRow(label, value, color){
  return `<div class="progress-row">
    <div class="plabel">${label}</div>
    <div class="ptrack"><div class="pfill" style="width:${value}%; background:${color}"></div></div>
    <div class="pval">${value}%</div>
  </div>`;
}

/* ============================================================
   MODULE: DELIVERY (avg. M4O visibility radius by hour, per day)
   ============================================================ */
function deliveryDateSelector(dlAll){
  return `<select id="deliveryDateSelect" style="padding:8px 12px; background:var(--panel-2); border:1px solid var(--border); border-radius:8px; color:var(--text); font-size:13px; font-family:var(--mono)">
    ${[...dlAll.dates].reverse().map(dt => `<option value="${escapeAttr(dt)}" ${dt===deliveryDate?'selected':''}>${escapeHtml(dt)}</option>`).join('')}
  </select>`;
}

function renderDelivery(){
  const dlAll = DATA.delivery;
  if(!dlAll || !dlAll.dates || !dlAll.dates.length){
    return `<div class="empty-state">No Delivery data available. Set DELIVERY_SPREADSHEET_ID in config.local.js, share the sheet with the service account, then re-run <code>node update_dashboard.js</code>.</div>`;
  }
  if(!deliveryDate || !dlAll.byDate[deliveryDate]) deliveryDate = dlAll.dates[dlAll.dates.length - 1];
  const dl = dlAll.byDate[deliveryDate];
  const d = drill.delivery;

  const dateBar = `<div class="flex-between">
    <div class="section-note" style="margin:0">Maximum radius (km) M4O vendors were shown at, snapshotted through the day. Hover the chart for the value at each time. Pick a day:</div>
    ${deliveryDateSelector(dlAll)}
  </div>`;

  if(!d.city){
    const cities = Object.entries(dl.byCity).sort((a,b)=> b[1].vendorCount - a[1].vendorCount);
    return `
      ${breadcrumb(['All Cities'])}
      ${dateBar}
      <div class="chart-box"><h3>Average Radius by Hour — All Cities (${escapeHtml(deliveryDate)})</h3><canvas id="deliveryTimeChart"></canvas></div>
      <div class="section-title">Cities (${cities.length})</div>
      <div class="card-grid">
        ${cities.map(([city,v]) => `<div class="list-card" data-action="dl-city" data-city="${escapeAttr(city)}">
          <div class="name">${escapeHtml(city)}</div>
          <div class="row"><span>Vendors tracked</span><b>${fmt(v.vendorCount)}</b></div>
        </div>`).join('')}
      </div>`;
  }

  const cdata = dl.byCity[d.city];
  if(!cdata){
    return `<div class="empty-state">No Delivery data for ${escapeHtml(d.city)} on ${escapeHtml(deliveryDate)}.</div>`;
  }

  if(!d.area){
    const areas = Object.entries(cdata.areas).sort((a,b)=> b[1].vendorCount - a[1].vendorCount);
    return `
      ${breadcrumb(['All Cities', d.city], ['dl-city-null'])}
      ${dateBar}
      <div class="chart-box"><h3>Average Radius by Hour — ${escapeHtml(d.city)} (${escapeHtml(deliveryDate)})</h3><canvas id="deliveryTimeChart"></canvas></div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="card-grid">
        ${areas.map(([area,v]) => `<div class="list-card" data-action="dl-area" data-area="${escapeAttr(area)}">
          <div class="name">${escapeHtml(area)}</div>
          <div class="row"><span>Vendors tracked</span><b>${fmt(v.vendorCount)}</b></div>
        </div>`).join('')}
      </div>`;
  }

  const adata = cdata.areas[d.area];
  if(!adata){
    return `<div class="empty-state">No Delivery data for ${escapeHtml(d.area)} on ${escapeHtml(deliveryDate)}.</div>`;
  }

  if(!d.vendorId){
    const vendors = [...adata.vendors].sort((a,b)=> (a.name||'').localeCompare(b.name||''));
    return `
      ${breadcrumb(['All Cities', d.city, d.area], ['dl-city-null', 'dl-area-null'])}
      ${dateBar}
      <div class="chart-box"><h3>Average Radius by Hour — ${escapeHtml(d.area)} (${escapeHtml(deliveryDate)})</h3><canvas id="deliveryTimeChart"></canvas></div>
      <input class="search-box" id="deliveryVendorSearch" placeholder="Filter vendors by name…">
      <div class="table-wrap">
        <table id="deliveryVendorTable">
          <thead><tr><th>Vendor</th></tr></thead>
          <tbody>
            ${vendors.map(v => `<tr class="clickable" data-name="${escapeHtml((v.name||'').toLowerCase())}" data-action="dl-vendor" data-vendor-id="${escapeAttr(v.id)}">
              <td>${escapeHtml(v.name || 'Unknown')}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  const vendor = adata.vendors.find(v => String(v.id) === String(d.vendorId));
  if(!vendor){
    return `<div class="empty-state">Vendor not found.</div>`;
  }
  return `
    ${breadcrumb(['All Cities', d.city, d.area, vendor.name || 'Vendor'], ['dl-city-null', 'dl-area-null', 'dl-vendor-null'])}
    ${dateBar}
    <div class="chart-box"><h3>Average Radius by Hour — ${escapeHtml(vendor.name || 'Vendor')} (${escapeHtml(deliveryDate)})</h3><canvas id="deliveryTimeChart"></canvas></div>`;
}

/* ============================================================
   MODULE: COVERAGE HISTORY (daily area-coverage snapshots)
   ============================================================ */
let covHistScope = 'all'; // 'all' | 'top'
let covHistRange = 30;    // days back from the latest snapshot; 0 = everything kept
const COV_KEYS = ['Elite','Healthy','Moderate','Low'];

function covHistDateIdx(ch){
  if(!covHistRange) return ch.dates.map((_,i)=>i);
  const last = Date.parse(ch.dates[ch.dates.length-1]);
  const cutoff = last - covHistRange*86400000;
  return ch.dates.map((d,i)=>[d,i]).filter(([d]) => Date.parse(d) >= cutoff).map(([,i])=>i);
}
function firstNonNull(arr, idx){ for(const i of idx) if(arr[i]) return arr[i]; return null; }
function lastNonNull(arr, idx){ for(let k=idx.length-1;k>=0;k--) if(arr[idx[k]]) return arr[idx[k]]; return null; }
// Area-level arrays are [status, users, E%, H%, M%, L%]; city/all aggregates are {users, pct:[E,H,M,L], areaStatus}.
function covPct(x){ return !x ? null : Array.isArray(x) ? x.slice(2,6) : x.pct; }
function covDelta(now, then, i, invert){
  if(!now || !then) return '';
  const d = Math.round((covPct(now)[i] - covPct(then)[i])*10)/10;
  if(!d) return ` <span class="dim">(±0)</span>`;
  const good = invert ? d < 0 : d > 0;
  return ` <span style="color:${good?'var(--seg-a)':'var(--deal-weak)'}">(${d>0?'+':''}${d.toFixed(1)})</span>`;
}
function covHistSeries(){
  const ch = DATA.coverageHistory, d = drill.coverageHistory;
  if(d.city && d.area){ const a = ch.cities[d.city] && ch.cities[d.city].areas[d.area]; return a ? a.days : []; }
  if(d.city){ const c = ch.cities[d.city]; return c ? c[covHistScope] : []; }
  return ch.allCities[covHistScope];
}

function renderCoverageHistory(){
  const ch = DATA.coverageHistory;
  if(!ch || !ch.dates || !ch.dates.length){
    return `<div class="empty-state">No Coverage history available. Set COVERAGE_HISTORY_SPREADSHEET_ID in config.local.js, share the sheet with the service account, then re-run <code>node update_dashboard.js</code>.</div>`;
  }
  const d = drill.coverageHistory;
  const idx = covHistDateIdx(ch);
  const fromDate = ch.dates[idx[0]], toDate = ch.dates[idx[idx.length-1]];
  const controls = `<div class="flex-between">
    <div class="section-note" style="margin:0">Share of users by coverage level, per daily snapshot (${idx.length} snapshot${idx.length===1?'':'s'}, ${escapeHtml(fromDate)} → ${escapeHtml(toDate)}). Changes in brackets are percentage points vs the first snapshot in range. Hover the charts for each day's values.</div>
    <div style="display:flex; gap:8px; flex-wrap:wrap">
      ${d.area ? '' : `<div class="toggle-group">
        <div class="toggle-btn ${covHistScope==='all'?'active':''}" data-chscope="all">All Areas</div>
        <div class="toggle-btn ${covHistScope==='top'?'active':''}" data-chscope="top">Top Areas</div>
      </div>`}
      <div class="toggle-group">
        ${[[7,'7D'],[14,'14D'],[30,'30D'],[0,'All']].map(([n,l]) => `<div class="toggle-btn ${covHistRange===n?'active':''}" data-chrange="${n}">${l}</div>`).join('')}
      </div>
    </div>
  </div>`;

  const statCards = (series) => {
    const now = lastNonNull(series, idx), then = firstNonNull(series, idx);
    if(!now) return `<div class="section-note">No data for this selection in the chosen range.</div>`;
    const p = covPct(now);
    const users = Array.isArray(now) ? now[1] : now.users;
    return `<div class="stat-row">
      <div class="stat-card"><div class="label">Users</div><div class="value small">${fmt(users)}</div></div>
      ${COV_KEYS.map((k,i) => `<div class="stat-card"><div class="label">${k}</div><div class="value small" style="color:${STATUS_COLORS[k]}">${p[i].toFixed(1)}%</div><div class="sub">${covDelta(now, then, i, i>=2).trim() || '&nbsp;'}</div></div>`).join('')}
    </div>`;
  };

  if(!d.city){
    const cities = Object.entries(ch.cities).map(([city,c]) => {
      const s = c[covHistScope];
      return { city, now:lastNonNull(s, idx), then:firstNonNull(s, idx) };
    }).filter(r => r.now).sort((a,b)=> b.now.users - a.now.users);
    return `
      ${breadcrumb(['All Cities'])}
      ${controls}
      ${statCards(ch.allCities[covHistScope])}
      <div class="chart-row">
        <div class="chart-box"><h3>User Coverage Mix — All Cities</h3><canvas id="covHistPctChart"></canvas></div>
        <div class="chart-box"><h3>Marketing Areas by Status</h3><canvas id="covHistStatusChart"></canvas></div>
      </div>
      <div class="section-title">Cities (${cities.length})</div>
      <div class="table-wrap"><table>
        <thead><tr><th>City</th><th>Users</th>${COV_KEYS.map(k=>`<th>${k} %</th>`).join('')}<th>Areas E / H / M / L</th></tr></thead>
        <tbody>
          ${cities.map(r => `<tr class="clickable" data-action="ch-city" data-city="${escapeAttr(r.city)}">
            <td>${escapeHtml(r.city)}</td>
            <td style="font-family:var(--mono)">${fmt(r.now.users)}</td>
            ${COV_KEYS.map((k,i)=>`<td>${r.now.pct[i].toFixed(1)}%${covDelta(r.now, r.then, i, i>=2)}</td>`).join('')}
            <td style="font-family:var(--mono)">${r.now.areaStatus.join(' / ')}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  }

  const c = ch.cities[d.city];
  if(!c) return `<div class="empty-state">No Coverage history for ${escapeHtml(d.city)}.</div>`;

  if(!d.area){
    const areas = Object.entries(c.areas)
      .filter(([,a]) => covHistScope==='all' || a.top)
      .map(([area,a]) => ({ area, top:a.top, now:lastNonNull(a.days, idx), then:firstNonNull(a.days, idx) }))
      .filter(r => r.now).sort((a,b)=> b.now[1] - a.now[1]);
    return `
      ${breadcrumb(['All Cities', d.city], ['ch-city-null'])}
      ${controls}
      ${statCards(c[covHistScope])}
      <div class="chart-row">
        <div class="chart-box"><h3>User Coverage Mix — ${escapeHtml(d.city)}</h3><canvas id="covHistPctChart"></canvas></div>
        <div class="chart-box"><h3>Marketing Areas by Status</h3><canvas id="covHistStatusChart"></canvas></div>
      </div>
      <div class="section-title">Marketing Areas (${areas.length})</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Area</th><th>Status (${escapeHtml(fromDate)} → ${escapeHtml(toDate)})</th><th>Users</th>${COV_KEYS.map(k=>`<th>${k} %</th>`).join('')}</tr></thead>
        <tbody>
          ${areas.map(r => `<tr class="clickable" data-action="ch-area" data-area="${escapeAttr(r.area)}">
            <td>${escapeHtml(r.area)}${r.top?' <span class="badge tc">Top</span>':''}</td>
            <td>${r.then && r.then[0]!==r.now[0] ? `<span class="badge status-${escapeAttr(r.then[0])}">${escapeHtml(r.then[0])}</span> → ` : ''}<span class="badge status-${escapeAttr(r.now[0])}">${escapeHtml(r.now[0])}</span></td>
            <td style="font-family:var(--mono)">${fmt(r.now[1])}</td>
            ${COV_KEYS.map((k,i)=>`<td>${r.now[2+i].toFixed(1)}%${covDelta(r.now, r.then, i, i>=2)}</td>`).join('')}
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  }

  const a = c.areas[d.area];
  if(!a) return `<div class="empty-state">No Coverage history for ${escapeHtml(d.area)}.</div>`;
  const days = idx.filter(i => a.days[i]).reverse();
  return `
    ${breadcrumb(['All Cities', d.city, d.area], ['ch-city-null', 'ch-area-null'])}
    ${controls}
    ${statCards(a.days)}
    <div class="chart-box" style="margin-bottom:22px"><h3>User Coverage Mix — ${escapeHtml(d.area)}</h3><canvas id="covHistPctChart"></canvas></div>
    <div class="section-title">Daily Snapshots (${days.length})</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Status</th><th>Users</th>${COV_KEYS.map(k=>`<th>${k} %</th>`).join('')}</tr></thead>
      <tbody>
        ${days.map(i => { const x = a.days[i]; return `<tr>
          <td style="font-family:var(--mono)">${escapeHtml(ch.dates[i])}</td>
          <td><span class="badge status-${escapeAttr(x[0])}">${escapeHtml(x[0])}</span></td>
          <td style="font-family:var(--mono)">${fmt(x[1])}</td>
          ${COV_KEYS.map((k,j)=>`<td>${x[2+j].toFixed(1)}%</td>`).join('')}
        </tr>`; }).join('')}
      </tbody>
    </table></div>`;
}

function drawCoverageHistoryCharts(gridColor){
  const ch = DATA.coverageHistory;
  if(!ch || !ch.dates) return;
  const idx = covHistDateIdx(ch);
  const series = covHistSeries();
  const labels = idx.map(i => ch.dates[i].slice(5));
  const ctx1 = document.getElementById('covHistPctChart');
  if(ctx1){
    charts.covHistPctChart = new Chart(ctx1, {
      type:'line',
      data:{ labels, datasets: COV_KEYS.map((k,j) => ({
        label:k, data: idx.map(i => { const p = covPct(series[i]); return p ? p[j] : null; }),
        borderColor:STATUS_COLORS[k], backgroundColor:STATUS_COLORS[k], tension:.25, pointRadius:2, spanGaps:true,
      })) },
      options:{ interaction:{mode:'index', intersect:false},
        plugins:{ legend:{ labels:{ color:'#8B96A8', boxWidth:10 } }, tooltip:{ callbacks:{ label:(c)=>`${c.dataset.label}: ${c.parsed.y.toFixed(1)}%` } } },
        scales:{ x:{grid:{display:false}}, y:{grid:{color:gridColor}, min:0, max:100, ticks:{ callback:(v)=>v+'%' }} } }
    });
  }
  const ctx2 = document.getElementById('covHistStatusChart');
  if(ctx2){
    charts.covHistStatusChart = new Chart(ctx2, {
      type:'bar',
      data:{ labels, datasets: COV_KEYS.map((k,j) => ({
        label:k, data: idx.map(i => series[i] ? series[i].areaStatus[j] : null), backgroundColor:STATUS_COLORS[k],
      })) },
      options:{ interaction:{mode:'index', intersect:false},
        plugins:{ legend:{ labels:{ color:'#8B96A8', boxWidth:10 } } },
        scales:{ x:{stacked:true, grid:{display:false}}, y:{stacked:true, grid:{color:gridColor}, title:{display:true,text:'areas'}} } }
    });
  }
}

/* ============================================================
   MODULE: LEAD TRACKING (how many of the month's leads got Done in Jira)
   ============================================================ */
let leadsMonth = null;
const leadsCities = new Set(); // empty = all cities
let leadsDrillCity = null;      // city whose lead list is open
let leadsCityExport = null;     // the city table as last rendered, for Excel export
let leadsStatusFilter = 'all';  // 'all' | 'done' | 'notdone'
const LEAD_CLASS_ORDER = { TopCritical:0, Critical:1, Important:2, Ordinary:3 };

function leadStatusCell(v){
  if(v.done){
    const why = v.doneStatus ? (v.doneStatus === 'Done' ? 'Jira' : 'Jira · ' + v.doneStatus)
      : v.activePack ? 'MainData · Active pack' : v.ordersMtd > 0 ? 'MainData · Orders MTD' : '';
    return `<span class="badge seg-A">Done</span>${why ? ` <span class="dim">${escapeHtml(why)}</span>` : ''}`;
  }
  if(v.jiraStatus) return `<span class="badge seg-C">${escapeHtml(v.jiraStatus)}</span>`;
  return `<span class="badge seg-Unknown">No Jira issue</span>`;
}
function leadListSection(vs){
  if(vs.length && vs[0].cls === undefined){
    return `<div class="section-note">The lead list needs fresh data — re-run <code>node update_dashboard.js</code>.</div>`;
  }
  const shown = vs.filter(v => leadsStatusFilter === 'all' || (leadsStatusFilter === 'done' ? v.done : !v.done))
    .sort((a,b) => (b.done - a.done) || ((LEAD_CLASS_ORDER[a.cls] ?? 9) - (LEAD_CLASS_ORDER[b.cls] ?? 9)) || a.name.localeCompare(b.name));
  const nDone = vs.filter(v => v.done).length;
  return `
    <div class="flex-between">
      <div class="section-title" style="margin:0">Leads (${fmt(shown.length)})</div>
      <div class="toggle-group">
        <div class="toggle-btn ${leadsStatusFilter==='all'?'active':''}" data-leadstatus="all">All ${fmt(vs.length)}</div>
        <div class="toggle-btn ${leadsStatusFilter==='done'?'active':''}" data-leadstatus="done">Done ${fmt(nDone)}</div>
        <div class="toggle-btn ${leadsStatusFilter==='notdone'?'active':''}" data-leadstatus="notdone">Not Done ${fmt(vs.length - nDone)}</div>
      </div>
    </div>
    <input class="search-box" id="leadsListSearch" placeholder="Filter by vendor name, ID, area or Jira key…">
    <div class="table-wrap">
      <table id="leadsListTable">
        <thead><tr><th>Vendor</th><th>Area</th><th>Vendor Class</th><th>Tier</th><th>Status</th><th>Latest Jira Issue</th><th>Orders MTD</th></tr></thead>
        <tbody>
          ${shown.map(v => `<tr data-name="${escapeAttr([v.name, v.id, v.area, v.jiraKey].join(' ').toLowerCase())}">
            <td>${escapeHtml(v.name)} <span class="dim">${escapeHtml(v.id)}</span></td>
            <td>${escapeHtml(v.area || '—')}</td>
            <td><span class="badge vc-${escapeAttr(v.cls)}">${escapeHtml(v.cls)}</span></td>
            <td><span class="badge seg-${escapeAttr(v.tier==='—'?'Unknown':v.tier)}">${escapeHtml(v.tier)}</span></td>
            <td>${leadStatusCell(v)}</td>
            <td>${v.jiraKey ? `${escapeHtml(v.jiraStatus)} <span class="dim">${escapeHtml(v.jiraKey)}</span>` : '<span class="dim">—</span>'}</td>
            <td style="font-family:var(--mono)">${v.ordersMtd ? fmt(v.ordersMtd) : '<span class="dim">0</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function leadsMonthData(){
  const L = DATA.leads;
  if(!leadsMonth || !L.byMonth[leadsMonth]) leadsMonth = L.months[L.months.length-1];
  return L.byMonth[leadsMonth];
}
function doneRateCell(done, total){
  const p = total ? done/total*100 : 0;
  return `<div style="display:flex; align-items:center; gap:10px; min-width:160px">
    <div style="flex:1; height:8px; background:var(--panel-2); border-radius:4px; overflow:hidden"><div style="height:100%; border-radius:4px; width:${Math.min(p,100)}%; background:var(--seg-a)"></div></div>
    <b style="font-family:var(--mono); min-width:48px; text-align:right">${pct1(p)}</b>
  </div>`;
}

let leadV3Sort = 'gap';
function renderLeadTrackingV2(L){
  if(!L.jiraSource) return '<div class="empty-state">Lead Tracking unavailable: '+escapeHtml(L.jiraError||'Daily Jira file not loaded')+'. Put Lead_Tracking_Inputs.xlsx and the newest Daily Jira export beside update_dashboard.js, then run refresh-dashboard.bat.</div>';
  if(L.logicVersion!==3 || !L.inputSource) return '<div class="empty-state">Lead Tracking requires a fresh local-input refresh. The existing encrypted data predates the corrected calculation rules. Put Lead_Tracking_Inputs.xlsx and Daily beside update_dashboard.js, then run refresh-dashboard.bat.</div>';
  const n=v=>fmt(v||0), esc=escapeHtml;
  const pct=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—';
  const gap=r=>Math.max(0,r.target-r.covered);
  const ratio=r=>r.target?r.covered/r.target:-1;
  const progress=(r,plain=false)=>{
    if(!r.target) return '<div class="lt-progress-na">No target · '+n(r.covered)+' covered</div>';
    const full=Math.min(100,Math.max(0,r.covered/r.target*100));
    const first=plain?0:Math.min(full,Math.max(0,r.nowCovered/r.target*100));
    return '<div class="lt-progress" role="img" aria-label="'+esc(pct(r.covered,r.target)+' achievement; '+(plain?'':pct(r.nowCovered,r.target)+' Target Now'))+'"><span class="lt-now" style="width:'+first+'%"></span><span class="lt-other" style="width:'+(full-first)+'%"></span></div>';
  };
  const cell=v=>'<td>'+esc(v)+'</td>';
  const heads=a=>'<thead><tr>'+a.map(v=>'<th>'+esc(v)+'</th>').join('')+'</tr></thead>';
  const pools=['Anchor','Super'].filter(p=>L.groups[p]);
  const all={target:0,covered:0,nowCovered:0,qc:0,eligible:0};
  for(const pool of pools)for(const k of Object.keys(all))all[k]+=L.groups[pool].total[k]||0;
  const card=(label,r)=>'<article class="lt-summary-card"><div class="lt-kpi-label">'+esc(label)+'</div><div class="lt-kpi-number">'+pct(r.covered,r.target)+'</div><div class="lt-sub">'+n(r.covered)+' / '+n(r.target)+' packs · '+n(gap(r))+' remaining'+(r.covered>r.target?' · '+n(r.covered-r.target)+' over target':'')+'</div>'+progress(r)+'<div class="lt-breakdown"><span><b>'+n(r.nowCovered)+'</b> Target Now</span><span><b>'+n(r.covered-r.nowCovered)+'</b> other leads</span></div><div class="lt-sub">Target Now: '+pct(r.nowCovered,r.target)+' of target · '+pct(r.nowCovered,r.covered)+' of coverage</div></article>';
  const options=[['gap','Largest remaining target'],['achievement','Highest achievement'],['low','Lowest achievement'],['target','Largest target']];
  const sortRows=rows=>[...rows].sort((a,b)=>{
    if(leadV3Sort==='achievement')return ratio(b)-ratio(a)||b.target-a.target;
    if(leadV3Sort==='low')return (a.target?ratio(a):Infinity)-(b.target?ratio(b):Infinity)||b.target-a.target;
    if(leadV3Sort==='target')return b.target-a.target||gap(b)-gap(a);
    return gap(b)-gap(a)||b.target-a.target;
  });
  const exportRows=[['Pool','City','Target','QC & Beyond','Valid Anchor','Target Covered','Achievement','Anchor Share','Area Capped','Review','Target Now QC+','Target Now Valid Anchor','Target Now Covered','Target Now Achievement','Target Now Share of Covered']];
  let result='<section class="lead-tracking-v3"><div class="lt-top"><div><h2>Lead Tracking</h2><div class="lt-sub">Local planning snapshot: '+esc(L.inputSource.snapshotDate||'not specified')+' · '+esc(L.inputSource.file)+'</div><div class="lt-sub">Daily: '+esc(L.jiraSource.file)+' · Latest Created: '+esc((L.jiraSource.latestCreated||'unknown').slice(0,10))+' · File modified: '+esc(L.jiraSource.modifiedAt||'unknown')+'</div></div><button id="leadsExportBtn" class="btn">Export city summary</button></div>';
  result+='<div class="lt-overview">'+card('Total progress',all)+pools.map(p=>card(p+' progress',L.groups[p].total)).join('')+'</div>';
  result+='<div class="lt-legend"><span><i class="lt-now"></i>Target Now</span><span><i class="lt-other"></i>Other leads</span><span><i class="lt-remaining"></i>Remaining target</span></div>';
  if(L.groups.Anchor){
    const t=L.groups.Anchor.total;
    result+='<h3>Anchor category progress</h3><div class="lt-category-grid">'+['Joojeh','Koobideh','Pizza','Other'].map((label,i)=>{
      const target=t.targets[i],covered=t[['j','k','p','o'][i]],r={target,covered,nowCovered:0};
      return '<div class="lt-category"><div class="lt-category-head"><b>'+label+'</b><strong>'+pct(covered,target)+'</strong></div><div class="lt-sub">'+n(covered)+' / '+n(target)+' · '+n(gap(r))+' remaining</div>'+progress(r,true)+'</div>';
    }).join('')+'</div>';
  }
  result+='<div class="lt-section-head"><h3>City performance</h3><label>Sort by <select id="leadV3Sort">'+options.map(([value,label])=>'<option value="'+value+'"'+(leadV3Sort===value?' selected':'')+'>'+label+'</option>').join('')+'</select></label></div>';
  for(const pool of pools){
    const g=L.groups[pool],t=g.total,isA=pool==='Anchor';
    result+='<h4>'+pool+' <span class="lt-sub">· '+n(t.qc)+' QC+ packs · '+(isA?n(t.eligible)+' Anchor eligible':pct(t.eligible,t.qc)+' Anchor share')+'</span></h4>';
    const cols=['City','Target','QC+','Covered','Progress','Remaining','Target Now covered',isA?'Valid Anchor':'Anchor Share'];
    const cityRow=r=>'<tr>'+cell(r.city)+cell(n(r.target))+cell(n(r.qc))+cell(n(r.covered))+'<td class="lt-progress-cell"><div class="lt-pct">'+pct(r.covered,r.target)+'</div>'+progress(r)+'</td>'+cell(n(gap(r)))+cell(n(r.nowCovered)+' ('+pct(r.nowCovered,r.target)+')')+cell(isA?n(r.eligible):pct(r.eligible,r.qc))+'</tr>';
    const sorted=sortRows(g.cities);
    result+='<div class="table-wrap lt-table"><table>'+heads(cols)+'<tbody>'+sorted.map(cityRow).join('')+cityRow({...t,city:'Total'})+'</tbody></table></div>';
    for(const r of [...g.cities,{...t,city:'Total'}])exportRows.push([pool,r.city,r.target,r.qc,r.eligible,r.covered,pct(r.covered,r.target),pct(r.eligible,r.qc),r.capped,r.review,r.nowQc,r.nowEligible,r.nowCovered,pct(r.nowCovered,r.target),pct(r.nowCovered,r.covered)]);
    result+='<details class="lt-areas"><summary>Marketing Area Detail — '+pool+'</summary>';
    for(const c of sorted){
      const areas=sortRows(g.areas.filter(a=>a.city===c.city));
      const areaCols=['Marketing Area','Area ID','Target','QC+','Covered','Progress','Remaining','Target Now covered',...(isA?['Joojeh','Koobideh','Pizza','Other','Valid Anchor']:['Anchor Share','Area Capped'])];
      result+='<details class="lt-city-detail"><summary>'+esc(c.city)+' · '+n(c.covered)+' / '+n(c.target)+' · '+pct(c.covered,c.target)+'</summary><div class="table-wrap lt-table"><table>'+heads(areaCols)+'<tbody>'+areas.map(a=>'<tr>'+cell(a.area)+cell(a.areaId)+cell(n(a.target))+cell(n(a.qc))+cell(n(a.covered))+'<td class="lt-progress-cell"><div class="lt-pct">'+pct(a.covered,a.target)+'</div>'+progress(a)+'</td>'+cell(n(gap(a)))+cell(n(a.nowCovered))+(isA?[a.j+'/'+a.targets[0],a.k+'/'+a.targets[1],a.p+'/'+a.targets[2],a.o+'/'+a.targets[3],n(a.eligible)].map(cell).join(''):[pct(a.eligible,a.qc),n(a.capped)].map(cell).join(''))+'</tr>').join('')+'</tbody></table></div></details>';
    }
    result+='</details>';
  }
  leadsCityExport={month:'Pack Progress',rows:exportRows};
  const w=L.warnings||{};
  result+='<details class="lt-areas"><summary>Methodology &amp; data quality</summary><div class="lt-method">QC and beyond; no Created Date filter. QC_Reject is historical only. Newest qualifying issue per normalized vendor/title. Anchor: category and area caps; remaining valid Anchor titles fill Other. Loghmeh, negini and single-skewer kebab count as Koobideh; single-skewer Joojeh remains Joojeh. Super: all QC+ titles count, regardless of category or area quotas; Area Capped is diagnostic. Target Now coverage is recalculated independently. Progress bars stop at 100%; the numeric metric can exceed 100% for Super.<br><br>Duplicates removed: '+n(w.duplicateTitles)+' · Conflicting vendors: '+n(w.conflictingVendors)+' · Missing area: '+n(w.missingArea)+' · Issues without valid titles: '+n(w.missingTitle)+' · Fifth-product segment without title: '+n(w.segmentWithoutTitle)+' · Target mismatches: '+n(w.targetMismatch)+'</div></details></section>';
  return result;
}

function renderLeads(){
  const L = DATA.leads;
  if(L && L.sourceSchema === 'pack_area_v2') return renderLeadTrackingV2(L);
  if(!L || !L.months || !L.months.length){
    return `<div class="empty-state">No Lead Tracking data available. Set LEADS_SPREADSHEET_ID in config.local.js, share the sheet with the service account, then re-run <code>node update_dashboard.js</code>.</div>`;
  }
  const M = leadsMonthData();
  const monthName = M.label.split(' ')[0];
  let vs = M.vendors;

  if(!L.jiraSource){
    return `
      ${breadcrumb([M.label])}
      <div class="empty-state" style="text-align:left">
        <b>The Daily Jira file wasn't used when this data was built, so Done can't be counted.</b><br><br>
        Reason: <code>${escapeHtml(L.jiraError || 'this data was built by an older version of update_dashboard.js — run it again')}</code><br><br>
        Put the Jira export in the same folder as <code>update_dashboard.js</code> and run <code>refresh-dashboard.bat</code> again.
        ${fmt(vs.length)} leads were found in the lead pool.
      </div>`;
  }

  // City filter (multi-select). Cities picked in another month that don't
  // exist in this one are simply ignored.
  const allCityCounts = new Map();
  for(const v of vs) allCityCounts.set(v.city, (allCityCounts.get(v.city) || 0) + 1);
  const picked = [...leadsCities].filter(c => allCityCounts.has(c));
  const filterOn = picked.length > 0;
  const cityBar = `<div class="filter-bar">
    <span class="flabel">City</span>
    <span class="filter-chip ${filterOn?'':'active'}" data-leadcity="__all__">All</span>
    ${[...allCityCounts.entries()].sort((a,b) => b[1]-a[1]).map(([c,n]) => `<span class="filter-chip ${leadsCities.has(c)?'active':''}" data-leadcity="${escapeAttr(c)}">${escapeHtml(c)} <span style="opacity:.6">${fmt(n)}</span></span>`).join('')}
  </div>`;
  if(leadsDrillCity && !allCityCounts.has(leadsDrillCity)) leadsDrillCity = null;
  const drillCity = leadsDrillCity;
  if(drillCity) vs = vs.filter(v => v.city === drillCity);
  else if(filterOn) vs = vs.filter(v => leadsCities.has(v.city));

  const done = vs.filter(v => v.done).length;
  const doneOrders = vs.filter(v => v.done).reduce((s,v) => s + (v.ordersMtd || 0), 0);
  const hasOrders = vs.some(v => v.ordersMtd !== undefined);
  const viaJira = vs.filter(v => v.jiraDone).length;
  const viaMainOnly = vs.filter(v => v.mainDone && !v.jiraDone).length;
  const doneBefore = vs.filter(v => v.doneBefore).length;
  const notInJira = vs.filter(v => !v.inJira).length;
  const byCity = new Map();
  for(const v of vs){
    if(!byCity.has(v.city)) byCity.set(v.city, { leads:0, done:0, orders:0 });
    const c = byCity.get(v.city); c.leads++; if(v.done){ c.done++; c.orders += v.ordersMtd || 0; }
  }
  const cities = [...byCity.entries()].sort((a,b) => b[1].leads - a[1].leads);
  const js = L.jiraSource;
  const T = M.targets || null;
  // With a city filter, the target is the sum of the picked cities' targets.
  const totalTarget = !T ? null : drillCity ? (T[drillCity] ?? null) : filterOn ? picked.reduce((s,c) => s + (T[c] || 0), 0) : T.__total__;
  const achCell = (doneN, target) => target ? doneRateCell(doneN, target) : '<span class="dim">—</span>';
  // Same rows as the city table below (respects the city filter), as numbers.
  {
    const head = ['City', 'Leads', ...(T?['Vendor Target']:[]), 'Done', ...(hasOrders?['Orders MTD (Done)']:[]), 'Conversion', ...(T?['Target Achieved']:[])];
    const row = (name, leads, target, doneN, orders) => [name, leads, ...(T?[target ?? null]:[]), doneN, ...(hasOrders?[orders]:[]),
      { v: leads ? doneN/leads : null, fmt:'pct' }, ...(T?[{ v: target ? doneN/target : null, fmt:'pct' }]:[])];
    leadsCityExport = {
      month: M.label,
      rows: [head, ...cities.map(([city,c]) => row(city, c.leads, T ? T[city] : null, c.done, c.orders)), row(filterOn ? `Total (${picked.length} cities)` : 'Total', vs.length, totalTarget, done, doneOrders)],
    };
  }

  return `
    ${drillCity ? breadcrumb([M.label, drillCity], ['ld-city-null']) : breadcrumb([M.label])}
    <div class="flex-between">
      <div class="section-note" style="margin:0">A lead from the <b>Lead Pool (${escapeHtml(monthName)})</b> sheet tab is <b>Done</b> if it has a Jira issue created in ${escapeHtml(monthName)} or later in Done, Content QC, Discount &amp; Coupon or Pack Freezing — <b>or</b> an active pack (Activity 1, not deleted) or M4O orders this month in MainData. Jira file: <b>${escapeHtml(js.file)}</b> (saved ${escapeHtml(js.modifiedAt.slice(0,16).replace('T',' '))} UTC).</div>
      ${L.months.length > 1 ? `<select id="leadsMonthSelect" style="padding:8px 12px; background:var(--panel-2); border:1px solid var(--border); border-radius:8px; color:var(--text); font-size:13px">
        ${[...L.months].reverse().map(k => `<option value="${escapeAttr(k)}" ${k===leadsMonth?'selected':''}>${escapeHtml(L.byMonth[k].label)}</option>`).join('')}
      </select>` : ''}
    </div>
    ${drillCity ? '' : cityBar}
    <div class="stat-row">
      <div class="stat-card"><div class="label">Leads</div><div class="value">${fmt(vs.length)}</div></div>
      <div class="stat-card seg-a"><div class="label">Done</div><div class="value">${fmt(done)}</div><div class="sub">${fmt(viaJira)} via Jira · ${fmt(viaMainOnly)} via MainData only</div></div>
      ${hasOrders ? `<div class="stat-card purple"><div class="label">M4O Orders MTD (Done vendors)</div><div class="value">${fmt(doneOrders)}</div></div>` : ''}
      <div class="stat-card accent"><div class="label">Conversion (Done / Leads)</div><div class="value">${vs.length ? pct1(done/vs.length*100) : '—'}</div></div>
      ${T ? `<div class="stat-card"><div class="label">Total Vendor Target</div><div class="value">${fmt(totalTarget)}</div></div>
      <div class="stat-card seg-b"><div class="label">Target Achieved (Done / Target)</div><div class="value">${totalTarget ? pct1(done/totalTarget*100) : '—'}</div></div>` : ''}
    </div>
    ${doneBefore || notInJira ? `<div class="section-note">${doneBefore ? `${fmt(doneBefore)} more lead${doneBefore===1?' has':'s have'} a Done-stage Jira issue from before ${escapeHtml(monthName)} only (and nothing live in MainData) — not counted as Done.` : ''}${doneBefore && notInJira ? ' ' : ''}${notInJira ? `${fmt(notInJira)} lead${notInJira===1?' has':'s have'} no Jira issue at all.` : ''}</div>` : ''}
    ${drillCity ? leadListSection(vs) : `<div class="flex-between" style="margin-bottom:10px">
      <div class="section-title" style="margin:0">Cities</div>
      <button id="leadsExportBtn" class="toggle-btn" style="border:1px solid var(--border); background:var(--panel-2); cursor:pointer; font:inherit; font-size:12.5px; color:var(--text)">⬇ Export Excel</button>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>City</th><th>Leads</th>${T?'<th>Vendor Target</th>':''}<th>Done</th>${hasOrders?'<th>Orders MTD (Done)</th>':''}<th>Conversion</th>${T?'<th>Target Achieved</th>':''}</tr></thead>
        <tbody>
          ${cities.map(([city,c]) => `<tr class="clickable" data-action="ld-city" data-city="${escapeAttr(city)}">
            <td>${escapeHtml(city)}</td>
            <td style="font-family:var(--mono)">${fmt(c.leads)}</td>
            ${T ? `<td style="font-family:var(--mono)">${T[city] !== undefined ? fmt(T[city]) : '<span class="dim">—</span>'}</td>` : ''}
            <td style="font-family:var(--mono)">${fmt(c.done)}</td>
            ${hasOrders ? `<td style="font-family:var(--mono)">${fmt(c.orders)}</td>` : ''}
            <td>${doneRateCell(c.done, c.leads)}</td>
            ${T ? `<td>${achCell(c.done, T[city])}</td>` : ''}
          </tr>`).join('')}
          <tr style="font-weight:600">
            <td>Total${filterOn ? ` <span class="dim" style="font-weight:400">(${picked.length} cit${picked.length===1?'y':'ies'})</span>` : ''}</td>
            <td style="font-family:var(--mono)">${fmt(vs.length)}</td>
            ${T ? `<td style="font-family:var(--mono)">${fmt(totalTarget)}</td>` : ''}
            <td style="font-family:var(--mono)">${fmt(done)}</td>
            ${hasOrders ? `<td style="font-family:var(--mono)">${fmt(doneOrders)}</td>` : ''}
            <td>${doneRateCell(done, vs.length)}</td>
            ${T ? `<td>${achCell(done, totalTarget)}</td>` : ''}
          </tr>
        </tbody>
      </table>
    </div>`}`;
}

function attachCoverageHistoryLeadsHandlers(){
  document.querySelectorAll('[data-action="ch-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.coverageHistory.city = el.dataset.city; drill.coverageHistory.area = null; render(); });
  });
  document.querySelectorAll('[data-action="ch-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.coverageHistory.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-chscope]').forEach(el => {
    el.addEventListener('click', () => { covHistScope = el.dataset.chscope; render(); });
  });
  document.querySelectorAll('[data-chrange]').forEach(el => {
    el.addEventListener('click', () => { covHistRange = Number(el.dataset.chrange); render(); });
  });
  document.querySelectorAll('[data-leadcity]').forEach(el => {
    el.addEventListener('click', () => {
      const c = el.dataset.leadcity;
      if(c === '__all__') leadsCities.clear();
      else if(leadsCities.has(c)) leadsCities.delete(c);
      else leadsCities.add(c);
      render();
    });
  });
  document.querySelectorAll('[data-action="ld-city"]').forEach(el => {
    el.addEventListener('click', () => { leadsDrillCity = el.dataset.city; leadsStatusFilter = 'all'; render(); });
  });
  document.querySelectorAll('[data-leadstatus]').forEach(el => {
    el.addEventListener('click', () => { leadsStatusFilter = el.dataset.leadstatus; render(); });
  });
  const leadSort = document.getElementById('leadV3Sort');
  if(leadSort) leadSort.addEventListener('change', () => { leadV3Sort=leadSort.value; render(); });
  const exportBtn = document.getElementById('leadsExportBtn');
  if(exportBtn) exportBtn.addEventListener('click', () => {
    if(!leadsCityExport) return;
    const { month, rows } = leadsCityExport;
    const blob = buildXlsx(rows, { sheetName: 'Lead Tracking', boldRows: [0, rows.length-1], widths: rows[0].map((h,i) => i===0 ? 22 : 16) });
    const stamp = new Date().toISOString().slice(0,10);
    downloadBlob(blob, `Lead Tracking - ${month} - ${stamp}.xlsx`);
  });
  const leadsListSearch = document.getElementById('leadsListSearch');
  if(leadsListSearch) leadsListSearch.addEventListener('input', () => filterTable('leadsListTable', leadsListSearch.value));
  const monthSel = document.getElementById('leadsMonthSelect');
  if(monthSel) monthSel.addEventListener('change', () => { leadsMonth = monthSel.value; render(); });
}

/* ============================================================
   HANDLERS + BREADCRUMB
   ============================================================ */
function breadcrumb(labels, actions){
  return `<div class="breadcrumb">
    ${labels.map((l,i) => {
      const isLast = i === labels.length-1;
      const action = actions ? actions[i] : null;
      return (i>0 ? '<span class="crumb-sep">/</span>' : '') +
        `<span class="crumb ${isLast?'current':''}" ${action ? `data-crumb="${action}"` : ''}>${escapeHtml(l)}</span>`;
    }).join('')}
  </div>`;
}

function attachHandlers(){
  document.querySelectorAll('[data-action="ov-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.overview.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="vc-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.vendorCoverage.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="vc-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.vendorCoverage.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-action="vc-vendor"]').forEach(el => {
    el.addEventListener('click', () => { drill.vendorCoverage.vendorId = el.dataset.vendorId; render(); });
  });
  document.querySelectorAll('[data-action="pd-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.packDistribution.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="pd-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.packDistribution.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-action="rt-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.rating.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="cm-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.coverageModel.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="kt-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.kitchen.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="kt-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.kitchen.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-action="os-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.orderShare.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="imp-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.impression.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="imp-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.impression.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-impsort]').forEach(el => {
    el.addEventListener('click', () => { impressionConversionSort = el.dataset.impsort; render(); });
  });
  document.querySelectorAll('[data-action="cpo-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.cpoBudget.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="cpo-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.cpoBudget.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-action="dl-city"]').forEach(el => {
    el.addEventListener('click', () => { drill.delivery.city = el.dataset.city; render(); });
  });
  document.querySelectorAll('[data-action="dl-area"]').forEach(el => {
    el.addEventListener('click', () => { drill.delivery.area = el.dataset.area; render(); });
  });
  document.querySelectorAll('[data-action="dl-vendor"]').forEach(el => {
    el.addEventListener('click', () => { drill.delivery.vendorId = el.dataset.vendorId; render(); });
  });
  const deliveryDateSelect = document.getElementById('deliveryDateSelect');
  if(deliveryDateSelect) deliveryDateSelect.addEventListener('change', () => { deliveryDate = deliveryDateSelect.value; render(); });
  document.querySelectorAll('[data-crumb]').forEach(el => {
    el.addEventListener('click', () => {
      const [module, level] = el.dataset.crumb.split('-');
      if(module === 'ov'){ if(level==='city') { drill.overview.city=null; } }
      if(module === 'vc'){
        if(level==='city') { drill.vendorCoverage.city=null; drill.vendorCoverage.area=null; drill.vendorCoverage.vendorId=null; }
        if(level==='area'){ drill.vendorCoverage.area=null; drill.vendorCoverage.vendorId=null; }
        if(level==='vendor'){ drill.vendorCoverage.vendorId=null; }
      }
      if(module === 'pd'){ if(level==='city') { drill.packDistribution.city=null; drill.packDistribution.area=null; } if(level==='area'){ drill.packDistribution.area=null; } }
      if(module === 'rt'){ if(level==='city') { drill.rating.city=null; } }
      if(module === 'cm'){ if(level==='city') { drill.coverageModel.city=null; } }
      if(module === 'kt'){ if(level==='city') { drill.kitchen.city=null; drill.kitchen.area=null; } if(level==='area'){ drill.kitchen.area=null; } }
      if(module === 'os'){ if(level==='city') { drill.orderShare.city=null; } }
      if(module === 'imp'){ if(level==='city') { drill.impression.city=null; drill.impression.area=null; } if(level==='area'){ drill.impression.area=null; } }
      if(module === 'cpo'){ if(level==='city') { drill.cpoBudget.city=null; drill.cpoBudget.area=null; } if(level==='area'){ drill.cpoBudget.area=null; } }
      if(module === 'ch'){ if(level==='city') { drill.coverageHistory.city=null; drill.coverageHistory.area=null; } if(level==='area'){ drill.coverageHistory.area=null; } }
      if(module === 'ld'){ if(level==='city') { leadsDrillCity = null; } }
      if(module === 'dl'){
        if(level==='city') { drill.delivery.city=null; drill.delivery.area=null; drill.delivery.vendorId=null; }
        if(level==='area'){ drill.delivery.area=null; drill.delivery.vendorId=null; }
        if(level==='vendor'){ drill.delivery.vendorId=null; }
      }
      render();
    });
  });
  document.querySelectorAll('[data-window]').forEach(el => {
    el.addEventListener('click', () => { orderWindow = el.dataset.window; render(); });
  });

  const vendorSearch = document.getElementById('vendorSearch');
  if(vendorSearch) vendorSearch.addEventListener('input', () => filterTable('vendorTable', vendorSearch.value));
  const packSearch = document.getElementById('packSearch');
  if(packSearch) packSearch.addEventListener('input', () => filterTable('packTable', packSearch.value));
  const impPackSearch = document.getElementById('impPackSearch');
  if(impPackSearch) impPackSearch.addEventListener('input', () => filterTable('impPackTable', impPackSearch.value));
  const impConvSearch = document.getElementById('impConvSearch');
  if(impConvSearch) impConvSearch.addEventListener('input', () => filterTable('impConvTable', impConvSearch.value));
  const cpoVendorSearch = document.getElementById('cpoVendorSearch');
  if(cpoVendorSearch) cpoVendorSearch.addEventListener('input', () => filterTable('cpoVendorTable', cpoVendorSearch.value));
  const ovTcSearch = document.getElementById('ovTcSearch');
  if(ovTcSearch) ovTcSearch.addEventListener('input', () => filterTable('ovTcTable', ovTcSearch.value));
  const deliveryVendorSearch = document.getElementById('deliveryVendorSearch');
  if(deliveryVendorSearch) deliveryVendorSearch.addEventListener('input', () => filterTable('deliveryVendorTable', deliveryVendorSearch.value));

  attachCoverageHistoryLeadsHandlers();
  drawCharts();
}

/* ============================================================
   XLSX EXPORT — a minimal .xlsx writer (no library: the page's CSP only
   allows this site's own scripts). One sheet, inline strings, uncompressed
   ZIP. cells: string | number | {v:number, fmt:'int'|'pct'}; bold rows
   via opts.boldRows (row indexes).
   ============================================================ */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c = c&1 ? 0xEDB88320^(c>>>1) : c>>>1; t[n]=c>>>0; } return t; })();
function crc32(bytes){ let c = 0xFFFFFFFF; for(let i=0;i<bytes.length;i++) c = CRC_TABLE[(c^bytes[i])&0xFF]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function zipStore(files){
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  const u16 = (n) => [n&0xFF, (n>>>8)&0xFF], u32 = (n) => [n&0xFF, (n>>>8)&0xFF, (n>>>16)&0xFF, (n>>>24)&0xFF];
  for(const [name, text] of files){
    const nameB = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const common = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameB.length)];
    const local = new Uint8Array([...u32(0x04034b50), ...common, ...u16(0), ...nameB]);
    parts.push(local, data);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameB]));
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((s,c) => s + c.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
  return new Blob([...parts, ...central, end], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
function buildXlsx(rows, opts = {}){
  const xmlEsc = (v) => String(v).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const col = (i) => { let s=''; i++; while(i){ const m=(i-1)%26; s=String.fromCharCode(65+m)+s; i=Math.floor((i-1)/26); } return s; };
  const bold = new Set(opts.boldRows || []);
  // Styles: 0 plain, 1 bold, 2 int, 3 bold int, 4 pct, 5 bold pct.
  const sheetRows = rows.map((r, ri) => `<row r="${ri+1}">${r.map((cell, ci) => {
    const ref = col(ci) + (ri+1), b = bold.has(ri) ? 1 : 0;
    if(cell === null || cell === undefined || cell === '') return '';
    if(typeof cell === 'object'){
      if(cell.v === null || cell.v === undefined || !isFinite(cell.v)) return '';
      return `<c r="${ref}" s="${(cell.fmt==='pct'?4:2)+b}"><v>${cell.v}</v></c>`;
    }
    if(typeof cell === 'number') return `<c r="${ref}" s="${2+b}"><v>${cell}</v></c>`;
    return `<c r="${ref}" s="${b}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(cell)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const widths = (opts.widths || []).map((w,i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc((opts.sheetName||'Sheet1').slice(0,31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" applyFont="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="1" fillId="0" borderId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${widths ? `<cols>${widths}</cols>` : ''}<sheetData>${sheetRows}</sheetData></worksheet>`],
  ];
  return zipStore(files);
}
function downloadBlob(blob, filename){
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function filterTable(tableId, query){
  const q = query.toLowerCase().trim();
  document.querySelectorAll(`#${tableId} tbody tr`).forEach(tr => {
    tr.style.display = tr.dataset.name.includes(q) ? '' : 'none';
  });
}

/* ============================================================
   CHARTS
   ============================================================ */
function destroyChart(id){ if(charts[id]){ charts[id].destroy(); delete charts[id]; } }

function drawCharts(){
  Object.keys(charts).forEach(destroyChart);

  const gridColor = '#262E3A';
  const textColor = '#8B96A8';
  Chart.defaults.color = textColor;
  Chart.defaults.font.family = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto";
  Chart.defaults.font.size = 11;

  if(currentPanel === 'packDistribution' && !drill.packDistribution.city){
    const filtered = superTypeFilter !== 'all';
    let overall, cityTotals;
    if(!filtered){
      overall = DATA.packDistribution;
      cityTotals = Object.entries(DATA.packDistribution.byCity).map(([c,v])=>[c,v.total]);
    } else {
      const cities = Object.entries(DATA.packDistribution.byCity).map(([city, cdata]) => {
        const allPacks = Object.values(cdata.areas).flatMap(a=>a.packs);
        return [city, allPacks.filter(matchesSuperType)];
      });
      overall = recomputePackBlock(cities.flatMap(([,p])=>p));
      cityTotals = cities.map(([c,p])=>[c,p.length]);
    }
    const ctx1 = document.getElementById('dealTypeChart');
    if(ctx1){
      charts.dealTypeChart = new Chart(ctx1, {
        type:'doughnut',
        data:{ labels: DEAL_TYPES, datasets:[{ data: DEAL_TYPES.map(t=>overall.dealTypeCounts[t]||0), backgroundColor: DEAL_TYPES.map(t=>DEAL_COLORS[t]), borderWidth:0 }]},
        options:{ plugins:{ legend:{ position:'right', labels:{ boxWidth:10, padding:12 } } } }
      });
    }
    const ctx2 = document.getElementById('cityPackChart');
    if(ctx2){
      const top = cityTotals.sort((a,b)=>b[1]-a[1]).slice(0,8);
      charts.cityPackChart = new Chart(ctx2, {
        type:'bar',
        data:{ labels: top.map(([c])=>c), datasets:[{ data: top.map(([,t])=>t), backgroundColor:'#FF5A36', borderRadius:4 }]},
        options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}}, y:{grid:{display:false}} } }
      });
    }
  }

  if(currentPanel === 'rating' && !drill.rating.city){
    const filtered = superTypeFilter !== 'all';
    let overallBuckets;
    let cityRates;
    if(!filtered){
      overallBuckets = DATA.rating.buckets;
      cityRates = Object.entries(DATA.rating.byCity).map(([c,v])=>[c,v.avgRate]);
    } else {
      const cities = Object.entries(DATA.rating.byCity).map(([city, cdata]) => {
        const allRows = Object.values(cdata.areas).flatMap(a=>a.rows);
        return [city, recomputeRatingBlock(allRows.filter(matchesSuperType))];
      }).filter(([,v]) => (v.ratedCount+v.noRatingCount) > 0);
      overallBuckets = {};
      BUCKET_ORDER.forEach(b => { overallBuckets[b] = cities.reduce((s,[,v])=>s+(v.buckets[b]||0),0); });
      cityRates = cities.map(([c,v])=>[c,v.avgRate]);
    }
    const ctx1 = document.getElementById('ratingBucketChart');
    if(ctx1){
      charts.ratingBucketChart = new Chart(ctx1, {
        type:'bar',
        data:{ labels: BUCKET_ORDER, datasets:[{ data: BUCKET_ORDER.map(k=>overallBuckets[k]||0), backgroundColor:'#4C8CFF', borderRadius:4 }]},
        options:{ plugins:{legend:{display:false}}, scales:{ x:{grid:{display:false}}, y:{grid:{color:gridColor}} } }
      });
    }
    const ctx2 = document.getElementById('cityRateChart');
    if(ctx2){
      const top = cityRates.sort((a,b)=>b[1]-a[1]);
      charts.cityRateChart = new Chart(ctx2, {
        type:'bar',
        data:{ labels: top.map(([c])=>c), datasets:[{ data: top.map(([,v])=>v), backgroundColor:'#3DDC97', borderRadius:4 }]},
        options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}, min:0, max:10}, y:{grid:{display:false}} } }
      });
    }
  }

  if(currentPanel === 'impression'){
    const imp = DATA.impression;
    if(imp){
      const d = drill.impression;
      const filtered = superTypeFilter !== 'all';
      let block;
      if(!d.city){
        block = filtered ? recomputeImpressionBlock(Object.values(imp.byCity).flatMap(c=>Object.values(c.areas)).flatMap(a=>a.packs).filter(matchesSuperType)) : imp.overall;
      } else if(d.city && !d.area){
        const cdata = imp.byCity[d.city];
        const allPacks = Object.values(cdata.areas).flatMap(a=>a.packs);
        block = filtered ? recomputeImpressionBlock(allPacks.filter(matchesSuperType)) : cdata;
      } else {
        const rawArea = imp.byCity[d.city].areas[d.area];
        block = filtered ? recomputeImpressionBlock(rawArea.packs.filter(matchesSuperType)) : rawArea;
      }
      const ctx1 = document.getElementById('impTimeChart');
      if(ctx1){
        charts.impTimeChart = new Chart(ctx1, {
          type:'line',
          data:{ labels: imp.timeSlots, datasets:[{ data: block.bySlot, borderColor:'#FF5A36', backgroundColor:'rgba(255,90,54,.12)', fill:true, tension:.3, pointRadius:0 }]},
          options:{ plugins:{legend:{display:false}}, scales:{ x:{ grid:{display:false}, ticks:{ maxTicksLimit:8 } }, y:{grid:{color:gridColor}} } }
        });
      }
    }
  }

  if(currentPanel === 'delivery'){
    const dlAll = DATA.delivery;
    const dl = dlAll && dlAll.byDate ? dlAll.byDate[deliveryDate] : null;
    if(dl){
      const d = drill.delivery;
      let series;
      if(!d.city){
        series = dl.overall.avgByTime;
      } else if(d.city && !d.area){
        const cdata = dl.byCity[d.city];
        series = cdata ? cdata.avgByTime : [];
      } else if(d.area && !d.vendorId){
        const adata = dl.byCity[d.city] && dl.byCity[d.city].areas[d.area];
        series = adata ? adata.avgByTime : [];
      } else {
        const adata = dl.byCity[d.city] && dl.byCity[d.city].areas[d.area];
        const vendor = adata && adata.vendors.find(v => String(v.id) === String(d.vendorId));
        series = vendor ? vendor.byTime : [];
      }
      const ctx1 = document.getElementById('deliveryTimeChart');
      if(ctx1){
        charts.deliveryTimeChart = new Chart(ctx1, {
          type:'line',
          data:{ labels: dl.timeSlots, datasets:[{ data: series, borderColor:'#4C8CFF', backgroundColor:'rgba(76,140,255,.12)', fill:true, tension:.3, pointRadius:2, spanGaps:true }]},
          options:{ plugins:{legend:{display:false}}, scales:{ x:{ grid:{display:false} }, y:{grid:{color:gridColor}, title:{display:true,text:'km'}} } }
        });
      }
    }
  }

  if(currentPanel === 'cpoBudget' && !drill.cpoBudget.city){
    const cpo = cpoNonKitchen();
    if(cpo && cpo.sourceSchema === 'city_group_summary_v2'){
      drawCpoSummaryCharts(cpo);
    } else if(cpo){
      const nk = cpo.overall.nonKitchen;
      const seg = nk.bySegment;
      const ctx1 = document.getElementById('cpoSegmentChart');
      if(ctx1){
        const labels = ['Top Critical','Critical','Other'];
        const values = [seg.TopCritical, seg.Critical, seg.Other].map(m => m ? m.totalBudget : 0);
        const colors = [CPO_SEGMENT_COLORS.TopCritical, CPO_SEGMENT_COLORS.Critical, CPO_SEGMENT_COLORS.Other];
        const segTotal = values.reduce((a,b)=>a+b,0);
        charts.cpoSegmentChart = new Chart(ctx1, {
          type:'doughnut',
          data:{ labels, datasets:[{ data: values, backgroundColor: colors, borderWidth:0 }]},
          options:{ plugins:{
            legend:{ position:'right', labels:{ boxWidth:10, padding:12,
              generateLabels:(chart)=> chart.data.labels.map((label,i)=>({
                text:`${label} (${segTotal?pct1(values[i]/segTotal*100):'0.0%'})`,
                fillStyle: colors[i], strokeStyle: colors[i], fontColor: textColor, index:i,
              })),
            } },
            tooltip:{ callbacks:{ label:(c)=>`${c.label}: ${segTotal?pct1(values[c.dataIndex]/segTotal*100):'0.0%'}` } },
          } }
        });
      }
      const ctx2 = document.getElementById('cpoCityChart');
      if(ctx2){
        const top = Object.entries(cpo.byCity).map(([c,v])=>[c,v.totalBudget]).sort((a,b)=>b[1]-a[1]).slice(0,8);
        charts.cpoCityChart = new Chart(ctx2, {
          type:'bar',
          data:{ labels: top.map(([c])=>c), datasets:[{ data: top.map(([,t])=>t), backgroundColor:'#FF5A36', borderRadius:4 }]},
          options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}, ticks:{ callback:(v)=>fmtCompact(v) }}, y:{grid:{display:false}} } }
        });
      }
      const ctx3 = document.getElementById('cpoSegmentOrdersChart');
      if(ctx3){
        const labels = ['Top Critical','Critical','Other'];
        const values = [seg.TopCritical, seg.Critical, seg.Other].map(m => m ? m.m4oOrders : 0);
        const colors = [CPO_SEGMENT_COLORS.TopCritical, CPO_SEGMENT_COLORS.Critical, CPO_SEGMENT_COLORS.Other];
        const ordersTotal = values.reduce((a,b)=>a+b,0);
        charts.cpoSegmentOrdersChart = new Chart(ctx3, {
          type:'doughnut',
          data:{ labels, datasets:[{ data: values, backgroundColor: colors, borderWidth:0 }]},
          options:{ plugins:{
            legend:{ position:'right', labels:{ boxWidth:10, padding:12,
              generateLabels:(chart)=> chart.data.labels.map((label,i)=>({
                text:`${label} (${ordersTotal?pct1(values[i]/ordersTotal*100):'0.0%'})`,
                fillStyle: colors[i], strokeStyle: colors[i], fontColor: textColor, index:i,
              })),
            } },
            tooltip:{ callbacks:{ label:(c)=>`${c.label}: ${ordersTotal?pct1(values[c.dataIndex]/ordersTotal*100):'0.0%'}` } },
          } }
        });
      }
      const ctx4 = document.getElementById('cpoCityOrdersChart');
      if(ctx4){
        const top = Object.entries(cpo.byCity).map(([c,v])=>[c,v.m4oOrders]).sort((a,b)=>b[1]-a[1]).slice(0,8);
        charts.cpoCityOrdersChart = new Chart(ctx4, {
          type:'bar',
          data:{ labels: top.map(([c])=>c), datasets:[{ data: top.map(([,t])=>t), backgroundColor:'#4C8CFF', borderRadius:4 }]},
          options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}, ticks:{ callback:(v)=>fmtCompact(v) }}, y:{grid:{display:false}} } }
        });
      }
    }
  }

  if(currentPanel === 'coverageHistory') drawCoverageHistoryCharts(gridColor);
  if(currentPanel === 'dedicatedSupply' && typeof drawDedicatedSupplyWasteChart === 'function') drawDedicatedSupplyWasteChart();

  if(currentPanel === 'orderShare' && !drill.orderShare.city){
    const os = DATA.orderShare;
    const cities = Object.entries(os.byCity)
      .map(([city,v]) => [city, orderWindow==='yesterday'?v.yesterday:v.mtd])
      .sort((a,b)=> b[1].m41Orders - a[1].m41Orders).slice(0,10);

    const ctx1 = document.getElementById('m41ByCityChart');
    if(ctx1){
      charts.m41ByCityChart = new Chart(ctx1, {
        type:'bar',
        data:{ labels: cities.map(([c])=>c), datasets:[{ data: cities.map(([,v])=>v.m41Orders), backgroundColor:'#FF5A36', borderRadius:4 }]},
        options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}}, y:{grid:{display:false}} } }
      });
    }
    const ctx2 = document.getElementById('shareByCityChart');
    if(ctx2){
      const shares = cities.map(([c,v]) => [c, v.platformOrders ? v.m41Orders/v.platformOrders : 0]).sort((a,b)=>b[1]-a[1]);
      charts.shareByCityChart = new Chart(ctx2, {
        type:'bar',
        data:{ labels: shares.map(([c])=>c), datasets:[{ data: shares.map(([,s])=>(s*100).toFixed(1)), backgroundColor:'#4C8CFF', borderRadius:4 }]},
        options:{ indexAxis:'y', plugins:{legend:{display:false}}, scales:{ x:{grid:{color:gridColor}, title:{display:true,text:'%'}}, y:{grid:{display:false}} } }
      });
    }
  }
}

/* ============================================================
   UTIL
   ============================================================ */
function escapeHtml(s){ return String(s??'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function escapeAttr(s){ return escapeHtml(s).replace(/"/g,'&quot;'); }
