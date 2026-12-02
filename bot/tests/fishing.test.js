'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core'),{createGameAccounts}=require('../game/accounts');
const {FISH,WEIGHTS,RODS,BAITS,POTIONS,roll,registerFishing,renderCard}=require('../game/fishing');
test('fishing catalog has all 50 assets and 18 shop items',()=>{
 assert.equal(FISH.length,50);assert.deepEqual([0,1,2,3,4,5].map(i=>FISH.filter(f=>f.tier===i).length),[15,12,10,7,4,2]);assert.equal(WEIGHTS.reduce((a,b)=>a+b),100);assert.deepEqual([RODS.length,BAITS.length,POTIONS.length],[5,10,3]);
 for(const f of FISH)assert.ok(fs.statSync(path.join(__dirname,'../assets/fishing/fish',f.file)).size>0,f.file);
 assert.equal(roll(()=>0).tier,0);assert.equal(roll(()=>.999999).tier,5);
});
test('fishing catches, equipment, purchase, cooldown, sale and restart use existing balances',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-fish-')),out=[];let now=100000,log=1000;
 try{
  const setup=()=>{const a=createGameAccounts({dir,now:()=>now}),core=createCore({send:async(r,t)=>out.push(t)});a.register(core);registerFishing(core,{get:a.get,mutate:a.mutateFishing,now:()=>now,random:()=>0});return {a,core};};
  let {a,core}=setup();
  const cmd=(text,l=String(++log),r='1000')=>core.handle({roomId:r,userId:'3000',text,msg:{room:{isOpenChat:true},sender:{name:'회원'},message:{logId:l}}});
  await cmd('!낚시');assert.match(out.at(-1),/게임가입/);
  await cmd('!게임가입');await cmd('!낚시대구매 강철 낚시대');await cmd('!낚시대장착 강철 낚시대');await cmd('!구매 지렁이 10');await cmd('!미끼장착 지렁이');await cmd('!구매 행운 물약');await cmd('!물약사용 행운 물약');
  assert.equal(a.get('1000','3000').coins,3700);
  const req='987654321';await cmd('!어망',req);let x=a.get('1000','3000');assert.equal(x.inventory.fish1.quantity,10);assert.equal(x.inventory.fish1.totalValue,800);assert.equal(x.inventory.bait0,undefined);assert.equal(x.fishing.potion,null);assert.equal(Object.keys(x.fishing.discovered).length,1);
  await cmd('!낚시');assert.match(out.at(-1),/쿨타임/);await cmd('!물고기도감');assert.match(out.at(-1),/1 \/ 50종/);assert.match(out.at(-1),/\u200b{1200}/);
  ({a,core}=setup());now+=31000;await cmd('!어망',req);assert.equal(a.get('1000','3000').inventory.fish1.quantity,10);
  await cmd('!물고기판매 붕어 3');assert.equal(a.get('1000','3000').coins,3940);
  await cmd('!물고기판매 전체');x=a.get('1000','3000');assert.equal(x.coins,4500);assert.equal(x.inventory.fish1,undefined);assert.equal(x.fishing.discovered[1],true);
  await cmd('!낚시',undefined,'2000');assert.equal(a.get('2000','3000'),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('uploaded card and fish render into a dynamic PNG',async()=>{
 const f={...FISH[27],size:42.8,value:4280,rod:'황금 낚시대',bait:'고급 새우'};
 const b=await renderCard(f,17);assert.ok(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));assert.equal(b.readUInt32BE(16),864);assert.equal(b.readUInt32BE(20),630);
});

test('fishing card actually paints Korean names, numbers and equipment text',async()=>{
 const {PNG}=require('pngjs');
 const f={...FISH[27],size:42.8,value:4280,rod:'황금 낚시대',bait:'고급 새우'};
 const a=PNG.sync.read(await renderCard(f,17));
 const b=PNG.sync.read(await renderCard({...f,name:'만새기',size:83.2,value:9270,rod:'기본 낚시대',bait:'지렁이'},17));
 // Only dynamic text changes: the source fish, tier frame, progress and panels remain identical.
 for(const [label,x0,y0,x1,y1] of [['name',399,232,780,301],['size',540,324,775,360],['price',540,371,785,409],['rod',185,481,425,513],['bait',621,481,795,513]]){
  let changed=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
   const i=(y*a.width+x)*4;
   if(Math.abs(a.data[i]-b.data[i])+Math.abs(a.data[i+1]-b.data[i+1])+Math.abs(a.data[i+2]-b.data[i+2])>24)changed++;
  }
  assert.ok(changed>20,label+' text is missing or unchanged');
 }
});
