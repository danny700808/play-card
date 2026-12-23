'use strict';
const assert=require('node:assert/strict');
const {database}=require('./security-fixtures.cjs');
const {createStudentMessages}=require('../../functions/studentMessages');
const B='coursePortalStudentBindings/', Q='notificationQueue/', M='coursePortalStudentMessages/';
const family={name:'測試甲',studentId:'a',status:'active',approvalStatus:'approved',relationship:'母親',lineUserId:'line1',lineDisplayName:'測試媽媽',teacherInviteId:'first'};
const account={...family,relationship:'父親',lineUserId:'',lineDisplayName:'',email:'test@example.org',emailVerified:true,authAccountId:'user2'};
const send={action:'send',requestId:'request-00000001',topic:'沒收到通知',body:'今天沒收到上課通知，請問需要調整哪裡？'};
function fixture(){
  const {db,rows,FieldValue}=database({[B+'mine']:family,[B+'peer']:account,[B+'other']:{...family,name:'測試乙',studentId:'b'}});
  const all=prefix=>[...rows].filter(([k])=>k.startsWith(prefix)).map(([,r])=>r);
  const original=db.collection;
  db.collection=name=>{
    const col=original(name);
    if (name!=='coursePortalStudentMessages') return col;
    const query=(field,op,lo)=>({where:(key,operator,hi)=>({orderBy:(sort,direction)=>({limit:n=>({async get(){
      assert.deepEqual([op,key,operator,sort,direction],['>=',field,'<',field,'desc']);
      const list=[...rows].filter(([k,r])=>k.startsWith(M) && r[key]>=lo && r[key]<hi)
        .sort((a,b)=>a[1][key]>b[1][key]?-1:1).slice(0,n);
      return {docs:list.map(([k,r])=>({id:k.slice(M.length),data:()=>r}))};
    }})})})});
    return {...col,where:query};
  };
  let clock=1797472800000;
  const photos=new Map();
  const media={
    idFor:({owner,uploadId})=>require('node:crypto').createHash('sha256').update(owner+uploadId).digest('hex'),
    async upload({owner,uploadId,image}){
      const id=this.idFor({owner,uploadId});
      if(photos.has(id)&&photos.get(id).image!==image)throw Error('圖片已更換');
      photos.set(id,{owner,image});return {id};
    },
    async validate({owner,imageIds}){for(const key of imageIds)assert.equal(photos.get(key)?.owner,owner);},
    async read({owner,imageId}){await this.validate({owner,imageIds:[imageId]});return {image:photos.get(imageId).image};},
    async remove({owner,imageId}){if(photos.get(imageId)?.owner===owner)photos.delete(imageId);}
  };
  const handler=createStudentMessages({db,FieldValue,media,now:()=>clock,portalBase:'https://portal.test',maskedEmail:mail=>mail?'t***@example.org':'',
    requireManager:async req=>{if(req!=='valid')throw Object.assign(Error(),{httpStatus:403});return {uid:'manager'};},
    queueManager:async(row,tx)=>tx.create(db.collection('notificationQueue').doc(),row),
    requireSession:async(data,roles)=>{
      assert.deepEqual(roles,['student']);
      if (data.sessionToken==='parent') return {lineUserId:'line1'};
      if (data.sessionToken==='peer') return {authAccountId:'user2'};
      throw Error('登入失效');
    },
    bindingsFor:async session=>(session.lineUserId?['mine','other']:['peer']).map(id=>({...rows.get(B+id),__id:id}))});
  return {rows,db,media,photos,queue:()=>all(Q),records:()=>all(M),later:(ms=16000)=>{clock+=ms;},
    user:data=>handler({studentId:'a',sessionToken:'parent',action:'mine',...data},{}),
    manager:data=>handler({action:'inbox',...data},{rawRequest:'valid'})};
}
module.exports={fixture,B,send,account};
