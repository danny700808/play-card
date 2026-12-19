'use strict';

// Only manager-written, explicitly scheduled history entries participate.
// A newer revision of either active record always wins over an old schedule.
const day = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
function matches(data, change) {
  return data && data.identityType==='parttime' && data.employeeId===change.employeeId &&
    data.active!==false && Number(data.hourlyRate)===change.previousHourlyRate &&
    (data.effectiveDate || data.salaryEffectiveDate)===change.previousEffectiveDate;
}
function rateForWorkDate(user, date) {
  const current=Number(user.hourlyRate || user.parttimeHourlyRate || user.hourRate || user['時薪']) || 0;
  const change=user.hourlyRateChange;
  if (!change || !day(date) || !day(change.effectiveDate) || !day(change.previousEffectiveDate)) return current;
  if (date>=change.previousEffectiveDate && date<change.effectiveDate) return change.previousHourlyRate;
  if (date>=change.effectiveDate && matches(user,change)) return change.hourlyRate;
  return current;
}

async function activate(db,FieldValue,ref,today) {
  return db.runTransaction(async tx=>{
    const change=(await tx.get(ref)).data();
    if (!change?.activateHourlyOn || change.activateHourlyOn!==change.effectiveDate ||
        !day(change.effectiveDate) || change.effectiveDate>today ||
        change.source!=='scheduled-hourly-rate-v1' || change.identityType!=='parttime' ||
        !Number.isFinite(change.hourlyRate) || change.hourlyRate<=0 ||
        !day(change.previousEffectiveDate) || change.previousEffectiveDate>=change.effectiveDate ||
        !change.employeeId || change.employeeId.includes('/'))return;
    const id=change.employeeId, employee=db.collection('employees').doc(id);
    const config=db.collection('employeeSalaryConfigs').doc(id);
    const [profile,settings]=await Promise.all([tx.get(employee),tx.get(config)]);
    const p=profile.data(),c=settings.data();
    const at=FieldValue.serverTimestamp();
    if (!matches(p,change) || !matches(c,change) || p.hourlyRateChange?.historyId!==ref.id ||
        p.hourlyRateChange?.hourlyRate!==change.hourlyRate ||
        p.hourlyRateChange?.effectiveDate!==change.effectiveDate) {
      tx.update(ref,{activationStatus:'review',activateHourlyOn:FieldValue.delete(),checkedAt:at});
      return;
    }
    const patch={hourlyRate:change.hourlyRate,effectiveDate:change.effectiveDate,salaryUpdatedAt:at};
    tx.update(employee,{...patch,salaryEffectiveDate:change.effectiveDate});
    tx.update(config,{...patch,salaryEffectiveDate:change.effectiveDate,updatedAt:at});
    tx.set(db.collection('salarySetup').doc('default'),{
      employeeConfigMap:{[id]:{employeeId:id,identityType:'parttime',...patch,salaryEffectiveDate:change.effectiveDate}},
      updatedAt:at
    },{merge:true});
    tx.update(ref,{activationStatus:'applied',activateHourlyOn:FieldValue.delete(),appliedAt:at});
  });
}
async function activateDue(db,FieldValue,today) {
  const rows=await db.collection('employeeSalaryConfigHistory').where('activateHourlyOn','<=',today).get();
  for(const row of rows.docs) await activate(db,FieldValue,row.ref,today);
}
module.exports={activateDue,activate,rateForWorkDate};
