'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCore}=require('../core'),{registerBroadcast}=require('../manage/broadcast');
function setup(overrides={}){
 const notices=[],replies=[],active=new Set(['1','2','4','5']),rooms=['1','2','2','3','4','5'];
 const core=createCore({send:async(r,t)=>replies.push([r,t])});
 registerBroadcast(core,{isBot:u=>u==='9',enabled:r=>active.has(r),listRooms:()=>rooms,allowedRooms:new Set(['1','2','3','4']),send:async(r,t)=>{notices.push([r,t]);},wait:async()=>{},...overrides});
 const run=(text,userId='9')=>core.handle({roomId:'1',userId,text});
 return {notices,replies,active,rooms,run};
}
test('broadcast sends exact multiline notice only to enabled allowed rooms, once each',async()=>{
 const s=setup();const body='공지입니다.\n\n  두 번째 줄 🙇';
 await s.run('!전체공지 '+body);
 assert.deepEqual(s.notices,[['1',body],['2',body],['4',body]]);
 assert.match(s.replies.at(-1)[1],/성공 : 3개 방/);
});
test('broadcast rejects non-bot, empty and old prefix without delivery',async()=>{
 const s=setup();await s.run('!전체공지 내용','8');assert.match(s.replies.at(-1)[1],/봇 계정만/);
 await s.run('!전체공지');assert.match(s.replies.at(-1)[1],/사용법/);
 assert.equal(await s.run('-전체공지 내용'),false);
 assert.deepEqual(s.notices,[]);
});
test('broadcast handles failure, disabled or departed room and overlapping commands',async()=>{
 let s;const sent=[];
 s=setup({send:async(r,t)=>{sent.push(r);if(r==='1'){await s.run('!전체공지 중복');s.active.delete('2');throw Error('send failed');}},wait:async()=>{}});
 await s.run('!전체공지 안내');
 assert.deepEqual(sent,['1','4']);
 assert.match(s.replies[0][1],/이미 전체 공지/);
 assert.match(s.replies.at(-1)[1],/성공 : 1개 방\n실패 : 1개 방\n건너뜀 : 1개 방/);
});
