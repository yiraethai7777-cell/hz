'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core'),{createBotPower}=require('../manage/bot-power');
test('power defaults off, only bot can enable, room isolation and explicit ON persists',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-power-')),out=[],changes=[],dirty=[],send=async(r,t)=>out.push(t);
 try{
  const opts={dir,botId:()=> '9000',onChange:(...a)=>changes.push(a),onPersist:k=>dirty.push(k)};
  let p=createBotPower(opts),core=createCore({send,canHandle:p.canHandle});p.register(core);
  const cmd=(text,userId='9000',roomId='1000',isOpenChat=true)=>core.handle({text,userId,roomId,msg:{room:{id:roomId,isOpenChat},sender:{name:'회원'}}});
  assert.equal(p.enabled('1000'),false);
  assert.equal(await cmd('!핑','3000'),false);
  assert.equal(await cmd('!핑'),false);
  assert.equal(await cmd('!봇켜기','3000'),false);
  assert.equal(out.length,0);
  await cmd('!봇켜기','9000','1000',false);assert.equal(p.enabled('1000'),false);
  await cmd('!봇켜기');assert.equal(p.enabled('1000'),true);assert.match(out.at(-1),/켰습니다/);
  await cmd('!봇끄기','3000');assert.match(out.at(-1),/봇 계정만/);assert.equal(p.enabled('1000'),true);
  await cmd('!핑','3000');assert.match(out.at(-1),/ONLINE/);
  assert.equal(await cmd('!핑','3000','2000'),false);
  p=createBotPower(opts);core=createCore({send,canHandle:p.canHandle});p.register(core);assert.equal(p.enabled('1000'),true);assert.equal(p.enabled('2000'),false);
  await cmd('!봇끄기');assert.equal(p.enabled('1000'),false);assert.match(out.at(-1),/껐습니다/);
  assert.deepEqual(changes,[['1000',true],['1000',false]]);assert.deepEqual(dirty,['bot-power.json','bot-power.json']);
  assert.equal(createBotPower(opts).enabled('1000'),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('legacy OFF list cannot implicitly activate old or newly joined rooms',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-power-'));
 try{fs.writeFileSync(path.join(dir,'bot-power.json'),JSON.stringify(['1000']));const p=createBotPower({dir});assert.equal(p.enabled('1000'),false);assert.equal(p.enabled('2000'),false);}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('self leave and kick disable only the exact room and persist across rejoin and restart',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-departure-')),changes=[];
 try{
  const opts={dir,botId:()=> '90071992547409930',onChange:(...a)=>changes.push(a)};
  let p=createBotPower(opts),core=createCore({send:async()=>{},canHandle:p.canHandle});p.register(core);
  for(const r of ['1000','2000','3000'])await core.handle({text:'!봇켜기',userId:'90071992547409930',roomId:r,msg:{room:{id:r,isOpenChat:true}}});
  assert.equal(p.memberDeparted({room:{id:'1000'},member:{ids:['8000']},actor:{id:'90071992547409930'}}),false);
  assert.equal(p.enabled('1000'),true);
  assert.equal(p.memberDeparted({room:{id:'1000'},member:{ids:['90071992547409930']}}),true);
  assert.equal(p.memberDeparted({room:{id:'2000'},members:[{id:'90071992547409930'}]}),true);
  assert.equal(p.departed('3000'),true);
  assert.equal(p.departed('3000'),false);
  p=createBotPower(opts);
  for(const r of ['1000','2000','3000','4000'])assert.equal(p.enabled(r),false);
  assert.deepEqual(changes.slice(-3),[['1000',false],['2000',false],['3000',false]]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
