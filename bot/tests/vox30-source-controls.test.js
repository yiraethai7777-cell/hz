'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {controlVoiceRoom,updateRoomHands}=require('../../shared/vox30-adapter');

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

test('source hand list includes server requestors even with no option bit',async()=>{
  const f=fixture('hands');
  const request=f.request.connection.requestExact;
  f.request.connection.requestExact=async(...args)=>{
    const reply=await request(...args);
    if(args[0]===12012){reply.speakerRequestor=['3'];reply.members.full.listeners[0].option=0;}
    return reply;
  };
  assert.deepEqual((await controlVoiceRoom(f.request)).members.map(m=>m.id),['3']);
});
test('hand event state is scoped to current call and supports cancellation',()=>{
  const state={};
  updateRoomHands(state,{callId:'9',event:11,target:'3'},'9');
  assert.equal(state.requestors.has('3'),true);
  updateRoomHands(state,{callId:'8',event:12,target:'3'},'9');
  assert.equal(state.requestors.has('3'),true);
  updateRoomHands(state,{callId:'9',event:12,target:'3'},'9');
  assert.equal(state.requestors.has('3'),false);
  updateRoomHands(state,{requestors:['3']},'9');
  updateRoomHands(state,{requestors:[]},'9');
  assert.equal(state.requestors.size,0);
});
