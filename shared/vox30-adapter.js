'use strict';

const {
  createCodec,createVoiceRoom,joinVoiceRoomTrial,joinVoiceRoomControl,discoverExistingCall,checkedId,validateTitle,integer,I32,I64,METHODS,
  heartbeatReplySummary,
} = require('./vox30-protocol');

const PING_INTERVAL_MS=5000;

const CREATE_DEFAULT_MIC_ON_OFF=1;
const HEARTBEAT_AUDIO_STATE=0;
function boundedCounter(value,max=100000000){
  return Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
}
// Own-account and transport-only correlation for server 11009. Never emit
// raw 12011, credentials, participant IDs, SDP or transport addresses.
function sessionTerminationEvidence({elapsedMs,lastPongAgeMs,pingReplies,
  heartbeat,moderator,media,rtp,createTiming}={}){
  const own=moderator?.ownStates||{};
  const mic=(typeof own.mic==='boolean'||
    (Number.isInteger(own.mic)&&own.mic>=-1&&own.mic<=16))?own.mic:null;
  const states=['connected','connecting','disconnected','failed','closed','new'];
  const connectionState=states.includes(media?.connectionState)?media.connectionState:'unknown';
  const txMode=['opus-silence','external-track','receive-only'].includes(media?.audioTxMode)?
    media.audioTxMode:'unknown';
  const acceptance=['body-resCode-zero','body-resCode-nonzero','unverified']
    .includes(heartbeat?.acceptance)?heartbeat.acceptance:'unverified';
  return {
    elapsedMs:boundedCounter(elapsedMs,3600000),
    lastPongAgeMs:boundedCounter(lastPongAgeMs,3600000),
    pingReplies:boundedCounter(pingReplies,100000),
    heartbeat:{replyReceived:heartbeat?.replyReceived===true,
      headerStatus:boundedCounter(heartbeat?.headerStatus,65535),
      resCodePresent:heartbeat?.resCodePresent===true,acceptance,
      ...(Number.isSafeInteger(heartbeat?.resCode)&&Math.abs(heartbeat.resCode)<100000
        ?{resCode:heartbeat.resCode}:{})},
    moderator:{own:moderator?.own==='present'?'present':
        moderator?.own==='not_observed'?'not_observed':'unknown',mic},
    declared:{createDefaultMicOnOff:CREATE_DEFAULT_MIC_ON_OFF,
      heartbeatAudioState:HEARTBEAT_AUDIO_STATE},
    media:{connectionState,
      iceConnectionState:['new','checking','connected','completed','disconnected','failed','closed']
        .includes(media?.iceConnectionState)?media.iceConnectionState:'unknown',
      audioTxMode:txMode,audioTxFailed:media?.audioTxFailed===true},
    rtp:{available:rtp?.available===true,
      outboundPackets:boundedCounter(rtp?.outboundPackets),
      outboundBytes:boundedCounter(rtp?.outboundBytes),
      inboundPackets:boundedCounter(rtp?.inboundPackets),
      remoteInboundReports:boundedCounter(rtp?.remoteInboundReports,256),
      networkObserved:rtp?.network?.selectedPairObserved===true,
      selectedPairState:['succeeded','in-progress','waiting','frozen','failed','cancelled']
        .includes(rtp?.network?.selectedPairState)?rtp.network.selectedPairState:'unknown',
      transportBytesReceived:boundedCounter(rtp?.network?.transportBytesReceived,1000000000000),
      selectedPairResponsesReceived:boundedCounter(rtp?.network?.selectedPairResponsesReceived,1000000000000)},
    serverTimers:{
      createInterval:boundedCounter(createTiming?.interval,3600000),
      createConnTimeout:boundedCounter(createTiming?.connTimeout,3600000),
      createRespTimeout:boundedCounter(createTiming?.respTimeout,3600000),
      pingInterval:boundedCounter(heartbeat?.serverTiming?.interval,3600000),
      pingConnTimeout:boundedCounter(heartbeat?.serverTiming?.connTimeout,3600000),
      pingRespTimeout:boundedCounter(heartbeat?.serverTiming?.respTimeout,3600000),
      configuredPingIntervalMs:PING_INTERVAL_MS,
      serverTimerUnitsVerified:false,
    },
  };
}


function voiceIdentity(userId,callId){return {userId:new I64(checkedId(userId)),callId:new I64(checkedId(callId)),devType:new I32(4)};}
async function readVoiceRoles(connection,userId,callId){
  const response=await connection.requestExact(12012,voiceIdentity(userId,callId));
  const members=response?.members;
  if(!members||integer(members.type??0)!==1||!members.full||!Array.isArray(members.full.moderators))return null;
  const roles=new Map();
  for(const [group,role] of [['moderators','moderator'],['speakers','speaker'],['listeners','listener']]){
    const rows=members.full[group]??[];
    if(!Array.isArray(rows))return null;
    for(const row of rows){const id=checkedId(row.userId);if(roles.has(id))return null;roles.set(id,role);}
  }
  return roles;
}
// A normal departure is safe only if another moderator remains in this call.
async function leaveVoiceRoom({connection,userId,callId,csId,roomId,stillAuthorized}){
  const uid=checkedId(userId),call=checkedId(callId),id=checkedId(roomId);
  if(typeof connection?.requestExact!=='function'||csId==null)return {unavailable:true};
  const roles=await readVoiceRoles(connection,uid,call);
  if(!roles||!roles.has(uid))return {roleUnconfirmed:true};
  if(![...roles].some(([member,role])=>member!==uid&&role==='moderator'))
    return roles.get(uid)==='moderator'?{soleModerator:true}:{roleUnconfirmed:true};
  if(!await stillAuthorized())return {requestAccepted:false};
  await connection.requestExact(11008,{...voiceIdentity(uid,call),csId:new I64(String(csId)==='0'?'0':checkedId(csId)),
    reason:new I32(0),netType:new I32(2),chatId:new I64(id),csQosInfo:{},csSysInfo:{},arSdkInfo:{},appSumInfo:{},appQosInfo:{},appDetailInfo:{},
    recInfo:{recSessionId:'',recordCount:new I32(0),recordDuration:new I64('0'),recordIds:{}}},{requireResCode:true});
  return {requestAccepted:true};
}
async function grantVoiceRole({connection,userId,callId,targetUserId,role,stillAuthorized}){
  const target=checkedId(targetUserId),uid=checkedId(userId);
  if(!['moderator','speaker'].includes(role)||target===uid)return {invalidTarget:true};
  const roles=await readVoiceRoles(connection,uid,callId);
  if(!roles)return {roleUnconfirmed:true};
  if(roles.get(uid)!=='moderator')return {moderatorRequired:true};
  if(!roles.has(target))return {invalidTarget:true};
  if(roles.get(target)===role)return {unchanged:true};
  if(roles.get(target)!==(role==='moderator'?'speaker':'listener'))return {invalidRole:true};
  if(!await stillAuthorized())return {requestAccepted:false};
  await connection.requestExact(role==='moderator'?12046:12045,{...voiceIdentity(uid,callId),destId:new I64(target)});
  try{const updated=await readVoiceRoles(connection,uid,callId);return {requestAccepted:true,verified:updated?.get(target)===role};}
  catch{return {requestAccepted:true,verified:false};}
}
// Port of the supplied VoiceRoom.update_room_content title path.
// Use fresh full moderator roster and exact request correlation; verify title
// from the response or another snapshot instead of assuming ACK means applied.
async function changeVoiceRoomTitle({connection,userId,callId,title,stillAuthorized}){
  const name=validateTitle(title),uid=checkedId(userId),call=checkedId(callId);
  if(typeof connection?.requestExact!=='function')return {unavailable:true};
  const identity={userId:new I64(uid),callId:new I64(call),devType:new I32(4)};
  const snapshot=await connection.requestExact(12012,identity);
  const members=snapshot?.members;
  if(!members||integer(members.type??0)!==1||!Array.isArray(members.full?.moderators))
    return {roleUnconfirmed:true};
  if(!members.full.moderators.some(m=>String(m?.userId??'')===uid))
    return {moderatorRequired:true};
  if(!await stillAuthorized())return {requestAccepted:false};
  if(snapshot.vrInfo?.titleContext===name)return {unchanged:true};
  const response=await connection.requestExact(12047,{...identity,title:name});
  if(response?.vrInfo?.titleContext===name)return {requestAccepted:true,verified:true};
  try{
    const updated=await connection.requestExact(12012,identity);
    return {requestAccepted:true,verified:updated?.vrInfo?.titleContext===name};
  }catch{return {requestAccepted:true,verified:false};}
}

// Port of RoomControls.control and update_room_content notice branch.
function updateRoomHands(state,info,callId){
  if(info.callId&&callId&&info.callId!==String(callId))return;
  if(Array.isArray(info.requestors))state.requestors=new Set(info.requestors);
  else if(info.event===11||info.event===12){
    state.requestors??=new Set();
    if(info.event===11)state.requestors.add(info.target);
    else state.requestors.delete(info.target);
  }
  if(typeof info.handEnabled==='boolean')state.handEnabled=info.handEnabled;
}
async function controlVoiceRoom({connection,userId,callId,action,targetUserId,content,stillAuthorized,state}){
  const uid=checkedId(userId),identity=voiceIdentity(uid,callId);
  if(!await stillAuthorized())return {requestAccepted:false};
  const snapshot=await connection.requestExact(12012,identity,{requireResCode:true});
  const members=snapshot?.members;
  if(!members||integer(members.type??0)!==1||!members.full||!Array.isArray(members.full.moderators))return {roleUnconfirmed:true};
  if(Array.isArray(snapshot.speakerRequestor)){
    try{updateRoomHands(state,{requestors:snapshot.speakerRequestor.map(checkedId)},callId);}catch{}
  }
  if(typeof snapshot.vrInfo?.enableReqSpkPermit==='boolean')state.handEnabled=snapshot.vrInfo.enableReqSpkPermit;
  const roles=new Map();
  const flag=(value,bit)=>value==null?null:Boolean(integer(value)&bit);
  for(const [group,role] of [['moderators','moderator'],['speakers','speaker'],['listeners','listener']]){
    const rows=members.full[group]??[];
    if(!Array.isArray(rows))return {roleUnconfirmed:true};
    for(const row of rows){
      const id=checkedId(row.userId);
      if(roles.has(id))return {roleUnconfirmed:true};
      roles.set(id,{id,role,mic:typeof row.mic==='boolean'?row.mic:flag(row.option,1),
        hand:state.requestors?.has(id)===true?true:typeof row.speakerRequested==='boolean'?row.speakerRequested:flag(row.option,2),voiceFilter:integer(row.voiceFilter??0)});
    }
  }
  const own=roles.get(uid);
  if(!own||!await stillAuthorized())return {roleUnconfirmed:true};
  if(['status','members','hands'].includes(action)){
    return {requestAccepted:true,role:own.role,mic:own.mic,count:roles.size,
      title:typeof snapshot.vrInfo?.titleContext==='string'?snapshot.vrInfo.titleContext:'',
      notice:typeof snapshot.vrInfo?.shareContext==='string'?snapshot.vrInfo.shareContext:'',
      handEnabled:state.handEnabled??null,
      members:[...roles.values()].filter(m=>action!=='hands'||m.hand===true).map(({id,role,hand,mic})=>({id,role,hand,mic}))};
  }
  let method,body={...identity};
  if(action==='raise'||action==='lower'){
    if(own.role!=='listener')return {invalidRole:true};
    if(own.hand==null)return {roleUnconfirmed:true};
    if(own.hand===(action==='raise'))return {unchanged:true};
    if(action==='raise'&&state.handEnabled===false)return {handDisabled:true};
    method=action==='raise'?12021:12022;
  }else if(action==='finishSpeaker'){
    if(own.role!=='speaker')return {invalidRole:true};
    method=12033;
  }else if(action==='micOn'||action==='micOff'){
    if(!['speaker','moderator'].includes(own.role))return {invalidRole:true};
    method=12013;body={...body,mic:action==='micOn',cam:false,voiceFilter:new I32(own.voiceFilter)};
  }else{
    if(own.role!=='moderator')return {moderatorRequired:true};
    if(action==='handOn'||action==='handOff'){
      const enabled=action==='handOn';
      if(state.handEnabled===enabled)return {unchanged:true};
      method=12049;body={...body,control:enabled?'enable_req_speaker_permission':'disable_req_speaker_permission',destId:new I64('0')};
    }else if(action==='notice'||action==='clearNotice'){
      const clear=action==='clearNotice';
      if(!clear&&(typeof content!=='string'||!content.trim()||[...content].length>1000))return {invalidContent:true};
      const value=clear?'':content;
      if(snapshot.vrInfo?.shareContext===value)return {unchanged:true};
      method=12048;body={...body,content:value,clear};
    }else{
      if(!['approve','reject','revokeSpeaker','revokeModerator','muteTarget'].includes(action))return {unavailable:true};
      const target=checkedId(targetUserId),member=roles.get(target);
      if(target===uid||!member)return {invalidTarget:true};
      const required={approve:'listener',reject:'listener',revokeSpeaker:'speaker',revokeModerator:'moderator'};
      if(required[action]&&member.role!==required[action])return {invalidRole:true};
      if(['approve','reject'].includes(action)&&member.hand!==true)return {handRequired:true};
      if(action==='muteTarget'){
        if(!['speaker','moderator'].includes(member.role)||member.mic!==true)return {invalidRole:true};
        body.control='mic_off';method=12049;
      }else method={approve:12041,reject:12042,revokeSpeaker:12043,revokeModerator:12044}[action];
      body.destId=new I64(target);
    }
  }
  if(!await stillAuthorized())return {requestAccepted:false};
  await connection.requestExact(method,body,{requireResCode:true});
  if(action==='handOn'||action==='handOff')state.handEnabled=action==='handOn';
  return {requestAccepted:true};
}

// Adapter for the existing #보룸시작 command.
function createVox30Adapter({
  actorUserId,cfg,entryHost,entryPort=9282,codec,
  credentialsForRoom,rtcFactory,verifyMembership,connect,transport,appVer,userTypeForRoom=()=>1,
  // Only version-matched, independently verified drivers may be supplied.
  joinTransport=null,acceptSpeakerTransport=null,acceptModeratorTransport=null,
  experimentalJoin=false,sourceJoin=false,sourceRoles=false,
  // A version-matched, independently verified wire implementation is required.
  // No production hangup driver exists yet; unknown method numbers MUST NOT be sent.
  hangupTransport=null,sourceHangup=false,
  // Explicitly opt-in diagnostic only: NOT a verified server-side hangup.
  unsafeStopExperiment=false,
  // Explicit bot-account-only trial for the observed Windows internal code.
  // It is NOT a verified wire method or BSON schema.
  hangup10008Trial=false,
}={}) {
  const userId=checkedId(actorUserId);
  if(String(cfg?.userId??'')!==userId)
    throw Error('VOX 인증 계정과 실행 계정이 다릅니다.');
  if(!entryHost || typeof credentialsForRoom!=='function' ||
      typeof rtcFactory!=='function' || typeof verifyMembership!=='function')
    throw Error('VOX 인증·채팅방 참여·WebRTC 구현체가 필요합니다.');
  if(!codec?.frame || !codec?.parse)
    throw Error('VOX 암호화/BSON codec이 필요합니다.');
  let active=null;
  let running=false;
  const canServerHangup=hangupTransport?.verified===true&&
    hangupTransport.appVer===appVer&&
    typeof hangupTransport.hangUp==='function';
  const {ownRole}=require('./vox30-role-state');
  // This is deliberately NOT claimed as a verified join implementation.
  // The 11002 BSON trial only runs with an explicit environment opt-in.
  const joinDriver=joinTransport || (sourceJoin===true||experimentalJoin===true?
    async({roomId,actorUserId,invitation})=>{
      if(active||!invitation)throw Error('VOX 참가 대상 세션이 없습니다.');
      let peer=null,session=null;
      const roomControlState={};
      try{
        if(!sourceJoin)peer=await rtcFactory({actorUserId,chatId:roomId,role:'listener'});
        if(!sourceJoin&&(!peer||typeof peer.createOffer!=='function'||
           typeof peer.applyAnswer!=='function'||typeof peer.close!=='function'))
          throw Error('VOX WebRTC 오디오 참가 연결이 없습니다.');
        const offer=sourceJoin?null:await peer.createOffer();
        session=await (sourceJoin?joinVoiceRoomControl:joinVoiceRoomTrial)({
          cfg,chatId:roomId,callId:invitation.callId,invitation,
          ...((await credentialsForRoom({actorUserId,chatId:roomId}))||{}),
          sdp:offer,appVer,entryHost,entryPort,codec,
          userType:sourceJoin?1:userTypeForRoom({chatId:roomId}),...(connect?{connect}:{}),
          transport:{
            ...transport,diagnosticActorUserId:userId,
            onAuthenticatedHandState(info){updateRoomHands(roomControlState,info,invitation.callId);},
            onPacket(packet) {
              transport?.onPacket?.(packet);
              if(active?.chatId!==roomId)return;
              if(packet?.method===12011){
                const role=ownRole(packet);
                if(role)active.lastOwnRole=role;
                participant.onRoster(packet,{roomId,callId:active.session.callId});
              }
              if(packet?.method===11009&&
                 Number.isSafeInteger(packet?.codes?.reason)){
                void release(active);
              }
            },
            onAuthenticatedRoleInvitation(info) {
              if(active?.chatId!==roomId||
                 String(active.session?.callId)!==info.callId)return;
              void participant.receiveAuthenticatedInvitation({
                ...info,roomId,
              }).catch(()=>{});
            },
          },
        });
        if(!sourceJoin)await peer.applyAnswer(session.remoteSdp);
        else peer={getState:()=>({connectionState:'new',audioTxMode:'receive-only'}),close:async()=>{}};
        if(active)throw Error('다른 보이스룸이 이미 활성화되어 있습니다.');
        const current={chatId:roomId,session,peer,timer:null,
          createdAt:Date.now(),pingReplies:0,joinedExisting:true,roomControlState};
        active=current;
        participant.activate({roomId,callId:session.callId});
        startKeepalive(current);
        let verified=false;
        if(sourceJoin){try{const roles=await readVoiceRoles(session.conn,userId,session.callId);verified=roles?.has(userId)===true;}catch{}}
        return {requestAccepted:true,verified};
      }catch(err){
        try{session?.conn.close();}catch{}
        try{await peer?.close();}catch{}
        throw err;
      }
    }:null);
  const participant=require('./vox30-participation').createParticipationController({
    actorUserId:userId,joinTransport:joinDriver,manualOnly:false,
    refreshOwnRole:sourceRoles?async({roomId,callId,actorUserId})=>{
      const current=active;
      if(!current||current.chatId!==roomId||String(current.session.callId)!==callId||actorUserId!==userId)return null;
      if(await verifyMembership({actorUserId:userId,chatId:roomId})!==true||active!==current)return null;
      const roles=await readVoiceRoles(current.session.conn,userId,callId);
      return active===current?(roles?.get(userId)??null):null;
    }:null,
    acceptSpeakerTransport:acceptSpeakerTransport||(sourceRoles?(x=>acceptSourceRole(x,'speaker')):null),
    acceptModeratorTransport:acceptModeratorTransport||(sourceRoles?(x=>acceptSourceRole(x,'moderator')):null),
  });
  async function acceptSourceRole({roomId,callId,actorUserId},role){
    const current=active;
    if(!current||current.chatId!==roomId||String(current.session.callId)!==callId||actorUserId!==userId)return {requestAccepted:false};
    // Invitations may arrive while joining or while a room command is running.
    // Wait only for the current call's lock, never resend a server request.
    const deadline=Date.now()+30000;
    while(running&&active===current&&Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,100));
    if(running||active!==current)return {requestAccepted:false};
    running=true;
    let peer=null;
    try{
      const conn=current.session.conn;
      const roles=await readVoiceRoles(conn,userId,callId);
      const own=roles?.get(userId);
      if(!own||active!==current||await verifyMembership({actorUserId:userId,chatId:roomId})!==true||active!==current)return {requestAccepted:false};
      if(own===role)return {requestAccepted:true,verified:true};
      if(own==='moderator')return {requestAccepted:false};
      const identity=voiceIdentity(userId,callId);
      if(role==='moderator'){
        if(own!=='speaker')return {requestAccepted:false};
        await conn.requestExact(12031,identity);
      }else{
        if(own!=='listener')return {requestAccepted:false};
        peer=await rtcFactory({actorUserId:userId,chatId:roomId,role:'speaker'});
        const sdp=await peer.createOffer();
        if(active!==current)return {requestAccepted:false};
        const response=await conn.requestExact(12023,{...identity,defaultMicOnOff:new I32(1),voiceFilter:new I32(0),sdp:{sdp,sdpType:new I32(1),sdpUserId:new I64(userId)}});
        if(response?.sdp){
          await peer.applyAnswer(response.sdp);
          if(active!==current)return {requestAccepted:false};
          const old=current.peer;current.peer=peer;peer=null;
          try{await old.close();}catch{}
        }
      }
      try{const updated=await readVoiceRoles(conn,userId,callId);return {requestAccepted:true,verified:updated?.get(userId)===role};}
      catch{return {requestAccepted:true,verified:false};}
    }finally{if(peer)try{await peer.close();}catch{}running=false;}
  }
  async function release(current,{graceful=false,reason='local-release'}={}) {
    if(active!==current)return;
    active=null;
    participant.release();
    clearInterval(current.timer);
    if(graceful&&typeof current.session.conn.closeGracefully==='function') {
      try{await current.session.conn.closeGracefully();}
      catch{current.session.conn.close();}
    }else{
      current.session.conn.close();
    }
    try{await current.peer.close();}catch{}
    console.info('[VOICE VOX30] local voice session released '+JSON.stringify({reason}));
  }
  function startKeepalive(current) {
    const {conn,callId,csId}=current.session;
    // The Android 26.9.2 VOX serializer includes the user, device and media
    // state. This receive-only peer has no outgoing video, filter or recording.
    const pingBody={
      userId:new I64(userId),
      ...(csId==null?{}:{csId:new I64(String(csId)==='0'?'0':checkedId(csId))}),
      ...(callId==null?{}:{callId:new I64(checkedId(callId))}),
      devType:new I32(4),
      voiceFilter:new I32(0),
      audioState:new I32(0),
      videoState:new I32(0),
      recInfo:{
        recSessionId:new I64('0'),
        recordCount:new I32(0),
        recordDuration:new I64('0'),
        recordIds:[],
      },
    };
    let waiting=false;
    const tick=async()=>{
      if(active!==current || waiting)return;
      const mediaState=current.peer.getState?.()||{};
      const media=mediaState.connectionState??'unknown';
      if(media==='failed'||media==='closed'){
        await release(current,{reason:'media-'+media});
        return;
      }
      waiting=true;
      let pong;
      try{
        pong=conn.wait(METHODS.PING);
        await conn.send(METHODS.PING,pingBody);
        console.info('[VOICE VOX30] 11015 sent; media='+
          media+' txMode='+(mediaState.audioTxMode??'unknown')+
          ' txPackets='+(Number.isSafeInteger(mediaState.audioTxPackets)?mediaState.audioTxPackets:0)+
          ' txFailed='+(mediaState.audioTxFailed===true));
      }catch{
        pong?.cancel();
        await release(current,{reason:'heartbeat-send-failed'});
        return;
      }finally{
        if(!pong)waiting=false;
      }
      try{
        const packet=await pong.promise;
        const evidence=heartbeatReplySummary(packet);
        if(active===current){
          current.lastHeartbeatEvidence=evidence;
          current.lastHeartbeatReplyAt=Date.now();
          current.pingReplies=(current.pingReplies||0)+1;
        }
        // An absent BSON resCode is not a verified server acknowledgement,
        // even if the 11015 response's packet header status is 0.
        console.info('[VOICE VOX30] 11015 reply evidence '+
          JSON.stringify(evidence));
        if(active===current && typeof current.peer.getRtpStats==='function'){
          try{
            const stats=await current.peer.getRtpStats();
            if(active===current){
              current.lastRtpStats=stats;
              console.info('[VOICE VOX30] RTP transport stats '+
                JSON.stringify(stats));
            }
          }catch{}
        }
      }catch{
        if(active===current)console.info('[VOICE VOX30] 11015 reply not observed');
      }finally{waiting=false;}
    };
    // Send the initial heartbeat as soon as the WebRTC answer is applied;
    // waiting a whole interval can miss a short server session deadline.
    console.info('[VOICE VOX30] PING interval='+PING_INTERVAL_MS+
      'ms; declared audioState=0 videoState=0; '+
      'media state may differ from VOX moderator mic state');
    current.timer=setInterval(()=>{void tick();},PING_INTERVAL_MS);
    current.timer.unref();
    conn.whenClosed?.then(()=>release(current,{reason:'transport-closed'}));
    void tick();
  }
  return {
    kind:'vox30-direct-experimental',
    async status({roomId}={}) {
      const id=checkedId(roomId);
      const same=active?.chatId===id;
      return {
        roomId:id,verified:false,statusKnown:false,
        localSession:true,localActive:same,stopAvailable:canServerHangup||sourceHangup===true,
        unsafeStopExperimentAvailable:unsafeStopExperiment===true && same,
        hangup10008TrialAvailable:hangup10008Trial===true && same,
        ...(same&&active?.session?.callId!=null
          ?{localCallId:checkedId(active.session.callId)}:{}),
        ...((()=>{
          const info=participant.status(id);
          return {joinAvailable:info.joinAvailable,
            joinTrialAvailable:sourceJoin===true||experimentalJoin===true,
            speakerAutoAcceptAvailable:info.speakerAutoAcceptAvailable,
            moderatorAutoAcceptAvailable:info.moderatorAutoAcceptAvailable,
            role:info.role,pendingRoles:info.pendingRoles,invitedRoles:info.invitedRoles};
        })()),
        ...(same&&active.lastOwnRole?{
          role:participant.status(id).role||active.lastOwnRole.role,roleSource:active.lastOwnRole.source,
          mic:active.lastOwnRole.mic,
        }:{}),
        ...(active&&active.chatId!==id?{localBusyOtherRoom:true}:{}),
      };
    },
    async create({roomId,title}={}) {
      const chatId=checkedId(roomId),name=validateTitle(title);
      if(running)throw Error('다른 VOX 생성 요청을 처리 중입니다.');
      if(active)throw Error('VOX 계정에 이미 활성 음성 세션이 있습니다.');
      running=true;
      let peer=null,session=null;
      let observedModerator=null;
      let observedOwnRole=null;
      const roomControlState={};
      try {
        if(await verifyMembership({actorUserId:userId,chatId})!==true)
          throw Error('VOX 실행 계정의 오픈채팅 참여를 확인할 수 없습니다.');
        const credentials=await credentialsForRoom({actorUserId:userId,chatId});
        if(!credentials || typeof credentials.oauthToken!=='string' ||
            typeof credentials.deviceUuid!=='string')
          throw Error('VOX 계정 토큰 또는 기기 UUID가 없습니다.');
        peer=await rtcFactory({actorUserId:userId,chatId,title:name});
        if(!peer || typeof peer.createOffer!=='function' ||
            typeof peer.applyAnswer!=='function' || typeof peer.close!=='function')
          throw Error('실제 WebRTC PeerConnection 구현이 필요합니다.');
        const sdp=await peer.createOffer();
        session=await createVoiceRoom({
          cfg,chatId,title:name,
          oauthToken:credentials.oauthToken,deviceUuid:credentials.deviceUuid,
          sdp,userType:userTypeForRoom({chatId}),entryHost,entryPort,codec,appVer,...(connect?{connect}:{}),
          // Handle the server's terminal event immediately, without waiting
          // for the TCP socket to close or continuing to ping a dead call.
          transport:{
            ...transport,
            diagnosticActorUserId:userId,
            onAuthenticatedHandState(info){updateRoomHands(roomControlState,info,session?.callId);},
            onAuthenticatedRoleInvitation(info) {
              // Trust only a matched actor + same active VOX call. Never
              // authorize invitations copied from chat attachments.
              if(active?.chatId!==chatId ||
                 String(active.session?.callId)!==info.callId)return;
              void participant.receiveAuthenticatedInvitation({
                ...info,roomId:chatId,
              }).then(result=>{
                if(result?.pending)console.info('[VOICE VOX30] verified role invitation stored; acceptance wire unavailable');
                if(result?.awaitingRoster)console.info('[VOICE VOX30] role acceptance requested; waiting for own roster');
              }).catch(()=>{});
            },
            onPacket(packet) {
              transport?.onPacket?.(packet);
              if(packet?.method===12011){
                if(active?.chatId===chatId && active.session?.callId)
                  participant.onRoster(packet,{roomId:chatId,callId:active.session.callId});
                const role=ownRole(packet);
                if(role){
                  observedOwnRole=role;
                  if(active?.chatId===chatId)active.lastOwnRole=role;
                }
              }
              if(packet?.method===12011 && packet?.memberGroups?.moderators){
                // Own member states only: the server's moderator roster is
                // already sanitized before this callback is invoked.
                observedModerator=packet.memberGroups.moderators;
                if(active?.chatId===chatId)active.lastModerator=observedModerator;
              }
              if(packet?.method===11009 &&
                  Number.isSafeInteger(packet?.codes?.reason) &&
                  active?.chatId===chatId) {
                const current=active;
                console.info('[VOICE VOX30] server terminal; latest RTP stats '+
                  JSON.stringify(current.lastRtpStats??{available:false})+
                  '; last heartbeat='+JSON.stringify(
                    current.lastHeartbeatEvidence??{replyReceived:false}));
                let media={};
                try{media=current.peer.getState?.()||{};}catch{}
                const now=Date.now();
                console.info('[VOICE VOX30] signaling validation at termination '+
                  JSON.stringify(current.session.signaling??{replyVerified:false}));
                console.info('[VOICE VOX30] LOCO lifecycle at termination '+
                  JSON.stringify(require('./voice-room-auto-detect')
                    .callCorrelation(chatId,current.session.callId)));
                console.info('[VOICE VOX30] server termination correlation '+
                  JSON.stringify(sessionTerminationEvidence({
                    elapsedMs:now-current.createdAt,
                    lastPongAgeMs:current.lastHeartbeatReplyAt==null?null:
                      now-current.lastHeartbeatReplyAt,
                    pingReplies:current.pingReplies||0,
                    heartbeat:current.lastHeartbeatEvidence,
                    moderator:current.lastModerator,
                    media,rtp:current.lastRtpStats,
                    createTiming:current.session.serverTiming,
                  })));
                // The server already ended the call. Never keep a phantom
                // local session alive or automatically recreate voice rooms.
                void release(current);
              }
            },
          },
        });
        await peer.applyAnswer(session.remoteSdp);
        // 11003 packet reception is distinct from the 11028 acceptance.
        // These counters are not proof of server-side media activation.
        console.info('[VOICE VOX30] 11003/11028 signaling validation '+
          JSON.stringify(session.signaling??{replyVerified:false}));
        console.info('[VOICE VOX30] 11028 server timer fields '+
          JSON.stringify(session.serverTiming??{notProvided:true})+
          '; unit interpretation unverified');
        active={chatId,session,peer,timer:null,
          createdAt:Date.now(),pingReplies:0,lastModerator:observedModerator,
          lastOwnRole:observedOwnRole,roomControlState};
        if(session.callId!=null){
          participant.activate({roomId:chatId,callId:session.callId});
        }
        startKeepalive(active);
        return {requestAccepted:true,verified:false,
          callId:session.callId==null?null:checkedId(session.callId)};
      }catch(e){
        if(session && active?.session===session)await release(active);
        else {
          session?.conn.close();
          if(peer)await Promise.resolve(peer.close()).catch(()=>{});
        }
        throw e;
      }finally{running=false;}
    },
    // Only a real, version-matched VOX hangup implementation may request
    // server termination. TLS FIN, 11009 server events and old 10004 examples
    // are not client hangup evidence. Keep RTP/PING active until the server
    // ends the call; callers verify same-call LOCO vr_bye before claiming success.
    async controlRoom({roomId,action,targetUserId,content}={}){
      const id=checkedId(roomId),current=active;
      if(!current||current.chatId!==id)return {noLocalSession:true};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        const stillAuthorized=async()=>active===current&&await verifyMembership({actorUserId:userId,chatId:id})===true&&active===current;
        current.roomControlState??={};
        return await controlVoiceRoom({connection:current.session.conn,userId,callId:current.session.callId,action,targetUserId,content,stillAuthorized,state:current.roomControlState});
      }finally{running=false;}
    },
    async grantRole({roomId,targetUserId,role}={}){
      const id=checkedId(roomId),current=active;
      if(!current||current.chatId!==id)return {noLocalSession:true};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        const stillAuthorized=async()=>active===current&&await verifyMembership({actorUserId:userId,chatId:id})===true&&active===current;
        if(!await stillAuthorized())return {requestAccepted:false};
        return await grantVoiceRole({connection:current.session.conn,userId,callId:current.session.callId,targetUserId,role,stillAuthorized});
      }finally{running=false;}
    },
    async changeTitle({roomId,title}={}){
      const id=checkedId(roomId),current=active;
      if(!current||current.chatId!==id)return {noLocalSession:true};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        const stillAuthorized=async()=>active===current&&await verifyMembership({actorUserId:userId,chatId:id})===true&&active===current;
        if(!await stillAuthorized())return {requestAccepted:false};
        return await changeVoiceRoomTitle({connection:current.session.conn,userId,callId:current.session.callId,title,stillAuthorized});
      }finally{running=false;}
    },
    async stop({roomId,voiceRoomId}={}) {
      const id=checkedId(roomId);
      const current=active;
      if(!current||current.chatId!==id)
        return {roomId:id,closed:false,verified:false,
          localReleased:false,serverStopUnavailable:true};
      const callId=checkedId(current.session.callId);
      if(voiceRoomId!=null&&checkedId(voiceRoomId)!==callId)
        throw Error('다른 보이스룸 통화 ID로 종료할 수 없습니다.');
      if(sourceHangup===true&&!canServerHangup){
        if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
        running=true;
        try{
          const conn=current.session.conn;
          if(typeof conn.requestExact!=='function'||current.session.csId==null)return {roomId:id,serverStopUnavailable:true};
          const identity={userId:new I64(userId),callId:new I64(callId),devType:new I32(4)};
          const roster=await conn.requestExact(12012,identity);
          const members=roster?.members;
          if(!members||integer(members.type)!==1||!Array.isArray(members.full?.moderators))return {roomId:id,roleUnconfirmed:true};
          const moderators=members.full.moderators;
          if(moderators.length!==1||String(moderators[0]?.userId??'')!==userId)return {roomId:id,soleModeratorRequired:true};
          if(active!==current||!await verifyMembership({actorUserId:userId,chatId:id}))return {roomId:id,requestAccepted:false};
          await conn.requestExact(11008,{...identity,csId:new I64(String(current.session.csId)==='0'?'0':checkedId(current.session.csId)),reason:new I32(0),netType:new I32(2),chatId:new I64(id),csQosInfo:{},csSysInfo:{},arSdkInfo:{},appSumInfo:{},appQosInfo:{},appDetailInfo:{},recInfo:{recSessionId:'',recordCount:new I32(0),recordDuration:new I64('0'),recordIds:{}}},{requireResCode:true});
          if(active===current)await release(current,{graceful:true});
          return {roomId:id,requestAccepted:true,closed:false,verified:false,localReleased:active!==current};
        }finally{running=false;}
      }
      if(!canServerHangup){
        console.warn('[VOICE VOX30] verified hangUp wire unavailable; retained creator session');
        return {roomId:id,closed:false,verified:false,
          localReleased:false,serverStopUnavailable:true};
      }
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try {
        const ack=await hangupTransport.hangUp({
          roomId:id,callId,
          csId:current.session.csId==null?null:checkedId(current.session.csId),
          actorUserId:userId,connection:current.session.conn,
        });
        const requestAccepted=active===current && ack?.requestAccepted===true;
        // An ACK (or a successful send) cannot establish room termination.
        // Only an independently received matching vr_bye can confirm it.
        return {roomId:id,requestAccepted,closed:false,verified:false,
          localReleased:false,serverStopUnavailable:false};
      }finally {running=false;}
    },
    // Local-only, room-scoped release. Never sends an unverified hangup.
    async leave({roomId}={}){
      const id=checkedId(roomId),current=active;
      if(!current||current.chatId!==id)return {noLocalSession:true};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        const stillAuthorized=async()=>active===current&&await verifyMembership({actorUserId:userId,chatId:id})===true&&active===current;
        if(!await stillAuthorized())return {requestAccepted:false};
        const result=await leaveVoiceRoom({connection:current.session.conn,userId,callId:current.session.callId,csId:current.session.csId,roomId:id,stillAuthorized});
        if(result.requestAccepted===true&&active===current)await release(current,{graceful:true});
        return {...result,localReleased:active!==current};
      }finally{running=false;}
    },
    async disconnect({roomId}={}) {
      const id=checkedId(roomId);
      const current=active;
      if(!current||current.chatId!==id)
        return {roomId:id,localReleased:false,noLocalSession:true,serverEnded:false};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        await release(current);
        return {roomId:id,localReleased:true,serverEnded:false};
      }finally{running=false;}
    },
    // Experiment ONLY: the server's 11009 notification is not a documented
    // client request; a guessed minimal BSON envelope may be ignored/rejected.
    // Force-disconnect releases only THIS ROOM's VOX TLS/WebRTC, not KakaoForge.
    async experimentalStop({roomId,mode}={}) {
      const id=checkedId(roomId);
      if(mode==='10008' ? hangup10008Trial!==true : unsafeStopExperiment!==true)
        return {roomId:id,disabled:true,serverEnded:false};
      if(!['10008','11009','disconnect'].includes(mode))
        throw Error('허용되지 않은 VOX 종료 실험 방식입니다.');
      const current=active;
      if(!current||current.chatId!==id)
        return {roomId:id,noLocalSession:true,serverEnded:false};
      if(running)throw Error('다른 VOX 요청을 처리 중입니다.');
      running=true;
      try{
        if(mode==='10008'){
          if(current.sent10008Experiment===true)
            return {roomId:id,alreadyTried:true,serverEnded:false};
          current.sent10008Experiment=true;
          const callId=checkedId(current.session.callId);
          // CONTROLLED HYPOTHESIS ONLY: method 10008 appeared in a Windows
          // internal state path. The BSON below is not a captured hangUp body.
          // Do not log identifiers or release the existing audio session.
          const body={
            userId:new I64(userId),callId:new I64(callId),
            ...(current.session.csId==null?{}:{
              csId:new I64(checkedId(current.session.csId))}),
            reason:new I32(0),
          };
          try{
            await current.session.conn.send(10008,body);
            console.warn('[VOICE VOX30] 10008 hypothesis sent once; BSON and server termination unverified');
            return {roomId:id,packetSent:true,testedMethod:10008,
              localReleased:false,serverEnded:false};
          }catch{
            console.warn('[VOICE VOX30] 10008 hypothesis send failed');
            return {roomId:id,packetSent:false,testedMethod:10008,
              localReleased:false,serverEnded:false};
          }
        }
        if(mode==='11009'){
          if(current.sent11009Experiment===true)
            return {roomId:id,alreadyTried:true,serverEnded:false};
          current.sent11009Experiment=true;
          const callId=checkedId(current.session.callId);
          const body={
            userId:new I64(userId),
            callId:new I64(callId),
            ...(current.session.csId==null?{}:{
              csId:new I64(checkedId(current.session.csId))
            }),
            reason:new I32(0),
          };
          // Number and body schema are unverified. One attempt per live call.
          try{
            await current.session.conn.send(11009,body);
            console.warn('[VOICE VOX30] experimental outgoing method=11009, server result unverified');
            return {roomId:id,packetSent:true,localReleased:false,serverEnded:false};
          }catch{
            console.warn('[VOICE VOX30] experimental 11009 send failed');
            return {roomId:id,packetSent:false,localReleased:false,serverEnded:false};
          }
        }
        await release(current);
        console.warn('[VOICE VOX30] experimental local VOX disconnect; Kakao room not verified closed');
        return {roomId:id,packetSent:false,localReleased:true,serverEnded:false};
      }finally{
        running=false;
      }
    },
    async join({roomId,botUserId,invitation:providedInvitation}={}) {
      const id=checkedId(roomId);
      if(botUserId!=null&&checkedId(botUserId)!==userId)
        throw Error('VOX 참가 계정이 Railway 봇과 다릅니다.');
      if(active||running)return {requestAccepted:false,reason:active?'already-active':'busy'};
      if(await verifyMembership({actorUserId:userId,chatId:id})!==true){console.info('[VOICE JOIN] local membership check failed');return {requestAccepted:false,reason:'membership-unconfirmed'};}
      // Prefer witnessed LOCO invite. If absent, perform an authenticated,
      // read-only VOX discovery for this exact chat room. A generic service
      // endpoint is not an active call and cannot substitute a callId.
      let invitation=require('./voice-room-join-info').resolve(id);
      if(providedInvitation?.unavailableReason==='not-live')return {requestAccepted:false,reason:'not-live'};
      // Only the command's read-only authenticated CHATINFO path can supply
      // this fallback; the VOX 11002 handshake independently verifies that
      // the destination host matches VOX discovery for the same chat.
      if(providedInvitation?.source==='authenticated-chatinfo' &&
          providedInvitation.roomId===id) {
        const call=checkedId(providedInvitation.callId);
        // Compare the existing server-delivered invite with current CHATINFO
        // without logging identifiers or changing the chosen endpoint.
        const sameCall=!!invitation&&invitation.roomId===id&&String(invitation.callId)===call;
        console.info('[VOICE JOIN] endpoint comparison '+JSON.stringify({
          cachedInvitePresent:!!invitation,
          sameCall,
          ...(sameCall?{
            hostMatches:invitation.hostV4===providedInvitation.hostV4,
            portMatches:invitation.port===providedInvitation.port,
          }:{}),
        }));
        if(providedInvitation.hostV4&&Number.isInteger(providedInvitation.port)&&providedInvitation.port>0){
          invitation=providedInvitation;
        }else{
          // Never connect to a guessed/chat-provided IP; use authenticated
          // VOX service discovery for the socket and CHATINFO for the callId.
          const server=await require('./vox30-protocol').getCallServer({
            cfg,chatId:id,appVer,entryHost,entryPort,codec,
            ...(connect?{connect}:{}),transport:{
              ...transport,diagnosticActorUserId:userId,
            },
          });
          invitation={roomId:id,callId:call,hostV4:server.host,
            hostV6:'',port:server.port,source:'authenticated-chatinfo'};
        }
      }
      running=true;
      try{
        if(!invitation&&(sourceJoin===true||experimentalJoin===true)){
          const found=await discoverExistingCall({
            cfg,chatId:id,appVer,entryHost,entryPort,codec,
            ...(connect?{connect}:{}),transport:{
              ...transport,diagnosticActorUserId:userId,
            },
          });
          if(!found.ready){
            console.info('[VOICE JOIN] server discovery did not supply existing-call coordinates; reason='+found.reason);
            return {requestAccepted:false,verified:false,
              reason:providedInvitation?.unavailableReason==='missing-call-id'?'missing-call-id':found.reason,source:'authenticated-discovery',
              serviceCallable:found.callable===true};
          }
          invitation=found.invitation;
        }
        if(!invitation)return {requestAccepted:false,reason:'missing-invitation'};
        console.info('[VOICE JOIN] current invitation available; attempting authenticated login');
        return await participant.join({roomId:id,invitation});
      }catch(error){
        const reason=['discovery-unavailable','endpoint-mismatch','tls-unavailable','login-timeout','login-failed','server-rejected','missing-response-code'].includes(error?.voxReason)?error.voxReason:'join-failed';
        console.warn('[VOICE JOIN] failed '+JSON.stringify({reason,...(Number.isSafeInteger(error?.voxCode)?{code:error.voxCode}:{}),...(typeof error?.voxTlsCode==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(error.voxTlsCode)?{tlsCode:error.voxTlsCode}:{})}));
        return {requestAccepted:false,reason};
      }finally{running=false;}
    },
    // To be called ONLY after a verified decoder supplies an exact bot-targeted
    // server invitation on the active authenticated call connection.
    async receiveAuthenticatedRoleInvitation(info) {
      return participant.receiveAuthenticatedInvitation(info);
    },
    // Manual role acceptance requires a matching invitation from the
    // authenticated VOX TLS session; arbitrary user-entered roles are ignored.
    async acceptRole({roomId,role}={}) {
      return participant.acceptRole({roomId,role});
    },
    // Local release only. It is NOT the KakaoTalk server's room termination.
    async dispose() {
      if(active)await release(active);
    },
  };
}

module.exports={updateRoomHands,controlVoiceRoom,createVox30Adapter,createCodec,sessionTerminationEvidence,changeVoiceRoomTitle,grantVoiceRole,readVoiceRoles,leaveVoiceRoom};
