'use strict';
// Upsert ReportOrderDaily orders/sold by date, pack and vendor; preserve manually recorded stock/waste.
// Backfill observable gaps and reconcile estimates against the dated schedule.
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
  result.provisionalKeys=new Set();
  result.recurringKeys=new Set();
  const matchStatus=header.indexOf(norm('MatchStatus'));
  for(let i=1;i<grid.length;i++){
    const row=grid[i]||[];
    if(!row.some(x=>val(x)))continue;
    const date=dateOf(row[c.Date]),vendor=id(row[c.VendorID]),pack=id(row[c.PackID]),stock=number(row[c.DailyStock]);
    if(!date||!vendor||!pack||stock===null)throw Error('Invalid Stock_Schedule row '+(i+1));
    const key=date+'|'+pack+'|'+vendor;
    if(result.has(key)&&result.get(key)!==stock)throw Error('Conflicting Stock_Schedule entries: '+key);
    result.set(key,stock);
    if(matchStatus>=0&&norm(row[matchStatus])==='provisional')result.provisionalKeys.add(key);
  }
  return result;
}
function estimateDatedStock(orders,sold,capacity,brandActive=false) {
  const active=orders>0||sold>0||(brandActive&&capacity>0);
  if(!active)return {stock:0,waste:0,over:false,source:'ReportOrderDaily | inactive by orders/sold'};
  if(capacity===null||capacity===undefined)return {stock:null,waste:null,over:false,source:'ReportOrderDaily | missing dated stock'};
  const over=sold>capacity;
  return {stock:capacity,waste:Math.max(0,capacity-sold),over,
    source:'ReportOrderDaily | Stock_Schedule | estimated unused capacity'+(brandActive&&orders===0&&sold===0?' | Narijeh active brand day':'')+(over?' | Sold exceeds stock':'')};
}
function markStockEstimate(estimate,schedule,key){
  if(estimate.stock!==null&&estimate.stock>0){
    if(schedule.recurringKeys?.has(key))estimate.source+=' | effective recurring baseline';
    if(schedule.provisionalKeys?.has(key))estimate.source+=' | provisional planned stock';
  }
  return estimate;
}
function isNarijeh(item){return /ناریجه/.test(val(item?.vendorName).replace(/ي/g,'ی'));}
function prepareDedicatedStock(items,report,historyDates,yesterday,schedule){
  const dates=[...new Set([...(report.dates||[]),...(historyDates||[])])].filter(d=>d<=yesterday);
  const known=new Map(items.map(item=>[id(item.packId||item.productId)+'|'+id(item.vendorId),item]));
  for(const item of items){
    if(item.stockPolicy!=='recurring')continue;
    const start=dateOf(item.recurringFrom),stock=number(item.baselineStock);
    if(!start||stock===null)throw Error('Invalid recurring Dedicated stock policy for '+item.productId);
    for(const date of dates){
      if(date<start)continue;
      const key=date+'|'+id(item.packId||item.productId)+'|'+id(item.vendorId);
      if(!schedule.has(key)){schedule.set(key,stock);(schedule.recurringKeys??=new Set()).add(key);}
    }
  }
  const activeDays=new Set((report.rows||[]).filter(r=>r.date<=yesterday&&Number(r.orders)>0&&isNarijeh(known.get(id(r.packId)+'|'+id(r.vendorId)))).map(r=>r.date));
  const keyed=new Set((report.rows||[]).map(r=>r.date+'|'+id(r.packId)+'|'+id(r.vendorId)));
  // User-confirmed: if any Narijeh hub sells on a reported day, all scheduled hubs
  // are included; an omitted scheduled hub gets an explicit inferred zero row.
  if(!report.invalid&&!report.duplicates&&Array.isArray(report.fields)){
    let inferred=0;
    for(const date of activeDays)for(const item of items){
      if(!isNarijeh(item))continue;
      const pack=id(item.packId||item.productId),vendor=id(item.vendorId),key=date+'|'+pack+'|'+vendor;
      const start=dateOf(item.dedicatedStartDate),retired=dateOf(item.retiredFrom);
      if((start&&date<start)||(retired&&date>=retired)||!(schedule.get(key)>0)||keyed.has(key))continue;
      const details=Object.fromEntries(report.fields.map(f=>[f,'']));
      const knownValues={OrderDate:date,PackID:pack,VendorID:vendor,PackName:item.title||'',VendorTitle:item.vendorName||'',TotalPackOrders:0,TotalPackSold:0};
      for(const [field,value] of Object.entries(knownValues))if(Object.hasOwn(details,field))details[field]=value;
      report.rows.push({date,packId:pack,vendorId:vendor,orders:0,sold:0,details,inferredNarijehZero:true});
      keyed.add(key);inferred++;
    }
    if(inferred)(report.issues??=[]).push(inferred+' scheduled Narijeh hub-days inferred zero on active brand days');
  }
  return activeDays;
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
  // Match archive keys to the explicitly tracked pack/vendor pair, even when
  // MainData no longer contains that pack. Never infer a different vendor.
  const mapped=new Map(), mappingById=new Map();
  for(const item of items||[]){
    if((item.matchStatus!=='matched'&&!item.archiveEligible)||!item.vendorId||!item.packId)continue;
    const target=id(item.productId),pack=id(item.packId),vid=id(item.vendorId);
    mapped.set(pack+'|'+vid,item);
    if(!mappingById.has(target))mappingById.set(target,new Set());
    mappingById.get(target).add(vid);
  }
  const existing=new Map(), firstByItem=new Map(), manualFirstByItem=new Map(), repairs=[], quality=[];
  let earliestHistoryDate='';
  const auto=row=>/^ReportOrderDaily\b/i.test(val(row[c.source]));
  const remember=(map,key,date)=>{if(!map.has(key)||date<map.get(key))map.set(key,date);};
  for(let i=1;i<grid.length;i++){
    const row=grid[i]||[];
    if(!row.some(x=>val(x)))continue;
    const date=dateOf(row[c.date]), product=id(row[c.id]);
    if(!date||!product)throw Error('Invalid date/product in Dedicated historical row '+(i+1));
    if(!earliestHistoryDate||date<earliestHistoryDate)earliestHistoryDate=date;
    const vendors=mappingById.get(product), vid=c.vendor>=0?id(row[c.vendor]):'';
    const resolvedVid=vid||(vendors?.size===1?[...vendors][0]:'');
    const key=date+'|'+product+'|'+(resolvedVid||'*');
    if(existing.has(key))throw Error('Duplicate Dedicated history key: '+key+'; reconcile before syncing');
    existing.set(key,{row,index:i+1});
    if(resolvedVid){
      const itemKey=product+'|'+resolvedVid;
      remember(firstByItem,itemKey,date);
      if(!auto(row))remember(manualFirstByItem,itemKey,date);
    }
  }
  const sorted=(report.rows||[]).filter(x=>x.date<=yesterday&&(!earliestHistoryDate||x.date>=earliestHistoryDate))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.packId.localeCompare(b.packId)||a.vendorId.localeCompare(b.vendorId));
  const observedFirstByItem=new Map(), startByItem=new Map();
  const narijehActiveDays=new Set(sorted.filter(r=>Number(r.orders)>0&&isNarijeh(mapped.get(id(r.packId)+'|'+id(r.vendorId)))).map(r=>r.date));
  for(const [key,e] of existing){const [date,product,vid]=key.split('|');if(Number(e.row[c.orders])>0&&isNarijeh(items.find(x=>id(x.productId)===product&&id(x.vendorId)===vid)))narijehActiveDays.add(date);}
  for(const row of sorted){
    const item=mapped.get(id(row.packId)+'|'+id(row.vendorId));
    if(item&&(Number(row.orders)>0||Number(row.sold)>0))
      remember(observedFirstByItem,id(item.productId)+'|'+id(item.vendorId),row.date);
  }
  for(const item of mapped.values()){
    const k=id(item.productId)+'|'+id(item.vendorId);
    const explicit=val(item.dedicatedStartDate);
    if(explicit&&!dateOf(explicit))throw Error('Invalid DedicatedStartDate for '+k);
    const manual=manualFirstByItem.get(k), previous=firstByItem.get(k), observed=observedFirstByItem.get(k);
    // An explicit launch date takes precedence. Manual history anchors known
    // starts; newly tracked/import-only packs may backfill observed report rows
    // within the existing Dedicated archive window. Never invent zero days.
    const inferred=[previous,observed].filter(Boolean).sort()[0];
    const start=explicit?dateOf(explicit):(manual||inferred);
    if(start)startByItem.set(k,start);
    if(!explicit&&!manual&&observed&&(!previous||observed<previous))
      quality.push(k+' backfill start inferred from observed report activity; set DedicatedStartDate if needed');
  }
  const numericSource=new Set(['Rate','Kitchen','CityID','MarketingAreaID',
    'LunchOrders','DinnerOrders','IraniOrdersArea','FastFoodOrdersArea','TotalOrdersArea']);
  const boolSource=new Set(['TopPack','TopAreas']);
  const canonical=new Set(['OrderDate','PackID','VendorID','TotalPackOrders','TotalPackSold']);
  const additions=[];
  const repairedCells=new Map();
  const repair=(entry,column,value)=>{
    if(column<0)return;
    const v=value===null?'':value;
    if(val(entry.row[column])!==val(v))repairedCells.set(entry.index+'|'+column,{row:entry.index,column,value:v});
  };
  function sourceValue(source,raw,key){
    const value=val(raw);
    if(value==='')return '';
    if(numericSource.has(source)){
      const n=Number(value.replace(/,/g,''));
      if(!Number.isFinite(n))throw Error('Invalid '+source+' value for '+key);
      return n;
    }
    if(boolSource.has(source)&&/^(TRUE|FALSE)$/i.test(value))return value.toUpperCase()==='TRUE';
    return value;
  }
  for(const row of sorted){
    const item=mapped.get(id(row.packId)+'|'+id(row.vendorId));
    if(!item)continue;
    const product=id(item.productId),vid=id(item.vendorId);
    const key=row.date+'|'+product+'|'+vid;
    const itemKey=product+'|'+vid;
    const existingEntry=existing.get(key);
    if(!existingEntry&&existing.has(row.date+'|'+product+'|*')){
      quality.push(key+' ambiguous existing row without VendorID; skipped');continue;
    }
    const baseline=startByItem.get(itemKey);
    if(!existingEntry&&(!baseline||row.date<baseline))continue;
    const retired=dateOf(item.retiredFrom);
    if(retired&&row.date>=retired){
      if(Number(row.orders)>0||Number(row.sold)>0)quality.push(key+' positive activity after retirement; retained');
      else if(!existingEntry)continue;
    }
    if(c.vendor<0&&(mappingById.get(product)?.size||0)>1)
      throw Error('Historical ledger lacks VendorID but ProductID maps to multiple vendors: '+product);
    const orders=number(row.orders),sold=number(row.sold);
    if(orders===null||sold===null)throw Error('Invalid ReportOrderDaily values for '+key);
    if(!row.details||!report.fields.every(name=>Object.prototype.hasOwnProperty.call(row.details,name)))
      throw Error('Incomplete ReportOrderDaily detail for '+key+'; no partial row will be appended');
    const scheduleKey=row.date+'|'+id(item.packId)+'|'+vid;
    let capacity=schedule.get(scheduleKey)??null;
    // Keep an older scheduled estimate if the schedule has been pruned.
    if(capacity===null&&existingEntry&&/Stock_Schedule/i.test(val(existingEntry.row[c.source])))
      capacity=number(existingEntry.row[c.stock]);
    const estimate=markStockEstimate(estimateDatedStock(orders,sold,capacity,isNarijeh(item)&&narijehActiveDays.has(row.date)),schedule,scheduleKey);
    if(row.inferredNarijehZero)estimate.source+=' | inferred missing scheduled hub';
    if(existingEntry){
      const e=existingEntry;
      // The exact dated source row is authoritative for orders/sold.
      repair(e,c.orders,orders);repair(e,c.sold,sold);
      if(c.vendor>=0&&!id(e.row[c.vendor]))repair(e,c.vendor,vid);
      if(auto(e.row)){
        repair(e,c.stock,estimate.stock);repair(e,c.waste,estimate.waste);repair(e,c.source,estimate.source);
        if(estimate.over)quality.push(key+' sold exceeds dated planned stock');
        if(estimate.stock===null)quality.push(key+' missing dated Stock_Schedule entry');
      }else{
        const stock=number(e.row[c.stock]),waste=number(e.row[c.waste]);
        if(stock!==null&&waste!==null&&sold+waste>stock+0.001)
          quality.push(key+' updated source sold conflicts with recorded stock/waste; recorded values retained');
      }
      for(const {source,destination} of detailDestinations){
        if(canonical.has(source))continue;
        const v=sourceValue(source,row.details[source],key);
        // Keep manually recorded descriptions/ratings if already populated.
        if(v!==''&&(auto(e.row)||val(e.row[destination])===''))repair(e,destination,v);
      }
      continue;
    }
    if(estimate.over)quality.push(key+' sold exceeds dated planned stock; waste clamped to 0');
    if(estimate.stock===null)quality.push(key+' missing dated Stock_Schedule entry');
    const cells=Array(header.length).fill('');
    const [yyyy,mm,dd]=row.date.split('-');
    cells[c.date]=Number(mm)+'/'+Number(dd)+'/'+yyyy;
    cells[c.id]=product;
    if(c.vendor>=0)cells[c.vendor]=vid;
    if(c.packName>=0)cells[c.packName]=val(item.title);
    if(c.vendorName>=0)cells[c.vendorName]=val(item.vendorName);
    cells[c.orders]=orders;cells[c.sold]=sold;
    cells[c.waste]=estimate.waste===null?'':estimate.waste;
    cells[c.stock]=estimate.stock===null?'':estimate.stock;
    cells[c.source]=estimate.source;
    for(const {source,destination} of detailDestinations){
      if(canonical.has(source))continue;
      const v=sourceValue(source,row.details[source],key);
      if(v!=='')cells[destination]=v;
    }
    additions.push(cells);
    existing.set(key,{row:cells,index:grid.length+additions.length});
  }
  // Also reconcile older imported estimates if a new dated stock schedule
  // arrives after the corresponding daily source has rolled out of its window.
  for(const [key,e] of existing){
    if(e.index>grid.length||!auto(e.row))continue;
    const [date,product,vid]=key.split('|');
    if(date>yesterday||vid==='*')continue;
    const item=items.find(x=>id(x.productId)===product&&id(x.vendorId)===vid&&(x.matchStatus==='matched'||x.archiveEligible));
    const sk=date+'|'+id(item?.packId)+'|'+vid;
    if(!item||!schedule.has(sk))continue;
    const orderRepair=repairedCells.get(e.index+'|'+c.orders),soldRepair=repairedCells.get(e.index+'|'+c.sold);
    const orders=number(orderRepair?orderRepair.value:e.row[c.orders]),sold=number(soldRepair?soldRepair.value:e.row[c.sold]);
    if(orders===null||sold===null)continue;
    const estimate=markStockEstimate(estimateDatedStock(orders,sold,schedule.get(sk),isNarijeh(item)&&narijehActiveDays.has(date)),schedule,sk);
    const sourceRepair=repairedCells.get(e.index+'|'+c.source);
    if(/inferred missing scheduled hub/.test(val(sourceRepair?sourceRepair.value:e.row[c.source])))estimate.source+=' | inferred missing scheduled hub';
    repair(e,c.stock,estimate.stock);repair(e,c.waste,estimate.waste);repair(e,c.source,estimate.source);
    if(estimate.over)quality.push(key+' sold exceeds dated planned stock');
  }
  return {header,originalWidth,additions,repairs:[...repairedCells.values()],quality:[...new Set(quality)],already:existing.size};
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
  // Keep the archive in reverse chronological order after every refresh.
  // Dates in this ledger are stored as text (M/D/YYYY), so sort using a temporary
  // numeric date key rather than relying on lexicographic text sorting.
  const beforeSort=await sheets.spreadsheets.values.get({
    spreadsheetId,range:tab,valueRenderOption:'FORMATTED_VALUE'});
  const sortGrid=beforeSort.data.values||[];
  if(sortGrid.length>1){
    if(!Number.isInteger(history.sheetId))throw Error('Dedicated history sheetId unavailable; refusing to sort');
    const sortCols=cols(sortGrid[0]||[]);
    if(sortCols.date<0)throw Error('Dedicated history OrderDate column missing; refusing to sort');
    const sortRows=sortGrid.slice(1);
    const sortSerials=sortRows.map((row,index)=>{
      if(!row.some(x=>val(x)))return 0;
      const iso=dateOf(row[sortCols.date]);
      if(!iso)throw Error('Invalid OrderDate in Dedicated history row '+(index+2)+'; refusing to sort');
      const [year,month,day]=iso.split('-').map(Number);
      return Math.floor(Date.UTC(year,month-1,day)/86400000)+25569;
    });
    const sortWidth=Math.max(plan.header.length,(sortGrid[0]||[]).length);
    await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {insertDimension:{range:{sheetId:history.sheetId,dimension:'COLUMNS',
        startIndex:sortWidth,endIndex:sortWidth+1},inheritFromBefore:true}},
      {updateCells:{
        range:{sheetId:history.sheetId,startRowIndex:1,endRowIndex:sortRows.length+1,
          startColumnIndex:sortWidth,endColumnIndex:sortWidth+1},
        rows:sortSerials.map(n=>({values:[{userEnteredValue:{numberValue:n}}]})),
        fields:'userEnteredValue'
      }},
      {sortRange:{
        range:{sheetId:history.sheetId,startRowIndex:1,endRowIndex:sortRows.length+1,
          startColumnIndex:0,endColumnIndex:sortWidth+1},
        sortSpecs:[{dimensionIndex:sortWidth,sortOrder:'DESCENDING'}]
      }},
      {deleteDimension:{range:{sheetId:history.sheetId,dimension:'COLUMNS',
        startIndex:sortWidth,endIndex:sortWidth+1}}}
    ]}});
  }
  console.log('  Dedicated history sorted newest first');
  // Always re-read to ensure the encrypted dashboard uses the same committed ledger.
  const refreshed=await sheets.spreadsheets.values.get({
    spreadsheetId,range:tab,valueRenderOption:'FORMATTED_VALUE'});
  const grid=refreshed.data.values||[];
  const raw=grid.slice(1).map(row=>Object.fromEntries(grid[0].map((h,i)=>[h,row[i]===undefined?null:row[i]])));
  return {title:history.title,added:plan.additions.length,repairedRows:new Set(plan.repairs.map(p=>p.row)).size,quality:plan.quality,raw};
}
module.exports={cols,identify,validHeader,planAppend,loadHistory,syncHistory,dateOf,parseStockSchedule,estimateDatedStock,prepareDedicatedStock,isNarijeh,markStockEstimate};
