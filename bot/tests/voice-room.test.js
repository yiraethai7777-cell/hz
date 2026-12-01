'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCore } = require('../core');
const { registerVoiceRoom } = require('../manage/voice-room');

function setup(adapter, watchOpen = () => null, watchEnd = () => null, getVoiceTime) {
  const replies = [];
  const core = createCore({
    allowedRooms: new Set(['1']),
    canHandle: event => !event.botOff,
    canExecute: (event, command) => command.section !== 'MANAGEMENT' || !event.manageOff,
    send: async (room, message) => replies.push(message),
  });
  registerVoiceRoom(core, {
    canManage: event => event.userId === '2',
    getAdapter: () => adapter,
    watchOpen,
    watchEnd,
    inspectInvitation:async()=>null,
    getVoiceTime,
  });
  const run = (text, overrides = {}) => core.handle({ text, roomId: '1', userId: '2', ...overrides });
  return { replies, run };
}

test('voice commands obey the existing prefix, room, power and management gates', async () => {
  const { replies, run } = setup({ create: () => assert.fail('unexpected start') });
  assert.equal(await run('#보룸시작'), false);
  assert.equal(await run('!보룸시작', { roomId: '9' }), false);
  assert.equal(await run('!보룸시작', { botOff: true }), false);
  assert.equal(await run('!보룸시작', { manageOff: true }), false);
  assert.equal(await run('!보룸시작', { userId: '3' }), true);
  assert.match(replies[0], /관리 권한이 없습니다/);
});

test('start requires server confirmation and stop releases only local VOX', async () => {
  let released = 0;
  const adapter = {
    async create(request) {
      assert.deepEqual(request, { roomId: '1', title: '테스트 보이스룸' });
      return { requestAccepted: true, callId: '3' };
    },
    async stop() { assert.fail('server hangup must not be called'); },
    async disconnect(request) {
      assert.deepEqual(request, { roomId: '1' });
      return { localReleased: ++released === 1, noLocalSession: released !== 1, serverEnded: false };
    },
  };
  const unconfirmed = setup(adapter);
  await unconfirmed.run('!보룸시작 테스트 보이스룸');
  await unconfirmed.run('!보룸종료');
  assert.match(unconfirmed.replies[0], /개설 여부는 확인되지 않았습니다/);
  assert.match(unconfirmed.replies[1], /보룸을 종료 중 입니다\.\.$/);
  const confirmed = setup(adapter, roomId => ({ wait: async callId => roomId === '1' && callId === '3', close() {} }));
  await confirmed.run('!보룸시작 테스트 보이스룸');
  await confirmed.run('!보룸종료');
  assert.match(confirmed.replies[0], /보룸을 시작하였습니다/);
  assert.match(confirmed.replies[1], /현재 종료할 보룸이 없습니다/);
});

test('local disconnect reports unavailable or unverified without claiming room termination',async()=>{
  for(const adapter of [{},{disconnect:async()=>({localReleased:false})}]){
    const {replies,run}=setup(adapter);
    await run('!보룸종료');
    assert.match(replies[0],/종료할 수 없습니다|처리하지 못했습니다/);
  }
});

test('unavailable operations return their status without sending requests', async () => {
  const forbidden = () => assert.fail('unexpected VOX request');
  const { replies, run } = setup({ status: async () => ({}), stop: forbidden, join: forbidden, acceptRole: forbidden });
  for (const command of ['보룸참가', '진행자주기', '진행자받기', '스피커주기', '스피커받기']) {
    assert.equal(await run('!' + command), true);
  }
  assert.equal(replies.length, 5);
  for (const reply of replies) assert.doesNotMatch(reply, /VOX|WebRTC|Keepalive|규격|검증|패킷/i);
  for (const reply of replies) assert.match(reply, /개발 중/);
});

test('voice time uses confirmed timestamps and distinguishes unavailable state',async()=>{
 const start=Date.parse('2026-11-29T12:30:00Z');
 const active=setup(null,undefined,undefined,async r=>{assert.equal(r,'1');return {state:'active',startedAt:start,serverTime:true,elapsedMs:5072000};});
 await active.run('!보룸시간');
 assert.match(active.replies[0],/진행 중/);
 assert.match(active.replies[0],/21:30:00/);
 assert.match(active.replies[0],/1시간 24분 32초/);
 assert.equal(await active.run('!보룸시간',{botOff:true}),false);
 assert.equal(await active.run('!보룸시간',{manageOff:true}),false);
 for(const [state,pattern] of [[{state:'unknown'},/상태를 확인할 수 없습니다/],[{state:'active'},/진행 시간 : 확인 불가/],[{state:'ended'},/진행 중인 보이스룸이 없습니다/],[{state:'observed',startedAt:start,serverTime:false,elapsedMs:1000},/현재 상태 미확인/]]){
  const x=setup(null,undefined,undefined,async()=>state);await x.run('!보룸시간');assert.match(x.replies[0],pattern);
 }
});
test('timing requires same confirmed call, preserves duplicate invite time, and does not leak coordinates',async()=>{
 const {observe,getTiming}=require('../../shared/voice-room-join-info');
 const roomId='987654321',callId='1234567890123456789',at=1795950000000;
 const msg=(type,logId,call,time)=>({room:{id:roomId,isOpenChat:true},message:{type:52,logId},raw:{chatLog:{sendAt:time/1000,attachment:JSON.stringify({type,callId:call})}}});
 const inspect=async()=>({ready:true,invitation:{roomId,callId,hostV4:'192.0.2.1',port:1234}});
 assert.equal(observe(msg('vr_invite','1000',callId,at),at),true);
 assert.equal(observe(msg('vr_invite','1001',callId,at+1000),at+1000),true);
 const timing=await getTiming(null,roomId,{now:()=>at+5000,inspect});
 assert.deepEqual(timing,{state:'active',startedAt:at,serverTime:true,elapsedMs:5000});
 assert.deepEqual(await getTiming(null,roomId,{now:()=>at+5000,inspect:async()=>({ready:true,invitation:{roomId,callId:'222'}})}),{state:'active'});
 assert.equal(observe(msg('vr_bye','1002','222',at+6000),at+6000),false);
 assert.equal(observe(msg('vr_bye','1003',callId,at+7000),at+7000),true);
 assert.deepEqual(await getTiming(null,roomId,{now:()=>at+8000,inspect:async()=>({ready:false,reason:'not-live'})}),{state:'ended'});
});

test('normal hangup requires same-call server termination and refuses non-sole moderator',async()=>{
 let result={requestAccepted:true},confirmed=true,closed=0;
 const adapter={status:async()=>({stopAvailable:true,localActive:true,localCallId:'3'}),stop:async x=>{assert.deepEqual(x,{roomId:'1',voiceRoomId:'3'});return result;},disconnect:()=>assert.fail('unexpected disconnect')};
 const {run,replies}=setup(adapter,undefined,(r,c)=>{assert.equal(r,'1');assert.equal(c,'3');return {wait:async()=>confirmed,close:()=>closed++}});
 await run('!보룸종료');assert.match(replies.at(-1),/보룸을 종료하였습니다/);
 confirmed=false;await run('!보룸종료');assert.match(replies.at(-1),/실제 종료 여부는 확인되지 않았습니다/);
 result={soleModeratorRequired:true};await run('!보룸종료');assert.match(replies.at(-1),/유일한 진행자/);
 assert.equal(closed,3);
});

test('title change command enforces manager permissions and reports verified results',async()=>{
 let result={requestAccepted:true,verified:true},calls=[];
 const {run,replies}=setup({changeTitle:async x=>{calls.push(x);return result;}});
 await run('!보룸제목변경 새 보이스룸',{userId:'3'});
 await run('!보룸제목변경');
 await run('!보룸제목변경 '+ '가'.repeat(41));
 assert.equal(calls.length,0);
 await run('!보룸제목변경 새 보이스룸');
 assert.deepEqual(calls,[{roomId:'1',title:'새 보이스룸'}]);
 assert.match(replies.at(-1),/보룸 제목을 변경하였습니다/);
 result={requestAccepted:true,verified:false};await run('!보룸제목변경 새 제목');assert.match(replies.at(-1),/변경 여부는 확인되지 않았습니다/);
 result={moderatorRequired:true};await run('!보룸제목변경 새 제목');assert.match(replies.at(-1),/진행자 권한이 필요합니다/);
 result={noLocalSession:true};await run('!보룸제목변경 새 제목');assert.match(replies.at(-1),/참여 중이 아닙니다/);
});
test('title change wire uses exact current call and full moderator roster, then checks title',async()=>{
 const {changeVoiceRoomTitle}=require('../../shared/vox30-adapter');
 const cases=[
  {mods:['8'],expected:{moderatorRequired:true},methods:[12012]},
  {mods:['2','8'],old:'new title',expected:{unchanged:true},methods:[12012]},
  {mods:['2','8'],expected:{requestAccepted:true,verified:true},methods:[12012,12047,12012]},
  {mods:['2'],after:'old',expected:{requestAccepted:true,verified:false},methods:[12012,12047,12012]},
  {mods:['2'],authorized:false,expected:{requestAccepted:false},methods:[12012]},
 ];
 for(const c of cases){
  const calls=[];let read=0;
  const connection={requestExact:async(method,body)=>{
   calls.push(method);assert.equal(String(body.userId),'2');assert.equal(String(body.callId),'3');assert.equal(Number(body.devType),4);
   if(method===12047){assert.equal(body.title,'new title');return {resCode:0};}
   return {members:{type:1,full:{moderators:c.mods.map(userId=>({userId}))}},vrInfo:{titleContext:read++===0?(c.old??'old'):(c.after??'new title')}};
  }};
  assert.deepEqual(await changeVoiceRoomTitle({connection,userId:'2',callId:'3',title:'new title',stillAuthorized:async()=>c.authorized!==false}),c.expected);
  assert.deepEqual(calls,c.methods);
 }
});

test('source join and role commands report verified versus invitation-only results',async()=>{
 const calls=[],adapter={status:async()=>({joinTrialAvailable:true,speakerAutoAcceptAvailable:true,moderatorAutoAcceptAvailable:true}),join:async x=>{calls.push(['join',x.roomId]);return {requestAccepted:true,verified:true}},grantRole:async x=>{calls.push([x.role,x.targetUserId]);return {requestAccepted:true,verified:false}},acceptRole:async x=>{calls.push(['accept',x.role]);return {handled:true,verified:true}}};
 const {run,replies}=setup(adapter);
 await run('!보룸참가');assert.match(replies.at(-1),/보룸에 참가하였습니다/);
 await run('!진행자수락');assert.match(replies.at(-1),/진행자 권한을 수락하였습니다/);
 await run('!스피커받기');assert.match(replies.at(-1),/스피커 권한을 수락하였습니다/);
 await run('!진행자주기 8000');assert.match(replies.at(-1),/진행자 권한 초대를 보냈습니다/);
 await run('!스피커주기 9000');assert.match(replies.at(-1),/스피커 권한 초대를 보냈습니다/);
 assert.deepEqual(calls,[['join','1'],['accept','moderator'],['accept','speaker'],['moderator','8000'],['speaker','9000']]);
});
test('source role grants require current moderator and exact target role',async()=>{
 const {grantVoiceRole}=require('../../shared/vox30-adapter');
 for(const c of [{mods:['8'],speakers:['3'],listeners:['2'],role:'moderator',expected:{moderatorRequired:true}},{mods:['2'],speakers:[],listeners:['3'],role:'moderator',expected:{invalidRole:true}},{mods:['2'],speakers:['3'],listeners:[],role:'moderator',method:12046},{mods:['2'],speakers:[],listeners:['3'],role:'speaker',method:12045}]){
  const calls=[];let read=0;
  const connection={requestExact:async(method,body)=>{
   calls.push(method);assert.equal(String(body.callId),'4');
   if(method!==12012){assert.equal(String(body.destId),'3');return {resCode:0};}
   const changed=read++>0;
   const groups=changed?(c.role==='moderator'?{moderators:['2','3'],speakers:[],listeners:[]}:{moderators:['2'],speakers:['3'],listeners:[]}):{moderators:c.mods,speakers:c.speakers,listeners:c.listeners};
   return {members:{type:1,full:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.map(userId=>({userId}))]))}};
  }};
  assert.deepEqual(await grantVoiceRole({connection,userId:'2',callId:'4',targetUserId:'3',role:c.role,stillAuthorized:async()=>true}),c.expected??{requestAccepted:true,verified:true});
  assert.deepEqual(calls,c.method?[12012,c.method,12012]:[12012]);
 }
});
test('source invitation requires authenticated matching recipient and explicit acceptance',async()=>{
 const {createParticipationController}=require('../../shared/vox30-participation');
 const {authenticatedRoleInvitation}=require('../../shared/vox30-protocol');
 let called=0;
 const p=createParticipationController({actorUserId:'2',manualOnly:true,acceptModeratorTransport:async()=>{called++;return {requestAccepted:true,verified:true}}});
 p.activate({roomId:'1',callId:'3'});
 const packet={method:12011,status:0,body:{event:21,destId:-1}};
 assert.equal(authenticatedRoleInvitation(packet,'2'),null);
 const invite=authenticatedRoleInvitation(packet,'2',{callId:'3',allowSelfSentinel:true});
 await p.receiveAuthenticatedInvitation({...invite,roomId:'1'});
 assert.equal(called,0);
 assert.deepEqual(await p.acceptRole({roomId:'1',role:'moderator'}),{handled:true,verified:true,awaitingRoster:false});
 assert.equal(called,1);
});

test('voice departure command leaves only current room, respects management and sole moderator guard',async()=>{
 let calls=0,result={requestAccepted:true,localReleased:true};
 const {run,replies}=setup({leave:async x=>{calls++;assert.deepEqual(x,{roomId:'1'});return result;},stop:()=>assert.fail('must not end room'),disconnect:()=>assert.fail('must not disconnect without server approval')});
 await run('!보룸퇴장',{userId:'3'});assert.equal(calls,0);
 await run('!보룸퇴장 extra');assert.equal(calls,0);
 await run('!보룸퇴장');assert.match(replies.at(-1),/보룸에서 퇴장하였습니다/);
 result={soleModerator:true};await run('!보룸퇴장');assert.match(replies.at(-1),/유일한 진행자/);
 result={noLocalSession:true};await run('!보룸퇴장');assert.match(replies.at(-1),/참여 중이 아닙니다/);
});
test('normal departure sends hangup only when another moderator remains and membership is verified',async()=>{
 const {leaveVoiceRoom}=require('../../shared/vox30-adapter');
 for(const c of [
  {mods:['2'],listeners:['3'],expected:{soleModerator:true}},
  {mods:['3'],listeners:['2'],expected:{requestAccepted:true},send:true},
  {mods:['2','3'],listeners:[],expected:{requestAccepted:true},send:true},
  {mods:[],listeners:['2'],expected:{roleUnconfirmed:true}},
  {mods:['3'],listeners:[],expected:{roleUnconfirmed:true}},
  {mods:['3'],listeners:['2'],authorized:false,expected:{requestAccepted:false}},
 ]){
  const calls=[];
  const connection={requestExact:async(method,body,opts)=>{
   calls.push(method);assert.equal(String(body.userId),'2');assert.equal(String(body.callId),'4');
   if(method===11008){assert.equal(String(body.chatId),'1');assert.equal(String(body.csId),'0');assert.equal(opts.requireResCode,true);return {resCode:0};}
   return {members:{type:1,full:{moderators:c.mods.map(userId=>({userId})),speakers:[],listeners:c.listeners.map(userId=>({userId}))}}};
  }};
  assert.deepEqual(await leaveVoiceRoom({connection,userId:'2',callId:'4',csId:'0',roomId:'1',stillAuthorized:async()=>c.authorized!==false}),c.expected);
  assert.deepEqual(calls,c.send?[12012,11008]:[12012]);
 }
});

test('authenticated speaker and moderator invitations are automatically accepted once for the active call',async()=>{
 const {createParticipationController}=require('../../shared/vox30-participation');
 const {authenticatedRoleInvitation}=require('../../shared/vox30-protocol');
 const calls=[];
 let finishSpeaker;
 const speakerResponse=new Promise(resolve=>{finishSpeaker=resolve;});
 const p=createParticipationController({actorUserId:'2',manualOnly:false,
  acceptSpeakerTransport:async x=>{calls.push(['speaker',x]);return speakerResponse;},
  acceptModeratorTransport:async x=>{calls.push(['moderator',x]);return {requestAccepted:true,verified:true};}});
 p.activate({roomId:'1',callId:'3'});
 const invite=(event,destId='2',callId='3')=>authenticatedRoleInvitation({method:12011,status:0,body:{event,destId,callId}},'2',{callId:'3',allowSelfSentinel:true});
 assert.equal(invite(21,'9'),null);
 assert.equal(invite(21,'2','4'),null);
 assert.equal(invite(22),null);
 await p.receiveAuthenticatedInvitation({...invite(33),roomId:'8'});
 assert.equal(calls.length,0);
 const pending=p.receiveAuthenticatedInvitation({...invite(33),roomId:'1'});
 assert.equal(calls.length,1);
 await p.receiveAuthenticatedInvitation({...invite(33),roomId:'1'});
 assert.equal(calls.length,1);
 finishSpeaker({requestAccepted:true,verified:true});
 assert.deepEqual(await pending,{handled:true,verified:true,awaitingRoster:false});
 assert.equal(p.status('1').role,'speaker');
 assert.deepEqual(await p.receiveAuthenticatedInvitation({...invite(21,'-1'),roomId:'1'}),{handled:true,verified:true,awaitingRoster:false});
 assert.equal(p.status('1').role,'moderator');
 assert.deepEqual(calls,[['speaker',{roomId:'1',callId:'3',actorUserId:'2'}],['moderator',{roomId:'1',callId:'3',actorUserId:'2'}]]);
 p.release();
 await p.receiveAuthenticatedInvitation({...invite(33),roomId:'1'});
 assert.equal(calls.length,2);
});

test('join failure messages distinguish missing current room, authorization and server rejection',async()=>{
 let reason='membership-unconfirmed';
 const {run,replies}=setup({status:async()=>({joinTrialAvailable:true}),join:async()=>({requestAccepted:false,reason})});
 for(const [value,expected] of [['membership-unconfirmed','채팅방 참여 정보를'],['missing-call-id','접속 정보를'],['endpoint-mismatch','접속 정보가 일치하지'],['not-live','열린 보룸이 없습니다'],['server-rejected','참가 요청을 거절'],['login-timeout','응답 시간이 초과']]){
  reason=value;await run('!보룸참가');assert.ok(replies.at(-1).includes(expected));
 }
});

test('voice metadata preserves exact unquoted 64-bit call ID',async()=>{
 const {inspectServerVoiceMeta,observe,resolve}=require('../../shared/voice-room-join-info');
 const content='{"liveon":1,"callId":9223372036854775806,"csIP":"8.8.8.8","csPort":443}';
 const client={connected:true,_carriage:{chatInfo:async()=>({status:0,body:{chatMetas:[{type:16,content}]}})}};
 const meta=await inspectServerVoiceMeta(client,'987654');
 assert.equal(meta.ready,true);
 assert.equal(meta.invitation.callId,'9223372036854775806');
 assert.equal(meta.invitation.port,443);
 const now=Date.now();
 assert.equal(observe({room:{id:'987655',isOpenChat:true},message:{type:52,logId:'987656'},raw:{chatLog:{sendAt:Math.floor(now/1000),attachment:'{"type":"vr_invite","callId":9223372036854775806,"csIP":"8.8.8.8","csPort":443}'}}},now),true);
 assert.equal(resolve('987655',now).callId,'9223372036854775806');
});

test('existing-room join uses authenticated current metadata endpoint without creation discovery',async()=>{
 const {joinVoiceRoomControl}=require('../../shared/vox30-protocol');
 const calls=[];
 const conn={requestExact:async(method,body,opts)=>{assert.equal(method,11002);assert.equal(String(body.callId),'4');assert.equal(opts.requireResCode,true);return {resCode:0,callId:'4',csId:0}},close(){}};
 const result=await joinVoiceRoomControl({cfg:{userId:'2'},chatId:'1',callId:'4',oauthToken:'test-fixture',deviceUuid:'test-fixture',appVer:'26.3.1',entryHost:'entry.test',invitation:{roomId:'1',callId:'4',hostV4:'8.8.8.8',port:443,source:'authenticated-chatinfo'},connect:async opts=>{calls.push({host:opts.host,port:opts.port});return conn}});
 assert.equal(result.requestAccepted,true);
 assert.deepEqual(calls,[{host:'8.8.8.8',port:443}]);
});

test('VOX TLS handshake retains safe error code and requires certificate validation',async()=>{
 const {EventEmitter}=require('node:events');
 const {voxConnect}=require('../../shared/vox30-protocol');
 const codec={frame(){},parse(){}};
 for(const code of ['ERR_TLS_CERT_ALTNAME_INVALID','ECONNREFUSED','ECONNRESET']){
  let options,destroyed=false;
  const socket=new EventEmitter();socket.destroy=()=>{destroyed=true};
  await assert.rejects(voxConnect({host:'8.8.8.8',port:443,servername:'kakao.com',codec,
   tlsConnect(opts){options=opts;queueMicrotask(()=>socket.emit('error',Object.assign(Error('private detail'),{code})));return socket;}
  }),error=>error.voxTlsCode===code&&!error.message.includes('private detail'));
  assert.equal(options.rejectUnauthorized,true);
  assert.equal(destroyed,true);
 }
});

test('existing-room IP TLS omits SNI but retains Kakao hostname and CA validation',async()=>{
 const {EventEmitter}=require('node:events');
 const {voxConnect}=require('../../shared/vox30-protocol');
 const socket=new EventEmitter();socket.destroy=()=>{};
 let options;
 await assert.rejects(voxConnect({host:'8.8.8.8',port:443,servername:'kakao.com',joinIpTls:true,codec:{frame(){},parse(){}},
  tlsConnect(opts){options=opts;queueMicrotask(()=>socket.emit('error',Object.assign(Error('reset'),{code:'ECONNRESET'})));return socket;}
 }),error=>error.voxTlsCode==='ECONNRESET');
 assert.equal(options.rejectUnauthorized,true);
 assert.equal(options.servername,undefined);
 assert.equal(options.minVersion,'TLSv1.2');
 assert.equal(options.checkServerIdentity('8.8.8.8',{subjectaltname:'DNS:kakao.com'}),undefined);
 assert.equal(options.checkServerIdentity('8.8.8.8',{subjectaltname:'DNS:other.example'}).code,'ERR_TLS_CERT_ALTNAME_INVALID');
});

test('current room metadata prefers explicit SSL endpoint over generic call port',async()=>{
 const {inspectServerVoiceMeta}=require('../../shared/voice-room-join-info');
 const client={connected:true,_carriage:{chatInfo:async()=>({status:0,body:{chatMetas:[{type:16,content:'{"liveon":true,"callId":"123456","csIP":"8.8.8.8","csPort":9282,"csSslAddr":{"ip":134744072,"port":443},"csSslPort":995}'}]}})}};
 const result=await inspectServerVoiceMeta(client,'1234');
 assert.equal(result.ready,true);
 assert.equal(result.invitation.hostV4,'8.8.8.8');
 assert.equal(result.invitation.port,995);
});

test('role acceptance refreshes stale moderator state and requires current invitation',async()=>{
 const {createParticipationController}=require('../../shared/vox30-participation');
 let actual='listener',calls=0;
 const p=createParticipationController({actorUserId:'2',
  refreshOwnRole:async()=>actual,
  acceptSpeakerTransport:async()=>{calls++;actual='speaker';return {requestAccepted:true,verified:true};}});
 p.activate({roomId:'1',callId:'3'});
 p.onRoster({method:12011,memberGroups:{moderators:{own:'present'}}},{roomId:'1',callId:'3'});
 assert.equal(p.status('1').role,'moderator');
 assert.equal((await p.acceptRole({roomId:'1',role:'speaker'})).reason,'no-authenticated-invitation');
 assert.equal(p.status('1').role,'listener');
 assert.equal(calls,0);
 const result=await p.receiveAuthenticatedInvitation({authenticated:true,recipientUserId:'2',roomId:'1',callId:'3',role:'speaker'});
 assert.equal(result.verified,true);
 assert.equal(calls,1);
 actual=null;
 assert.equal((await p.acceptRole({roomId:'1',role:'speaker'})).reason,'role-unconfirmed');
 assert.equal(calls,1);
});
