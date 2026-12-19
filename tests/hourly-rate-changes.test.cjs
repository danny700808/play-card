const test=require('node:test'),assert=require('node:assert/strict');
const {rateForWorkDate,activate}=require('../functions/hourlyRateChanges');
const schedule={employeeId:'pt',identityType:'parttime',previousHourlyRate:196,previousEffectiveDate:'2026-06-01',
  hourlyRate:205,effectiveDate:'2027-01-01',activateHourlyOn:'2027-01-01',historyId:'future',source:'scheduled-hourly-rate-v1'};
const employee={employeeId:'pt',hourlyRateChange:schedule,identityType:'parttime',effectiveDate:'2026-06-01',hourlyRate:196};
test('Taipei work dates determine the rate, including December shifts confirmed after January',()=>{
 const after={...employee,hourlyRate:205,effectiveDate:'2027-01-01'};
 for(const row of [employee,after]){
   assert.equal(rateForWorkDate(row,'2026-12-31'),196);
   assert.equal(rateForWorkDate(row,'2027-01-01'),205);
 }
 assert.equal(rateForWorkDate({...employee,hourlyRate:220},'2027-01-03'),220);
 assert.equal(rateForWorkDate({...after,hourlyRate:225,effectiveDate:'2027-04-01'},'2027-04-06'),225);
});
function fixture(){
 const data={future:{...schedule},employees:{...employee},employeeSalaryConfigs:{...employee}};
 const write=(ref,fields)=>Object.assign(data[ref.id]||={},fields);
 const tx={get:ref=>({data:()=>data[ref.id]}),update:write,set:write};
 const db={runTransaction:fn=>fn(tx),collection:id=>({doc:()=>({id})})};
 return {data,run:today=>activate(db,{serverTimestamp:()=>1,delete:()=>undefined},{id:'future'},today)};
}
test('updates only once on the effective date, not before',async()=>{
 const {data,run}=fixture();
 await run('2026-12-31');assert.equal(data.employees.hourlyRate,196);assert.equal(data.salarySetup,undefined);
 await run('2027-01-01');assert.equal(data.employees.hourlyRate,205);
 assert.equal(data.employeeSalaryConfigs.hourlyRate,205);assert.equal(data.salarySetup.employeeConfigMap.pt.hourlyRate,205);
 assert.equal(data.future.activationStatus,'applied');
 data.employees.hourlyRate=220;await run('2027-01-02');assert.equal(data.employees.hourlyRate,220);
});
test('a changed salary configuration blocks activation without overwriting',async()=>{
 const {data,run}=fixture();data.employeeSalaryConfigs.hourlyRate=280;
 await run('2027-01-01');assert.equal(data.employees.hourlyRate,196);assert.equal(data.future.activationStatus,'review');
});
