'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createProfileWatch}=require('../manage/profile-watch'),{createCore}=require('../core'),{tableFor}=require('../database');
test('profile watch: opt in, baseline, rename, profile switch, photo, missing fields, off and restart',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-watch-')),out=[],keys=[],options=[];let w,at=0,rows=[{id:'3000',nickName:'이전',ptp:3,pli:'4000',opi:'https://k.kakaocdn.net/a'}],calls=0;
 try{
  const opts={dir,now:()=>at,botId:()=> '9000',listRooms:async()=>['1000'],fetchRoster:async()=>{calls++;return rows;},lookupLinks:async ids=>new Map(ids.map(i=>[i,'https://open.kakao.com/o/P'+i])),send:async(r,t,o)=>{out.push(t);options.push(o);},onPersist:k=>keys.push(k)};
  const core=createCore({send:opts.send});w=createProfileWatch(opts);w.register(core);
  const cmd=(text,u='9000')=>core.handle({roomId:'1000',userId:u,text,msg:{room:{isOpenChat:true},sender:{name:'봇'}}});
  const tick=async()=>{at+=3000;await w.tick();};
  await tick();assert.equal(calls,0);await cmd('-닉변감지 on','5000');assert.match(out.at(-1),/봇 계정/);
  await cmd('-닉변감지 on');await cmd('-프로필감지 on');const before=out.length;await tick();assert.equal(out.length,before);
  rows=[{...rows[0],nickName:'새이름'}];await tick();assert.equal(out.at(-1),'[닉네임 변경]\n이전 → 새이름');
  rows=[{...rows[0],nickName:'동시변경',pli:'4001',opi:'https://k.kakaocdn.net/b'}];await tick();assert.match(out.at(-1),/\[오픈프로필 변경\]/);assert.match(out.at(-1),/전닉 : 새이름\n이전 오픈프로필 : https:\/\/open.kakao.com\/o\/P4000/);assert.match(out.at(-1),/현닉 : 동시변경\n현재 오픈프로필 : https:\/\/open.kakao.com\/o\/P4001/);
  assert.equal(out.at(-1).split('\u200b'.repeat(1200))[0],'@동시변경님이 프로필을 변경했습니다.');assert.match(out.at(-1),/\[닉네임 변경\]\n새이름 → 동시변경/);assert.deepEqual(options.at(-1),{mentions:[{userId:'3000',at:[1],len:4}]});
  const photoN=out.length;rows=[{...rows[0],opi:'https://k.kakaocdn.net/c'}];await tick();assert.equal(out.length,photoN);
  rows=[{...rows[0],ptp:1,pli:undefined}];await tick();assert.match(out.at(-1),/프로필 유형 : 오픈프로필 → 일반\/기본 프로필/);
  const n=out.length;rows=[{id:'3000',nickName:'동시변경'}];await tick();assert.equal(out.length,n);
  await cmd('-닉변감지 off');await cmd('-프로필감지 off');const c=calls;await tick();assert.equal(calls,c);
  await cmd('-닉변감지 on');w.stop();w=createProfileWatch(opts);const next=createCore({send:opts.send});w.register(next);await tick();assert.equal(calls,c+1);assert.equal(tableFor(keys[0]),'bot_profile_watch_settings');
 }finally{w?.stop();fs.rmSync(dir,{recursive:true,force:true});}
});

test('all enabled joined rooms are checked every 3 seconds without overlapping requests',async()=>{
 let at=0,roomLists=0,active=0,max=0;const calls=[];
 const core=createCore({send:async()=>{}});
 const watcher=createProfileWatch({now:()=>at,botId:()=> '9000',listRooms:async()=>{roomLists++;return ['1000','2000','3000'];},fetchRoster:async r=>{active++;max=Math.max(max,active);calls.push(r);await Promise.resolve();active--;return [{id:'4000',nickName:'회원',ptp:3,pli:'5000'}];},send:async()=>{}});
 watcher.register(core);
 for(const roomId of ['1000','2000'])await core.handle({roomId,userId:'9000',text:'-닉변감지 on',msg:{room:{isOpenChat:true}}});
 await watcher.tick();assert.deepEqual(calls,['1000','2000']);
 at=2999;await watcher.tick();assert.equal(calls.length,2);
 at=3000;await Promise.all([watcher.tick(),watcher.tick()]);assert.deepEqual(calls,['1000','2000','1000','2000']);assert.equal(roomLists,2);assert.equal(max,1);
 watcher.stop();
});

test('2290-member paginated roster reads all pages and observes changes at the end',async()=>{
 const {fetchProfileRoster}=require('../manage/profile-watch');
 const rows=Array.from({length:2290},(_,i)=>({id:String(10000+i),nickName:'member'+i,ptp:3,pli:String(20000+i)}));
 let pages=0,at=0;const out=[];
 const client={connected:true,_carriage:{memList:async({token})=>{pages++;const start=Number(token),end=Math.min(start+100,rows.length);return {status:0,body:{members:rows.slice(start,end),nextToken:end<rows.length?String(end):0}};}}};
 const send=async(r,t)=>out.push(t),core=createCore({send});
 const watcher=createProfileWatch({now:()=>at,botId:()=> '9000',listRooms:async()=>['1000'],fetchRoster:r=>fetchProfileRoster(client,r,{delay:async()=>{}}),send});
 watcher.register(core);
 for(const text of ['-닉변감지 on','-프로필감지 on'])await core.handle({roomId:'1000',userId:'9000',text,msg:{room:{isOpenChat:true}}});
 await watcher.tick();assert.equal(pages,23);
 rows[2289]={...rows[2289],nickName:'changed',pli:'99999'};
 at=10000;await watcher.tick();assert.equal(pages,46);assert.match(out.at(-1),/오픈프로필 변경/);assert.match(out.at(-1),/changed/);
 watcher.pause();rows[2289]={...rows[2289],nickName:'reconnected'};at=13000;await watcher.tick();assert.match(out.at(-1),/changed → reconnected/);
 watcher.stop();
});
test('incomplete page cannot replace baseline; ID-only pages hydrate in bounded batches',async()=>{
 const {fetchProfileRoster}=require('../manage/profile-watch');
 let fallback=0;
 const client={connected:true,_carriage:{memList:async({token})=>token===0?{status:0,body:{memberIds:['10000'],nextToken:'1'}}:{status:-1,body:{}},chatOnRoom:async()=>{fallback++;return {status:0,body:{m:[]}};}}};
 await assert.rejects(fetchProfileRoster(client,'1000',{delay:async()=>{}}),/MEMLIST status/);assert.equal(fallback,0);
 const ids=Array.from({length:201},(_,i)=>String(10000+i)),batches=[];
 client._carriage.memList=async()=>({status:0,body:{memberIds:ids}});
 client._carriage.member=async(r,batch)=>{batches.push(batch.length);return {status:0,body:{members:batch.map(id=>({id,nickName:'user',ptp:1}))}};};
 const result=await fetchProfileRoster(client,'1000',{delay:async()=>{}});assert.equal(result.length,201);assert.deepEqual(batches,[100,100,1]);
});
