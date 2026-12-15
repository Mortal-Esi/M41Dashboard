'use strict';
const assert=require('node:assert/strict');
const {buildLeadTracking,classify}=require('./lead_tracking');
assert.equal(classify('جوجه کباب (یک سیخ)'),0);
assert.equal(classify('کباب نگینی'),1);
assert.equal(classify('ساندویچ کباب لقمه'),1);
assert.equal(classify('چلو کباب یک‌سیخ'),1);
assert.equal(classify('جوجه و کوبیده'),3);
const common={City:'Test',CityID:1,MarketingAreaID:1};
const daily={rows:[
 {vendorid:1,currentstatus:'Content QC',created:46000,issuekey:'M41-1',m41mainproduct1title:'جوجه کباب (یک سیخ)',m41mainproduct2title:'0',labels:'QC_Reject'},
 {vendorid:1,currentstatus:'Done',created:46001,issuekey:'M41-2',m41mainproduct1title:'جوجه کباب (یک سیخ)',m41mainproduct2title:'کباب نگینی'},
 {vendorid:2,currentstatus:'Done',created:46001,issuekey:'M41-3',m41mainproduct1title:'پیتزا',m41mainproduct2title:'جوجه زعفرانی'},
 {vendorid:3,currentstatus:'Done',created:46001,issuekey:'M41-4',m41mainproduct1title:'فلافل',m41mainproduct2title:'ساندویچ کباب لقمه'}
]};
const r=buildLeadTracking({anchorTargets:[{...common,TargetPacks:3,JoojehTarget:1,KoobidehTarget:1,PizzaTarget:0,OtherTarget:1}],superTargets:[{...common,TargetDeals:1}],anchorPool:[{...common,City:undefined,' City':'Test',VendorID:1,Action:'Target Now'},{...common,VendorID:2,Action:'Backup'}],superPool:[{...common,VendorID:3,Action:'Target Now'}],daily});
assert.equal(r.groups.Anchor.total.qc,4);
assert.equal(r.groups.Anchor.total.covered,3);
assert.equal(r.groups.Anchor.total.nowCovered,2);
assert.equal(r.groups.Super.total.qc,2);
assert.equal(r.groups.Super.total.covered,2);
assert.equal(r.groups.Super.total.eligible,1);
assert.equal(r.warnings.duplicateTitles,1);
assert.deepEqual(r.groups.Anchor.total.targets,[1,1,0,1]);
console.log('Lead Tracking tests passed');
