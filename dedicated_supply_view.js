'use strict';
// Dedicated Supply — compact decision-oriented report.
// Period metrics: Dedicated history ledger (including synced ReportOrderDaily).
// Current MTD and rating snapshots are separately labeled; impressions are single-day only.
let dsReportDate='historical';
let dsCustomDate='';
let dsBrandFilter='all';
let dsVendorFilter='all';
let dsSearchText='';
let dsWasteVendorFilter='all';
let dsWasteItemFilter='all';
PANEL_RENDERERS.dedicatedSupply=()=>renderDedicatedSupply();

function dsNum(v) { return v===null||v===undefined||!Number.isFinite(Number(v))?'—':Number(v).toLocaleString('en-US'); }
function dsPct(n,d) { return n===null||d===null||!Number.isFinite(n)||!Number.isFinite(d)||d<=0 ? '—' : (n/d*100).toFixed(1)+'%'; }
function dsEscape(v) { return escapeHtml(v===null||v===undefined?'—':String(v)); }
// Brand is intentionally separate from VendorID (a branch). Known dedicated
// brands are normalized here; other suppliers remain discoverable by name.
function dsBrandName(item) {
  const name=String(item?.vendorName||'').trim().replace(/ي/g,'ی').replace(/ك/g,'ک');
  if(name.includes('ناریجه'))return 'ناریجه';
  if(name.includes('میزبان'))return 'میزبان';
  if(/ای[\s‌]*وان|\bE1\b/i.test(name))return 'ای وان';
  return name.replace(/\s*[（(].*$/,'').trim()||'Other / unspecified';
}
function dsMatchesBrand(item) {
  return dsBrandFilter==='all'||dsBrandName(item)===dsBrandFilter;
}
function dsScopedItems(items) {
  return (items||[]).filter(item=>dsMatchesBrand(item)&&
    (dsVendorFilter==='all'||String(item.vendorId)===dsVendorFilter));
}
function dsSnapshotItems(items,date){return items.filter(item=>(!item.dedicatedStartDate||item.dedicatedStartDate<=date)&&(!item.retiredFrom||item.retiredFrom>date));}
function dsHistoryVisible(row,item){
  // Only hide post-retirement all-zero records; never hide positive historical activity.
  return !item?.retiredFrom||row.date<item.retiredFrom||[row.orders,row.sold,row.stock,row.waste].some(v=>v===null||v===undefined||Number(v)!==0);
}
function dsYesterdayTehran(now=new Date()) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const d=new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day)-1));
  return d.toISOString().slice(0,10);
}
function dsPeriod(ds,mode=dsReportDate,custom=dsCustomDate,now=new Date()) {
  const end=dsYesterdayTehran(now);
  const dates=[...new Set((ds.daily?.rows||[]).map(r=>r.date).filter(d=>d&&d<=end))].sort();
  const start=dates[0]||null;
  const today=new Date(new Date(end+'T00:00:00Z').getTime()+86400000).toISOString().slice(0,10);
  const monthStart=today.slice(0,7)+'-01';
  const single=mode==='yesterday'?end:mode==='custom'?(custom||end):null;
  const from=single||(mode==='mtd'?monthStart:start);
  const to=single||end;
  return {start,end,from,to,single,dates:dates.filter(d=>from&&d>=from&&d<=to),includes:d=>!!from&&d>=from&&d<=to&&d<=end};
}
function dsSumComplete(rows,key,expected) {
  return rows.length>0 && rows.length===expected && rows.every(r=>Number.isFinite(r[key]))
    ? rows.reduce((sum,r)=>sum+r[key],0):null;
}
function dsMetric(label,value,sub='') {
  return '<div class="stat-card" style="min-width:135px"><div class="label">'+dsEscape(label)+'</div>'+
    '<div class="value small">'+value+'</div>'+(sub?'<div class="sub">'+dsEscape(sub)+'</div>':'')+'</div>';
}
function dsCombo(id,label,options,value) {
  return '<label class="flabel" for="'+id+'">'+dsEscape(label)+'</label>'+
  '<select id="'+id+'" style="background:var(--panel-2);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:8px">'+
  options.map(([key,txt])=>'<option value="'+escapeAttr(key)+'"'+(key===value?' selected':'')+'>'+dsEscape(txt)+'</option>').join('')+'</select>';
}
function dsBucket(rate) {
  if (rate===null||rate===undefined||!Number.isFinite(Number(rate)))return 'No rating';
  const n=Number(rate);
  if(n<=0||n>10)return 'No rating';
  if(n<2)return '0–2';
  if(n<4)return '2–4';
  if(n<6)return '4–6';
  if(n<8)return '6–8';
  return '8–10';
}
function dsRateBreakdown(items) {
  const keys=['0–2','2–4','4–6','6–8','8–10','No rating'];
  const counts=Object.fromEntries(keys.map(key=>[key,0]));
  const rated=[];
  items.forEach(item=>{
    const k=dsBucket(item.rate);
    counts[k]++;
    if(k!=='No rating')rated.push(Number(item.rate));
  });
  return {counts,rated,avg:rated.length?rated.reduce((a,b)=>a+b,0)/rated.length:null,denom:items.length};
}
function dsGroups(rows,itemsByKey) {
  const groups=new Map();
  for(const row of rows){
    const item=itemsByKey.get(row.packId+'|'+row.vendorId);
    const vid=row.vendorId;
    if(!groups.has(vid))groups.set(vid,{
      vendorId:vid,vendorName:item?.vendorName||'—',
      packs:new Set(), orders:0,sold:0,waste:0,unknownWaste:false,unknownOrders:false,unknownSold:false,
      impressions:0,impressionKnown:true,mtdOrders:0,mtdSold:0,
      mtdOrdersKnown:true,mtdSoldKnown:true,
    });
    const g=groups.get(vid);
    g.packs.add(row.packId);
    if(Number.isFinite(row.orders))g.orders+=row.orders;else g.unknownOrders=true;
    if(Number.isFinite(row.sold))g.sold+=row.sold;else g.unknownSold=true;
    if(row.waste===null)g.unknownWaste=true;else g.waste+=row.waste;
    if(row.impressions===null)g.impressionKnown=false;else g.impressions+=row.impressions;
  }
  return [...groups.values()].sort((a,b)=>b.orders-a.orders);
}
// Only plot dates with operational activity in the currently selected Brand / Item.
// Orders > 0 or Sold > 0 is an activity proxy: a zero-order day isn't automatically
// proof that no production happened. Preserve nulls on ACTIVE days with bad stock.
function dsWasteSeries(ds,items) {
  const period=dsPeriod(ds);
  // Reuse the same Brand/Vendor scope as every other Dedicated metric.
  const allowed=new Map((items||[]).map(x=>[String(x.productId)+'|'+String(x.vendorId),x]));
  const rows=(ds.daily?.rows||[])
    .filter(r=>period.includes(r.date)&&allowed.has(String(r.productId)+'|'+String(r.vendorId))&&dsHistoryVisible(r,allowed.get(String(r.productId)+'|'+String(r.vendorId))))
    .filter(r=>dsWasteVendorFilter==='all'||String(r.vendorId)===dsWasteVendorFilter)
    .filter(r=>dsWasteItemFilter==='all'||String(r.productId)===dsWasteItemFilter);
  const grouped=new Map();
  for(const r of rows) {
    if(!grouped.has(r.date))grouped.set(r.date,{date:r.date,active:false,waste:0,stock:0,valid:0,incomplete:0,estimated:0,recorded:0,overCapacity:0});
    const d=grouped.get(r.date);
    const stock=r.stock, waste=r.waste, sold=r.sold;
    const active=(Number.isFinite(r.orders)&&r.orders>0)||(Number.isFinite(sold)&&sold>0);
    if(active||(Number.isFinite(stock)&&stock>0&&/Narijeh active brand day/.test(r.wasteSource||'')))d.active=true;
    // Planned stock is retained even if sales exceeded it: estimated waste is zero,
    // not negative. Only permit that exception for imported estimates, never audited rows.
    const estimated=/reportorderdaily|estimated/i.test(r.wasteSource||'');
    const over=estimated&&Number.isFinite(stock)&&Number.isFinite(sold)&&sold>stock;
    if(over)d.overCapacity++;
    if(Number.isFinite(stock)&&Number.isFinite(waste)&&Number.isFinite(sold)&&stock>0&&waste>=0&&
       (sold+waste<=stock+0.001||(over&&waste===0))) {
      d.stock+=stock;d.waste+=waste;d.valid++;
      if(estimated)d.estimated++;
      else d.recorded++;
    } else if(active) {
      d.incomplete++;
    }
  }
  // Inactive and unobserved calendar dates are omitted, not converted to zero.
  // Partial days use only valid stock/waste rows and are visibly flagged; no valid rows => gap.
  const result=[...grouped.values()].filter(d=>d.active)
    .sort((a,b)=>a.date.localeCompare(b.date))
    .map(d=>({
      date:d.date,
      pct:d.valid>0?d.waste/d.stock*100:null,
      stock:d.stock,waste:d.waste,valid:d.valid,incomplete:d.incomplete,overCapacity:d.overCapacity,
      partial:d.incomplete>0,
      source:d.valid===0?'Unavailable':d.estimated&&d.recorded?'Mixed':d.estimated?'Estimated':'Historical',
    }));
  const latestValid=result.filter(x=>x.pct!==null).at(-1)?.date||null;
  return {rows:result,latestValid,validDays:result.filter(x=>x.pct!==null).length,
    partialDays:result.filter(x=>x.partial&&x.pct!==null).length,
    flaggedDays:result.filter(x=>x.overCapacity>0).length,
    totalDays:result.length,start:result[0]?.date||null,end:result.at(-1)?.date||null};
}
function drawDedicatedSupplyWasteChart(){
  const canvas=document.getElementById('dsWasteTrend');
  if(!canvas||!DATA?.dedicatedSupply)return;
  const ds=DATA.dedicatedSupply;
  const series=dsWasteSeries(ds,dsScopedItems(ds.items||[]));
  const points=series.rows;
  drawDedicatedSupplyImpressionChart();
  if(typeof charts!=='undefined'&&charts.dsWasteTrend){charts.dsWasteTrend.destroy();delete charts.dsWasteTrend;}
  if(!points.length)return;
  charts.dsWasteTrend=new Chart(canvas,{
    type:'line',
    data:{labels:points.map(x=>x.date),datasets:[{
      label:'Waste / Allocated Stock',data:points.map(x=>x.pct),
      borderColor:'#4C8CFF',backgroundColor:'rgba(76,140,255,0.09)',
      pointBackgroundColor:points.map(x=>x.partial||x.overCapacity?'#EF8354':x.source!=='Historical'?'#F2B84B':'#4C8CFF'),
      pointRadius:points.map(x=>x.pct===null?0:points.length>120?1.5:3),
      spanGaps:true,tension:0.15,fill:true,
    }]},
    options:{
      responsive:true,maintainAspectRatio:false,
      plugins:{legend:{display:false},tooltip:{callbacks:{
        label:ctx=>ctx.parsed.y===null?'Unavailable':('Waste: '+ctx.parsed.y.toFixed(1)+'%'),
        afterLabel:ctx=>{const row=points[ctx.dataIndex];
          return ['Wasted: '+dsNum(row.waste),'Allocated stock: '+dsNum(row.stock),
            'Source: '+row.source+(row.partial?' | Partial':''),'Included items: '+row.valid,
            'Incomplete active items: '+row.incomplete,'Sold > planned stock: '+row.overCapacity];}
      }}},
      scales:{
        y:{beginAtZero:true,max:100,ticks:{callback:v=>v+'%'},
          grid:{color:'#262E3A'}},
        x:{grid:{display:false},ticks:{maxTicksLimit:12,maxRotation:0}}
      }
    }
  });
}


function dsSlotsSum(items,slots){
  if(!items.length||!Array.isArray(slots)||!slots.length||items.some(x=>x.impressionsYesterday==null||!Array.isArray(x.impressionBySlot)||x.impressionBySlot.length!==slots.length))return null;
  const result=new Array(slots.length).fill(0);
  for(const item of items)for(let i=0;i<slots.length;i++){
    const n=Number(item.impressionBySlot[i]);if(!Number.isFinite(n)||n<0)return null;result[i]+=n;
  }
  return result;
}
function dsExposure(items,slots){
  if(!items.length||items.some(x=>x.impressionsYesterday==null))return null;
  const values=dsSlotsSum(items,slots);
  if(values){
    const hits=values.map((v,i)=>v>0?i:-1).filter(i=>i>=0);
    if(!hits.length)return null;
    const last=String(slots[hits.at(-1)]).split(':').map(Number);
    const m=last[0]*60+last[1]+30;
    return {firstSeenBucket:slots[hits[0]],lastBucketEnd:String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),observedBuckets:hits.length};
  }
  const spans=items.map(x=>x.observedExposure).filter(x=>x&&x.firstSeenBucket&&x.lastBucketEnd);
  return spans.length?{firstSeenBucket:spans.map(x=>x.firstSeenBucket).sort()[0],
    lastBucketEnd:spans.map(x=>x.lastBucketEnd).sort().at(-1),observedBuckets:null}:null;
}
function dsTimeWindow(exposure,count){
  return count==null?'—':exposure?exposure.firstSeenBucket+' – '+(exposure.lastBucketEnd||'—'):Number(count)===0?'None':'—';
}
function dsTimeSlotCount(exposure,count){
  return count==null?'—':exposure?(exposure.observedBuckets==null?'—':dsNum(exposure.observedBuckets)):Number(count)===0?'0':'—';
}
function dsSlotTooltip(item,slots){
  if(!Array.isArray(item?.impressionBySlot)||item.impressionBySlot.length!==slots.length)return 'Detailed impression slots require next data refresh';
  return item.impressionBySlot.map((n,i)=>Number(n)>0?slots[i]+': '+dsNum(n):null).filter(Boolean).join(' | ')||'No impressions observed';
}

function drawDedicatedSupplyImpressionChart(){
  if(typeof charts!=='undefined'&&charts.dsImpressionByTime){charts.dsImpressionByTime.destroy();delete charts.dsImpressionByTime;}
  const canvas=document.getElementById('dsImpressionByTime'),ds=DATA?.dedicatedSupply;
  if(!canvas||!ds)return;
  const period=dsPeriod(ds);
  if(!period.single||period.single!==ds.impressionSnapshotDate)return;
  const slots=ds.impressionSlots||[];
  const items=dsSnapshotItems(dsScopedItems(ds.items||[]),ds.impressionSnapshotDate);
  const counts=dsSlotsSum(items,slots);
  if(!counts)return;
  charts.dsImpressionByTime=new Chart(canvas,{
    type:'bar',data:{labels:slots,datasets:[{label:'Impressions',data:counts,
      backgroundColor:'#4C8CFF',borderRadius:3}]},
    options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},
      tooltip:{callbacks:{label:c=>'Impressions: '+dsNum(c.parsed.y),
        afterLabel:c=>'30-minute slot beginning '+slots[c.dataIndex]}}},
      scales:{y:{beginAtZero:true,ticks:{precision:0},grid:{color:'#262E3A'}},
        x:{ticks:{maxTicksLimit:12,maxRotation:0},grid:{display:false}}}}
  });
}
function renderDedicatedSupply(){
  const ds=DATA.dedicatedSupply;
  if(!ds)return '<div class="empty-state">Refresh the encrypted dashboard data to activate Dedicated Supply.</div>';
  if(ds.status!=='ok')return '<div class="empty-state">Dedicated source unavailable: '+dsEscape(ds.sourceError||ds.status)+'.</div>';
  const report=ds.reportOrderDaily;
  if(!(ds.daily?.rows||[]).length)return '<div class="empty-state">Dedicated historical ledger is not available in this encrypted snapshot.</div>';

  const items=ds.items||[];
  const itemByKey=new Map(items.map(x=>[String(x.productId)+'|'+String(x.vendorId),x]));
  const brands=[...new Set(items.map(dsBrandName))].sort((a,b)=>a.localeCompare(b,'fa'));
  const brandItems=items.filter(dsMatchesBrand);
  if(dsVendorFilter!=='all'&&!brandItems.some(x=>String(x.vendorId)===dsVendorFilter))
    dsVendorFilter='all';
  const vendors=[...new Map(brandItems.filter(x=>x.vendorId)
    .map(x=>[String(x.vendorId),x.vendorName||x.vendorId])).entries()]
    .sort((a,b)=>a[1].localeCompare(b[1]));
  const period=dsPeriod(ds);
  const dateOptions=[['historical','Historical'],['mtd','Month to Date'],['yesterday','Yesterday'],['custom','Custom Date']];
  const scopedItems=dsScopedItems(items);
  const scopedKeys=new Set(scopedItems.map(item=>String(item.productId)+'|'+String(item.vendorId)));
  // The committed ledger preserves the project's original historical records and synced estimates.
  // Missing calendar/product-days are not manufactured as zero rows.
  const scopedRows=(ds.daily?.rows||[]).filter(row=>period.includes(row.date)&&scopedKeys.has(String(row.productId)+'|'+String(row.vendorId))&&dsHistoryVisible(row,itemByKey.get(String(row.productId)+'|'+String(row.vendorId))))
    .map(row=>({...row,packId:String(row.productId),vendorId:String(row.vendorId)}));
  const sum=key=>dsSumComplete(scopedRows,key,scopedRows.length);
  const orders=sum('orders'),sold=sum('sold'),waste=sum('waste');
  const mtdOrders=scopedItems.length&&scopedItems.every(x=>x.mtdOrders!==null&&x.mtdOrders!==undefined)
    ?scopedItems.reduce((a,x)=>a+x.mtdOrders,0):null;
  const mtdSold=scopedItems.length&&scopedItems.every(x=>x.mtdSold!==null&&x.mtdSold!==undefined)
    ?scopedItems.reduce((a,x)=>a+x.mtdSold,0):null;
  // A single undated rolling snapshot, attributed provisionally to yesterday.
  const impressionDate=ds.impressionSnapshotDate||null;
  const singleDate=period.single;
  const impressionAligned=!!singleDate&&singleDate===impressionDate;
  const impressionSlots=Array.isArray(ds.impressionSlots)?ds.impressionSlots:[];
  const snapshotItems=dsSnapshotItems(scopedItems,impressionDate||period.end);
  const currentItems=scopedItems.filter(x=>x.stockPolicy!=='retired');
  const plannedItems=currentItems.filter(x=>x.stockPolicy==='recurring');
  const plannedStock=plannedItems.length&&plannedItems.every(x=>Number.isFinite(x.dailyStock))?plannedItems.reduce((a,x)=>a+x.dailyStock,0):null;
  const impressionSeries=impressionAligned?dsSlotsSum(snapshotItems,impressionSlots):null;
  const impressions=impressionAligned&&snapshotItems.length&&snapshotItems.every(x=>Number.isFinite(x.impressionsYesterday))
    ?snapshotItems.reduce((a,x)=>a+x.impressionsYesterday,0):null;
  const overallExposure=impressionAligned?dsExposure(snapshotItems,impressionSlots):null;
  const conversion=impressions!==null&&orders!==null?dsPct(orders,impressions):'—';
  const stock=sum('stock');
  const rating=dsRateBreakdown(currentItems);
  const countActive=scopedRows.filter(x=>x.orders>0||x.sold>0).length;
  // All summary and vendor/product values should use the SAME date filter.
  const selectedRows=scopedRows.map(r=>{
    const item=itemByKey.get(r.packId+'|'+r.vendorId);
    const imp=(impressionDate&&r.date===impressionDate&&Number.isFinite(item?.impressionsYesterday))
      ? item.impressionsYesterday : null;
    return {...r,
      vendorName:item?.vendorName||'—',title:item?.title||'—',rate:item?.rate??null,retired:item?.stockPolicy==='retired',
      impressions:imp,conversion:imp!==null?dsPct(r.orders,imp):'—',
       impressionExposure:imp!==null?(item?.observedExposure||null):null,
       impressionTooltip:imp!==null?dsSlotTooltip(item,impressionSlots):'No dated impression snapshot',
      mtdOrders:item?.mtdOrders??null,mtdSold:item?.mtdSold??null,
    };
  });
  const groups=dsGroups(selectedRows,itemByKey);
  for(const g of groups){
    const vendorItems=scopedItems.filter(x=>String(x.vendorId)===String(g.vendorId));
    g.mtdOrders=vendorItems.length&&vendorItems.every(x=>x.mtdOrders!==null)
      ?vendorItems.reduce((a,x)=>a+x.mtdOrders,0):null;
    g.mtdSold=vendorItems.length&&vendorItems.every(x=>x.mtdSold!==null)
      ?vendorItems.reduce((a,x)=>a+x.mtdSold,0):null;
    g.avgRate=dsRateBreakdown(vendorItems.filter(x=>x.stockPolicy!=='retired')).avg;
    g.impressionExposure=impressionAligned?dsExposure(dsSnapshotItems(vendorItems,impressionDate),impressionSlots):null;
  }
  const rawQuality=[...(report?.issues||[]),...(ds.historySync?.issues||[])];
  const provisionalCount=scopedRows.filter(r=>/provisional planned stock/i.test(r.wasteSource||'')).length;
  let html='<div class="section-title" style="margin:0 0 14px">Dedicated Supply</div>'+
    '<div class="filter-bar" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">'+
      dsCombo('dsReportDate','Period',dateOptions,dsReportDate)+
      (dsReportDate==='custom'?'<label class="flabel" for="dsCustomDate">Date</label><input id="dsCustomDate" type="date" min="'+escapeAttr(period.start||period.end)+'" max="'+escapeAttr(period.end)+'" value="'+escapeAttr(period.single||period.end)+'" style="background:var(--panel-2);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:8px;color-scheme:dark">':'')+
      dsCombo('dsBrandFilter','Brand',[['all','All brands'],...brands.map(name=>[name,name])],dsBrandFilter)+
      dsCombo('dsVendorFilter','Vendor',[['all','All vendors'],...vendors],dsVendorFilter)+
    '</div>'+
    '<div class="section-note" style="margin-top:8px">Period: '+dsEscape(period.from||'—')+' → '+dsEscape(period.to||'—')+' · '+dsNum(new Set(scopedRows.map(r=>r.date)).size)+' recorded days in scope. Missing dates are not treated as zero.</div>'+
    (!scopedRows.length?'<div class="empty-state">No recorded Dedicated data for the selected period and filters.</div>':'');

  // Waste trend shares the period/brand/vendor filters, with additional item filters.
  const wasteVendors=vendors.filter(([id])=>scopedItems.some(x=>String(x.vendorId)===id));
  if(dsWasteVendorFilter!=='all'&&!wasteVendors.some(([id])=>id===dsWasteVendorFilter))
    dsWasteVendorFilter='all';
  const eligibleItems=scopedItems.filter(x=>dsWasteVendorFilter==='all'||String(x.vendorId)===dsWasteVendorFilter);
  const itemOptions=[['all','All items'],...eligibleItems.map(x=>[
    String(x.productId),(x.title||x.productId)+' (#'+x.productId+')'])];
  if(dsWasteItemFilter!=='all'&&!eligibleItems.some(x=>String(x.productId)===dsWasteItemFilter))
    dsWasteItemFilter='all';
  const wasteSeries=dsWasteSeries(ds,scopedItems);
  const latestOrderDate=scopedRows.filter(r=>Number.isFinite(r.orders)&&Number.isFinite(r.sold)).map(r=>r.date).sort().at(-1)||null;
  html+='<div class="section-title" style="margin-top:20px">Daily waste rate · active days only</div>'+
    '<div class="filter-bar" style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">'+
      dsCombo('dsWasteVendorFilter','Waste vendor',[['all','All vendors'],...wasteVendors],dsWasteVendorFilter)+
      dsCombo('dsWasteItemFilter','Item',itemOptions,dsWasteItemFilter)+
    '</div>'+
    '<div class="chart-box" style="padding:18px;margin-top:12px">'+
      '<div style="height:290px"><canvas id="dsWasteTrend"></canvas></div>'+
      '<div class="section-note" style="margin-top:10px">'+
      'Daily waste % = Sum(Waste Qty) / Sum(Allocated Stock Qty) × 100, weighted by stock. '+
      'Historical days use recorded waste; imported recent days use estimated discarded units '+
      '(max(0, dated planned stock − Sold)) for active items. Days without orders or sold are omitted. '+
      'Partial days include only valid rows; dates with no valid rows remain missing, with the line connecting valid observations. Amber = estimated; orange = partial or sold above planned stock. '+
      'Last recorded orders: '+dsEscape(latestOrderDate||'—')+' · Last valid waste: '+dsEscape(wasteSeries.latestValid||'—')+'. '+
      'Partial days: '+dsNum(wasteSeries.partialDays)+'; flagged days: '+dsNum(wasteSeries.flaggedDays)+'. Coverage: '+dsNum(wasteSeries.validDays)+' / '+
      dsNum(wasteSeries.totalDays)+' active days · '+dsEscape(wasteSeries.start||'—')+' → '+
      dsEscape(wasteSeries.end||'—')+'.</div></div>';

  html+='<div class="stat-row">'+
    dsMetric('Orders',dsNum(orders))+
    dsMetric('Sold',dsNum(sold))+
    dsMetric('Impressions',dsNum(impressions))+
    dsMetric('Impression window',dsEscape(dsTimeWindow(overallExposure,impressions)),'First to last impression bucket')+
    dsMetric('30m impression slots',dsTimeSlotCount(overallExposure,impressions),'Not continuous online time')+
    dsMetric('Conversion',conversion)+
    dsMetric('Waste',dsNum(waste),'Recorded or estimated by date')+
    dsMetric('Allocated stock',dsNum(stock),'Sum of recorded product-days')+
    '</div>';
  if(plannedItems.length)html+='<div class="stat-row">'+dsMetric('Planned stock · '+dsEscape(ds.plannedStockDate||'latest'),dsNum(plannedStock),'Current recurring menu · excludes retired packs')+dsMetric('Current planned packs',dsNum(plannedItems.length))+'</div>';
  html+='<div class="stat-row">'+
    dsMetric('Orders MTD (snapshot)',dsNum(mtdOrders),'Current MainData')+
    dsMetric('Sold MTD (snapshot)',dsNum(mtdSold),'Current MainData')+
    dsMetric('Average rating (snapshot)',rating.avg===null?'—':rating.avg.toFixed(2))+
    '</div>';

  if(impressionAligned)html+='<div class="section-title" style="margin-top:20px">Impressions by time · '+dsEscape(impressionDate)+'</div>'+
    (impressionSeries?
      '<div class="chart-box" style="padding:18px"><div style="height:250px"><canvas id="dsImpressionByTime"></canvas></div></div>':
      '<div class="section-note">The half-hour impression chart requires a dashboard data refresh. First/last impression times are available in the tables.</div>')+
    '<div class="section-note" style="margin-top:8px">Counts are per 30-minute bucket. A gap without impressions does not prove a pack was unavailable.</div>';
  const dailyCov=(ds.daily?.days||[]).length?ds.daily.days[0]+' → '+ds.daily.days.at(-1):'—';
  html+='<div class="section-note" style="margin-top:8px;margin-bottom:18px">'+
    'Period orders/sold/waste: Dedicated ledger ('+dsEscape(dailyCov)+'). MTD filter uses recorded current-month days through yesterday (Tehran); separate MTD snapshot: MainData.NewMonthPO/NewMonthPS. '+
    'Conversion = Orders / Impressions. Impression is a single undated yesterday snapshot, provisionally assigned to '+
    dsEscape(impressionDate||'unknown')+'; historical conversion is unavailable.</div>';
  if(provisionalCount)html+='<div class="section-note" style="color:var(--warn)">'+dsNum(provisionalCount)+' product-days use provisional planned stock; estimated waste is subject to confirmation.</div>';
  if(rawQuality.length)html+='<div class="section-note" style="color:var(--warn)">Source warnings: '+dsEscape(rawQuality.slice(0,2).join(' | '))+'</div>';

  // Vendor breakdown — one compact table, matching the current period.
  html+='<div class="section-title" style="margin-top:20px">By vendor</div>'+
    '<div class="table-wrap" style="max-height:370px"><table><thead><tr>'+
    '<th>Vendor</th><th>Packs</th><th>Orders</th><th>Sold</th><th>Impressions</th><th>Observed window</th><th>30m slots</th><th>Conversion</th>'+
    '<th>Waste</th><th>Orders MTD</th><th>Sold MTD</th><th>Avg rating</th></tr></thead><tbody>'+
    groups.map(g=>'<tr><td>'+dsEscape(g.vendorName)+'</td><td>'+dsNum(g.packs.size)+'</td>'+
      '<td>'+dsNum(g.unknownOrders?null:g.orders)+'</td><td>'+dsNum(g.unknownSold?null:g.sold)+'</td>'+
      '<td>'+dsNum(g.impressionKnown?g.impressions:null)+'</td>'+ 
      '<td>'+dsEscape(dsTimeWindow(g.impressionExposure,g.impressionKnown?g.impressions:null))+'</td>'+ 
      '<td>'+dsTimeSlotCount(g.impressionExposure,g.impressionKnown?g.impressions:null)+'</td>'+
      '<td>'+dsPct(g.impressionKnown&&!g.unknownOrders?g.orders:null,g.impressionKnown?g.impressions:null)+'</td>'+
      '<td>'+dsNum(g.unknownWaste?null:g.waste)+'</td><td>'+dsNum(g.mtdOrders)+'</td>'+
      '<td>'+dsNum(g.mtdSold)+'</td><td>'+(g.avgRate===null?'—':g.avgRate.toFixed(2))+'</td></tr>').join('')+
    '</tbody></table></div>';

  html+='<div class="section-title" style="margin-top:20px">Product × day</div>'+
    '<div class="filter-bar" style="margin-bottom:10px"><input id="dsSearch" class="search-box" value="'+escapeAttr(dsSearchText)+'" placeholder="Search pack, product, vendor…" style="max-width:320px"></div>'+
    '<div class="table-wrap" style="max-height:570px"><table><thead><tr>'+
    '<th>Date</th><th>Product / PackID</th><th>Vendor</th><th>Orders</th><th>Sold</th><th>Stock</th><th>Impressions</th><th>Observed window</th><th>30m slots</th><th>Conversion</th><th>Waste</th><th>Orders MTD</th><th>Sold MTD</th><th>Rating</th>'+
    '</tr></thead><tbody id="dsProductRows">'+
    selectedRows.slice().sort((a,b)=>b.date.localeCompare(a.date)||b.orders-a.orders)
      .map(r=>'<tr data-search="'+escapeAttr((r.date+' '+r.packId+' '+r.title+' '+r.vendorName).toLowerCase())+'">'+
        '<td>'+dsEscape(r.date)+'</td><td>'+dsEscape(r.title)+' <span class="dim">#'+dsEscape(r.packId)+'</span>'+(r.retired?' <span class="dim">· Retired</span>':'')+'</td>'+
        '<td>'+dsEscape(r.vendorName)+'</td><td>'+dsNum(r.orders)+'</td><td>'+dsNum(r.sold)+'</td><td title="'+escapeAttr(r.wasteSource||'')+'">'+dsNum(r.stock)+( /provisional planned stock/i.test(r.wasteSource||'')?' *':'')+'</td>'+
        '<td>'+dsNum(r.impressions)+'</td>'+ 
        '<td title="'+escapeAttr(r.impressionTooltip)+'">'+dsEscape(dsTimeWindow(r.impressionExposure,r.impressions))+'</td>'+ 
        '<td>'+dsTimeSlotCount(r.impressionExposure,r.impressions)+'</td>'+ 
        '<td>'+dsEscape(r.conversion)+'</td><td>'+dsNum(r.waste)+'</td>'+
        '<td>'+dsNum(r.mtdOrders)+'</td><td>'+dsNum(r.mtdSold)+'</td>'+
        '<td>'+(r.rate===null?'—':Number(r.rate).toFixed(2))+'</td></tr>').join('')+
    '</tbody></table></div>';

  // Rating analysis, fixed bands: 0–2, 2–4, 4–6, 6–8, 8–10, missing.
  const bands=['0–2','2–4','4–6','6–8','8–10','No rating'];
  html+='<div class="section-title" style="margin-top:20px">Rating analysis</div>'+
    '<div class="chart-box" style="padding:18px">'+
    '<div style="display:flex;gap:22px;align-items:center;flex-wrap:wrap">'+
    '<div><div class="label">Average rating</div><div class="value">'+
      (rating.avg===null?'—':rating.avg.toFixed(2))+'</div><div class="dim">'+dsNum(rating.rated.length)+' rated / '+dsNum(rating.denom)+' packs</div></div>'+
    '<div style="display:flex;flex:1;min-width:220px;gap:12px;align-items:flex-end;justify-content:space-between">'+
      bands.map(k=>{const count=rating.counts[k];const p=rating.denom?count/rating.denom:0;
        return '<div style="flex:1;min-width:32px;text-align:center">'+
        '<div style="height:72px;display:flex;align-items:flex-end;justify-content:center">'+
        '<div style="width:75%;height:'+Math.max(1,Math.round(p*72))+'px;background:var(--accent);border-radius:4px 4px 0 0"></div></div>'+
        '<div style="font-size:12px;margin-top:5px">'+dsNum(count)+'</div>'+
        '<div class="dim" style="font-size:10px;white-space:nowrap">'+dsEscape(k)+'</div></div>';}).join('')+
    '</div></div></div>';
  html+='<div class="section-note" style="margin-top:12px">Waste estimates: 0 on closed days; Narijeh active brand days include scheduled zero-sales hubs. Otherwise max(0, dated plan or effective recurring stock−Sold). Missing stock is unknown. Estimated discarded units are distinguished from recorded physical waste. Rating is the current MainData snapshot, not a historical daily rating. Impression has no date column; observed time buckets are not continuous availability. Avoid comparing non-matching periods.</div>';
  return html;
}
document.getElementById('root').addEventListener('change',e=>{
  if(currentPanel!=='dedicatedSupply')return;
  if(e.target.id==='dsReportDate'){dsReportDate=e.target.value;if(dsReportDate==='custom'&&!dsCustomDate)dsCustomDate=dsYesterdayTehran();render();}
  if(e.target.id==='dsCustomDate'&&e.target.value){dsCustomDate=e.target.value;render();}
  if(e.target.id==='dsBrandFilter'){
    dsBrandFilter=e.target.value;
    dsVendorFilter='all';dsWasteVendorFilter='all';dsWasteItemFilter='all';
    render();
  }
  if(e.target.id==='dsVendorFilter'){
    dsVendorFilter=e.target.value;
    dsWasteVendorFilter='all';dsWasteItemFilter='all';
    render();
  }
  if(e.target.id==='dsWasteVendorFilter'){dsWasteVendorFilter=e.target.value;dsWasteItemFilter='all';render();}
  if(e.target.id==='dsWasteItemFilter'){dsWasteItemFilter=e.target.value;render();}
});
document.getElementById('root').addEventListener('input',e=>{
  if(currentPanel!=='dedicatedSupply'||e.target.id!=='dsSearch')return;
  dsSearchText=e.target.value;
  const q=dsSearchText.toLowerCase().trim();
  document.querySelectorAll('#dsProductRows tr').forEach(row=>{
    row.style.display=(row.dataset.search||'').includes(q)?'':'none';
  });
});
