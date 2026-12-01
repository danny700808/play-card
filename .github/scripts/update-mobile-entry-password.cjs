'use strict';
const admin=require('../../functions/node_modules/firebase-admin');
async function main(){
  const cfg=JSON.parse(process.env.MOBILE_ENTRY_PASSWORD_CONFIG||'{}');
  if(!/^[a-f0-9]{64}$/.test(cfg.pinHash||'')||!/^[a-f0-9]{64}$/.test(cfg.passwordHash||'')||!/^[a-f0-9]{32}$/.test(cfg.passwordSalt||''))throw Error('Missing password configuration');
  admin.initializeApp({credential:admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),projectId:'youzi-c1b74'});
  const db=admin.firestore(),inventory=db.doc('opsSettings/inventoryCount'),shipping=db.doc('shippingDeskPrivate/config');
  await db.runTransaction(async tx=>{
    const [i,s]=await Promise.all([tx.get(inventory),tx.get(shipping)]);
    if(!i.exists||!s.exists)throw Error('Existing settings required');
    tx.update(inventory,{pinHash:cfg.pinHash,updatedAt:admin.firestore.FieldValue.serverTimestamp()});
    tx.update(shipping,{passwordSalt:cfg.passwordSalt,passwordHash:cfg.passwordHash,version:require('node:crypto').randomUUID()});
  });
  const [i,s]=await Promise.all([inventory.get(),shipping.get()]);
  if(i.data().pinHash!==cfg.pinHash||s.data().passwordHash!==cfg.passwordHash)throw Error('Password update verification failed');
  console.log('Both mobile entry password settings updated and verified.');
}
main().catch(()=>{console.error('Mobile entry password update failed.');process.exitCode=1;});
