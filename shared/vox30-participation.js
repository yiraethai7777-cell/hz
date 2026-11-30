'use strict';
// Guarded Railway VOX participation and invitation acceptance.
// NOTE: The actual 11002 LOGIN and role-accept BSON contracts are not verified.
// This module never makes up a wire method or claims a successful server role
// without a matching server roster event.
const {checkedId}=require('./vox30-protocol');
const {ownRole}=require('./vox30-role-state');

const TARGET_ROLES=new Set(['speaker','moderator']);
function validatedId(value) {
  try{return checkedId(value);}catch{return null;}
}
function createParticipationController({
  actorUserId,
  joinTransport=null,
  acceptSpeakerTransport=null,
  acceptModeratorTransport=null,
  now=Date.now,manualOnly=false,refreshOwnRole=null,
}={}) {
  const actor=validatedId(actorUserId);
  if(!actor)throw Error('VOX 실행 계정 ID가 유효하지 않습니다.');
  let active=null;
  let inFlight=false;
  const attempts=new Map();
  // Server-authenticated invitations only; no LOCO/chat-sourced role changes.
  const invitations=new Map();
  const INVITATION_TTL_MS=3*60*1000;
  function usableInvitation(role,roomId,callId) {
    const i=invitations.get(role);
    if(!i)return null;
    if(now()-i.at>INVITATION_TTL_MS){
      invitations.delete(role);return null;
    }
    return i.roomId===roomId&&i.callId===callId?i:null;
  }
  function supports(){
    return {
      join:typeof joinTransport==='function',
      speaker:typeof acceptSpeakerTransport==='function',
      moderator:typeof acceptModeratorTransport==='function',
    };
  }
  function status(roomId) {
    const id=validatedId(roomId);
    if(!id)throw Error('VOX 채팅방 ID가 유효하지 않습니다.');
    const own=active?.roomId===id;
    const pending=own?[...attempts.values()].filter(x=>x.roomId===id&&x.state==='requested').map(x=>x.role):[];
    return {
      roomId:id,joinAvailable:supports().join,
      speakerAutoAcceptAvailable:supports().speaker,
      moderatorAutoAcceptAvailable:supports().moderator,
      localActive:own,localBusyOtherRoom:!!active&&!own,
      role:own?active.role:null,roleVerified:own&&['vox-12011-own-roster','vox-12012-full-roster'].includes(active.roleSource),
      pendingRoles:pending,
      invitedRoles:own?[...invitations.keys()].filter(role=>
        Boolean(usableInvitation(role,id,active.callId))):[],
    };
  }
  async function join({roomId,invitation}={}) {
    const id=validatedId(roomId);
    if(!id)throw Error('VOX 채팅방 ID가 유효하지 않습니다.');
    if(active)throw Error('이미 활성 VOX 세션이 있습니다.');
    if(inFlight)throw Error('VOX 참가 요청을 이미 처리하고 있습니다.');
    if(typeof joinTransport!=='function')
      throw Error('VOX 11002 LOGIN 인증 BSON 규격이 미검증되어 실제 참가를 실행할 수 없습니다.');
    const callId=validatedId(invitation?.callId);
    if(!callId || invitation?.roomId!==id ||
      !(typeof invitation?.hostV4==='string'||typeof invitation?.hostV6==='string') ||
      !Number.isInteger(invitation?.port))
      throw Error('현재 보이스룸 초대 접속정보가 유효하지 않습니다.');
    inFlight=true;
    try {
      // A verified transport MUST independently authorize TLS targets and
      // authenticate the VOX actor. This module never sends raw endpoints.
      const result=await joinTransport({roomId:id,actorUserId:actor,invitation:{...invitation}});
      if(result?.requestAccepted!==true)return {requestAccepted:false,verified:false};
      // Request acceptance is NOT proof of roster membership.
      return {requestAccepted:true,verified:result.verified===true};
    }finally{inFlight=false;}
  }
  function activate({roomId,callId}={}) {
    const id=validatedId(roomId),call=validatedId(callId);
    if(!id||!call)throw Error('VOX 세션 식별자가 유효하지 않습니다.');
    if(active && (active.roomId!==id||active.callId!==call))
      throw Error('다른 VOX 음성 세션이 활성화되어 있습니다.');
    if(!active)active={roomId:id,callId:call,role:null,roleSource:null};
  }
  function onRoster(packet,{roomId,callId}={}) {
    const id=validatedId(roomId),call=validatedId(callId);
    if(!active||active.roomId!==id||active.callId!==call)return false;
    const evidence=ownRole(packet);
    if(!evidence)return false;
    active.role=evidence.role;active.roleSource=evidence.source;
    const pending=attempts.get(evidence.role);
    if(pending&&pending.roomId===id&&pending.callId===call&&
      pending.state==='requested')pending.state='observed';
    if(evidence.role==='moderator'){
      invitations.delete('moderator');invitations.delete('speaker');
    }else if(evidence.role==='speaker')invitations.delete('speaker');
    return true;
  }
  async function refreshRole(id,call){
    if(typeof refreshOwnRole!=='function')return true;
    const current=active;
    try{
      const role=await refreshOwnRole({roomId:id,callId:call,actorUserId:actor});
      if(active!==current||!active||active.roomId!==id||active.callId!==call)return false;
      if(!['moderator','speaker','listener'].includes(role)){active.role=null;active.roleSource=null;return false;}
      if(active.role!==role){
        for(const [key,attempt] of attempts)if(attempt.state==='observed')attempts.delete(key);
      }
      active.role=role;active.roleSource='vox-12012-full-roster';
      return true;
    }catch{
      if(active===current&&active){active.role=null;active.roleSource=null;}
      return false;
    }
  }
  // Only a version-matched, authenticated call-server decoder may supply this.
  // No untrusted chat/LOCO invitation can trigger an acceptance request.
  async function receiveAuthenticatedInvitation({
    roomId,callId,recipientUserId,role,authenticated=false,
  }={}) {
    const id=validatedId(roomId),call=validatedId(callId);
    if(authenticated!==true||!TARGET_ROLES.has(role)||!id||!call||
      validatedId(recipientUserId)!==actor)return {handled:false};
    if(!active||active.roomId!==id||active.callId!==call)return {handled:false};
    invitations.set(role,{roomId:id,callId:call,at:now()});
    if(typeof refreshOwnRole==='function'&&!await refreshRole(id,call))return {handled:true,pending:true,reason:'role-unconfirmed'};
    if(active.role===role || active.role==='moderator'){
      invitations.delete(role);
      return {handled:false,reason:'already-granted'};
    }
    if(attempts.get(role)?.state==='requested' &&
      attempts.get(role)?.callId===call)return {handled:false,reason:'duplicate'};
    if(manualOnly)return {handled:true,pending:true};
    const driver=role==='speaker'?acceptSpeakerTransport:acceptModeratorTransport;
    if(typeof driver!=='function')
      return {handled:true,pending:true,reason:'protocol-unverified'};
    attempts.set(role,{roomId:id,callId:call,role,state:'requested',at:now()});
    try {
      const result=await driver({roomId:id,callId:call,actorUserId:actor});
      if(result?.requestAccepted!==true){
        attempts.delete(role);
        return {handled:false,reason:'request-not-accepted'};
      }
      // Even a zero server return code does NOT confirm that role changed.
      if(result.verified===true&&active?.callId===call){active.role=role;active.roleSource='vox-12012-full-roster';invitations.delete(role);attempts.delete(role);}
      return {handled:true,verified:result.verified===true,awaitingRoster:result.verified!==true};
    }catch{
      attempts.delete(role);
      return {handled:false,reason:'request-failed'};
    }
  }
  async function acceptRole({roomId,role}={}) {
    const id=validatedId(roomId);
    if(!id||!active||active.roomId!==id||!TARGET_ROLES.has(role))
      return {handled:false,reason:'no-voice-session'};
    const call=active.callId;
    if(typeof refreshOwnRole==='function'&&!await refreshRole(id,call))return {handled:false,reason:'role-unconfirmed'};
    if(active.role===role||active.role==='moderator')
      return {handled:false,reason:'already-granted'};
    const invite=usableInvitation(role,id,call);
    if(!invite)return {handled:false,reason:'no-authenticated-invitation'};
    const driver=role==='speaker'?acceptSpeakerTransport:acceptModeratorTransport;
    if(typeof driver!=='function')return {handled:false,reason:'protocol-unverified'};
    if(attempts.get(role)?.state==='requested')return {handled:false,reason:'already-requested'};
    attempts.set(role,{roomId:id,callId:active.callId,role,state:'requested',at:now()});
    try{
      const result=await driver({roomId:id,callId:active.callId,actorUserId:actor});
      if(result?.requestAccepted!==true){
        attempts.delete(role);return {handled:false,reason:'request-not-accepted'};
      }
      if(result.verified===true&&active?.callId===call){active.role=role;active.roleSource='vox-12012-full-roster';invitations.delete(role);attempts.delete(role);}
      return {handled:true,verified:result.verified===true,awaitingRoster:result.verified!==true};
    }catch{
      attempts.delete(role);return {handled:false,reason:'request-failed'};
    }
  }
  function release() {
    active=null;attempts.clear();invitations.clear();
  }
  return Object.freeze({
    supports,status,join,activate,onRoster,receiveAuthenticatedInvitation,acceptRole,release,
  });
}
module.exports={createParticipationController};
