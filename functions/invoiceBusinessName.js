'use strict';

// Ministry of Finance public tax registration data, https://data.gov.tw/dataset/9400.
// Only the eight-digit business ID goes to the registry. No invoice or customer details.
async function findName(ban,request=fetch) {
  if(typeof ban!=='string'||!/^\d{8}$/.test(ban)||ban==='00000000')throw new TypeError('Invalid business ID');
  const response=await request('https://eip.fia.gov.tw/OAI/api/businessRegistration/'+ban,{
    headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)
  });
  if(response.status===404)return null;
  if(!response.ok)throw Error('Registry unavailable');
  const record=await response.json();
  const name=typeof record?.businessNm==='string'?record.businessNm.trim():'';
  if(record?.ban!==ban||!name||/[\u0000-\u001f\ufffe\uffff]/.test(name)||/^\d{8}$/.test(name)||name.length>60)
    throw Error('Unusable registry result');
  return {ban,name};
}

function register(target) {
  const admin=require('firebase-admin');
  const {onCall,HttpsError}=require('firebase-functions/v2/https');
  const manager=require('./managerAccess').createManagerAccess(admin.auth(),admin.firestore());
  target.invoiceBusinessName=onCall({region:'asia-east1',cors:['https://danny700808.github.io'],
    timeoutSeconds:20,maxInstances:3},async req=>{
    try{await manager(req.rawRequest)}catch{throw new HttpsError('permission-denied','請使用已登入的管理者帳號。')}
    const ban=req.data?.ban;
    if(typeof ban!=='string'||!/^\d{8}$/.test(ban)||ban==='00000000')
      throw new HttpsError('invalid-argument','請核對 8 碼統編。');
    let result;
    try{result=await findName(ban)}catch{throw new HttpsError('unavailable','目前無法核對稅籍，請稍後重試或手動輸入抬頭。')}
    if(!result)throw new HttpsError('not-found','查無營業稅籍。請核對統編或手動輸入完整抬頭。');
    return result;
  });
}
module.exports={register,findName};
