'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core'),{createMembership}=require('../manage/membership');
const event=(room='1')=>({room:{id:room,isOpenChat:true,name:'테스트'},members:[{id:'20',name:'테스트 사용자'},{id:'10',name:'봇'}],message:{logId:'100'}});
test('membership opt-in, room isolation, owner authorization, fold, dedup and persisted state',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-members-'));try{
 const messages=[],send=async(r,t)=>messages.push([r,t]);const opts={dir,botId:()=> '10',send,now:()=>1700000000000};
 let m=createMembership(opts),core=createCore({send});m.register(core);
 const command=(text,userId='10',roomId='1')=>core.handle({text,userId,roomId,msg:{room:{isOpenChat:true}}});
 assert.equal(await m.handle('join',event()),0);
 await command('-입장알림 on','20');assert.equal(m.activeCount(),0);
 await command('-입장알림 on');assert.equal(m.activeCount(),1);
 assert.equal(await m.handle('join',event('2')),0);
 assert.equal(await m.handle('leave',event()),0);
 assert.equal(await m.handle('join',event()),1);
 assert.equal(messages.at(-1)[1].split('\u200b'.repeat(1200))[0],'@테스트 사용자님이 입장하셨습니다.');assert.doesNotMatch(messages.at(-1)[1],/BOT/);
 assert.match(messages.at(-1)[1],/\u200b{1200}/);
 assert.equal(await m.handle('join',event()),0);
 m=createMembership(opts);assert.equal(m.activeCount(),1);
 core=createCore({send});m.register(core);
 await command('-퇴장알림 on');assert.equal(await m.handle('leave',event()),1);
 await command('-입장알림 off');assert.equal(await m.handle('join',event()),0);
 await command('-퇴장알림 off');assert.equal(m.activeCount(),0);
 assert.equal(createMembership(opts).activeCount(),0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('ignore non-open rooms, unknown rooms, invalid IDs and self',async()=>{const m=createMembership({botId:()=> '10',allowedRooms:new Set(['1']),send:async()=>{throw Error('unexpected')}});const core=createCore({send:async()=>{}});m.register(core);await core.handle({text:'-입장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});assert.equal(await m.handle('join',{...event(),room:{id:'1',isOpenChat:false}}),0);assert.equal(await m.handle('join',{...event(),members:[{id:'10',name:'봇'},{id:9007199254740992}]}),0);});

test('join premium folded detail; leave contains premium details and reply instruction without profile lookup',async()=>{
 const messages=[],calls=[],send=async(r,t)=>messages.push(t);const m=createMembership({botId:()=> '10',send,getActivity:()=>({rejoins:2}),now:()=>Date.parse('2026-11-29T13:46:12Z'),lookupProfile:async(r,u)=>{calls.push([r,u]);return 'https://open.kakao.com/o/sExample';}});const core=createCore({send});m.register(core);
 await core.handle({text:'-입장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});await core.handle({text:'-퇴장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});
 const e={...event(),members:[{id:'18500479612113742',name:'회원'}]};await m.handle('join',e);const [summary,detail]=messages.at(-1).split('\u200b'.repeat(1200));assert.equal(summary,'@회원님이 입장하셨습니다.');assert.equal(detail,'\n\n━━━━━━━━━━━━━━━━\n\n@회원님이 입장하셨습니다.\n\n01　𝗣𝗥𝗢𝗙𝗜𝗟𝗘\n\n닉네임　: 회원\n아이디　: 18500479612113742\n오픈링크 : https://open.kakao.com/o/sExample\n\n02　𝗔𝗖𝗧𝗜𝗩𝗜𝗧𝗬\n\n입장 시각 : 2026.11.29 22:46:12\n재입장　 : 2회\n\n━━━━━━━━━━━━━━━━');
 await m.handle('leave',e);const [leaveSummary,leaveDetail]=messages.at(-1).split('\u200b'.repeat(1200));assert.equal(leaveSummary,'@회원님이 퇴장하셨습니다.');assert.match(leaveDetail,/아이디　: 18500479612113742/);assert.match(leaveDetail,/퇴장 시각　: 2026\.11\.29 22:46:12/);assert.match(leaveDetail,/답장으로 k 입력 시/);assert.match(leaveDetail,/체류 시간　: 기록 없음/);assert.deepEqual(calls,[['1','18500479612113742']]);
});
test('join survives missing, invalid or failed profile lookup and timeout',async()=>{
 for(const lookupProfile of [async()=>'',async()=> 'https://example.com/o/sFake',async()=>{throw Error('no profile')},()=>new Promise(()=>{})]){
  let out;const send=async(r,t)=>{out=t;};const m=createMembership({botId:()=> '10',send,lookupProfile,profileTimeoutMs:10});const core=createCore({send});m.register(core);await core.handle({text:'-입장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});assert.equal(await m.handle('join',event()),1);assert.ok(out.includes('오픈링크 : 확인 불가'));assert.ok(out.includes('아이디　: 20'));
 }
});

test('non-open profile join is a real mention with folded details; open or unknown profile and leave stay normal',async()=>{
 const out=[],send=async(r,t,o)=>out.push({t,o});let profile={profileType:2,url:''};
 const m=createMembership({botId:()=> '10',send,lookupProfile:async()=>profile});const core=createCore({send});m.register(core);
 for(const text of ['-입장알림 on','-퇴장알림 on'])await core.handle({text,roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});
 let log=100;const run=async(kind)=>m.handle(kind,{...event(),message:{logId:String(++log)}});
 for(const type of [1,2,4]){profile={profileType:type,url:''};await run('join');const x=out.at(-1);assert.equal(x.t.split('\u200b'.repeat(1200))[0],'@테스트 사용자님이 입장하셨습니다.');assert.deepEqual(x.o,{mentions:[{userId:'20',at:[1],len:'테스트 사용자'.length}]});assert.match(x.t,/오픈링크 : 없음/);assert.match(x.t,/오픈프로필로 변경해 주세요/);assert.match(x.t,/아이디　: 20/);}
 profile={profileType:3,url:'https://open.kakao.com/o/Example'};await run('join');assert.match(out.at(-1).t,/테스트 사용자님이 입장하셨습니다/);assert.deepEqual(out.at(-1).o,{mentions:[{userId:'20',at:[1],len:'테스트 사용자'.length}]});
 profile=null;await run('join');assert.match(out.at(-1).t,/테스트 사용자님이 입장하셨습니다/);
 profile={profileType:2,url:''};await run('leave');assert.match(out.at(-1).t,/테스트 사용자님이 퇴장하셨습니다/);assert.deepEqual(out.at(-1).o,{mentions:[{userId:'20',at:[1],len:'테스트 사용자'.length}]});
});

test('leave mention rejection falls back to plain name and retains reply target',async()=>{
 const out=[],notices=[];
 const send=async(r,t,o)=>{if(o?.mentions)throw Error('mention rejected');out.push(t);return {body:{logId:'1234'}};};
 const core=createCore({send}),m=createMembership({botId:()=> '10',send,onLeaveNotice:n=>notices.push(n)});
 m.register(core);await core.handle({text:'-퇴장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});
 assert.equal(await m.handle('leave',event()),1);
 assert.equal(out.at(-1).split('\u200b'.repeat(1200))[0],'테스트 사용자님이 퇴장하셨습니다.');
 assert.doesNotMatch(out.at(-1),/BOT/);assert.equal(notices[0].userId,'20');
});

test('membership timeout preserves already confirmed profile type and name, no stale guess',async()=>{
 const out=[],send=async(r,t)=>out.push(t);
 const m=createMembership({botId:()=> '10',send,profileTimeoutMs:10,lookupProfile:(r,u,kind,event,partial)=>{partial({profileType:2,name:'확인된 회원'});return new Promise(()=>{});}});
 const core=createCore({send});m.register(core);await core.handle({roomId:'1',userId:'10',text:'-입장알림 on',msg:{room:{isOpenChat:true}}});
 await m.handle('join',{...event(),members:[{id:'20',name:''}]});
 assert.equal(out.at(-1).split('\u200b'.repeat(1200))[0],'@확인된 회원님이 입장하셨습니다.');assert.match(out.at(-1),/오픈프로필로 변경해 주세요/);
 assert.match(out.at(-1),/재입장　 : 확인 불가/);assert.match(out.at(-1),/오픈링크 : 없음/);
});

test('leave notice with known name never waits on profile lookup; missing name uses cached fallback only',async()=>{
 const out=[],notices=[];let calls=0;
 const send=async(r,t,o)=>{out.push({t,o});return {body:{logId:'1234'}};};
 const m=createMembership({botId:()=> '10',send,lookupProfile:async()=>{calls++;return {name:'네트워크 이름'};},getLeaveProfile:()=>({name:'캐시 이름',profileType:3}),onLeaveNotice:n=>notices.push(n)});
 const core=createCore({send});m.register(core);await core.handle({text:'-퇴장알림 on',roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});
 await m.handle('leave',event());assert.equal(calls,0);assert.equal(notices[0].userId,'20');assert.match(out.at(-1).t,/프로필　: 오픈프로필/);assert.doesNotMatch(out.at(-1).t,/채팅방 :|퇴장 기록/);
 await m.handle('leave',{...event(),message:{logId:'101'},members:[{id:'30',name:''}]});assert.equal(calls,0);assert.match(out.at(-1).t,/@캐시 이름님이 퇴장하셨습니다/);assert.doesNotMatch(out.at(-1).t,/open.kakao.com/);assert.equal(notices.at(-1).userId,'30');
});

test('multiple joins can send cached results while an unrelated lookup is pending, and save profile after send',async()=>{
 const order=[],out=[];let finish;
 const slow=new Promise(resolve=>{finish=resolve;});
 const send=async(r,t)=>{out.push(t);order.push('send:'+t.split('님이')[0]);};
 const m=createMembership({botId:()=> '10',send,lookupProfile:(r,u)=>u==='20'?slow:{url:'https://open.kakao.com/o/Fast',profileType:3},onProfileObserved:(r,u)=>order.push('save:'+u),getActivity:()=>({rejoins:2})});
 m.setAll('1',true);
 const pending=m.handle('join',{...event(),members:[{id:'20',name:'느린 회원'},{id:'30',name:'빠른 회원'}]});
 assert.equal(out.length,1);
 assert.match(out[0],/^@빠른 회원님이 입장하셨습니다/);
 await Promise.resolve();assert.deepEqual(order.slice(0,2),['send:@빠른 회원','save:30']);
 finish({url:'https://open.kakao.com/o/Slow',profileType:3});
 assert.equal(await pending,2);
 assert.match(out[1],/^@느린 회원님이 입장하셨습니다/);
});

test('premium leave details use synchronous snapshots and preserve multi-member stay time before send',async()=>{
 const at=Date.parse('2026-11-30T00:48:22Z'),out=[],notices=[];
 const stats={lastJoin:at-((24+18)*60+16)*60000,presence:'in',rejoins:3,chats:1284,kicks:2};
 let lookupCalls=0;
 const m=createMembership({botId:()=> '10',now:()=>at,send:async(r,t,o)=>{out.push({t,o});return {body:{logId:'1234'}};},lookupProfile:()=>{lookupCalls++;throw Error('network not allowed');},getLeaveActivity:()=>({...stats}),getLeaveProfile:()=>({profileType:3}),getLeaveWarningCount:()=>0,onLeaveNotice:n=>notices.push(n)});
 m.setAll('1',true);
 const pending=m.handle('leave',{...event(),members:[{id:'20',name:'회원1'},{id:'30',name:'회원2'}]});
 assert.equal(out.length,1);
 stats.presence='out';
 assert.equal(await pending,2);assert.equal(lookupCalls,0);
 for(const {t,o} of out){
  assert.match(t,/01　𝗣𝗥𝗢𝗙𝗜𝗟𝗘/);assert.match(t,/프로필　: 오픈프로필/);
  assert.match(t,/체류 시간　: 1일 18시간 16분/);assert.match(t,/재입장 횟수　: 3회/);
  assert.match(t,/누적 채팅량　: 1,284회/);assert.match(t,/누적 경고　: 0회/);
  assert.match(t,/누적 강퇴　: 2회/);assert.match(t,/답장으로 k 입력 시/);
  assert.ok(o.mentions.length);
 }
 assert.equal(notices.length,2);
});

test('custom join message is room scoped, persisted while disabled, mentions exact offset and can reset',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-join-template-'));const out=[],keys=[];
 try{
 const send=async(r,t,o)=>out.push({r,t,o}),opts={dir,botId:()=> '10',send,onPersist:k=>keys.push(k)};
 let m=createMembership(opts),core=createCore({send});m.register(core);
 const cmd=(text,roomId='1',userId='10')=>core.handle({text,roomId,userId,msg:{room:{isOpenChat:true}}});
 await cmd('-입장변경 환영합니다, {닉네임}님!');
 assert.equal(out.at(-1).t,'환영합니다, {닉네임}님!');
 await cmd('-입장변경 {닉네임}님 잘못된 문구','1','20');
 m.setAll('1',false);m=createMembership(opts);core=createCore({send});m.register(core);
 await cmd('-입장알림 on');await cmd('-입장알림 on','2');
 await m.handle('join',event());
 assert.equal(out.at(-1).t,'환영합니다, @테스트 사용자님!');
 assert.deepEqual(out.at(-1).o.mentions,[{userId:'20',at:['환영합니다, @'.length],len:'테스트 사용자'.length}]);
 assert.doesNotMatch(out.at(-1).t,/아이디　:|\u200b/);
 await m.handle('join',event('2'));assert.match(out.at(-1).t,/^@테스트 사용자님이 입장하셨습니다/);
 await cmd('-입장변경 {닉네임} {닉네임}');assert.match(out.at(-1).t,/최대 한 번/);
 await cmd('-입장변경 초기화');
 await m.handle('join',{...event(),message:{logId:'101'}});
 assert.match(out.at(-1).t,/^@테스트 사용자님이 입장하셨습니다/);
 assert.match(out.at(-1).t,/아이디　: 20/);
 assert.ok(keys.every(k=>k==='membership-settings.json'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('custom welcome preserves multiline emoji and links without a nickname placeholder',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-join-multiline-'));const out=[];
 try{
  const send=async(r,t,o)=>out.push({r,t,o}),opts={dir,botId:()=> '10',send};
  let m=createMembership(opts),core=createCore({send});m.register(core);
  const text='어서오세요🙇🏻‍♀️ 반갑습니다!\n공지사항 필독 부탁드립니다 ₍ᐢ..ᐢ₎♡̷\n\n👉🏻오픈프로필 변경✅\n\n디스코드 서버 링크⬇️⤵️\nhttps://discord.gg/Example';
  await core.handle({text:'-입장변경 '+text.replace(/\n/g,'\r\n'),roomId:'1',userId:'10',msg:{room:{isOpenChat:true}}});
  m=createMembership(opts);m.setAll('1',true);
  await m.handle('join',event());
  assert.equal(out.at(-1).t,text);
  assert.equal(out.at(-1).o,undefined);
  assert.doesNotMatch(out.at(-1).t,/아이디　:|\u200b/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('leave shows cached verified open profile link without network lookup',async()=>{
 const out=[];let calls=0;
 let profile={profileType:3,url:'https://open.kakao.com/o/Example'};
 const m=createMembership({botId:()=> '10',send:async(r,t)=>out.push(t),getLeaveProfile:()=>profile,lookupProfile:()=>{calls++;throw Error('network not allowed');}});
 m.setAll('1',true);
 let log=100;const leave=()=>m.handle('leave',{...event(),message:{logId:String(++log)}});
 await leave();assert.match(out.at(-1),/오픈링크 : https:\/\/open\.kakao\.com\/o\/Example/);
 profile={profileType:3,url:'https://example.com/o/Fake'};
 await leave();assert.match(out.at(-1),/오픈링크 : 확인 불가/);
 profile={profileType:1,url:''};
 await leave();assert.match(out.at(-1),/오픈링크 : 없음/);
 assert.equal(calls,0);
});

test('kick is distinct from voluntary leave, preserves details, and shares departure dedup and toggle',async()=>{
 const out=[],notices=[];let rejectMention=false;
 const m=createMembership({botId:()=> '10',send:async(r,t,o)=>{if(rejectMention&&o?.mentions)throw Error('mention rejected');out.push(t);},onLeaveNotice:n=>notices.push(n),getLeaveProfile:()=>({profileType:3,url:'https://open.kakao.com/o/Example'})});
 assert.equal(await m.handle('kick',event()),0);
 m.setAll('1',true);
 assert.equal(await m.handle('kick',event()),1);
 assert.equal(out.at(-1).split('\u200b'.repeat(1200))[0],'@테스트 사용자님이 벤당하셨습니다.');
 assert.match(out.at(-1),/벤 시각/);
 assert.match(out.at(-1),/오픈링크 : https:\/\/open\.kakao\.com\/o\/Example/);
 assert.doesNotMatch(out.at(-1),/퇴장하셨습니다|퇴장 시각/);
 assert.equal(await m.handle('leave',event()),0);
 assert.equal(await m.handle('leave',{...event(),message:{logId:'101'}}),1);
 assert.match(out.at(-1),/^@테스트 사용자님이 퇴장하셨습니다/);
 rejectMention=true;
 assert.equal(await m.handle('kick',{...event(),message:{logId:'102'}}),1);
 assert.match(out.at(-1),/^테스트 사용자님이 벤당하셨습니다/);
 assert.equal(notices.length,3);
});

test('kick notice includes confirmed actor and target mentions and preserves the actor in plain fallback',async()=>{
 const out=[],notices=[];let reject=false;
 const m=createMembership({botId:()=> '10',send:async(r,t,o)=>{if(reject&&o?.mentions)throw Error('mention rejected');out.push({t,o});},onLeaveNotice:n=>notices.push(n)});
 m.setAll('1',true);
 const e={...event(),actor:{id:'30',name:'관리자'}};
 assert.equal(await m.handle('kick',e),1);
 assert.equal(out.at(-1).t.split('\u200b'.repeat(1200))[0],'@관리자님이 @테스트 사용자님을 강퇴하였습니다.');
 assert.deepEqual(out.at(-1).o.mentions,[{userId:'30',at:[1],len:3},{userId:'20',at:['@관리자님이 @'.length],len:'테스트 사용자'.length}]);
 assert.equal(notices.at(-1).userId,'20');
 reject=true;
 await m.handle('kick',{...e,message:{logId:'101'}});
 assert.equal(out.at(-1).t.split('\u200b'.repeat(1200))[0],'관리자님이 테스트 사용자님을 강퇴하였습니다.');
 reject=false;
 await m.handle('kick',{...e,actor:{id:'20',name:'테스트 사용자'},message:{logId:'102'}});
 assert.equal(out.at(-1).t.split('\u200b'.repeat(1200))[0],'@테스트 사용자님이 벤당하셨습니다.');
 await m.handle('leave',{...e,message:{logId:'103'}});
 assert.equal(out.at(-1).t.split('\u200b'.repeat(1200))[0],'@테스트 사용자님이 퇴장하셨습니다.');
});
