'use strict';

// Shared assembly for the standalone lab and the Railway VOX adapter.
const {createCodec}=require('../../shared/vox30-protocol');
const {createVox30Adapter}=require('../../shared/vox30-adapter');
const {seedCbcBytes}=require('./seed');
const {createWebRtcPeer}=require('./webrtc');

function createLabAdapter({
  actorUserId,cfg,entryHost,entryPort,appVer,
  credentialsForRoom,verifyMembership,
  rtcConfig,iceTimeoutMs,connect,userTypeForRoom,enableSilentAudio=false,
  hangupTransport=null,sourceHangup=false,unsafeStopExperiment=false,hangup10008Trial=false,
  experimentalJoin=false,sourceJoin=false,sourceRoles=false,acceptSpeakerTransport=null,acceptModeratorTransport=null,
}={}) {
  return createVox30Adapter({
    actorUserId,cfg,entryHost,entryPort,appVer,
    codec:createCodec({seed:seedCbcBytes()}),
    credentialsForRoom,verifyMembership,userTypeForRoom,hangupTransport,sourceHangup,
    unsafeStopExperiment,hangup10008Trial,experimentalJoin,sourceJoin,sourceRoles,
    acceptSpeakerTransport,acceptModeratorTransport,
    rtcFactory:({role}={})=>createWebRtcPeer({
      rtcConfig,iceTimeoutMs,silentAudio:role==='listener'?false:enableSilentAudio,
    }),
    ...(connect?{connect}:{}),
  });
}

module.exports={createLabAdapter};
