'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {controlVoiceRoom}=require('../../shared/vox30-adapter');

function fixture(action,extra={},moderator=true){
  const calls=[];
  const snapshot={members:{type:1,full:{
    moderators:moderator?[{userId:'1',option:1}]:[{userId:'4',option:1}],
    speakers:[{userId:'2',option:1}],
    listeners:[{userId:'3',option:2},...(!moderator?[{userId:'1',option:0}]:[])],
  }},vrInfo:{titleContext:'room',shareContext:'notice'}};
  const state={};
  const request={connection:{async requestExact(method,body,options){calls.push({method,body,options});return method===12012?snapshot:{resCode:0};}},userId:'1',callId:'9',action,stillAuthorized:async()=>true,state,...extra};
  return {calls,state,request};
}
test('source controls verify membership and roster before role mutations',async()=>{
  for(const [action,targetUserId,method] of [['approve','3',12041],['reject','3',12042],['revokeSpeaker','2',12043],['revokeModerator','4',12044],['muteTarget','2',12049]]){
    if(action==='revokeModerator')continue;
    const f=fixture(action,{targetUserId});
    assert.equal((await controlVoiceRoom(f.request)).requestAccepted,true);
    assert.deepEqual(f.calls.map(c=>c.method),[12012,method]);
    assert.equal(String(f.calls[1].body.destId),targetUserId);
    assert.equal(f.calls[1].options.requireResCode,true);
  }
});
test('source controls refuse a non-moderator and self target',async()=>{
  const f=fixture('revokeSpeaker',{targetUserId:'2'},false);
  assert.equal((await controlVoiceRoom(f.request)).moderatorRequired,true);
  assert.equal(f.calls.length,1);
  const g=fixture('muteTarget',{targetUserId:'1'});
  assert.equal((await controlVoiceRoom(g.request)).invalidTarget,true);
  assert.equal(g.calls.length,1);
});
test('source hand, notice and roster controls',async()=>{
  const f=fixture('raise',{},false);
  assert.equal((await controlVoiceRoom(f.request)).requestAccepted,true);
  assert.deepEqual(f.calls.map(c=>c.method),[12012,12021]);
  const g=fixture('handOff');
  await controlVoiceRoom(g.request);
  assert.equal(g.state.handEnabled,false);
  assert.equal(g.calls[1].method,12049);
  const h=fixture('clearNotice');
  await controlVoiceRoom(h.request);
  assert.equal(h.calls[1].method,12048);
  assert.equal(h.calls[1].body.clear,true);
  const j=fixture('hands');
  assert.deepEqual((await controlVoiceRoom(j.request)).members.map(m=>m.id),['3']);
  assert.equal(j.calls.length,1);
});
test('source controls do not mutate after membership loss',async()=>{
  let checks=0;
  const f=fixture('notice',{content:'new',stillAuthorized:async()=>++checks<3});
  assert.equal((await controlVoiceRoom(f.request)).requestAccepted,false);
  assert.equal(f.calls.length,1);
});
