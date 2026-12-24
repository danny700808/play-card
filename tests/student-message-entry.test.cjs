'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const html = fs.readFileSync('student-course-portal.html','utf8');
const start = html.indexOf('function prepareMessageEntry()');
assert.ok(start>=0);
const src = html.slice(start,html.indexOf('\n    }',start)+6);

function portal() {
  const values = new Map();
  const location = {pathname:'/play-card/student-course-portal.html'};
  let now = 5000;
  const context = vm.createContext({
    sessionStorage:{setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k),removeItem:k=>values.delete(k)},
    URLSearchParams,location,lessonReports:{target:()=>''},Date:{now:()=>now},
    history:{replaceState(_state,_title,path){location.search = new URL(path,'https://portal.test').search;}}
  });
  vm.runInContext(src,context);
  return {values,context,location,expire(){now+=900000;},visit(query){location.search=query;return context.prepareMessageEntry();}};
}
const query='?tab=messages&studentId=a%2Fb';
test('a LINE reply link resumes the student message form on sign-in in the same tab',()=>{
  for(const flow of ['', '?access=example']){
    const p=portal();
    p.visit(query);
    assert.equal(p.location.search,query);
    assert.equal(p.values.size,1);
    p.visit(flow);
    const params=new URLSearchParams(p.location.search);
    assert.equal(params.get('tab'),'messages');
    assert.equal(params.get('studentId'),'a/b');
    if(flow)assert.equal(params.get('access'),'example');
    assert.equal(p.values.size,0);
    p.visit('');
    assert.equal(p.location.search,'');
  }
});
test('completed, unrelated, expired and restricted entries do not reopen stale messages',()=>{
  const p=portal();
  p.visit(query)();
  assert.equal(p.values.size,0);
  for(const url of ['?tab=contact','?studentId=other','?action=unbind','?return=room-booking.html','?feedback=test','?tab=messages&studentId=a&stopped=abc']){
    p.visit(query);p.visit(url);assert.equal(p.location.search,url);
    assert.equal(p.values.size,0);
  }
  p.visit(query);p.expire();p.visit('');assert.equal(p.location.search,'');
  p.visit(query);p.context.lessonReports.target=()=>'another';p.visit('');assert.equal(p.location.search,'');
  p.context.sessionStorage.getItem=()=>{throw Error('disabled');};
  p.visit(query)();assert.equal(p.location.search,query);
});
