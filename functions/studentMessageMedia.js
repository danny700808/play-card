'use strict';

const {createHash,createHmac,randomBytes,timingSafeEqual} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const storage = require('./storageRouting');
const MAX_BYTES = 2*1024*1024;
const TTL_MS = 24*60*60*1000;
const JPEG = 'data:image/jpeg;base64,';
const ID = /^[0-9a-f]{64}$/;
const LINE_BASE = 'https://asia-east1-'+(process.env.GCLOUD_PROJECT || 'youzi-c1b74')+'.cloudfunctions.net/coursePortalMessageImage';
const hash = data => createHash('sha256').update(data).digest('hex');
const fail = (message,code='invalid-argument') => {throw new HttpsError(code,message);};
const missing = () => fail('無法取得這張圖片，請重新選取。','not-found');
const unavailable = () => fail('暫時無法處理圖片，請稍後再試。','unavailable');
const sharp = bytes => require('sharp')(bytes,{limitInputPixels:24000000,failOn:'warning'});

function objectPath(imageId) {
  if (typeof imageId!=='string' || !ID.test(imageId)) fail('圖片編號不正確。');
  return 'student-message-images/'+imageId+'.jpg';
}
function ownerHash(owner) {
  if (typeof owner!=='string' || !owner.trim() || owner.length>256) fail('請重新登入。','permission-denied');
  return hash('message-owner:'+owner);
}
function idFor({owner,uploadId}) {
  if (typeof uploadId!=='string' || !/^[a-f0-9]{32}$/.test(uploadId)) fail('請重新選取圖片。');
  return hash('message-image:'+ownerHash(owner)+':'+uploadId);
}
function decode(image) {
  if (typeof image!=='string' || !image.startsWith(JPEG) ||
      image.length>JPEG.length+Math.ceil(MAX_BYTES/3)*4) fail('請使用 2 MB 以內的 JPG 圖片。');
  const encoded = image.slice(JPEG.length), bytes = Buffer.from(encoded,'base64');
  if (!bytes.length || bytes.length>MAX_BYTES || bytes.toString('base64')!==encoded ||
      bytes[0]!==0xff || bytes[1]!==0xd8 || bytes[2]!==0xff) fail('無法辨識圖片，請重新選取。');
  return bytes;
}
async function prepare(bytes) {
  // Decode and re-encode on the server, discarding EXIF, location and trailing data.
  try {
    for (const [side,quality] of [[3200,92],[2560,84],[1800,78],[1280,72]]) {
      const jpeg=await sharp(bytes).rotate().resize({width:side,height:side,fit:'inside',withoutEnlargement:true})
        .jpeg({quality}).toBuffer();
      if (jpeg.length<=MAX_BYTES) return jpeg;
    }
  } catch (_) { fail('無法讀取圖片，請重新選取照片或截圖。'); }
  fail('圖片過大，請縮小後重試。');
}
function sign(key,id,variant,expiry) {
  return createHmac('sha256',Buffer.from(key,'hex'))
    .update(['message-image-v1',id,variant,expiry].join(':')).digest('base64url');
}
function createMessageMedia({bucket,now=Date.now,lineBase=LINE_BASE}={}) {
  const source = () => bucket || storage.writeBucket();
  const file = imageId => source().file(objectPath(imageId));
  async function info(imageId) {
    const ref=file(imageId);
    let metadata;
    try { [metadata]=await ref.getMetadata(); }
    catch (e) { if (Number(e.code)===404) missing(); unavailable(); }
    const fields=metadata.metadata;
    if (metadata.contentType!=='image/jpeg' || !(Number(metadata.size)>0 && Number(metadata.size)<=MAX_BYTES) ||
        !metadata.generation || !ID.test(fields?.messageOwner||'') || !ID.test(fields?.deliveryKey||'')) missing();
    return {generation:metadata.generation,fields};
  }
  async function owned(owner,imageId) {
    const expected=ownerHash(owner), item=await info(imageId);
    if (item.fields.messageOwner!==expected) missing();
    return item;
  }
  async function download(imageId,generation) {
    try {
      const [bytes]=await source().file(objectPath(imageId),{generation}).download();
      return bytes;
    } catch (e) { if (Number(e.code)===404) missing(); unavailable(); }
  }
  async function upload({owner,uploadId,image}) {
    const id=idFor({owner,uploadId});
    const input=decode(image), digest=hash(input);
    const jpeg=await prepare(input);
    try {
      await file(id).save(jpeg,{
        resumable:false,preconditionOpts:{ifGenerationMatch:0},
        metadata:{contentType:'image/jpeg',cacheControl:'private, no-store',
          // A private per-object signing key, never returned to a client or used as a download token.
          metadata:{messageOwner:ownerHash(owner),inputHash:digest,deliveryKey:randomBytes(32).toString('hex')}}
      });
    } catch (e) {
      if (Number(e.code)!==412) unavailable();
      const existing=await owned(owner,id);
      if (existing.fields.inputHash!==digest) fail('圖片已變更，請重新選取。','already-exists');
    }
    return {id};
  }
  async function validate({owner,imageIds}) {
    if (!Array.isArray(imageIds) || new Set(imageIds).size!==imageIds.length) fail('請確認附件清單。');
    for (let i=0;i<imageIds.length;i+=6) {
      await Promise.all(imageIds.slice(i,i+6).map(id=>owned(owner,id)));
    }
    return true;
  }
  async function read({owner,imageId}) {
    const {generation}=await owned(owner,imageId);
    return {image:JPEG+(await download(imageId,generation)).toString('base64')};
  }
  async function remove({owner,imageId}) {
    const {generation}=await owned(owner,imageId);
    try { await source().file(objectPath(imageId),{preconditionOpts:{ifGenerationMatch:generation}}).delete(); }
    catch (e) { if (Number(e.code)!==404) unavailable(); }
  }
  async function line({owner,imageId}) {
    const {fields}=await owned(owner,imageId);
    const expiry=String(now()+TTL_MS);
    function url(variant) {
      const link=new URL(lineBase);
      if (link.protocol!=='https:') unavailable();
      link.search=new URLSearchParams({i:imageId,v:variant,e:expiry,
        s:sign(fields.deliveryKey,imageId,variant,expiry)}).toString();
      return link.href;
    }
    return {type:'image',originalContentUrl:url('full'),previewImageUrl:url('preview')};
  }
  async function serve(req,res) {
    res.set('Cache-Control','private, no-store');
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    const deny=()=>res.status(404).end();
    if (!['GET','HEAD'].includes(req.method)) return deny();
    const {i,v,e,s}=req.query||{};
    const time=now();
    if (![i,v,e,s].every(x=>typeof x==='string') || !ID.test(i) || !['full','preview'].includes(v) ||
        !/^\d{13}$/.test(e) || Number(e)<=time || Number(e)>time+TTL_MS ||
        !/^[a-zA-Z0-9_-]{43}$/.test(s)) return deny();
    try {
      const {fields,generation}=await info(i);
      if (!timingSafeEqual(Buffer.from(s),Buffer.from(sign(fields.deliveryKey,i,v,e)))) return deny();
      const bytes=await download(i,generation);
      const output=v==='full'?bytes:await sharp(bytes)
        .resize({width:640,height:640,fit:'inside',withoutEnlargement:true}).jpeg({quality:80}).toBuffer();
      if (v==='preview' && output.length>1000000) return deny();
      res.set('Content-Type','image/jpeg');
      res.set('Content-Length',String(output.length));
      return req.method==='HEAD'?res.status(200).end():res.status(200).send(output);
    } catch (error) {
      return error.code==='not-found'?deny():res.status(503).end();
    }
  }
  return {idFor,upload,validate,read,remove,line,serve};
}
module.exports={createMessageMedia,objectPath};
