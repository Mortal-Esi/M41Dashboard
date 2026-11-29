'use strict';

/* Dedicated Supply panel: no inferred sales or stock from catalog/vendor metrics. */
let dsCity='all', dsState='all', dsReportDate='latest';
PANEL_RENDERERS.dedicatedSupply = () => renderDedicatedSupply();

function dsNumber(v) { return v === null || v === undefined ? '—' : fmt(v); }
function dsMoney(v) { return v === null || v === undefined ? '—' : toman(Math.round(v)); }
function dsStatus(item) {
  if(item.matchStatus==='not_found') return ['Missing in MainData','warn'];
  if(item.matchStatus==='ambiguous') return ['Ambiguous ID','warn'];
  if(!item.active) return ['Inactive','warn'];
  if(!item.impressionsYesterday) return ['No impressions','warn'];
  return ['Seen yesterday','ok'];
}
function dsStatusStyle(status) {
  return status==='ok' ? 'color:var(--seg-a)' : 'color:var(--warn)';
}
function dsStat(title,value,detail='',color='') {
  return '<div class="stat-card"><div class="label">'+escapeHtml(title)+'</div><div class="value small"'+(color?' style="color:'+color+'"':'')+'>'+value+'</div></div>';
}
function dsAvailabilityStat(available,total,validSource) {
  const complete=validSource && total>0;
  const percent=complete ? (available / total * 100).toFixed(1).replace(/\.0$/,'')+'%' : '—';
  return '<div class="stat-card"><div class="label">Availability</div><div class="value small" style="color:var(--seg-a)">'+percent+'</div>'+
    (complete?'<div class="sub">'+fmt(available)+' / '+fmt(total)+'</div>':'')+'</div>';
}
function dsSelect(id,label,values,current) {
  return '<label class="flabel" for="'+id+'">'+escapeHtml(label)+'</label><select id="'+id+'" style="background:var(--panel-2);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:8px">'+
    values.map(([v,l])=>'<option value="'+escapeAttr(v)+'"'+(current===v?' selected':'')+'>'+escapeHtml(l)+'</option>').join('')+'</select>';
}
function dsDailySummary(rows) {
  const all = predicate => rows.length>0 && rows.every(predicate);
  const sum = key => rows.reduce((acc,r)=>acc+(r[key]||0),0);
  const purchased=sum('purchased'), sold=sum('sold');
  const available=all(r=>r.available!==null) ? sum('available') : null;
  return {
    purchased, sold,
    available,
    sellThrough:available!==null && available>0 ? sold/available*100 : null,
    closing:all(r=>r.closing!==null) ? sum('closing') : null,
    waste:all(r=>r.waste!==null) ? sum('waste') : null,
    returned:all(r=>r.returned!==null) ? sum('returned') : null,
    netSales:all(r=>r.netSales!==null) ? sum('netSales') : null,
    contribution:all(r=>r.estimatedContribution!==null) ? sum('estimatedContribution') : null,
  };
}
function renderDedicatedSupply(){
  const ds=DATA.dedicatedSupply;
  if(!ds) return '<div class="empty-state">Dedicated Supply was added to the dashboard code, but the encrypted data snapshot is older. Run the local dashboard refresh to populate this tab.</div>';
  const sourceIssue=ds.status==='not_configured'?'Set DEDICATED_SUPPLY_SPREADSHEET_ID in config.local.js and share the Sheet with the dashboard service account.':
    ds.status==='source_error'?(/quota|read requests per minute/i.test(ds.sourceError||'')?'Google Sheets API read quota was exceeded during refresh. Retry the refresh; if recurring, reduce simultaneous Google Sheets requests.':'The Dedicated sheet could not be read during refresh. Check access and tab structure.'):
    ds.status==='empty_ids'?'The first tab has no readable Product IDs.':'';
  const items=ds.items||[], s=ds.summary||{};
  const validSource = ds.status==='ok' || ds.status==='empty_ids';
  const sourceKpi = value => validSource ? dsNumber(value) : '—';
  const cities=[...new Set(items.map(r=>r.city).filter(Boolean))].sort();
  const report=ds.reportOrderDaily||{status:'missing',dates:[],latest:null,byDate:[],issues:[]};
  const selectedDate=dsReportDate==='latest'||!(report.dates||[]).includes(dsReportDate)?report.latest:dsReportDate;
  const reportValid=(report.status==='ok'||report.status==='quality_warning') && !!selectedDate;
  const todayRows=reportValid?(report.byDate||[]).filter(r=>r.date===selectedDate):[];
  const reportByPack=new Map(todayRows.map(r=>[String(r.packId)+'|'+String(r.vendorId),r]));
  const sumComplete=key=>todayRows.length===items.length && todayRows.every(r=>r[key]!==null)
    ? todayRows.reduce((sum,r)=>sum+r[key],0) : null;
  const dailyOrders=sumComplete('orders'),dailySold=sumComplete('sold'),dailyWaste=sumComplete('waste');
  const orderedPackCount=reportValid ? todayRows.filter(r=>r.activeByOrder===true).length : null;
  const noOrderPackCount=reportValid ? todayRows.filter(r=>r.activeByOrder===false).length : null;
  const cityItems=items.filter(r=>dsCity==='all'||r.city===dsCity);
  const shown=cityItems.filter(r=>{
    const st=dsStatus(r);
    return dsState==='all'||(dsState==='attention' ? st[1]==='warn' : dsState==='seen' ? st[1]==='ok' : r.matchStatus===dsState);
  });
  const mapped=items.filter(r=>r.matchStatus==='matched');
  const availableCount=items.filter(r=>r.matchStatus==='matched' && r.active && (r.impressionsYesterday||0)>0).length;
  const vendorMap=new Map();
  for(const r of mapped){
    if(!vendorMap.has(r.vendorId)) vendorMap.set(r.vendorId,{
      id:r.vendorId,name:r.vendorName,city:r.city,area:r.area,
      productCount:0,active:0,impressions:0,ordersYesterday:r.vendorM41OrdersYesterday,ordersMtd:r.vendorM41OrdersMtd
    });
    const v=vendorMap.get(r.vendorId);
    v.productCount++;
    v.active+=r.active?1:0;
    v.impressions+=r.impressionsYesterday||0;
  }
  const vendors=[...vendorMap.values()].sort((a,b)=>b.productCount-a.productCount);
  const byCity=new Map();
  for(const r of mapped){
    if(!byCity.has(r.city)) byCity.set(r.city,{name:r.city,count:0,active:0,seen:0,impressions:0,vendors:new Set()});
    const c=byCity.get(r.city);
    c.count++;c.active+=r.active?1:0;
    c.seen+=(r.impressionsYesterday||0)>0?1:0;
    c.impressions+=r.impressionsYesterday||0;c.vendors.add(r.vendorId);
  }
  const byCitySorted=[...byCity.values()].sort((a,b)=>b.count-a.count);
  const maxCity=Math.max(1,...byCitySorted.map(v=>v.count));
  let html='<div class="section-title" style="margin-top:0">Dedicated Supply — Prepaid Inventory</div>'+
    '<div class="section-note">Only the Dedicated tab is used (Force excluded). PackID and DailyStock are read directly from that tab. DailyStock is contracted daily capacity, not observed on-hand stock or confirmed sales. Catalog and impressions come from MainData / Impression; purchases and margins require operational data.</div>';
  if(sourceIssue) html+='<div class="detail-panel" style="border-color:var(--warn)"><b style="color:var(--warn)">Source setup required</b><div class="section-note" style="margin:8px 0 0">'+escapeHtml(sourceIssue)+'</div></div>';
  if(ds.status==='source_error'&&ds.sourceError) html+='<div class="section-note">Read error: '+escapeHtml(ds.sourceError)+'</div>';
  html+='<div class="stat-row">'+
    dsStat('Tracked IDs',sourceKpi(s.tracked),'Unique PackIDs in Dedicated')+
    dsStat('Daily prepaid capacity',validSource ? dsNumber(s.dailyStockCapacity) : '—','Sum of DailyStock; not current on-hand inventory','var(--purple)')+
    dsAvailabilityStat(availableCount,items.length,validSource)+
    dsStat('Daily orders',reportValid ? dsNumber(dailyOrders) : '—','','var(--accent)')+
    dsStat('Daily sold',reportValid ? dsNumber(dailySold) : '—','','var(--seg-a)')+
    dsStat('Estimated waste',reportValid ? dsNumber(dailyWaste) : '—','','var(--warn)')+
    dsStat('Ordered packs',dsNumber(orderedPackCount))+
    dsStat('No-order packs',dsNumber(noOrderPackCount))+
    dsStat('Observed exposure',validSource ? dsNumber(s.observedExposureCoverage) : '—','Packs with a nonzero 30-minute impression bucket')+
    dsStat('Impressions · yesterday',sourceKpi(s.impressionsYesterday),'Not product sales')+
    dsStat('Vendors',sourceKpi(s.vendors),'Distinct matched Vendor IDs')+
    '</div>';
  if((s.packIdFallbacks||0)>0 || (s.notFound||0)>0 || (s.ambiguous||0)>0 || (ds.duplicates||0)>0)
    html+='<div class="section-note">Data quality: '+fmt(s.packIdFallbacks||0)+' IDs matched via PackID (verify ProductID = PackID), '+fmt(s.notFound||0)+' missing in MainData, '+fmt(s.ambiguous||0)+' ambiguous and '+fmt(ds.duplicates||0)+' duplicate IDs removed. Missing in MainData does not mean the product does not exist.</div>';
  html+='<div class="section-title">Daily orders, sold &amp; estimated waste</div>';
  if(!reportValid){
    html+='<div class="section-note">ReportOrderDaily is unavailable in this snapshot. Refresh after ensuring the All_Done tab is accessible.'+
      (report.sourceError ? ' Error: '+escapeHtml(report.sourceError) : '')+'</div>';
  } else {
    html+='<div class="filter-bar">'+dsSelect('dsReportDate','Order date',
      report.dates.slice().reverse().map(d=>[d,d]),selectedDate)+'</div>';
    html+='<div class="section-note">Estimated waste = 0 when daily orders are 0; otherwise max(0, DailyStock − daily sold). This is unused daily prepaid capacity, not audited physical spoilage. Missing pack rows in a reported date are treated as zero orders per the configured business rule.</div>';
    if(report.status==='quality_warning'||(report.issues||[]).length){
      html+='<div class="section-note" style="color:var(--warn)">Data quality: '+
        escapeHtml((report.issues||[]).slice(0,3).join(' | '))+'</div>';
    }
    const history=report.dates.slice(-14).map(date=>{
      const rows=report.byDate.filter(r=>r.date===date);
      const total=key=>rows.length===items.length&&rows.every(r=>r[key]!==null)
        ? rows.reduce((a,r)=>a+r[key],0):null;
      return {date,orders:total('orders'),sold:total('sold'),waste:total('waste')};
    });
    const maxUnits=Math.max(1,...history.flatMap(r=>[r.orders||0,r.sold||0,r.waste||0]));
    html+='<div class="chart-box" style="margin-bottom:18px"><h3>Daily orders / sold / estimated waste</h3>'+
      '<div style="display:grid;gap:10px">'+history.map(r=>'<div style="display:grid;grid-template-columns:90px 1fr 145px;gap:10px;align-items:center;font-size:12px"><span class="dim">'+escapeHtml(r.date)+'</span><div style="display:grid;gap:3px">'+
      [['orders','var(--accent)'],['sold','var(--seg-a)'],['waste','var(--warn)']].map(([key,color])=>'<div style="height:6px;width:'+(((r[key]||0)/maxUnits)*100).toFixed(2)+'%;background:'+color+';border-radius:3px"></div>').join('')+
      '</div><span>'+dsNumber(r.orders)+' / '+dsNumber(r.sold)+' / '+dsNumber(r.waste)+'</span></div>').join('')+
      '</div><div class="section-note" style="margin:12px 0 0">Orange = Orders · Green = Sold · Yellow = Estimated Waste</div></div>';
  }
  html+='<div class="section-title">Coverage by city</div>';
  if(!byCitySorted.length) html+='<div class="section-note">No catalog matches yet.</div>';
  else html+='<div class="chart-box" style="margin-bottom:16px"><div style="display:grid;gap:12px">'+byCitySorted.map(c=>
    '<div style="display:grid;grid-template-columns:minmax(95px,130px) 1fr 110px;gap:12px;align-items:center;font-size:12px"><span>'+escapeHtml(c.name)+'</span><div style="background:var(--panel-2);height:12px;border-radius:4px;overflow:hidden"><div style="width:'+((c.count/maxCity)*100).toFixed(2)+'%;height:100%;background:var(--seg-b)"></div></div><span>'+fmt(c.count)+' products</span></div>'
  ).join('')+'</div></div>';
  html+='<div class="table-wrap" style="max-height:340px;margin-bottom:20px"><table><thead><tr><th>City</th><th>Vendors</th><th>Matched products</th><th>Active</th><th>Seen yesterday</th><th>Impressions</th></tr></thead><tbody>'+
    byCitySorted.map(c=>'<tr><td>'+escapeHtml(c.name)+'</td><td>'+fmt(c.vendors.size)+'</td><td>'+fmt(c.count)+'</td><td>'+fmt(c.active)+'</td><td>'+fmt(c.seen)+'</td><td>'+fmt(c.impressions)+'</td></tr>').join('')+'</tbody></table></div>';
  html+='<div class="section-title">Product monitoring &amp; exceptions</div>'+
    '<div class="filter-bar">'+dsSelect('dsCity','City',[['all','All cities'],...cities.map(c=>[c,c])],dsCity)+
    dsSelect('dsState','Status',[['all','All statuses'],['attention','Needs attention'],['seen','Seen yesterday'],['not_found','Missing in MainData'],['ambiguous','Ambiguous ID']],dsState)+
    '<input id="dsSearch" placeholder="Search Product ID, vendor or title…" style="min-width:180px;flex:1;background:var(--panel-2);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:9px"></div>'+
    '<div class="section-note">'+fmt(shown.length)+' of '+fmt(items.length)+' tracked PackIDs. Daily Orders and Sold = All_Done / ReportOrderDaily for the selected date. Observed From/To runs from the first impression bucket to the end of the last impression bucket. This is not proof of continuous availability: quiet periods and gaps remain unknown.</div>';
  html+='<div class="table-wrap" style="max-height:550px;margin-bottom:20px"><table><thead><tr><th>Product ID</th><th>Product</th><th>Vendor / ID</th><th>City</th><th>Marketing Area</th><th>Status</th><th>DailyStock</th><th>Daily Orders</th><th>Daily Sold</th><th>Estimated Waste</th><th>Order Activity</th><th>Observed From</th><th>Observed To</th><th>Observed 30m Buckets</th><th>Price (T)</th><th>SF Discount (T)</th><th>Impressions Y</th><th>Match key</th></tr></thead><tbody id="dsProductsBody">'+
    shown.map(r=>{const [status,kind]=dsStatus(r);return '<tr data-ds-search="'+escapeAttr([r.productId,r.title||'',r.vendorName||'',r.vendorId||'',r.city||''].join(' ').toLowerCase())+'"><td style="font-family:var(--mono)">'+escapeHtml(r.productId)+'</td><td>'+escapeHtml(r.title||'—')+'</td><td>'+escapeHtml((r.vendorName||'—')+(r.vendorId?' · '+r.vendorId:''))+'</td><td>'+escapeHtml(r.city||'—')+'</td><td>'+escapeHtml(r.area||'—')+'</td><td style="'+dsStatusStyle(kind)+'">'+escapeHtml(status)+'</td><td>'+dsNumber(r.dailyStock)+'</td><td>'+dsNumber(reportByPack.get(String(r.productId)+'|'+String(r.vendorId))?.orders)+'</td><td>'+dsNumber(reportByPack.get(String(r.productId)+'|'+String(r.vendorId))?.sold)+'</td><td>'+dsNumber(reportByPack.get(String(r.productId)+'|'+String(r.vendorId))?.waste)+'</td><td>'+escapeHtml(reportByPack.has(String(r.productId)+'|'+String(r.vendorId)) ? (reportByPack.get(String(r.productId)+'|'+String(r.vendorId)).activeByOrder?'Ordered':'No order') : '—')+'</td><td>'+escapeHtml(r.observedExposure ? r.observedExposure.firstSeenBucket : '—')+'</td><td>'+escapeHtml(r.observedExposure ? (r.observedExposure.lastBucketEnd||r.observedExposure.lastSeenBucket) : '—')+'</td><td>'+dsNumber(r.observedExposure ? r.observedExposure.observedBuckets : null)+'</td><td>'+dsMoney(r.price)+'</td><td>'+dsMoney(r.snappDiscountToman)+'</td><td>'+dsNumber(r.impressionsYesterday)+'</td><td>'+escapeHtml(r.matchedBy||'—')+'</td></tr>';}).join('')+
    '</tbody></table></div>';
  html+='<div class="section-title">Matched vendors — context only</div><div class="section-note">The M41 order counts below cover ALL products of each vendor, not just the Dedicated Supply items; do not sum them as Dedicated Supply sales.</div>'+
    '<div class="table-wrap" style="max-height:380px"><table><thead><tr><th>Vendor / ID</th><th>City</th><th>Area</th><th>Tracked products</th><th>Active</th><th>DS product impressions Y</th><th>All-product M41 orders Y</th><th>All-product M41 orders MTD</th></tr></thead><tbody>'+
    vendors.map(v=>'<tr><td>'+escapeHtml(v.name+' · '+v.id)+'</td><td>'+escapeHtml(v.city)+'</td><td>'+escapeHtml(v.area)+'</td><td>'+fmt(v.productCount)+'</td><td>'+fmt(v.active)+'</td><td>'+fmt(v.impressions)+'</td><td>'+dsNumber(v.ordersYesterday)+'</td><td>'+dsNumber(v.ordersMtd)+'</td></tr>').join('')+'</tbody></table></div>';
  return html;
}
document.getElementById('root').addEventListener('change',event=>{
  if(currentPanel!=='dedicatedSupply')return;
  if(event.target.id==='dsCity'){ dsCity=event.target.value; render(); }
  if(event.target.id==='dsState'){ dsState=event.target.value; render(); }
  if(event.target.id==='dsReportDate'){ dsReportDate=event.target.value; render(); }
});
document.getElementById('root').addEventListener('input',event=>{
  if(currentPanel!=='dedicatedSupply'||event.target.id!=='dsSearch')return;
  const q=event.target.value.trim().toLowerCase();
  document.querySelectorAll('#dsProductsBody tr').forEach(r=>{r.style.display=(r.dataset.dsSearch||'').includes(q)?'':'none';});
});
