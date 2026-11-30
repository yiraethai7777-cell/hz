'use strict';
const {canConfigure}=require('./owner-permission');
const fs=require('node:fs'),path=require('node:path');
const {format,fold}=require('../core');
const joinDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function id(v){if(typeof v==='number'&&!Number.isSafeInteger(v))return null;const s=String(v??'');return /^[1-9]\d*$/.test(s)?s:null;}
function clean(v,fallback){const s=String(v??'').replace(/[\r\n\t\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,' ').trim();return [...s].slice(0,80).join('')||fallback;}
function validProfileLink(value){if(typeof value!=='string')return '';try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='open.kakao.com'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/o\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)?u.href:'';}catch{return '';}}
function profileResult(p){return {url:validProfileLink(typeof p==='string'?p:p?.url),type:p?.profileType!=null?Number(p.profileType):null,name:typeof p?.name==='string'?p.name:''};}
function resolveProfile(lookup,roomId,uid,timeoutMs,kind,event){
 let partial=null;
 const fallback=()=>partial??profileResult(null);
 try{
  const value=lookup(roomId,uid,kind,event,p=>{partial=profileResult(p);});
  if(!value||typeof value.then!=='function')return value==null?fallback():profileResult(value);
  let timer;
  return Promise.race([Promise.resolve(value),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})])
   .then(p=>p==null?fallback():profileResult(p),fallback).finally(()=>clearTimeout(timer));
 }catch{return fallback();}
}
const dateText=at=>Number.isFinite(at)&&at>0?joinDate.format(at).replace(/-/g,'.'):'기록 없음';
const countText=n=>Number.isSafeInteger(n)&&n>=0?n.toLocaleString('ko-KR')+'회':'기록 없음';
function stayText(start,end){if(!Number.isFinite(start)||start<=0||start>end)return '기록 없음';const m=Math.floor((end-start)/60000);return Math.floor(m/1440)+'일 '+Math.floor(m/60)%24+'시간 '+m%60+'분';}
function leaveDetail({uid,name,profile,stats,warningCount,at,kicked=false}){
 const type=profile.type===3||profile.url?'오픈프로필':[1,2,4].includes(profile.type)?'일반/기본 프로필':'기록 없음';
 const joined=stats?.presence==='out'?null:stats?.lastJoin;
 return ['━━━━━━━━━━━━━━━━━━','01　𝗣𝗥𝗢𝗙𝗜𝗟𝗘','닉네임　: '+name+'\n아이디　: '+uid+'\n프로필　: '+type+'\n오픈링크 : '+([1,2,4].includes(profile.type)?'없음':profile.url||'확인 불가'),'02　𝗔𝗖𝗧𝗜𝗩𝗜𝗧𝗬','최근 입장　: '+dateText(stats?.lastJoin)+'\n'+(kicked?'벤 시각　　: ':'퇴장 시각　: ')+dateText(at)+'\n체류 시간　: '+stayText(joined,at)+'\n재입장 횟수　: '+countText(stats?.rejoins)+'\n누적 채팅량　: '+countText(stats?.chats),'03　𝗠𝗔𝗡𝗔𝗚𝗘𝗠𝗘𝗡𝗧','누적 경고　: '+countText(warningCount)+'\n누적 강퇴　: '+countText(stats?.kicks),'─────────────────','이 메시지에 답장으로 k 입력 시\n해당 사용자의 재입장을 제한합니다.\n\n※ 관리자 전용 기능입니다.','━━━━━━━━━━━━━━━━━━'].join('\n\n');
}
const DEFAULT_JOIN='{닉네임}님이 입장하셨습니다.';
function validTemplate(v){return typeof v==='string'&&v.trim().length>0&&[...v].length<=1000&&!/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200c\u200e-\u200f\u202a-\u202e\u2066-\u2069]/u.test(v)&&v.split('{닉네임}').length<=2&&!/[{}]/u.test(v.replace('{닉네임}',''));}
function renderJoin(template,name){const parts=template.split('{닉네임}');if(parts.length===1)return {summary:template,offset:null};const left=parts[0].endsWith('@')?parts[0].slice(0,-1):parts[0];return {summary:left+'@'+name+parts[1],offset:left.length+1};}
function createMembership({dir,allowedRooms=null,isEnabled=()=>true,botId=()=>null,send,now=Date.now,logger=console,lookupProfile=async()=>'',profileTimeoutMs=600,onLeaveNotice=()=>{},onProfileObserved=()=>{},getActivity=()=>null,getLeaveActivity=()=>null,getLeaveProfile=()=>null,getLeaveWarningCount=()=>null,audit=null,onPersist=()=>{}}={}){
 if(typeof send!=='function')throw TypeError('send required');
 const file=dir?path.join(dir,'membership-settings.json'):null,settings=new Map(),seen=new Map();
 if(file){fs.mkdirSync(dir,{recursive:true,mode:0o700});try{const data=JSON.parse(fs.readFileSync(file,'utf8'));for(const [r,s] of Object.entries(data)){if(id(r)&&typeof s?.join==='boolean'&&typeof s?.leave==='boolean'&&(s.join||s.leave||validTemplate(s.joinTemplate)))settings.set(r,{join:s.join,leave:s.leave,...(validTemplate(s.joinTemplate)?{joinTemplate:s.joinTemplate}:{})});}}catch(e){if(e.code!=='ENOENT')throw e;}}
 const get=r=>settings.get(r)||{join:false,leave:false};
 function save(r,s){const next=new Map(settings);if(s.join||s.leave||s.joinTemplate)next.set(r,s);else next.delete(r);if(file){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(next)),{mode:0o600});fs.renameSync(tmp,file);onPersist('membership-settings.json');}settings.clear();for(const [key,value] of next)settings.set(key,value);}
 function set(r,k,enabled){save(r,k==='all'?{...get(r),join:enabled,leave:enabled}:{...get(r),[k]:enabled});}
 function authorized(e){return canConfigure(e,botId);}
 const onoff=v=>v?'ON':'OFF';
 function register(core){
  for(const [name,kind,label] of [['입장알림','join','입장'],['퇴장알림','leave','퇴장']]){
   core.register({name,section:'OWNER',description:label+' 알림 설정 (on/off)',execute:e=>{
    if(!authorized(e))return format('ADMIN','방장, 부방장 및 봇 계정만 설정할 수 있습니다.');
    const value=e.args[0]?.toLowerCase();
    if(e.args.length!==1||!['on','off'].includes(value))return format('ADMIN','사용법 : -'+name+' on/off\n현재 상태 : '+onoff(get(e.roomId)[kind]));
    set(e.roomId,kind,value==='on');audit?.record({roomId:e.roomId,actorId:e.userId,actorName:e.msg?.sender?.name,targetName:'현재 채팅방',command:'-'+name+' '+value,result:label+' 알림 '+onoff(get(e.roomId)[kind])});return format('ADMIN',label+' 알림 : '+onoff(get(e.roomId)[kind]));
   }});
  }
  core.register({name:'입장변경',section:'OWNER',description:'입장 문구 변경 (줄바꿈 지원 / {닉네임} 선택 / 초기화)',execute:e=>{
   if(!authorized(e))return format('ADMIN','방장, 부방장 및 봇 계정만 설정할 수 있습니다.');
   const r=id(e.roomId);if(!r||(allowedRooms&&!allowedRooms.has(r)))return format('ADMIN','설정할 수 없는 채팅방입니다.');
   const value=(e.text?.replace(/^-\s*입장변경(?:\s+|$)/u,'')??e.args.join(' ')).replace(/\r\n?/g,'\n').trim();
   if(!value)return format('ADMIN','사용법 : -입장변경 {닉네임}님 환영합니다!\n초기화 : -입장변경 초기화\n현재 문구 : '+(get(r).joinTemplate||DEFAULT_JOIN));
   const reset=value==='초기화';if(!reset&&!validTemplate(value))return format('ADMIN','1,000자 이내의 문구를 입력해 주세요. 줄바꿈은 가능하며 {닉네임}은 최대 한 번 사용할 수 있습니다.');
   const next={...get(r)};if(reset)delete next.joinTemplate;else next.joinTemplate=value;save(r,next);
   audit?.record({roomId:r,actorId:e.userId,actorName:e.msg?.sender?.name,targetName:'현재 채팅방',command:'-입장변경',result:reset?'기본 문구 복원':'입장 문구 변경'});
   return reset?format('ADMIN','입장 문구를 초기화했습니다.\n\n'+DEFAULT_JOIN):next.joinTemplate;
  }});
  core.register({name:'입퇴장설정',section:'MANAGEMENT',description:'현재 방 입퇴장 알림 상태',execute:e=>{const s=get(e.roomId);return format('ADMIN','입장 알림 : '+onoff(s.join)+'\n퇴장 알림 : '+onoff(s.leave));}});
 }
 async function handle(kind,event){
  const kicked=kind==='kick';if(kicked)kind='leave';
  if(kind!=='join'&&kind!=='leave')return 0;
  const roomId=id(event?.room?.id??event?.chatId);
  if(!roomId||!isEnabled(roomId)||event?.room?.isOpenChat!==true||(allowedRooms&&!allowedRooms.has(roomId))||!get(roomId)[kind])return 0;
  const members=Array.isArray(event.members)&&event.members.length?event.members:(event.member?.ids||[]).map((id,i)=>({id,name:event.member.names?.[i]}));
  const logId=id(event.message?.message?.logId??event.message?.logId??event.raw?.chatLog?.logId??event.raw?.logId);
  const at=now(),local=new Set(),label=kind==='join'?'입장하셨습니다.':kicked?'벤당하셨습니다.':'퇴장하셨습니다.';
  for(const [key,t] of seen){if(at-t<60000)break;seen.delete(key);}
  let sent=0;
  const jobs=[];
  for(const member of members){
   const uid=id(member?.id);if(!uid||uid===botId()||local.has(uid))continue;local.add(uid);
   const key=logId?roomId+':'+kind+':'+logId+':'+uid:null;
   if(key&&seen.has(key))continue;
   if(key){seen.set(key,at);while(seen.size>2048)seen.delete(seen.keys().next().value);}
   let stats=null,warningCount=null,cachedProfile=null;
   if(kind==='leave'){
    try{stats=getLeaveActivity(roomId,uid);}catch{}
    try{warningCount=getLeaveWarningCount(roomId,uid);}catch{}
    try{cachedProfile=profileResult(getLeaveProfile(roomId,uid,event));}catch{}
   }
   jobs.push({member,uid,key,stats,warningCount,cachedProfile});
  }
  const timestamp=joinDate.format(at);
  async function notify({member,uid,key,stats,warningCount,cachedProfile}){
   if(!isEnabled(roomId)||!get(roomId)[kind])return;
   const pending=kind==='join'?resolveProfile(lookupProfile,roomId,uid,profileTimeoutMs,kind,event):cachedProfile||profileResult(null);
   const profile=pending&&typeof pending.then==='function'?await pending:pending,profileLink=profile.url;
   const name=clean(member?.name||profile.name||stats?.name,'알 수 없는 사용자');
   const needsOpen=kind==='join'&&[1,2,4].includes(profile.type)&&!profileLink;
   const custom=kind==='join'?get(roomId).joinTemplate:null;
   const actorId=kicked?id(event.actor?.id):null;
   const actorName=actorId&&actorId!==uid?clean(event.actor?.name,''): '';
   const actorPrefix=actorName?'@'+actorName+'님이 ':'';
   const rendered=kind==='join'?renderJoin(custom||DEFAULT_JOIN,name):actorName?{summary:actorPrefix+'@'+name+'님을 강퇴하였습니다.',offset:actorPrefix.length+1}:{summary:'@'+name+'님이 '+label,offset:1};
   const summary=rendered.summary;
   const options=rendered.offset===null?undefined:{mentions:[...(actorName?[{userId:actorId,at:[1],len:actorName.length}]:[]),{userId:uid,at:[rendered.offset],len:name.length}]};
   const plainDeparture=actorName?actorName+'님이 '+name+'님을 강퇴하였습니다.':name+'님이 '+label;
   if(!isEnabled(roomId)||!get(roomId)[kind])return;
   if(kicked){
    try{let result;try{result=await send(roomId,summary,options);}catch{result=await send(roomId,plainDeparture);}sent++;onLeaveNotice({roomId,userId:uid,name,result});}catch(e){if(key)seen.delete(key);logger.error('[BOT] membership notice failed','kick',e?.name||'Error');}
    return;
   }
   if(custom){
    try{await send(roomId,summary,options);sent++;if(profileLink)onProfileObserved(roomId,uid,name,profileLink);}catch(e){if(key)seen.delete(key);logger.error('[BOT] membership notice failed',kind,e?.name||'Error');}
    return;
   }
   let rejoins=null;
   if(kind==='join')try{const n=getActivity(roomId,uid)?.rejoins;if(Number.isSafeInteger(n)&&n>=0)rejoins=n;}catch{}
   const detail=kind==='leave'?leaveDetail({uid,name,profile,stats,warningCount,at,kicked}):[
    '━━━━━━━━━━━━━━━━',summary,'01　𝗣𝗥𝗢𝗙𝗜𝗟𝗘',
    '닉네임　: '+name+'\n아이디　: '+uid+'\n오픈링크 : '+(profileLink||([1,2,4].includes(profile.type)?'없음':'확인 불가')),
    '02　𝗔𝗖𝗧𝗜𝗩𝗜𝗧𝗬',
    '입장 시각 : '+timestamp.replace(/-/g,'.')+'\n재입장　 : '+(rejoins===null?'확인 불가':rejoins+'회'),
    ...(needsOpen?['오픈프로필로 변경해 주세요.']:[]),
    '━━━━━━━━━━━━━━━━',
   ].join('\n\n');
   try{let result;try{result=await send(roomId,fold(summary,detail),options);}catch(err){if(kind!=='leave')throw err;result=await send(roomId,fold(plainDeparture,detail));}sent++;if(kind==='leave')onLeaveNotice({roomId,userId:uid,name,result});else if(profileLink)onProfileObserved(roomId,uid,name,profileLink);}catch(e){if(key)seen.delete(key);logger.error('[BOT] membership notice failed',kind,e?.name||'Error');}
  }
  // Bound fan-out; a slow lookup for one member must not delay another.
  if(kind==='join'){let cursor=0;const worker=async()=>{while(cursor<jobs.length)await notify(jobs[cursor++]);};await Promise.all(Array.from({length:Math.min(4,jobs.length)},worker));}
  else for(const job of jobs)await notify(job);
  return sent;
 }
 return {register,handle,setAll:(r,on)=>set(r,'all',on),activeCount:()=>[...settings.keys()].filter(isEnabled).length};
}
module.exports={createMembership};
