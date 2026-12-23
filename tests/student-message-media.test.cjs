'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('../functions/node_modules/sharp');
const {createMessageMedia,objectPath}=require('../functions/studentMessageMedia');
const owner='a'.repeat(64), other='b'.repeat(64);
const uploadId='7'.repeat(32);
const jpeg='data:image/jpeg;base64,';
const day=24*60*60*1000;

function fixture() {
  const records=new Map(),calls={info:0,reads:0,writes:0};
  let generation=0,time=1798100000000;
  function error(code) { throw Object.assign(new Error('private storage information'),{code}); }
  function file(path,options={}) {
    function record() {
      const row=records.get(path);
      if (!row || (options.generation && options.generation!==row.meta.generation)) error(404);
      return row;
    }
    return {
      async save(bytes,opts) {
        assert.equal(opts.preconditionOpts.ifGenerationMatch,0);
        if (records.has(path)) error(412);
        calls.writes++;
        records.set(path,{meta:{...opts.metadata,size:String(bytes.length),generation:String(++generation)},bytes});
      },
      async getMetadata() { calls.info++; return [record().meta]; },
      async download() {
        calls.reads++;
        assert.equal(options.generation,record().meta.generation);
        return [record().bytes];
      },
      async delete() {
        if (options.preconditionOpts.ifGenerationMatch!==record().meta.generation) error(412);
        records.delete(path);
      }
    };
  }
  const media=createMessageMedia({bucket:{file},now:()=>time,lineBase:'https://example.org/image'});
  return {records,calls,media,tick:ms=>time+=ms};
}
async function example(background='#48ab66') {
  const bytes=await sharp({create:{width:1440,height:810,channels:3,background}})
    .withMetadata({orientation:6}).jpeg().toBuffer();
  return jpeg+bytes.toString('base64');
}
async function get(media,url,{method='GET',alter={}}={}) {
  const query={...Object.fromEntries(new URL(url).searchParams),...alter};
  const res={headers:{},set(key,value){this.headers[key]=value;},
    status(code){this.code=code;return this;},end(){return this;},send(bytes){this.bytes=bytes;return this;}};
  return media.serve({method,query},res);
}

test('private JPEGs remove EXIF, apply orientation and keep repeated uploads immutable',async()=>{
  const {media,records,calls}=fixture(), image=await example();
  const req={owner,uploadId,image};
  const [{id},retry]=await Promise.all([media.upload(req),media.upload(req)]);
  assert.equal(id,media.idFor(req));
  assert.deepEqual(retry,{id});
  assert.equal(calls.writes,1);
  assert.equal(records.size,1);
  const path=objectPath(id), entry=records.get(path);
  assert.match(path,/^student-message-images\/[0-9a-f]{64}\.jpg$/);
  assert.equal(entry.meta.contentType,'image/jpeg');
  assert.equal(entry.meta.cacheControl,'private, no-store');
  assert.equal(entry.meta.metadata.firebaseStorageDownloadTokens,undefined);
  assert.ok(!JSON.stringify(entry.meta).includes(owner));
  const data=await media.read({owner,imageId:id});
  assert.deepEqual(data,{image:jpeg+entry.bytes.toString('base64')});
  const meta=await sharp(entry.bytes).metadata();
  assert.equal(meta.format,'jpeg');assert.equal(meta.width,810);assert.equal(meta.height,1440);
  assert.equal(meta.exif,undefined);assert.equal(meta.orientation,undefined);
  await assert.rejects(media.upload({...req,image:await example('#135478')}),{code:'already-exists'});
  assert.notEqual(media.idFor({...req,owner:other}),id);
  for (const op of ['line','read','remove']) await assert.rejects(media[op]({owner:other,imageId:id}),{code:'not-found'});
  assert.equal(calls.reads,1);assert.equal(records.size,1);
});

test('attachment preflight checks owner and existence without downloading images or limiting the list to four',async()=>{
  const {media,calls}=fixture(), image=await example(),ids=[];
  for (let i=0;i<8;i++) ids.push((await media.upload({owner,image,uploadId:String(i).repeat(32)})).id);
  assert.equal(await media.validate({owner,imageIds:ids}),true);
  await assert.rejects(media.validate({owner:other,imageIds:ids}),{code:'not-found'});
  await assert.rejects(media.validate({owner,imageIds:[...ids,ids[0]]}),{code:'invalid-argument'});
  await assert.rejects(media.validate({owner,imageIds:['e'.repeat(64)]}),{code:'not-found'});
  assert.equal(calls.reads,0);
});

test('malformed, mislabeled, oversized and undecodable attachments do not reach storage',async()=>{
  const {media,calls}=fixture();
  const real=await example();
  const png=await sharp({create:{width:3,height:5,channels:3,background:'#ffffff'}}).png().toBuffer();
  for(const image of ['',{},'https://example.org/a.jpg',real+'!',real.replace('jpeg','png'),jpeg+png.toString('base64'),
    jpeg+'/9j/AA==',jpeg+Buffer.alloc(2*1024*1024+1).toString('base64')]) {
    await assert.rejects(media.upload({owner,uploadId,image}),{code:'invalid-argument'});
  }
  for (const bad of ['../private','',null,'A'.repeat(64),[owner]]) {
    assert.throws(()=>objectPath(bad));
    await assert.rejects(media.upload({owner,uploadId:bad,image:real}),{code:'invalid-argument'});
  }
  await assert.rejects(media.upload({owner:'',uploadId,image:real}),{code:'permission-denied'});
  assert.deepEqual(calls,{info:0,reads:0,writes:0});
});

test('LINE URLs are specific to one image, size and expiry, both fetchable until the 24-hour deadline',async()=>{
  const {media,calls,records,tick}=fixture(), image=await example();
  const {id:imageId}=await media.upload({owner,uploadId,image});
  const {id:otherId}=await media.upload({owner,uploadId:'2'.repeat(32),image});
  const msg=await media.line({owner,imageId});
  assert.equal(msg.type,'image');
  const {originalContentUrl:full,previewImageUrl:preview}=msg;
  assert.notEqual(full,preview);
  for(const url of [full,preview]){
    assert.ok(url.startsWith('https://example.org/image?'));
    assert.ok(url.length<2000);
    for(const value of [owner,uploadId,objectPath(imageId),records.get(objectPath(imageId)).meta.metadata.deliveryKey]) {
      assert.ok(!url.includes(value));
    }
  }
  const original=await get(media,full), thumb=await get(media,preview);
  assert.equal(original.code,200);assert.equal(thumb.code,200);
  assert.equal(original.headers['Cache-Control'],'private, no-store');
  assert.equal(original.headers['Content-Type'],'image/jpeg');
  assert.deepEqual(original.bytes,records.get(objectPath(imageId)).bytes);
  assert.ok(thumb.bytes.length<1000000);
  assert.equal((await sharp(thumb.bytes).metadata()).height,640);
  const head=await get(media,preview,{method:'HEAD'});
  assert.equal(head.code,200);assert.equal(head.bytes,undefined);
  assert.equal(Number(head.headers['Content-Length']),thumb.bytes.length);
  const reads=calls.reads;
  for(const alter of [{i:otherId},{s:'f'.repeat(43)},{e:'1798100100000'},{v:'preview'},{v:'bad'},{i:[imageId]},{s:'x'}]) {
    assert.equal((await get(media,full,{alter})).code,404);
  }
  assert.equal((await get(media,preview,{method:'POST'})).code,404);
  assert.equal(calls.reads,reads);
  tick(day-1000);
  const next=await media.line({owner,imageId});
  assert.equal((await get(media,preview)).code,200);
  tick(1000);
  assert.equal((await get(media,full)).code,404);
  assert.equal((await get(media,preview)).code,404);
  assert.equal((await get(media,next.originalContentUrl)).code,200);
  await media.remove({owner,imageId});
  assert.equal((await get(media,next.originalContentUrl)).code,404);
  await media.upload({owner,uploadId,image});
  assert.equal((await get(media,next.originalContentUrl)).code,404);
});

test('storage errors never disclose bucket details or turn another path into a public download',async()=>{
  const bad=async()=>{throw Object.assign(new Error('sensitive details'),{code:503});};
  const media=createMessageMedia({bucket:{file:()=>({getMetadata:bad,save:bad})}});
  const image=await example();
  for(const task of [()=>media.read({owner,imageId:other}),()=>media.upload({owner,uploadId,image})]) {
    await assert.rejects(task,err=>err.code==='unavailable' && !err.message.includes('sensitive'));
  }
  const res=await get(media,'https://example.org/?i='+other+'&s='+'1'.repeat(43)+'&v=full&e='+(Date.now()+10000));
  assert.equal(res.code,503);assert.equal(res.bytes,undefined);
});
