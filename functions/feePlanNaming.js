'use strict';
function inferFeeKind(name){return /^外聘.*團/.test(name)?'external-group':/^外聘/.test(name)?'external':/^免費課程/.test(name)?'free':'legacy';}
function feePlanName({feeKind,splitType,splitValue,amount,name}){
  if(feeKind==='free')return '免費課程';
  if(!['external','external-group'].includes(feeKind))return String(name||'').trim();
  const prefix=feeKind==='external-group'?'外聘團':'外聘';
  const value=Number(splitValue),ratio=value>1?value/100:value;
  const neat=n=>String(Math.round(n*1000)/1000);
  const split=splitType==='ratio'?neat(ratio*10)+'/'+neat((1-ratio)*10):splitType==='fixed'?'每堂'+neat(value):'老師0元';
  return prefix+'('+split+')'+neat(Number(amount));
}
module.exports={inferFeeKind,feePlanName};
