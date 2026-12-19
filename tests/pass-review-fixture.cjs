'use strict';
// No live client, networking or persistent storage in this fixture.
function makeFixture(domain,{policy={...domain.campaign,enabled:true,teacherPaused:false},initialDay='2026-12-19'}={}) {
  let day=initialDay;
  const tables=new Map(),linked=new Set(['s5']),seen=new Map();
  const fakeKey=raw=>{
    if(!seen.has(raw))seen.set(raw,(seen.size+1).toString(16).padStart(64,'0'));
    return seen.get(raw);
  };
  const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
  const db={
    collection(name){
      if(!tables.has(name))tables.set(name,new Map());
      const table=tables.get(name);
      const read=(id)=>({id,exists:table.has(id),data:()=>clone(table.get(id))});
      const get=async(filter=()=>true)=>({docs:[...table.keys()].filter(id=>filter(table.get(id))).map(read)});
      return {doc:id=>({id,table,get:async()=>read(id)}),get,where:(field,op,value)=>({get:()=>get(r=>r[field]===value)})};
    },
    async runTransaction(fn) {
      const changes=[];
      const result=await fn({
        get:r=>{if(changes.length)throw Error('read after write');return r.get();},
        create:(r,value)=>{if(r.table.has(r.id))throw Error('duplicate');changes.push(()=>r.table.set(r.id,clone(value)));},
        set:(r,value)=>changes.push(()=>r.table.set(r.id,clone(value)))
      });
      changes.forEach(apply=>apply());return result;
    }
  };
  const people=['王小明','林品妤','陳宇安','李若晴','張子恩'].map((studentName,i)=>({
    teacherId:'t1',teacherName:'陳老師',studentId:'s'+(i+1),studentName,
    subjectName:['鋼琴','小提琴','吉他','鋼琴','長笛'][i],startTime:(14+i)+':00'
  }));
  const histories=new Map();
  for(const person of people){
    const {teacherId,studentId,subjectName}=person,periods=[],lessons=[];
    for(const n of [1,2,3]){
      const id=studentId+'-p'+n,subjectId='instrument-'+studentId;
      const date=ix=>new Date(Date.UTC(2026,9,n===1?10+ix*7:n===2?38+ix*7:66+ix*7)).toISOString().slice(0,10);
      const due=n===2&&['s1','s3'].includes(studentId);
      const usedCount=n===3?2:4;
      periods.push({id,subjectId,subjectName,studentId,teacherId,periodNo:n,startDate:date(0),
        expectedAmount:2800,paidAmount:due?0:2800,outstandingAmount:due?2800:0,lessonCount:4,usedCount,
        transactions:due?[]:[{date:date(0),type:'payment',amount:2800}]});
      for(let i=0;i<usedCount;i++)lessons.push({periodId:id,date:date(i),status:'attended',deducted:true});
    }
    histories.set(studentId,{periods,lessons});
  }
  const marks=db.collection('fixturePayments');
  const deps={policy,db,today:()=>day,nowText:()=>day.replaceAll('-','/')+' 12:30',
    hash:fakeKey,fail:(message,code)=>{throw Object.assign(Error(message),{code});},
    roster:async t=>people.filter(p=>!t||t===p.teacherId),bindings:async()=>linked,validatePhoto:async()=>true,
    async history(t,s){
      const result=clone(histories.get(s));
      if(t!=='t1'||!result)throw Error('查無紀錄');
      for(const p of result.periods){
        const mark=(await marks.doc(p.id).get()).data();
        if(!mark)continue;
        if(mark.action==='approve'){
          p.paidAmount=mark.amount;p.outstandingAmount=0;p.transactions=[{type:'historical',date:mark.paidDate,amount:mark.amount}];
        }else if(mark.action==='submit'){
          p.passPaymentPending=true;p.paymentState='pending_review';
        }
      }
      return result;
    },
    async preparePayment(tx,params){
      const ref=marks.doc(params.periodId),prev=(await tx.get(ref)).data();
      if(params.action==='approve'&&prev?.action!=='submit')throw Error('已處理');
      return {apply:()=>tx.set(ref,params)};
    }};
  const api=domain.createPassReview(deps);
  const teacher=data=>api.teacher(data,{role:'teacher',teacherId:'t1'});
  const manager=data=>api.manager(data,'office');
  const finish=(studentId,version=0)=>teacher({action:'finish',studentId,version,datesChecked:true,feesChecked:true});
  async function seed(){
    await teacher({action:'submit',studentId:'s3',periodId:'s3-p2',paidDate:'2026-11-07',confirmed:true,version:0});
    await finish('s3',1);await finish('s4');await finish('s5');
  }
  return {db,teacher,manager,linked,api,finish,seed,tables,histories,deps,people,setDay:d=>{day=d;}};
}
module.exports={makeFixture};
