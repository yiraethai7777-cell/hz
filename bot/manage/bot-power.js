'use strict';
const fs=require('node:fs'),path=require('node:path');
const {format}=require('../core');
const id=v=>typeof v==='string'&&/^[1-9]\d*$/.test(v)?v:'';
const exactId=v=>typeof v==='number'&&!Number.isSafeInteger(v)?'':id(String(v??''));
function createBotPower({dir,botId=()=>'',onPersist=()=>{},onChange=()=>{},audit=null}={}){
 const file=dir?path.join(dir,'bot-power.json'):null,active=new Set();
 if(file){fs.mkdirSync(dir,{recursive:true,mode:0o700});try{
  const state=JSON.parse(fs.readFileSync(file,'utf8'));
  // The old format stored OFF rooms only. No explicit ON state can be inferred.
  if(Array.isArray(state)){if(state.some(r=>!id(r)))throw Error('invalid power settings');}
  else{if(state?.version!==2||!Array.isArray(state.enabled)||state.enabled.some(r=>!id(r)))throw Error('invalid power settings');for(const r of state.enabled)active.add(r);}
 }catch(e){if(e.code!=='ENOENT')throw e;}}
 const enabled=r=>!!id(r)&&active.has(r);
 const isBot=u=>!!id(u)&&u===id(botId());
 const canHandle=e=>enabled(e.roomId)||(isBot(e.userId)&&!!id(e.roomId)&&/^!봇(?:켜기|끄기)\s*$/u.test(String(e.text??'').trim()));
 function set(r,on){
  if(!id(r)||enabled(r)===on)return;
  const next=new Set(active);if(on)next.add(r);else next.delete(r);
  if(file){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify({version:2,enabled:[...next]}),{mode:0o600});fs.renameSync(tmp,file);onPersist('bot-power.json');}
  active.clear();for(const key of next)active.add(key);onChange(r,on);
 }
 function departed(roomId){
  const r=id(roomId);if(!enabled(r))return false;
  set(r,false);return true;
 }
 function memberDeparted(event){
  const r=exactId(event?.room?.id??event?.chatId);
  const ids=[...(Array.isArray(event?.member?.ids)?event.member.ids:[]),...(Array.isArray(event?.members)?event.members.map(m=>m?.id):[])];
  if(!r||!ids.some(u=>isBot(exactId(u))))return false;
  return departed(r);
 }
 function register(core){for(const [name,on] of [['봇켜기',true],['봇끄기',false]])core.register({name,section:'BOT',description:'현재 방 봇 '+(on?'활성화':'비활성화')+' (봇 계정 전용)',execute:e=>{
  if(!isBot(e.userId))return format('ADMIN','봇 계정만 사용할 수 있습니다.');
  if(!id(e.roomId)||e.msg?.room?.isOpenChat!==true)return format('ADMIN','오픈채팅방에서만 사용할 수 있습니다.');
  if(e.args.length)return format('ADMIN','사용법 : !'+name);
  const unchanged=enabled(e.roomId)===on;set(e.roomId,on);
  if(!unchanged)audit?.record({roomId:e.roomId,actorId:e.userId,actorName:e.msg?.sender?.name,targetName:'현재 채팅방',command:'!'+name,result:'봇 '+(on?'ON':'OFF')});
  return format('SYSTEM',unchanged?'이미 봇이 '+(on?'켜져':'꺼져')+' 있습니다.':'현재 채팅방의 봇을 '+(on?'켰습니다.':'껐습니다.'));
 }});}
 return {enabled,isBot,canHandle,register,departed,memberDeparted};
}
module.exports={createBotPower};
