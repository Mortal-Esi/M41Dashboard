'use strict';

/**
 * Dedicated Supply source contract.
 *
 * Tab 1 of DEDICATED_SUPPLY_SPREADSHEET_ID lists Product IDs.
 * Optional tab DedicatedSupplyDaily supplies audited operational facts;
 * no purchases, sales or margins are inferred from vendor-level M41 orders.
 * All results go into dashboard_data.enc via the existing encrypt pipeline.
 */
function idOf(v) {
  if (v === undefined || v === null) return '';
  return String(v).trim().replace(/^['’]/, '');
}
function textOf(v) { return v === undefined || v === null ? '' : String(v).trim(); }
function numberOf(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function field(row, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  }
  const normalize = s => String(s).trim().toLowerCase().replace(/[\s_\-]/g, '');
  const wanted = new Set(names.map(normalize));
  const key = Object.keys(row).find(k => wanted.has(normalize(k)));
  return key === undefined ? undefined : row[key];
}
const ID_FIELDS = ['ProductID','Product ID','Product Id','Product IDs','product_id','PackID','Pack ID','ItemID','Item ID','شناسه محصول','آیدی محصول'];
function readProductIds(grid) {
  if (!Array.isArray(grid) || grid.length === 0) return {ids:[], duplicates:0, header:'', invalidRows:0, records:[], missingStock:0};
  const normalize = s => textOf(s).toLowerCase().replace(/[\s_\-]/g, '');
  const fields = new Set(ID_FIELDS.map(normalize));
  const first = grid[0] || [];
  const headIndex = first.findIndex(v => fields.has(normalize(v)));
  const header = headIndex >= 0 ? textOf(first[headIndex]) : '';
  const col = headIndex >= 0 ? headIndex : 0;
  const values = headIndex >= 0 ? grid.slice(1) : grid;
  const headerIndex = name => first.findIndex(h => normalize(h) === normalize(name));
  const vendorCol = headIndex >= 0 ? headerIndex('Vendor') : -1;
  const vendorIdCol = headIndex >= 0 ? headerIndex('VendorID') : -1;
  const titleCol = headIndex >= 0 ? headerIndex('full_title') : -1;
  const stockCol = headIndex >= 0 ? headerIndex('DailyStock') : -1;
  const startCol = headIndex >= 0 ? headerIndex('DedicatedStartDate') : -1;
  const policyCol = headIndex >= 0 ? headerIndex('StockPolicy') : -1;
  const baselineCol = headIndex >= 0 ? headerIndex('BaselineStock') : -1;
  const recurringCol = headIndex >= 0 ? headerIndex('RecurringFrom') : -1;
  const retiredCol = headIndex >= 0 ? headerIndex('RetiredFrom') : -1;
  const explicitPackIds = normalize(header)==='packid';
  const ids = [], records = [];
  let missingStock = 0;
  const seen = new Set();
  let duplicates = 0;
  let invalidRows = 0;
  for (const row of values) {
    const id = idOf((row || [])[col]);
    if (!id) continue;
    if (/^#(N\/A|REF!|VALUE!|ERROR!)/i.test(id)) { invalidRows++; continue; }
    if (seen.has(id)) { duplicates++; continue; }
    ids.push(id); seen.add(id);
    const dailyStock = stockCol >= 0 ? numberOf((row || [])[stockCol]) : null;
    if (dailyStock === null) missingStock++;
    records.push({id, vendorId:vendorIdCol>=0 ? idOf(row[vendorIdCol]) : '',
      vendorName:vendorCol>=0 ? textOf(row[vendorCol]) : '',
      title:titleCol>=0 ? textOf(row[titleCol]) : '', dailyStock, explicitPackIds,
      dedicatedStartDate:startCol>=0 ? textOf(row[startCol]) : '',
      stockPolicy:policyCol>=0 ? textOf(row[policyCol]).toLowerCase() : '',
      baselineStock:baselineCol>=0 ? numberOf(row[baselineCol]) : null,
      recurringFrom:recurringCol>=0 ? textOf(row[recurringCol]) : '',
      retiredFrom:retiredCol>=0 ? textOf(row[retiredCol]) : ''});
  }
  return {ids, duplicates, header, invalidRows, records, missingStock};
}
function clock(v) {
  const raw=textOf(v);
  if (!raw) return null;
  const match=/^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw);
  if (!match) return null;
  const hh=Number(match[1]), mm=Number(match[2]);
  if(hh>23||mm>59)return null;
  return String(hh).padStart(2,'0')+':'+match[2];
}
function ymd(v) {
  const s=textOf(v);
  if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  return m?m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0'):null;
}
function mapDaily(raw, ids) {
  if(raw===null)return {status:'missing',rows:[],days:[],issues:[],latest:null};
  const tracked=new Set(ids.map(idOf)),rows=[],issues=[],seen=new Set();
  for(let i=0;i<raw.length;i++){
    const r=raw[i]||{};
    if(!Object.values(r).some(v=>textOf(v)))continue;
    const date=ymd(field(r,['Date','OrderDate','Day','تاریخ']));
    const productId=idOf(field(r,ID_FIELDS));
    if(!date||!productId){issues.push('History row '+(i+2)+': invalid Date / ProductID');continue;}
    if(!tracked.has(productId)){issues.push('History row '+(i+2)+': product not tracked by Dedicated tab');continue;}
    const vendorId=idOf(field(r,['VendorID','Vendor ID','RestaurantID']));
    const key=date+'|'+productId+'|'+vendorId;
    if(seen.has(key)){issues.push('History row '+(i+2)+': duplicate Date / ProductID / VendorID');continue;}
    seen.add(key);
    const sold=numberOf(field(r,['SoldQty','TotalPackSold','Sold','Sales','SoldQuantity','PS','فروش']));
    const waste=numberOf(field(r,['WasteQty','Waste','WastedQty','WasteQuantity','ویست']));
    const orders=numberOf(field(r,['ReportOrders','Orders','TotalPackOrders','OrderQty','PO']));
    const purchased=numberOf(field(r,['PurchasedQty']));
    const opening=numberOf(field(r,['OpeningStockQty']));
    const returned=numberOf(field(r,['ReturnedQty']));
    const stockExplicit=numberOf(field(r,['StockQty','DailyStock','TotalStock','AvailableStock','Stock','استاک']));
    // If historical quantities are audited but Stock is absent, sold + waste
    // is a transparent accounted-stock denominator, NOT contracted capacity.
    const stock=stockExplicit!==null?stockExplicit:
      (sold!==null&&waste!==null ? sold+waste : null);
    const stockBasis=stockExplicit!==null?'reported_stock':
      (stock!==null?'derived_sold_plus_waste':'unavailable');
    const wasteSource=textOf(field(r,['WasteSource','WasteBasis','DataSource','Source']))||'Historical recorded';
    if(sold===null){issues.push('History row '+(i+2)+': Sold missing');continue;}
    if(stock!==null&&waste!==null&&sold+waste>stock+0.001)
      issues.push('History row '+(i+2)+': Sold + Waste exceeds stock');
    const fullyReconciled=opening!==null&&purchased!==null&&waste!==null&&returned!==null;
    const closingExpected=fullyReconciled?opening+purchased-sold-waste-returned:null;
    const closingReported=numberOf(field(r,['ClosingStockQty']));
    const availabilityFrom=clock(field(r,['AvailableFrom','AvailabilityFrom','AvailableStart']));
    const availabilityTo=clock(field(r,['AvailableTo','AvailabilityTo','AvailableEnd']));
    const unitCost=numberOf(field(r,['UnitCostToman']));
    const netSales=numberOf(field(r,['NetSalesToman']));
    rows.push({
      date,productId,vendorId,orders,sold,waste,stock,stockBasis,wasteSource,
      purchased,opening,returned,availabilityFrom,availabilityTo,
      available:stock,closing:closingReported!==null?closingReported:closingExpected,
      unitCost,netSales,estimatedContribution:unitCost!==null&&netSales!==null?netSales-sold*unitCost:null,
    });
  }
  const days=[...new Set(rows.map(r=>r.date))].sort();
  return {status:issues.length?'quality_warning':'ok',rows,days,latest:days.at(-1)||null,issues:issues.slice(0,100)};
}

function observedExposure(bySlot, timeSlots) {
  if (!Array.isArray(bySlot) || !Array.isArray(timeSlots) || bySlot.length !== timeSlots.length) return null;
  const active = [];
  for (let i=0;i<bySlot.length;i++) if (Number(bySlot[i])>0) active.push(i);
  if (!active.length) return null;
  const first = active[0], last = active[active.length-1];
  // Observed impressions only. A nonzero 30-minute bucket does NOT prove
  // continuous availability, and the last bucket can be only partially seen.
  const toEnd = t => {
    const match = /^(\d{2}):(\d{2})$/.exec(String(t));
    if (!match) return null;
    const m = Number(match[1])*60+Number(match[2])+30;
    return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  };
  return {
    firstSeenBucket:timeSlots[first],
    lastSeenBucket:timeSlots[last],
    lastBucketEnd:toEnd(timeSlots[last]),
    observedBuckets:active.length,
    totalBuckets:timeSlots.length,
    meaning:'First/last buckets with impressions; NOT actual available hours',
  };
}
function buildDedicatedSupply({idGrid, mainRows, impressionRows, impressionSlots=null, orderRows, biRows, dailyRaw=null, sourceTab=''}) {
  const parsed = readProductIds(idGrid);
  const productMap = new Map(), packMap = new Map();
  for (const r of mainRows || []) {
    const productId = idOf(field(r,['ProductID','Product ID','product_id']));
    const packId = idOf(field(r,['PackID','Pack ID']));
    if (productId) { if (!productMap.has(productId)) productMap.set(productId,[]); productMap.get(productId).push(r); }
    if (packId) { if (!packMap.has(packId)) packMap.set(packId,[]); packMap.get(packId).push(r); }
  }
  const areaByVendor = new Map(), orderByVendor = new Map();
  for (const r of orderRows || []) {
    const id=idOf(r.VendorID);
    if (!id) continue;
    if (!orderByVendor.has(id)) orderByVendor.set(id,r);
    if (!areaByVendor.has(id) && textOf(r.MarketingAreaName)) areaByVendor.set(id,textOf(r.MarketingAreaName));
  }
  for (const r of biRows || []) {
    const id=idOf(field(r,['Vendor ID','VendorID']));
    if (id && !areaByVendor.has(id) && textOf(r.Area)) areaByVendor.set(id,textOf(r.Area));
  }
  const impressionByPack = new Map();
  const bucketsByPack = new Map();
  for (const r of impressionRows || []) {
    const id=idOf(r.PackID);
    if (!id) continue;
    impressionByPack.set(id,(impressionByPack.get(id)||0)+(numberOf(r.total_impression)||0));
    if(Array.isArray(r.bySlot)){
      if(!bucketsByPack.has(id)) bucketsByPack.set(id,new Array(r.bySlot.length).fill(0));
      const buckets=bucketsByPack.get(id);
      for(let i=0;i<buckets.length;i++) buckets[i]+=(numberOf(r.bySlot[i])||0);
    }
  }
  const items = parsed.records.map(source => {
    const id = source.id;
    const forVendor=rows=>(rows||[]).filter(r=>!source.vendorId||idOf(r.VendorID)===source.vendorId);
    let matchedBy=source.explicitPackIds?'PackID':'ProductID';
    let matches=forVendor(source.explicitPackIds?packMap.get(id):productMap.get(id));
    if(!matches.length&&!source.explicitPackIds){matches=forVendor(packMap.get(id));matchedBy='PackID (unverified equivalence)';}
    const archiveIdentity={
      productId:id,packId:source.explicitPackIds?id:null,vendorId:source.vendorId||null,
      archiveEligible:!!(source.explicitPackIds&&source.vendorId),
      dedicatedStartDate:source.dedicatedStartDate||null,
      stockPolicy:source.stockPolicy,baselineStock:source.baselineStock,
      recurringFrom:source.recurringFrom||null,retiredFrom:source.retiredFrom||null,
      title:source.title||null,vendorName:source.vendorName||null,dailyStock:source.dailyStock,
    };
    const vendorIds = new Set(matches.map(r=>idOf(r.VendorID)));
    if (vendorIds.size>1 || matches.some(r=>idOf(r.VendorID)==='')) {
      return {...archiveIdentity,matchStatus:'ambiguous',matchedBy};
    }
    if (!matches.length) {
      // The Dedicated list supplies the authoritative PackID/vendor pair.
      // An absent MainData row does not invalidate historical orders or exposure.
      const seenSlots=archiveIdentity.packId&&bucketsByPack.has(id)?bucketsByPack.get(id).slice():null;
      return {...archiveIdentity,matchStatus:'not_found',matchedBy:null,
        active:null,rate:null,mtdOrders:null,mtdSold:null,
        impressionsYesterday:archiveIdentity.packId&&impressionByPack.has(id)?impressionByPack.get(id):null,
        impressionBySlot:seenSlots,observedExposure:seenSlots?observedExposure(seenSlots,impressionSlots):null};
    }
    const r=matches[0], vendorId=idOf(r.VendorID), packId=idOf(r.PackID);
    const isActive = Number(r.Activity)===1 && Number(r.Deleted || 0)===0;
    const price=numberOf(r.price), discountRatio=numberOf(r.DiscountSFRatio);
    const rate=numberOf(r.Rate);
    const ord=orderByVendor.get(vendorId);
    const actualPackOrders=numberOf(field(r,['PO']));
    const actualPackSold=numberOf(field(r,['PS']));
    const mtdOrders=numberOf(field(r,['NewMonthPO']));
    const mtdSold=numberOf(field(r,['NewMonthPS']));
    const seenSlots=packId && bucketsByPack.has(packId)
      ? bucketsByPack.get(packId).slice() : null;
    const seenWindow=seenSlots ? observedExposure(seenSlots, impressionSlots) : null;
    return {
      productId:id, packId, matchStatus:'matched', matchedBy, dailyStock:source.dailyStock,
      archiveEligible:!!(packId&&vendorId), dedicatedStartDate:source.dedicatedStartDate||null,
      stockPolicy:source.stockPolicy,baselineStock:source.baselineStock,
      recurringFrom:source.recurringFrom||null,retiredFrom:source.retiredFrom||null,
      vendorId, vendorName:textOf(r.Title), title:textOf(r.full_title), city:textOf(r.City),
      area:areaByVendor.get(vendorId)||'Unknown', tier:textOf(r.VendorTier),
      kitchen:Number(r.Kitchen)===1, active:isActive, price, rate,
      snappDiscountToman:price!==null && discountRatio!==null ? price*discountRatio/100 : null,
      impressionsYesterday:packId && impressionByPack.has(packId) ? impressionByPack.get(packId) : null,
      ordersYesterday:actualPackOrders,
      soldYesterday:actualPackSold,
      mtdOrders, mtdSold,
      observedExposure:seenWindow,
      impressionBySlot:seenSlots,
      availabilityStart:null, availabilityEnd:null,
      vendorM41OrdersYesterday:ord ? numberOf(ord.M41VO) : null,
      vendorM41OrdersMtd:ord ? numberOf(ord.NewMonthM41VO) : null,
    };
  });
  const matched=items.filter(r=>r.matchStatus==='matched');
  const daily=mapDaily(dailyRaw,parsed.ids);
  // Historical sheets may have omitted VendorID when ProductID was unique.
  // Use only an unambiguous mapping, never an arbitrary vendor guess.
  const ownerByProduct=new Map();
  for(const item of items.filter(x=>x.matchStatus==='matched'||x.archiveEligible)){
    if(!ownerByProduct.has(item.productId))ownerByProduct.set(item.productId,new Set());
    ownerByProduct.get(item.productId).add(String(item.vendorId));
  }
  for(const r of daily.rows){
    if(r.vendorId)continue;
    const matches=ownerByProduct.get(r.productId);
    if(matches?.size===1)r.vendorId=[...matches][0];
  }
  return {
    status:parsed.ids.length ? 'ok' : 'empty_ids',
    sourceTab, idHeader:parsed.header, duplicates:parsed.duplicates, invalidIds:parsed.invalidRows,
    missingStock:parsed.missingStock,
    idMappingNote:'Explicit Dedicated PackID/vendor pairs remain archivable without MainData; legacy ProductID mappings require a match.',
    items, daily,
    impressionSlots:Array.isArray(impressionSlots)?impressionSlots.slice():null,
    summary:{
      tracked:items.length, matched:matched.length,
      dailyStockCapacity:items.every(r=>r.dailyStock!==null) ? items.reduce((a,r)=>a+r.dailyStock,0) : null,
      ordersYesterday:matched.every(r=>r.ordersYesterday!==null)
        ? matched.reduce((a,r)=>a+r.ordersYesterday,0) : null,
      ordersCoverage:matched.filter(r=>r.ordersYesterday!==null).length,
      soldYesterday:matched.every(r=>r.soldYesterday!==null)
        ? matched.reduce((a,r)=>a+r.soldYesterday,0) : null,
      soldCoverage:matched.filter(r=>r.soldYesterday!==null).length,
      mtdOrders:matched.length && matched.every(r=>r.mtdOrders!==null) ? matched.reduce((a,r)=>a+r.mtdOrders,0) : null,
      mtdSold:matched.length && matched.every(r=>r.mtdSold!==null) ? matched.reduce((a,r)=>a+r.mtdSold,0) : null,
      actualAvailabilityCoverage:0,
      observedExposureCoverage:matched.filter(r=>r.observedExposure!==null).length,
      ambiguous:items.filter(r=>r.matchStatus==='ambiguous').length,
      notFound:items.filter(r=>r.matchStatus==='not_found').length,
      active:matched.filter(r=>r.active).length,
      inactive:matched.filter(r=>!r.active).length,
      vendors:new Set(matched.map(r=>r.vendorId)).size,
      impressionsYesterday:matched.reduce((s,r)=>s+(r.impressionsYesterday||0),0),
      productsSeenYesterday:matched.filter(r=>(r.impressionsYesterday||0)>0).length,
      packIdFallbacks:matched.filter(r=>r.matchedBy.startsWith('PackID')).length,
    }
  };
}
module.exports = {readProductIds, mapDaily, observedExposure, buildDedicatedSupply, clock};
