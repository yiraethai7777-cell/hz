'use strict';
const {createCore}=require('./core');
const {performance}=require('node:perf_hooks');
const {createCounter}=require('./metrics');
const {createMembership}=require('./manage/membership');
const {createReplyModeration}=require('./manage/reply-moderation');
const {registerBulkKick}=require('./manage/bulk-kick');
const {createManagementLog}=require('./manage/audit-log');
const {createWarnings}=require('./manage/warnings');
const {createProfilePhoto}=require('./utility/profile-photo');
const {createUserId}=require('./utility/user-id');
const {createOpenProfileLink}=require('./utility/open-profile-link');
const {createProfileHistory}=require('./utility/profile-history');
const {createUserInfo}=require('./manage/user-info');
const {createActivity}=require('./manage/activity');
const {createChatRanking}=require('./utility/chat-ranking');
const {createProfileWatch,fetchProfileRoster}=require('./manage/profile-watch');
const {createDeleteWatch}=require('./manage/delete-watch');
const {createGameAccounts}=require('./game/accounts');
const {registerFishing}=require('./game/fishing');
const {createQuiz}=require('./game/quiz');
const {createTyping}=require('./game/typing');
const {createAttendance}=require('./utility/attendance');
const {createGameCooldowns}=require('./game/cooldowns');
const {registerValorant}=require('./valorant/register');
const {createChatHide}=require('./manage/chat-hide');
const {createHideConfirmation}=require('./manage/hide-confirmation');
const {previousChats}=require('./manage/chat-hide-history');
const {createBotPower}=require('./manage/bot-power');
const {createRoomModes}=require('./manage/room-modes');
const {registerVoiceRoom}=require('./manage/voice-room');
const {createBotVoiceAdapter}=require('../shared/vox30-runtime');
const voiceEvents=require('../shared/voice-room-auto-detect');
const voiceInvites=require('../shared/voice-room-join-info');
function id(value){if(typeof value==='number'&&!Number.isSafeInteger(value))return null;const s=String(value??'');return /^[1-9]\d*$/.test(s)?s:null;}
function normalize(msg,receivedAt=performance.now()){const raw=msg?.raw?.chatLog??msg?.raw??{};return {roomId:id(raw.chatRoomId??raw.chatId??msg?.raw?.chatId)??id(msg?.room?.id??msg?.chatId),userId:id(raw.userId??raw.authorId??raw.senderId??msg?.sender?.id??msg?.senderId),text:raw.message??raw.msg??raw.text??msg?.message?.text??msg?.text,receivedAt:Number.isFinite(msg?.receivedAt)?msg.receivedAt:receivedAt};}
async function startKakao({authPath,dataDir,website,roomList,database}){
 const rooms=roomList?new Set(roomList.split(',').map(x=>x.trim()).filter(x=>id(x))):null;
 if(rooms&&!rooms.size)throw Error('Invalid test rooms');
 const {createClient}=require('../dist');
 const diagnostic=process.env.BOT_CONNECTION_DIAGNOSTIC==='1';
 const client=createClient({authPath,autoConnect:false,autoReconnect:true,debug:false,...(diagnostic?{memberRefreshIntervalMs:0}:{})});
 let connectedAt=0;
 let stabilityTimer=null;
 const clearStability=()=>{if(stabilityTimer)clearTimeout(stabilityTimer);stabilityTimer=null;};
 client.fastMembershipEvents=true;
 let ready=false;
 let voiceAdapter;
 const send=async(roomId,body,opts)=>{const r=await client.chat.sendText(roomId,body,opts);if(r?.status!=null&&r.status!==0)throw Error('send failed');if(power.enabled(roomId)){recordBotSend(roomId,r);chatHide.observeOutgoing(client._buildRoomPayload(roomId),r);}return r;};
 const selfId=()=>id(client.userId);
 const getDisplayName=(r,u)=>id(u)===selfId()&&selfId()?'봇':client.getUserProfileSnapshot(r,u)?.name||'';
 const displayMessage=m=>m&&selfId()&&id(m.sender?.id??m.senderId)===selfId()?{...m,sender:{...m.sender,name:'봇'}}:m;
 const fetchDisplayMessage=async(r,l)=>displayMessage(await client.fetchMessage(r,l));
 const onPersist=key=>database?.mark(key);
 const audit=createManagementLog({dir:dataDir,onPersist});
 const power=createBotPower({dir:dataDir,onPersist,audit,botId:()=>id(client.userId),onChange:r=>{chatHide.resetRoom(r);watcher.resetRoom(r);deletion.resetRoom(r);quiz.cancel(r);typing.cancel(r);}});
 const modes=createRoomModes({dir:dataDir,onPersist,audit,botId:()=>id(client.userId),onManage:(r,on)=>{chatHide.resetRoom(r);membership.setAll(r,on);watcher.setAll(r,on);deletion.setAll(r,on);},onGame:(r,on)=>{if(!on){quiz.cancel(r);typing.cancel(r);}}});
 const manageEnabled=r=>power.enabled(r)&&modes.manage(r),gameEnabled=r=>power.enabled(r)&&modes.game(r);
 const activity=createActivity({dir:dataDir,onPersist,allowedRooms:rooms,botId:()=>id(client.userId)});
 function recordBotSend(roomId,result){try{const room=client._buildRoomPayload(roomId);activity.sent(room,result,'봇');}catch(err){console.error('[BOT] bot chat count failed',err?.name||'Error');}}
 process.once('exit',()=>activity.close());
 const moderation=createReplyModeration({dir:dataDir,audit,onPersist,isEnabled:r=>modes.manage(r),onAction:activity.moderation,allowedRooms:rooms,botId:()=>id(client.userId),send,kick:(r,u)=>client.openChatKick(r,u),unban:(r,u)=>client.openChatUnkick(r,u),fetchMessage:fetchDisplayMessage,getName:getDisplayName});
 const {inspectHideReadback}=require('./manage/hide-readback');
 const hideConfirmation=createHideConfirmation({request:(r,msg)=>client.openChatHide(r,msg),readback:async(r,l,u,originalType)=>{
  if(!ready||!manageEnabled(r)||(rooms&&!rooms.has(r))||!client._carriage)return {state:'unavailable'};
  const response=await client._carriage.getMsgs([r],[l]);
  return inspectHideReadback(response,r,l,u,originalType);
 }});
 client.onHide(event=>hideConfirmation.observe(event));
 const chatHide=createChatHide({dir:dataDir,onPersist,allowedRooms:rooms,isEnabled:manageEnabled,canManage:moderation.canManage,botId:()=>id(client.userId),listAdmins:moderation.listAdmins,otherBotIds:String(process.env.BOT_HIDE_BOT_IDS||'').split(/[,;\s]+/u),audit,hide:hideConfirmation.hide,loadHistory:(r,anchor,n,options)=>previousChats(client,r,anchor,n,options),fetchMessage:fetchDisplayMessage,getRole:async(r,u)=>{
  const res=await client._carriage?.member(r,[u]);if(res?.status!==0||res.body?.status!=null&&Number(res.body.status)!==0)return null;
  const list=res.body?.members??res.body?.memberList??res.body?.memList;if(!Array.isArray(list))return null;
  const member=list.find(m=>id(m.userId??m.id??m.memberId??m.user_id)===u);if(!member)return null;
  const raw=member.mt??member.ut??member.userType??member.memberType??member.linkMemberType;return raw==null||String(raw).trim()===''?null:Number(raw);
 }});
 const deletion=createDeleteWatch({dir:dataDir,onPersist,allowedRooms:rooms,botId:()=>id(client.userId),canManage:moderation.canManage,isEnabled:manageEnabled,send,fetchCurrent:(r,l)=>client.fetchMessage(r,l),edit:(r,l,t)=>client.editMessage(r,l,t,{type:1,extra:'{}'}),remove:(r,l)=>client.deleteMessage(r,l)});
 process.once('exit',()=>deletion.close());
 const warnings=createWarnings({dir:dataDir,onPersist,audit,canManage:moderation.canManage,noticeTarget:moderation.noticeTarget,botId:()=>id(client.userId),fetchMessage:fetchDisplayMessage,getName:getDisplayName});
 const profileHistory=createProfileHistory({dir:dataDir,onPersist,allowedRooms:rooms,isEnabled:manageEnabled,botId:()=>id(client.userId),getName:getDisplayName,noticeTarget:moderation.noticeTarget,fetchMessage:fetchDisplayMessage});
 const membership=createMembership({getActivity:activity.get,getLeaveActivity:activity.peek,getLeaveWarningCount:warnings.peekCount,getLeaveProfile:(r,u,e)=>lookupMembershipProfile(r,u,'leave',e),onProfileObserved:profileHistory.observe,dir:dataDir,audit,onPersist,allowedRooms:rooms,isEnabled:manageEnabled,botId:()=>id(client.userId),send,onLeaveNotice:moderation.recordLeave,lookupProfile:lookupMembershipProfile});
 const watcher=createProfileWatch({onProfileObserved:profileHistory.observe,dir:dataDir,onPersist,audit,allowedRooms:rooms,isEnabled:manageEnabled,botId:()=>id(client.userId),ready:()=>ready&&client.connected!==false,send,
  intervalMs:15000,roomIntervalMs:60000,largeRoomIntervalMs:180000,failureIntervalMs:120000,maxRoomsPerTick:1,resumeDelayMs:60000,
  listRooms:()=>client.getKnownChatRooms().filter(r=>client._buildRoomPayload(r.id).isOpenChat===true).map(r=>r.id),
  lookupLinks:async ids=>{const urls=new Map();for(let i=0;i<ids.length;i+=10){const batch=ids.slice(i,i+10),res=await client._carriage.infoLink(batch);if(res?.status!==0)continue;for(const item of res.body?.ols||[]){const key=id(item.li);if(batch.includes(key)&&typeof item.lu==='string')urls.set(key,item.lu);}}return urls;},
   fetchRoster:r=>fetchProfileRoster(client,r,{requestSpacingMs:1000,allowFallback:false})
 });
 process.once('exit',()=>watcher.stop());
 const counter=createCounter({dir:dataDir,onPersist,deferMs:1000});
 process.once('exit',()=>{try{counter.flush();}catch(err){console.error('[BOT] counter exit flush failed',err?.name||'Error');}});
 const accounts=createGameAccounts({dir:dataDir,onPersist,botId:()=>id(client.userId),canHandle:e=>power.canHandle(e)&&(modes.game(e.roomId)||power.isBot(e.userId)),getName:getDisplayName,fetchMessage:fetchDisplayMessage});
 const gameCooldowns=createGameCooldowns({dir:dataDir,onPersist,audit,botId:()=>id(client.userId)});
 const quiz=createQuiz({getCooldown:r=>gameCooldowns.get(r,'퀴즈')*1000,rewardQuiz:accounts.rewardQuiz,dir:dataDir,onPersist,send,botId:()=>id(client.userId),getName:getDisplayName,canHandle:e=>power.canHandle(e)&&(!rooms||rooms.has(e.roomId)),isEnabled:gameEnabled});
 const typing=createTyping({getCooldown:r=>gameCooldowns.get(r,'타자게임')*1000,send,getName:getDisplayName,canHandle:e=>power.canHandle(e)&&(!rooms||rooms.has(e.roomId)),isEnabled:gameEnabled});
 const core=createCore({allowedRooms:rooms,canHandle:power.canHandle,canExecute:modes.allow,counter,website,getStatus:()=>({...(database?.status()??{database:'미연결'}),kakaoConnected:ready,manage:'입퇴장 · 강퇴 · 관리로그 · 경고 · 프로필 감지 지원',manageRooms:modes.count('manage',client.getKnownChatRooms().filter(r=>power.enabled(r.id)&&client._buildRoomPayload(r.id).isOpenChat===true).map(r=>r.id)),gameRooms:modes.count('game',client.getKnownChatRooms().filter(r=>power.enabled(r.id)&&client._buildRoomPayload(r.id).isOpenChat===true).map(r=>r.id)),game:'게임 가입 · 지갑 · 송금 · 코인 순위 · 인벤토리 · 퀴즈 · 타자게임 · 낚시 지원'}),send});
 createChatRanking({list:activity.list,getName:getDisplayName}).register(core);
 createAttendance({dir:dataDir,onPersist,getName:getDisplayName}).register(core);
 accounts.register(core);
 registerFishing(core,{get:accounts.get,mutate:accounts.mutateFishing,canHandle:e=>ready&&gameEnabled(e.roomId)&&power.canHandle(e),sendPhoto:async(r,f,opts)=>{const res=await client.sendPhoto(r,f,opts);if(res?.complete&&power.enabled(r))recordBotSend(r,res);return res;}});
 quiz.register(core);
 typing.register(core);
 power.register(core);
 require('./manage/broadcast').registerBroadcast(core,{isBot:power.isBot,enabled:power.enabled,allowedRooms:rooms,ready:()=>ready&&client.connected!==false,listRooms:()=>client.getKnownChatRooms().filter(r=>client._buildRoomPayload(r.id).isOpenChat===true).map(r=>r.id),send});
 modes.register(core);
 gameCooldowns.register(core);
 registerValorant(core,{dir:dataDir,onPersist});
 deletion.register(core);
 watcher.register(core);
 membership.register(core);
 moderation.register(core);
 chatHide.register(core);
 registerBulkKick(core,{client,listAdmins:moderation.listAdmins,audit,kick:(r,u)=>client.openChatKick(r,u)});
 voiceEvents.install(client,{isManaged:()=>false,isBotEnabled:()=>false,send:()=>{}});
 voiceInvites.install(client);
 registerVoiceRoom(core,{
  canManage:moderation.canManage,
  getAdapter:()=>voiceAdapter,
  watchOpen:r=>voiceEvents.watchOpen(client,r),
  watchEnd:(r,callId)=>voiceEvents.watchEnd(client,r,callId),
  getVoiceTime:r=>voiceInvites.getTiming(client,r),
  fetchMessage:fetchDisplayMessage,
  inspectInvitation:async (r,event)=>{
    const cached=voiceInvites.resolve(r);
    const meta=await voiceInvites.inspectServerVoiceMeta(client,r);
    if(meta.ready)return meta.invitation;
    if(meta.reason==='not-live')return {unavailableReason:'not-live'};
    if(cached)return cached;
    const reply=require('./manage/targets').directMessageReference(event?.msg);
    if(reply?.logId&&meta.live===true){
      try{
        const message=await fetchDisplayMessage(r,reply.logId);
        if(String(message?.room?.id)===r&&String(message?.message?.logId)===reply.logId){
          voiceInvites.observe(message,Date.now(),{fromHistory:true});
          const recovered=voiceInvites.resolve(r);
          if(recovered)return recovered;
        }
      }catch{}
    }
    const maxLogId=event?.msg?.message?.logId??event?.msg?.raw?.chatLog?.logId;
    const recovered=await voiceInvites.recover(client,r,Date.now(),{maxLogId});
    console.info('[VOICE JOIN] invitation lookup '+JSON.stringify({meta:meta.reason,history:recovered.reason,ready:recovered.recovered===true}));
    return voiceInvites.resolve(r)??(meta.live===true?{unavailableReason:'missing-call-id'}:undefined);
  },
 });
 warnings.register(core);
 createProfilePhoto({botId:()=>id(client.userId),noticeTarget:moderation.noticeTarget,fetchMessage:fetchDisplayMessage,sendPhoto:async(r,f,opts)=>{const res=await client.sendPhoto(r,f,opts);if(res?.complete&&power.enabled(r))recordBotSend(r,res);return res;},lookup:async(r,u)=>{const res=await client._carriage?.member(r,[u]);if(!res||res.status!==0)return null;const members=res.body?.members??res.body?.memberList??res.body?.memList;if(!Array.isArray(members))return null;const m=members.find(v=>id(v.userId??v.id??v.memberId??v.user_id)===u);if(!m)return null;client._cacheMembers(r,[m]);return {name:getDisplayName(r,u),imageUrl:m.opi||m.originalProfileImageUrl||m.fpi||m.fullProfileImageUrl||m.pi||m.profileImageUrl||''};}}).register(core);
 const pendingProfileLinks=new Map();
 function lookupMembershipProfile(r,u,kind,event,partial){
  const cached=client.getUserProfileSnapshot(r,u);
  const raw=event?.raw,feed=raw?.feed;
  const list=[...(Array.isArray(feed?.members)?feed.members:[]),feed?.member,...(Array.isArray(raw?.members)?raw.members:[]),raw?.member].filter(Boolean);
  const match=list.find(m=>id(m.userId??m.id??m.memberId??m.user_id)===u);
  const type=Number(match?.ptp??match?.profileType),link=id(match?.pli??match?.profileLinkId);
  const fresh=Number.isFinite(type)&&type>0&&([1,2,4].includes(type)||!!link);
  if(kind==='leave'){
   const profileType=fresh?type:cached?.profileType;
   const profileId=fresh?link:id(cached?.profileLinkId);
   const entry=profileId?client._profileLinkUrls?.get(profileId):null;
   return {name:cached?.name,profileType,url:![1,2,4].includes(profileType)&&entry&&Date.now()-entry.checkedAt<300000?entry.url:''};
  }
  if(!fresh)return lookupCurrentProfile(r,u,partial);
  const profile={name:cached?.name,profileType:type,url:''};partial?.(profile);
  if([1,2,4].includes(type))return profile;
  const entry=client._profileLinkUrls?.get(link);
  if(entry&&Date.now()-entry.checkedAt<300000)return {...profile,url:entry.url};
  return lookupProfileUrl(link).then(url=>({...profile,url}));
 }
 function lookupProfileUrl(link){
  const entry=client._profileLinkUrls?.get(link);
  if(entry&&Date.now()-entry.checkedAt<300000)return Promise.resolve(entry.url);
  const carriage=client._carriage;
  if(!carriage||!link)return Promise.resolve('');
  const previous=pendingProfileLinks.get(link);
  if(previous?.carriage===carriage)return previous.promise;
  const promise=Promise.resolve().then(()=>carriage.infoLink([link])).then(res=>{
   if(client._carriage!==carriage||res?.status!==0)return '';
   const links=res.body?.ols,current=Array.isArray(links)?links.find(v=>id(v.li)===link):null,url=current?.lu;
   if(typeof url==='string'&&/^https:\/\/open\.kakao\.com\/o\/[A-Za-z0-9_-]+\/?$/.test(url)){
    client._profileLinkUrls?.set(link,{url,checkedAt:Date.now()});return url;
   }
   return '';
  }).catch(()=> '').finally(()=>{if(pendingProfileLinks.get(link)?.promise===promise)pendingProfileLinks.delete(link);});
  pendingProfileLinks.set(link,{carriage,promise});return promise;
 }
 const lookupCurrentProfile=async(r,u,partial)=>{
  const room=client._resolveChatId(r),res=await client._carriage?.member(room,[u]);
  if(!res||res.status!==0)return null;
  const list=res.body?.members??res.body?.memberList??res.body?.memList;
  const m=Array.isArray(list)?list.find(v=>id(v.userId??v.id??v.memberId??v.user_id)===u):null;
  if(!m)return null;
  client._cacheMembers(room,[m]);
  const profile={name:getDisplayName(room,u),imageUrl:m.opi||m.originalProfileImageUrl||m.fpi||m.fullProfileImageUrl||m.pi||m.profileImageUrl||'',memberType:m.mt??m.ut??m.userType??m.memberType??m.linkMemberType,profileType:m.ptp??m.profileType,profileLinkId:id(m.pli),url:''};
  if(typeof partial==='function')partial(profile);
  const profileId=id(m.pli??m.profileLinkId),type=Number(m.ptp??m.profileType);
  if(!profileId||[1,2,4].includes(type))return profile;
  if(typeof partial==='function')return {...profile,url:await lookupProfileUrl(profileId)};
  try{
   const info=await client._carriage.infoLink([profileId]);
   if(info?.status===0){const links=info.body?.ols;const current=Array.isArray(links)?links.find(v=>id(v.li)===profileId):null;profile.url=current?.lu||'';if(typeof partial==='function'&&/^https:\/\/open\.kakao\.com\/o\/[A-Za-z0-9_-]+\/?$/.test(profile.url))client._profileLinkUrls?.set(profileId,{url:profile.url,checkedAt:Date.now()});}
  }catch{}
  return profile;
 };
 profileHistory.register(core);
 createOpenProfileLink({getSavedProfile:profileHistory.latest,isDeparted:(r,u)=>activity.get(r,u).presence==='out',onProfileObserved:profileHistory.observe,botId:()=>id(client.userId),noticeTarget:moderation.noticeTarget,fetchMessage:fetchDisplayMessage,lookup:lookupCurrentProfile}).register(core);
 createUserId({botId:()=>id(client.userId),getName:getDisplayName,noticeTarget:moderation.noticeTarget,fetchMessage:fetchDisplayMessage}).register(core);
 createUserInfo({canManage:moderation.canManage,noticeTarget:moderation.noticeTarget,fetchMessage:fetchDisplayMessage,lookup:lookupCurrentProfile,role:moderation.role,getHistory:warnings.getHistory,getActivity:activity.get}).register(core);
 for(const method of ['BLIND','BLINDMSG','HIDEMSG','HIDE'])client.onPush(method,packet=>{if(ready)hideConfirmation.observePush(packet);});
 for(const method of ['SYNCREWR','SYNCMODMSG'])client.onPush(method,packet=>{if(ready){hideConfirmation.observePush(packet);void deletion.onRewrite(packet).catch(err=>console.error('[BOT] rewrite event failed',err?.name||'Error'));}});
 client.onDelete(event=>{if(ready)void deletion.onDelete(event).catch(err=>console.error('[BOT] delete event failed',err?.name||'Error'));});
 client.onJoin(event=>{if(ready&&power.enabled(id(event?.room?.id??event?.chatId))){activity.member('join',event);void membership.handle('join',event);}});
 const disableDepartedRoom=r=>{try{power.departed(id(r));}catch(err){console.error('[BOT] room power save failed',err?.name||'Error');}};
 client.on('roomRemoved',disableDepartedRoom);
 const onMemberDeparture=(event,kind)=>{
  try{if(power.memberDeparted(event))return;}catch(err){console.error('[BOT] room power save failed',err?.name||'Error');return;}
  if(ready&&power.enabled(id(event?.room?.id??event?.chatId))){void membership.handle(kind,event);activity.member('leave',event);}
 };
 client.onLeave(event=>onMemberDeparture(event,'leave'));
 client.onKick(event=>onMemberDeparture(event,'kick'));
 client.on('error',()=>{ready=false;hideConfirmation.reset();chatHide.reset();watcher.pause();quiz.reset();typing.reset();console.error('[BOT] connection error');});
 const onDisconnected=()=>{
  if(diagnostic&&connectedAt)console.log('[BOT CONNECTION DIAG]',JSON.stringify({event:'disconnected',uptimeMs:Date.now()-connectedAt}));
  connectedAt=0;clearStability();ready=false;hideConfirmation.reset();chatHide.reset();watcher.pause();quiz.reset();typing.reset();
 };
 client.on('disconnected',onDisconnected);
 client.on('disconnect',onDisconnected);
 client.onReady(()=>{
  try{voiceAdapter??=createBotVoiceAdapter(client);}
  catch{console.warn('[BOT] VOX adapter unavailable');}
  ready=true;connectedAt=Date.now();clearStability();
  watcher.start();
  if(diagnostic){
   console.log('[BOT CONNECTION DIAG] ready; paced profile polling enabled; SDK member refresh paused');
   stabilityTimer=setTimeout(()=>{if(ready&&client.connected!==false)console.log('[BOT CONNECTION DIAG] connection sustained for 90000ms with paced profile polling');},90000);
   stabilityTimer.unref?.();
  }
  console.log('[BOT] ready');
   // Warm local snapshots outside the notification path; no network or DB reads.
   setImmediate(()=>{if(!ready)return;for(const room of client.getKnownChatRooms()){const r=id(room.id);if(!r||!manageEnabled(r))continue;try{activity.warm(r);warnings.warm(r);}catch(err){console.error('[BOT] leave cache warm failed',err?.name||'Error');}}});
 });
 const earlyQuiz=new WeakSet(),quizChecked=new WeakSet(),quizSeen=new Map();
 client.on('botQuizRaw',({data,roomId,receivedAt,livePush})=>{
  if(!ready||!data||typeof data!=='object')return;
  const r=id(roomId),raw=data.chatLog??data;
  if(!r||Number(raw.type??raw.msgType??1)!==1)return;
  const text=raw.message??raw.msg??raw.text??'',isCommand=typeof text==='string'&&(/^!(?:퀴즈|타자게임|출석|ㅊㅅ)(?:\s|$)/u.test(text)||text.trim()==='ㅊㅅ');
  if(!livePush){quizChecked.add(data);if(isCommand)earlyQuiz.add(data);return;}
  const log=id(raw.logId??raw.id??raw.msgId),key=log?r+':'+log:null;
  if(!key){quizChecked.add(data);if(isCommand)earlyQuiz.add(data);return;}
  if(quizSeen.has(key)){quizChecked.add(data);if(isCommand)earlyQuiz.add(data);return;}
  quizSeen.set(key,1);while(quizSeen.size>20000)quizSeen.delete(quizSeen.keys().next().value);
  if(!quiz.has(r)&&!typing.has(r)&&!isCommand){quizChecked.add(data);return;}
  const room=client._buildRoomPayload(r);if(room.isOpenChat!==true)return;
  const e=normalize({raw:data,chatId:r,receivedAt},receivedAt);if(e.roomId!==r||!e.userId||!power.canHandle(e)||(rooms&&!rooms.has(r)))return;
  const name=e.userId===selfId()?'봇':raw.authorName||raw.authorNickname||raw.nickName||raw.nickname||raw.name||data.authorNickname||data.authorName||client.getUserProfileSnapshot(r,e.userId)?.name||'';
  e.msg={room,sender:{id:e.userId,name},message:{type:1,logId:log},raw:data};
  quizChecked.add(data);
  if(isCommand){earlyQuiz.add(data);void core.handle(e);return;}
  if(typing.answer(e)||quiz.answer(e))earlyQuiz.add(data);
 });
 client.on('message',(...args)=>{const receivedAt=performance.now();const msg=displayMessage(args.length===1?args[0]:args[1]);const e=normalize(msg,receivedAt);if(!ready||!power.canHandle(e))return;void chatHide.observe(msg,e).catch(err=>console.error('[BOT] link moderation failed',err?.name||'Error'));if(power.enabled(e.roomId)){activity.chat(msg,e);if(deletion.observe(msg,e)===true)return;}if(msg?.raw&&earlyQuiz.has(msg.raw))return;e.msg=msg;if(!(msg?.raw&&quizChecked.has(msg.raw))&&(typing.answer(e)||quiz.answer(e)))return;if(ready&&manageEnabled(e.roomId)&&/^l$/i.test(String(e.text??'').trim())){void deletion.handle(msg,e).catch(err=>console.error('[BOT] delete view failed',err?.name||'Error'));return;}if(ready&&manageEnabled(e.roomId)&&/^k$/i.test(String(e.text??'').trim())){void moderation.handle(msg,e).catch(err=>console.error('[BOT] reply moderation failed',err?.name||'Error'));return;}if(/^!(벤|내풀|관리로그|프사|옾링|프로필로그|id|정보|채팅순위|채팅순위전체|내채팅|닉변감지|프로필감지|삭제감지|수정감지|게임가입|지갑|송금|코인순위|코인지급|코인회수|인벤|퀴즈|타자게임|게임쿨타임|관리|게임|봇켜기|봇끄기|경고|경고삭제|경고내역|관리자추가|관리자삭제|입장알림|퇴장알림)(?:\s|$)/u.test(String(e.text??'')))e.msg=msg;void core.handle(e);});
 await client.connect();return {client,core};
}
module.exports={startKakao,normalize,id};
