'use strict';
// Append missing ReportOrderDaily product-days to the existing Dedicated history tab.
// Historical observations are never overwritten. ReportOrderDaily does NOT provide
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
function planAppend(grid, report, items, yesterday) {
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
  const existing=new Set(), latestByItem=new Map();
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
      const itemKey=product+'|'+resolvedVid;
      if(date>(latestByItem.get(itemKey)||''))latestByItem.set(itemKey,date);
    }
  }
  const sorted=(report.rows||[]).filter(x=>x.date<=yesterday).sort((a,b)=>a.date.localeCompare(b.date)||a.packId.localeCompare(b.packId)||a.vendorId.localeCompare(b.vendorId));
  const additions=[],quality=[];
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
    const capacity=number(item.dailyStock);
    // Orders>0 is only an activity proxy. For unobserved production, stock/waste stay unknown.
    const credibleStock=orders>0&&capacity!==null&&sold<=capacity?capacity:null;
    if(orders>0&&capacity!==null&&sold>capacity)quality.push(key+' sold exceeds current stock setting; waste unavailable');
    const waste=credibleStock!==null?credibleStock-sold:null;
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
    cells[c.waste]=waste===null?'':waste;
    cells[c.stock]=credibleStock===null?'':credibleStock;
    cells[c.source]='ReportOrderDaily | estimated unused capacity';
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
  return {header,originalWidth,additions,quality,already:existing.size};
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
async function syncHistory(sheets,spreadsheetId,history,report,items,yesterday) {
  const plan=planAppend(history.grid,report,items,yesterday);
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
  if(plan.additions.length)await sheets.spreadsheets.values.append({
    spreadsheetId,range:tab+'!A:'+colName(plan.header.length-1),
    valueInputOption:'RAW',insertDataOption:'INSERT_ROWS',
    requestBody:{values:plan.additions}});
  // Always re-read to ensure the encrypted dashboard uses the same committed ledger.
  const refreshed=await sheets.spreadsheets.values.get({
    spreadsheetId,range:tab,valueRenderOption:'FORMATTED_VALUE'});
  const grid=refreshed.data.values||[];
  const raw=grid.slice(1).map(row=>Object.fromEntries(grid[0].map((h,i)=>[h,row[i]===undefined?null:row[i]])));
  return {title:history.title,added:plan.additions.length,quality:plan.quality,raw};
}
module.exports={cols,identify,validHeader,planAppend,loadHistory,syncHistory,dateOf};
