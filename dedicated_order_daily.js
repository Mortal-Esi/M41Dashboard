'use strict';
const { estimateDatedStock, isNarijeh, dateOf } = require('./dedicated_history_sync');
/**
 * Parse All_Done / ReportOrderDaily at Date × PackID × VendorID grain.
 * Positional columns are defined by the verified report header and
 * fetched in 3 small ranges, rather than downloading all 23 columns.
 */
function asId(value) { return String(value == null ? '' : value).trim().replace(/^['’]/,''); }
function asNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n=Number(String(value).replace(/,/g,''));
  return Number.isFinite(n)&&n>=0&&Number.isInteger(n)?n:null;
}
function asDay(value) {
  const s=String(value==null?'':value).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s)?s:null;
}
const HEADER = {
  a:['OrderDate','PackID'], f:'VendorID', op:['TotalPackOrders','TotalPackSold'],
};
function parseReportOrderDaily(values, expectedPackIds) {
  const errors=[];
  const blocks=values || [];
  const [ab,f,op]=blocks.map(v=>v||[]);
  if(!Array.isArray(ab)||!Array.isArray(f)||!Array.isArray(op))throw Error('Invalid ReportOrderDaily range arrays');
  const header=[ab[0]||[],f[0]||[],op[0]||[]];
  if(header[0][0]!==HEADER.a[0]||header[0][1]!==HEADER.a[1]||
     header[1][0]!==HEADER.f||header[2][0]!==HEADER.op[0]||header[2][1]!==HEADER.op[1])
    throw Error('ReportOrderDaily schema drift: expected A=OrderDate, B=PackID, F=VendorID, O=TotalPackOrders, P=TotalPackSold');
  const tracked=new Set((expectedPackIds||[]).map(asId));
  const dates=new Set();
  const byKey=new Map();
  const max=Math.max(ab.length,f.length,op.length);
  let ignored=0,duplicates=0,invalid=0,observedRows=0;
  for(let index=1; index<max; index++){
    const a=ab[index]||[],ff=f[index]||[],o=op[index]||[];
    const date=asDay(a[0]),packId=asId(a[1]),vendorId=asId(ff[0]);
    if (!date) { if (a[0]||packId) invalid++; continue; }
    dates.add(date);
    if(!tracked.has(packId)){ignored++;continue;}
    observedRows++;
    const orders=asNumber(o[0]),sold=asNumber(o[1]);
    if(!vendorId||orders===null||sold===null){
      errors.push('Invalid daily values at ReportOrderDaily row '+(index+1));invalid++;continue;
    }
    const key=date+'|'+packId+'|'+vendorId;
    if(byKey.has(key)){duplicates++;errors.push('Duplicate date/pack/vendor at report row '+(index+1));continue;}
    byKey.set(key,{date,packId,vendorId,orders,sold,sourceRow:index+1});
  }
  return {
    status:errors.length?'quality_warning':'ok',
    source:'All_Done / ReportOrderDaily',
    dates:[...dates].sort(),
    rows:[...byKey.values()],
    duplicates,invalid,ignored,observedRows,
    issues:errors.slice(0,60),
    latest:[...dates].sort().at(-1)||null,
  };
}
function enrichDedicatedReport(items, report, schedule=new Map(), historyStock=new Map()) {
  if(!report||!Array.isArray(report.dates)||!report.dates.length)
    return {status:report?.status||'missing',source:report?.source||'All_Done / ReportOrderDaily',
      dates:[],latest:null,rows:[],byDate:[],issues:report?.issues||[]};
  const validDates=report.dates;
  const keyed=new Map(report.rows.map(r=>[r.date+'|'+r.packId+'|'+r.vendorId,r]));
  const byDate=[];
  const narijehIds=new Set(items.filter(isNarijeh).map(x=>asId(x.packId||x.productId)+'|'+asId(x.vendorId)));
  const activeDays=new Set(report.rows.filter(r=>Number(r.orders)>0&&narijehIds.has(r.packId+'|'+r.vendorId)).map(r=>r.date));
  let excessCount=0;
  for(const date of validDates) {
    for(const item of items) {
      const id=asId(item.productId),vid=asId(item.vendorId);
      const pack=asId(item.packId||item.productId);
      const key=date+'|'+pack+'|'+vid;
      const entry=vid?keyed.get(key):null;
      const start=dateOf(item.dedicatedStartDate),retired=dateOf(item.retiredFrom);
      if((start&&date<start)||(retired&&date>=retired&&!(Number(entry?.orders)>0||Number(entry?.sold)>0)))continue;
      const missingMapping=!vid||(item.matchStatus==='ambiguous'&&!item.archiveEligible);
      const orders=missingMapping||!entry?null:entry.orders;
      const sold=missingMapping||!entry?null:entry.sold;
      const historical=historyStock.get(date+'|'+id+'|'+vid);
      const dailyStock=schedule.get(key)??historical??null;
      const activeByOrder=orders!==null?orders>0:null;
      const estimate=orders===null||sold===null?{waste:null,over:false}:estimateDatedStock(orders,sold,dailyStock,isNarijeh(item)&&activeDays.has(date));
      const waste=estimate.waste;
      const overCapacity=estimate.over;
      if(overCapacity)excessCount++;
      byDate.push({date,packId:id,vendorId:vid,orders,sold,dailyStock,
        activeByOrder,waste,overCapacity,foundInReport:!!entry});
    }
  }
  const issues=[...(report.issues||[])];
  if(excessCount)issues.push(excessCount+' product-days have sold quantity > dated stock; estimated waste clamped to 0');
  return {
    status:report.status,source:report.source,
    dates:validDates,latest:report.latest,byDate,
    issues,duplicates:report.duplicates,invalid:report.invalid,
    wasteMethod:'Inactive days => estimated waste=0; active Narijeh brand days include scheduled hubs even with zero orders; otherwise max(0, dated schedule or effective recurring stock minus Sold). Missing stock remains unknown. Estimated waste is not a measured physical count.',
    excessCount,
  };
}
module.exports={parseReportOrderDaily,enrichDedicatedReport};
