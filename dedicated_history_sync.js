'use strict';
// Append missing ReportOrderDaily product-days to the existing Dedicated history tab.
// Recorded historical observations are never overwritten; estimates can be reconciled to the dated schedule.
// ReportOrderDaily does NOT provide
// physical stock or waste; recent rows therefore carry an explicit estimate label.
const norm=x=>String(x==null?'':x).trim().toLowerCase().replace(/[\s_\-]/g,'');
const val=x=>x==null?'':String(x).trim();
const id=x=>val(x).replace(/^['’]/,'');
const number=x=>{const v=val(x).replace(/,/g,'');if(v==='')return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;};
function dateOf(x){
  const s=val(x);if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
  let m=/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if(m)return m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
  m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if(m)return m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
  return '';
}
const aliases={
  date:['Date','OrderDate','Day','تاریخ'],
  id:['ProductID','Product ID','PackID','Pack ID','ItemID','Item ID','شناسه محصول','آیدی محصول'],
  vendor:['VendorID','Vendor ID','RestaurantID','Restaurant ID'],
  orders:['Orders','TotalPackOrders','OrderQty','ReportOrders','PO'],
  packName:['PackName','ProductName','ItemName','full_title'],
  vendorName:['VendorName','VendorTitle','Vendor','RestaurantName'],
  sold:['SoldQty','TotalPackSold','Sold','Sales','SoldQuantity','PS','فروش'],
  waste:['WasteQty','Waste','WastedQty','WasteQuantity','ویست'],
  stock:['StockQty','DailyStock','TotalStock','AvailableStock','Stock','استاک'],
  source:['WasteSource','WasteBasis','DataSource','Source'],
};
function cols(header){
  const keys=header.map(norm),ret={};
  for(const [k,names] of Object.entries(aliases))ret[k]=keys.findIndex(h=>names.some(n=>norm(n)===h));
  return ret;
}
function quoteTab(t){return "'"+String(t).replace(/'/g,"''")+"'";}
function identify(tabs, headerGrids, configured=''){
  if(configured){
    const exact=tabs.find(t=>t.title===configured);
    if(!exact)throw Error('Dedicated history tab not found: '+configured);
    if(!validHeader(headerGrids[exact.title]||[]))throw Error('Dedicated history tab lacks Date, ProductID/PackID, Sold and Waste columns: '+configured);
    return exact.title;
  }
  const preferred=/^(DedicatedSupplyDaily|DS_Daily|DedicatedHistory|DS_History|Historical|History)$/i;
  const eligible=tabs.filter(t=>!['dedicated','force','ds_reportdaily'].includes(t.title.toLowerCase())&&validHeader(headerGrids[t.title]||[]));
  if(eligible.length===1)return eligible[0].title;
  const preferredTabs=eligible.filter(t=>preferred.test(t.title));
  if(preferredTabs.length===1)return preferredTabs[0].title;
  if(!eligible.length)throw Error('No Dedicated history tab with Date, ProductID/PackID, Sold and Waste headers. Set DEDICATED_SUPPLY_HISTORY_TAB in config.local.js.');
  throw Error('Multiple possible Dedicated history tabs: '+eligible.map(x=>x.title).join(', ')+'. Configure DEDICATED_SUPPLY_HISTORY_TAB.');
}
function validHeader(h){const c=cols(h);return c.date>=0&&c.id>=0&&c.sold>=0&&c.waste>=0;}
// A dated schedule is authoritative for planned stock; never substitute today's stock.
function parseStockSchedule(grid) {
  const header=(grid[0]||[]).map(norm);
  const c=Object.fromEntries(['Date','VendorID','PackID','DailyStock'].map(k=>[k,header.indexOf(norm(k))]));
  if(Object.values(c).some(i=>i<0))throw Error('Stock_Schedule schema missing Date, VendorID, PackID or DailyStock');
  const result=new Map();
  for(let i=1;i<grid.length;i++){
    const row=grid[i]||[];
    if(!row.some(x=>val(x)))continue;
    const date=dateOf(row[c.Date]),vendor=id(row[c.VendorID]),pack=id(row[c.PackID]),stock=number(row[c.DailyStock]);
    if(!date||!vendor||!pack||stock===null)throw Error('Invalid Stock_Schedule row '+(i+1));
    const key=date+'|'+pack+'|'+vendor;
    if(result.has(key)&&result.get(key)!==stock)throw Error('Conflicting Stock_Schedule entries: '+key);
    result.set(key,stock);
  }
  return result;
}
function estimateDatedStock(orders,sold,capacity) {
  const active=orders>0||sold>0;
  if(!active)return {stock:0,waste:0,over:false,source:'ReportOrderDaily | inactive by orders/sold'};
  if(capacity===null||capacity===undefined)return {stock:null,waste:null,over:false,source:'ReportOrderDaily | missing dated stock'};
  const over=sold>capacity;
  return {stock:capacity,waste:Math.max(0,capacity-sold),over,
    source:'ReportOrderDaily | Stock_Schedule | estimated unused capacity'+(over?' | Sold exceeds stock':'')};
}
function planAppend(grid, report, items, yesterday, schedule=new Map()) {
  if(!grid?.length||!validHeader(grid[0]))throw Error('Dedicated ledger header is missing or incompatible');
  if(report.status==='quality_warning'&&(report.invalid||report.duplicates))throw Error('ReportOrderDaily has invalid/duplicate tracked rows; refusing history append');
  const header=grid[0].map(val),c=cols(header);
  if(!Array.isArray(report.fields)||report.fields.length<16)
    throw Error('Full ReportOrderDaily columns unavailable; refusing partial-detail history append');
  const originalWidth=header.length;
  // Add provenance and stock columns without changing historical cells.
  for(const [fieldName,required] of [['orders','ReportOrders'],['stock','StockQty'],['source','WasteSource']]){
    if(c[fieldName]<0){c[fieldName]=header.length;header.push(required);}
  }
  // Preserve the 9 historical fields as-is. Existing semantic equivalents
  // are reused (VendorTitle -> VendorName); every other source column is
  // appended with its exact ReportOrderDaily header.
  const aliasesBySource={
    OrderDate:c.date,PackID:c.id,PackName:c.packName,
    VendorID:c.vendor,VendorTitle:c.vendorName,
    TotalPackOrders:c.orders,TotalPackSold:c.sold,
  };
  const detailDestinations=[];
  const seenSource=new Set();
  for(const source of report.fields){
    const name=val(source),normalized=norm(name);
    if(!name||seenSource.has(normalized))
      throw Error('Blank or duplicate ReportOrderDaily source header: '+name);
    seenSource.add(normalized);
    let destination=aliasesBySource[name];
    if(destination===undefined||destination<0)
      destination=header.findIndex(h=>norm(h)===normalized);
    if(destination<0){
      destination=header.length;
      header.push(name);
    }
    detailDestinations.push({source:name,destination});
  }
  const mapped=new Map(), mappingById=new Map();
  for(const item of items||[]){
    if(item.matchStatus!=='matched'||!item.vendorId||!item.packId)continue;
    const target=id(item.productId),pack=id(item.packId),vid=id(item.vendorId);
    const key=pack+'|'+vid;
    mapped.set(key,item);
    if(!mappingById.has(target))mappingById.set(target,new Set());
    mappingById.get(target).add(vid);
  }
  const existing=new Set(), latestByItem=new Map(), repairs=[], quality=[];
  let latestHistoryDate='';
  for(let i=1;i<grid.length;i++){
    const row=grid[i]||[];
    if(!row.some(x=>val(x)))continue;
    const date=dateOf(row[c.date]);
    const product=id(row[c.id]);
    if(!date||!product)throw Error('Invalid date/product in Dedicated historical row '+(i+1)+'; not safe to deduplicate');
    const vendors=mappingById.get(product);
    const vid=c.vendor>=0?id(row[c.vendor]):'';
    const resolvedVid=vid||(vendors?.size===1?[...vendors][0]:'');
    if(vid)existing.add(date+'|'+product+'|'+vid);
    else if(resolvedVid)existing.add(date+'|'+product+'|'+resolvedVid);
    else existing.add(date+'|'+product+'|*');
    if(date>latestHistoryDate)latestHistoryDate=date;
    if(resolvedVid){
      // Only correct imported estimates with an exact scheduled date. Preserve manually recorded history.
      const item=items.find(x=>id(x.productId)===product&&id(x.vendorId)===resolvedVid&&x.matchStatus==='matched');
      const scheduleKey=date+'|'+id(item?.packId)+'|'+resolvedVid;
      if(date<=yesterday&&item&&schedule.has(scheduleKey)&&/^ReportOrderDaily\b/i.test(val(row[c.source]))){
        const orders=number(row[c.orders]),sold=number(row[c.sold]);
        if(orders!==null&&sold!==null){
          const estimate=estimateDatedStock(orders,sold,schedule.get(scheduleKey));
          if(estimate.over)quality.push(scheduleKey+' sold exceeds dated planned stock');
          const fields=[[c.stock,estimate.stock],[c.waste,estimate.waste],[c.source,estimate.source]];
          for(const [column,value] of fields)if(val(row[column])!==val(value))repairs.push({row:i+1,column,value:value===null?'':value});
        }
      }
      const itemKey=product+'|'+resolvedVid;
      if(date>(latestByItem.get(itemKey)||''))latestByItem.set(itemKey,date);
    }
  }
  const sorted=(report.rows||[]).filter(x=>x.date<=yesterday).sort((a,b)=>a.date.localeCompare(b.date)||a.packId.localeCompare(b.packId)||a.vendorId.localeCompare(b.vendorId));
  const additions=[];
  for(const row of sorted){
    const item=mapped.get(id(row.packId)+'|'+id(row.vendorId));
    if(!item)continue;
    const product=id(item.productId),vid=id(item.vendorId);
    const key=row.date+'|'+product+'|'+vid;
    // This job extends the recorded history; it must not fabricate a
    // pre-launch period or backfill older, non-dedicated sales.
    const baseline=latestByItem.get(product+'|'+vid)||latestHistoryDate;
    if(baseline&&row.date<=baseline)continue;
    if(existing.has(key)||existing.has(row.date+'|'+product+'|*'))continue;
    if(c.vendor<0&&(mappingById.get(product)?.size||0)>1)
      throw Error('Historical ledger lacks VendorID but ProductID maps to multiple vendors: '+product);
    const orders=number(row.orders),sold=number(row.sold);
    if(orders===null||sold===null)throw Error('Invalid ReportOrderDaily values for '+key);
    const capacity=schedule.get(row.date+'|'+id(item.packId)+'|'+vid)??null;
    const estimate=estimateDatedStock(orders,sold,capacity);
    if(estimate.over)quality.push(key+' sold exceeds dated planned stock; waste clamped to 0');
    if(estimate.stock===null)quality.push(key+' missing dated Stock_Schedule entry');
    if(!row.details||!report.fields.every(name=>Object.prototype.hasOwnProperty.call(row.details,name)))
      throw Error('Incomplete ReportOrderDaily detail for '+key+'; no partial row will be appended');
    const cells=Array(header.length).fill('');
    // Match the existing historical ledger's date text (M/D/YYYY).
    const [yyyy,mm,dd]=row.date.split('-');
    cells[c.date]=Number(mm)+'/'+Number(dd)+'/'+yyyy;
    cells[c.id]=product;
    if(c.vendor>=0)cells[c.vendor]=vid;
    if(c.packName>=0)cells[c.packName]=val(item.title);
    if(c.vendorName>=0)cells[c.vendorName]=val(item.vendorName);
    cells[c.orders]=orders;
    cells[c.sold]=sold;
    cells[c.waste]=estimate.waste===null?'':estimate.waste;
    cells[c.stock]=estimate.stock===null?'':estimate.stock;
    cells[c.source]=estimate.source;
    // Full daily source detail: 23 current columns, and future added
    // nonempty headers, with original source types preserved where useful.
    const numericSource=new Set(['Rate','Kitchen','CityID','MarketingAreaID',
      'LunchOrders','DinnerOrders','IraniOrdersArea','FastFoodOrdersArea',
      'TotalOrdersArea']);
    const boolSource=new Set(['TopPack','TopAreas']);
    const canonical=new Set(['OrderDate','PackID','VendorID','TotalPackOrders','TotalPackSold']);
    for(const {source,destination} of detailDestinations){
      if(canonical.has(source))continue;
      const raw=row.details[source];
      const value=val(raw);
      if(value==='')continue;
      if(numericSource.has(source)){
        const n=Number(value.replace(/,/g,''));
        if(!Number.isFinite(n))throw Error('Invalid '+source+' value for '+key);
        cells[destination]=n;
      } else if(boolSource.has(source)&&/^(TRUE|FALSE)$/i.test(value)){
        cells[destination]=value.toUpperCase()==='TRUE';
      } else cells[destination]=value;
    }
    // Ensure an empty source title cannot erase existing known item metadata.
    additions.push(cells);
    existing.add(key);
  }
  return {header,originalWidth,additions,repairs,quality,already:existing.size};
}
async function loadHistory(sheets,spreadsheetId,tabs,configured='') {
  const candidates=tabs.filter(t=>t.title!=='Dedicated'&&t.title!=='Force');
  const h=await Promise.all(candidates.map(t=>sheets.spreadsheets.values.get({
    spreadsheetId,range:quoteTab(t.title)+'!A1:AZ1',valueRenderOption:'FORMATTED_VALUE'})));
  const headerGrids=Object.fromEntries(candidates.map((t,i)=>[t.title,h[i].data.values?.[0]||[]]));
  const title=identify(candidates,headerGrids,configured);
  const values=await sheets.spreadsheets.values.get({
    spreadsheetId,range:quoteTab(title),valueRenderOption:'FORMATTED_VALUE'});
  const properties=tabs.find(t=>t.title===title);
  return {title,grid:values.data.values||[],sheetId:properties?.sheetId,columnCount:properties?.gridProperties?.columnCount||0};
}
async function syncHistory(sheets,spreadsheetId,history,report,items,yesterday,schedule=new Map()) {
  const plan=planAppend(history.grid,report,items,yesterday,schedule);
  const tab=quoteTab(history.title);
  // Sheets values.update cannot write beyond a sheet's grid dimensions.
  if(history.columnCount>0&&plan.header.length>history.columnCount){
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[{
      updateSheetProperties:{properties:{
        sheetId:history.sheetId,gridProperties:{columnCount:plan.header.length}
      },fields:'gridProperties.columnCount'}
    }]}});
  }
  const colName=n=>{let t='';for(let k=n+1;k;k=Math.floor((k-1)/26))t=String.fromCharCode(65+(k-1)%26)+t;return t;};
  if(plan.header.length>plan.originalWidth){
    const newHeader=plan.header.slice(plan.originalWidth);
    // Header extension is non-destructive. Empty previous columns remain untouched.
    const left=colName(plan.originalWidth),right=colName(plan.header.length-1);
    await sheets.spreadsheets.values.update({
      spreadsheetId,range:tab+'!'+left+'1:'+right+'1',
      valueInputOption:'RAW',requestBody:{values:[newHeader]}});
  }
  if(plan.repairs.length)await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,requestBody:{valueInputOption:'RAW',data:plan.repairs.map(p=>({
      range:tab+'!'+colName(p.column)+p.row,values:[[p.value]]
    }))}});
  if(plan.additions.length)await sheets.spreadsheets.values.append({
    spreadsheetId,range:tab+'!A:'+colName(plan.header.length-1),
    valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',
    requestBody:{values:plan.additions}});
  // Always re-read to ensure the encrypted dashboard uses the same committed ledger.
  const refreshed=await sheets.spreadsheets.values.get({
    spreadsheetId,range:tab,valueRenderOption:'FORMATTED_VALUE'});
  const grid=refreshed.data.values||[];
  const raw=grid.slice(1).map(row=>Object.fromEntries(grid[0].map((h,i)=>[h,row[i]===undefined?null:row[i]])));
  return {title:history.title,added:plan.additions.length,repairedRows:new Set(plan.repairs.map(p=>p.row)).size,quality:plan.quality,raw};
}
module.exports={cols,identify,validHeader,planAppend,loadHistory,syncHistory,dateOf,parseStockSchedule,estimateDatedStock};
