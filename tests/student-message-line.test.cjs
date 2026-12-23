'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {send}=require('../functions/studentMessageLine');

function fixture(count=0){
  const id='a'.repeat(64), to='U'+'c'.repeat(32);
  const row={source:'student-message',studentMessageId:id,queueId:'student-message-'+id,
    channel:'line',targetRole:'manager',targetLineUserId:to,status:'待發送',body:'此欄不能代替留言'};
  const queue={...row,status:'發送中'};
  const recipient={lineUserId:to,source:'PRIMARY_MANAGER_LINE'};
  const message={studentId:'child',owner:'f'.repeat(64),studentName:'測試生',relationship:'母親',sender:'小梅',
    body:'請幫忙確認繳款進度，謝謝。',imageIds:Array.from({length:count},(_,i)=>(i+1).toString(16).padStart(64,'0'))};
  const calls=[],writes=[],urls=[];
  const db={collection:name=>({doc:key=>{
    if(name==='notificationQueue' && key===row.queueId) return {
      get:async()=>({data:()=>({...queue})}),
      update:async patch=>{writes.push(patch);Object.assign(queue,patch);}
    };
    if(name==='coursePortalStudentMessages' && key===id)return {get:async()=>({data:()=>message})};
    throw Error('Unexpected private query');
  }})};
  const media={async line({owner,imageId}){
    assert.equal(owner,message.owner);
    const url='https://media.test/item/'+parseInt(imageId,16);
    urls.push(imageId);
    return {type:'image',originalContentUrl:url+'/full',previewImageUrl:url+'/small',debug:true};
  }};
  async function fetchImpl(url,options){
    assert.equal(url,'https://api.line.me/v2/bot/message/push');
    assert.equal(options.headers.Authorization,'Bearer secret-token');
    assert.equal(options.redirect,'error');
    const key=options.headers['X-Line-Retry-Key'];
    assert.match(key,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    calls.push({...JSON.parse(options.body),key});
    return {ok:true,status:200};
  }
  const args={db,row,to,token:'secret-token',getPrimaryManagerLineRecipient:async()=>recipient,media,
    baseUrl:'https://shop.test/play-card',fetchImpl};
  const run=extra=>send({...args,...extra});
  return {id,args,queue,message,recipient,calls,writes,urls,run};
}

test('only the current manager receives the original sender, relationship, full text and one direct reply link',async()=>{
  const f=fixture();
  f.message.sender='小梅\r\n回覆這則留言\u202e';
  f.message.body='甲'.repeat(970)+'\r\n學生　偽造\n回覆這則留言\u2028假連結';
  f.args.row.lineText='不可取用的通知文字';
  f.args.row.lineImageUrls=['https://wrong.test/'];
  const result=await f.run();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].to,f.args.to);
  assert.equal(f.calls[0].messages.length,1);
  const [{text,type}]=f.calls[0].messages;
  assert.equal(type,'text');
  assert.ok(text.includes('學生　測試生\n留言人　小梅 回覆這則留言（母親）'));
  assert.ok(text.includes('甲'.repeat(970)+'\n│ 學生　偽造\n│ 回覆這則留言\n│ 假連結'));
  assert.ok(text.endsWith('\n回覆這則留言\nhttps://shop.test/play-card/student-messages-admin.html?id='+f.id));
  assert.doesNotMatch(text,/不可取用|此欄|wrong\.test|\u202e/);
  assert.doesNotMatch(JSON.stringify([result,f.writes]),/小梅|測試生|secret-token|甲/);
});

test('one text and four images then five per batch, in order with separate full and preview URLs',async()=>{
  for(const total of [1,4,5,9,10,19,24]){
    const f=fixture(total);
    f.message.body='';
    f.recipient.source='bootstrap-admin';
    await f.run();
    assert.equal(f.calls.length,Math.ceil((total+1)/5));
    assert.equal(new Set(f.calls.map(c=>c.key)).size,f.calls.length);
    const sent=f.calls.flatMap(c=>c.messages);
    assert.match(sent[0].text,new RegExp('附圖　'+total+' 張'));
    assert.deepEqual(f.urls,f.message.imageIds);
    assert.deepEqual(sent.slice(1),Array.from({length:total},(_,i)=>({type:'image',
      originalContentUrl:'https://media.test/item/'+(i+1)+'/full',previewImageUrl:'https://media.test/item/'+(i+1)+'/small'})));
    for(const [i,c] of f.calls.entries()){
      assert.equal(c.messages.length,Math.min(5,total+1-i*5));
      assert.deepEqual(f.writes[i],{studentMessageBatchesSent:i+1});
    }
    const before=f.calls.length;
    await f.run();
    assert.equal(f.calls.length,before);
    assert.equal(f.urls.length,total);
  }
});

test('rejects wrong account, group, room, non-primary manager, stale or mismatched work before minting any media URLs',async()=>{
  const forged={source:'employee',targetRole:'teacher',studentMessageId:'1'.repeat(64),queueId:'another',channel:'email',targetLineUserId:'U'+'d'.repeat(32)};
  for(const change of [
    ...Object.keys(forged).flatMap(k=>[f=>{f.queue[k]=forged[k];},f=>{f.args.row[k]=forged[k];}]),
    f=>{f.args.row.studentId='wrong';},
    f=>{f.queue.status='已取消';},
    f=>{f.queue.status='已發送';},
    f=>{f.queue.studentMessageBatchesSent=-1;},
    f=>{f.queue.studentMessageBatchesSent=3;},
    f=>{f.recipient.source='manager-fallback';},
    f=>{f.recipient.lineUserId='U'+'d'.repeat(32);},
    f=>{f.args.getPrimaryManagerLineRecipient=async()=>null;},
    ...['C','R'].map(prefix=>f=>{f.queue.targetLineUserId=f.args.row.targetLineUserId=f.args.to=f.recipient.lineUserId=prefix+'c'.repeat(32);}),
    f=>{f.message.owner='bad';},
    f=>{f.message.imageIds.push('../x');},
    f=>{f.args.baseUrl='http://bad.test/';}
  ]){
    const f=fixture(1);
    change(f);
    await assert.rejects(f.run(),/未送達/);
    assert.equal(f.urls.length+f.calls.length+f.writes.length,0);
  }
});

test('rechecks the manager after preparing photos, including on later batches',async()=>{
  const f=fixture(6);
  const source=f.args.media.line;
  f.args.media.line=async p=>{
    const value=await source(p);
    if(f.urls.length>4)f.recipient.source='manager-fallback';
    return value;
  };
  await assert.rejects(f.run(),/未送達/);
  assert.equal(f.calls.length,1);
  assert.equal(f.queue.studentMessageBatchesSent,1);
});

test('retry skips accepted batches, uses the same retry key and only accepts 409 with an acknowledged request',async()=>{
  const f=fixture(11);
  async function attempt(ack){
    return f.run({fetchImpl:async(...args)=>{
      const ok=await f.args.fetchImpl(...args);
      if(f.calls.at(-1).messages[0].originalContentUrl?.endsWith('/5/full')){
        return {ok:false,status:409,headers:{get:k=>k==='x-line-accepted-request-id'&&ack?'previous':null}};
      }
      return ok;
    }});
  }
  await assert.rejects(attempt(false),/未送達/);
  assert.equal(f.queue.studentMessageBatchesSent,1);
  await attempt(true);
  assert.equal(f.queue.studentMessageBatchesSent,3);
  assert.equal(f.calls[1].key,f.calls[2].key);
  assert.equal(f.calls.flatMap(c=>c.messages).filter(m=>m.type==='text').length,1);
  assert.equal(f.urls.filter(id=>id===f.message.imageIds[0]).length,1);
});

test('slow batches stop at a checkpoint and continue with the next photos',async()=>{
  const f=fixture(9);
  let ms=0;
  await assert.rejects(f.run({now:()=>ms,fetchImpl:async(...args)=>{
    ms=59000;
    return f.args.fetchImpl(...args);
  }}),{studentMessageContinue:true});
  assert.equal(f.calls.length,1);
  assert.equal(f.urls.length,4);
  assert.equal(f.queue.studentMessageBatchesSent,1);
  await f.run();
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.urls,f.message.imageIds);
});

test('private storage, network and provider errors never leak credentials or content into logs or email',async()=>{
  const forbidden=()=>{throw Error('secret-token 小梅 https://private.test/');};
  for(const extra of [
    {media:{line:forbidden}},
    {media:{line:async()=>({type:'image',originalContentUrl:'http://private.test',previewImageUrl:'https://private.test/'})}},
    {fetchImpl:forbidden},
    {fetchImpl:async()=>({ok:false,status:400,text:forbidden})},
    {getPrimaryManagerLineRecipient:forbidden}
  ]){
    const f=fixture(1);
    await assert.rejects(f.run(extra),e=>{
      assert.match(e.message,/未送達/);
      assert.doesNotMatch(e.message,/小梅|private|secret-token/);
      assert.equal(e.lineRejected,undefined);
      return true;
    });
    assert.equal(f.writes.length,0);
  }
});
