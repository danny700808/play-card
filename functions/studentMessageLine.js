'use strict';

const {createHash} = require('node:crypto');
const endpoint = 'https://api.line.me/v2/bot/message/push';
const id64 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const safeSources = new Set(['PRIMARY_MANAGER_LINE','bootstrap-admin']);
const bidi = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const label = value => Array.from(String(value || '').replace(bidi,'')
  .replace(/[\s\x00-\x1f\x7f-\x9f]+/gu,' ').trim()).slice(0,100).join('');

function assert(condition) {
  if (!condition) throw Error('invalid');
}

function checkTarget(row,id,to) {
  assert(id64(id) && row?.source==='student-message' && row.channel==='line' &&
    row.targetRole==='manager' && row.queueId==='student-message-'+id && row.studentMessageId===id &&
    typeof to==='string' && /^U[A-Za-z0-9_-]{20,}$/.test(to) && row.targetLineUserId===to);
}

function messageText(message,id,baseUrl,count) {
  const root = new URL(baseUrl);
  assert(root.protocol==='https:' && !root.username && !root.password && !root.search && !root.hash);
  if (!root.pathname.endsWith('/')) root.pathname+='/';
  const link = new URL('student-messages-admin.html',root);
  link.searchParams.set('id',id);
  const {body,studentName,relationship,sender} = message;
  assert(typeof body==='string' && body.length<=1000 && (body.trim() || count));
  // Quote every line, including Unicode line separators, to keep the reply
  // action and identity distinct from text supplied by a parent.
  const quote = body.replace(bidi,'').replace(/\r\n?|[\v\f\u0085\u2028\u2029]/gu,'\n')
    .replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/gu,'').split('\n').map(s=>'│ '+s).join('\n');
  const text = [
    '【柚子樂器｜新留言】',
    '學生　'+label(studentName),
    '留言人　'+label(sender)+'（'+label(relationship)+'）',
    ...(count ? ['附圖　'+count+' 張'] : []),
    ...(body.trim() ? ['',quote] : []),
    '','回覆這則留言',link.href
  ].join('\n');
  assert(text.length<=4900);
  return {type:'text',text};
}

// Retrying after a lost response or checkpoint must reuse the same LINE
// retry key even if fresh, short-lived image URLs were issued.
function retryKey(queueId,batch) {
  const h = createHash('sha256').update(queueId+':student-message:'+batch).digest('hex');
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');
}

async function imageFor(media,owner,imageId) {
  const {type,originalContentUrl,previewImageUrl} = await media.line({owner,imageId});
  assert(type==='image');
  for (const url of [originalContentUrl,previewImageUrl]) {
    const parsed = new URL(url);
    assert(typeof url==='string' && url.length<=2000 && parsed.protocol==='https:' && !parsed.username && !parsed.password);
  }
  return {type,originalContentUrl,previewImageUrl};
}

async function send({db,row,to,token,getPrimaryManagerLineRecipient,media,baseUrl,
  fetchImpl=fetch,now=Date.now,budgetMs=70000}) {
  const deadline = now()+budgetMs;
  const more = Object.assign(Error('留言附圖將在下一批繼續傳送。'),{studentMessageContinue:true});
  const failed = Error('主管留言通知未送達，請稍後重試。');
  let advanced = false;
  async function bounded(work) {
    const ms = deadline-now();
    assert(ms>0);
    let timer;
    try {
      return await Promise.race([work(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(failed),ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  try {
    const id=row.studentMessageId;
    checkTarget(row,id,to);
    assert(token);
    const queue=db.collection('notificationQueue').doc(row.queueId);
    const inbox=db.collection('coursePortalStudentMessages').doc(id);
    const checkedQueue=async()=>{
      const [snapshot,recipient]=await bounded(()=>Promise.all([queue.get(),getPrimaryManagerLineRecipient()]));
      const fresh=snapshot.data();
      checkTarget(fresh,id,to);
      assert(fresh.status==='發送中' && safeSources.has(recipient?.source) && recipient.lineUserId===to);
      return fresh.studentMessageBatchesSent ?? 0;
    };
    const start=await checkedQueue();
    const message=(await bounded(()=>inbox.get())).data();
    assert(id64(message?.owner) && (!row.studentId || row.studentId===message.studentId));
    const ids=message.imageIds ?? [];
    assert(Array.isArray(ids) && ids.every(id64));
    const text=messageText(message,id,baseUrl,ids.length);
    const batches=Math.ceil((1+ids.length)/5);
    assert(Number.isInteger(start) && start>=0 && start<=batches);
    for(let i=start;i<batches;i++){
      if (advanced && deadline-now()<15000) throw more;
      // Only mint URLs for this batch. The first push includes the text, so
      // it has room for four photos. Subsequent pushes carry five each.
      const part=ids.slice(Math.max(0,i*5-1),i*5+4);
      const messages=await bounded(()=>Promise.all(part.map(key=>imageFor(media,message.owner,key))));
      if(!i)messages.unshift(text);
      if (part.length || advanced) assert(await checkedQueue()===i);
      const result=await bounded(()=>fetchImpl(endpoint,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(Math.min(15000,Math.max(1,deadline-now()))),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Line-Retry-Key':retryKey(row.queueId,i)},
        body:JSON.stringify({to,messages})
      }));
      // Do not persist the response body, which can echo private inputs.
      assert(result.ok || (result.status===409 && result.headers?.get('x-line-accepted-request-id')));
      await bounded(()=>queue.update({studentMessageBatchesSent:i+1}));
      advanced=true;
    }
    return {provider:'line-messaging-api',responseStatus:200,responseText:'已通知主管'};
  } catch (err) {
    // The caller records error messages and may email a rejected LINE push.
    // Never expose the private content, transient URLs or provider errors.
    if (err===more || (advanced && now()>=deadline)) throw more;
    throw failed;
  }
}

module.exports={send};
