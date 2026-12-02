'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {format,fold}=require('../core');
const TIERS=['일반','고급','희귀','영웅','전설','신화'];
const KEYS=['common','uncommon','rare','epic','legendary','mythic'];
const COLORS=['#cbd5e1','#43ed91','#48c7ff','#cc79ff','#ffd56a','#ff626b'];
const WEIGHTS=[50,25,15,7,2.5,.5];
const GROUPS=[
 ['붕어:crucian_carp','잉어:carp','미꾸라지:loach','메기:catfish','송사리:medaka','피라미:pale_chub','멸치:anchovy','정어리:sardine','고등어:mackerel','꽁치:saury','전어:gizzard_shad','갈치:cutlassfish','청어:herring','조기:yellow_croaker','망둥어:goby'],
 ['광어:flounder','우럭:rockfish','농어:sea_bass','연어:salmon','무지개송어:rainbow_trout','감성돔:black_porgy','참돔:red_seabream','방어:yellowtail','장어:eel','복어:pufferfish','흰동가리:clownfish','블루탱:blue_tang'],
 ['참다랑어:bluefin_tuna','황새치:swordfish','돛새치:sailfish','만새기:mahi_mahi','피라냐:piranha','철갑상어:sturgeon','아로와나:arowana','심해아귀:anglerfish','쏠배감펭:scorpionfish','개복치:ocean_sunfish'],
 ['백상아리:great_white_shark','귀상어:hammerhead_shark','고래상어:whale_shark','산갈치:oarfish','실러캔스:coelacanth','피라루쿠:arapaima','황금 아로와나:golden_arowana'],
 ['메갈로돈:megalodon','황금 용어:golden_dragonfish','심해의 군주:abyssal_lord','천상의 잉어:celestial_carp'],
 ['리바이어던:leviathan','창세의 청룡어:primordial_dragon']
];
let seq=0;
const FISH=GROUPS.flatMap((group,tier)=>group.map(s=>{const [name,slug]=s.split(':');const id=++seq;return {id,name,tier,file:String(id).padStart(2,'0')+'_'+slug+'.png'};}));
const SIZES=[[10,40],[15,80],[20,160],[80,600],[120,1500],[300,2500]];
const PRICES=[[80,220],[300,700],[1000,2500],[3500,8000],[12000,28000],[50000,100000]];
const RODS=['기본 낚시대','강철 낚시대','황금 낚시대','심해 낚시대','신화 낚시대'].map((name,i)=>({key:'rod'+i,name,category:'낚시대',price:[0,5000,20000,75000,250000][i],boost:[0,.12,.25,.45,.7][i]}));
const BAITS=['지렁이','옥수수','빵가루','새우','고급 새우','크릴','오징어','황금 미끼','심해 미끼','신화 미끼'].map((name,i)=>({key:'bait'+i,name,category:'미끼',price:[30,50,70,100,150,220,350,500,800,1500][i],boost:[.03,.05,.08,.11,.15,.20,.25,.35,.45,.6][i]}));
const POTIONS=['행운 물약','고급 행운 물약','최고급 행운 물약'].map((name,i)=>({key:'potion'+i,name,category:'물약',price:[1000,3000,8000][i],boost:[.15,.35,.65][i]}));
const ITEMS=[...RODS,...BAITS,...POTIONS],ASSETS=path.join(__dirname,'../assets/fishing');
const num=n=>n.toLocaleString('ko-KR');
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const normalized=s=>String(s).replace(/\s+/g,'');
const findItem=(s,list=ITEMS)=>list.find(x=>normalized(x.name)===normalized(s));
const findFish=s=>FISH.find(f=>normalized(f.name)===normalized(s)||String(f.id)===s);
const itemQty=(a,key)=>a.inventory?.[key]?.quantity||0;
const state=a=>{a.inventory??={};a.inventory.rod0??={name:RODS[0].name,category:'낚시대',quantity:1};return a.fishing??={discovered:{},rod:'rod0',bait:null,potion:null,lastAt:null};}
function stack(a,item,delta,value=0){
 a.inventory??={};const old=a.inventory[item.key]||{};
 const quantity=(old.quantity||0)+delta,totalValue=(old.totalValue||0)+value;
 if(!Number.isSafeInteger(quantity)||quantity<0||!Number.isSafeInteger(totalValue)||totalValue<0)throw Error('invalid inventory');
 if(!quantity)delete a.inventory[item.key];else a.inventory[item.key]={...old,name:item.name,category:item.category,quantity,...(item.category==='물고기'?{totalValue}: {})};
}
function roll(random,boost=0){
 const w=WEIGHTS.map((v,i)=>v*(i===0?1:1+boost*i));let n=random()*w.reduce((a,b)=>a+b,0),tier=5;
 for(let i=0;i<w.length;i++){n-=w[i];if(n<0){tier=i;break;}}
 const pool=FISH.filter(f=>f.tier===tier),fish=pool[Math.min(pool.length-1,Math.floor(random()*pool.length))];
 const [lo,hi]=SIZES[tier],[p,q]=PRICES[tier];
 return {...fish,size:Math.round((lo+random()*(hi-lo))*10)/10,value:Math.round(p+random()*(q-p))};
}
function collect(a,count,random,at,cooldown){
 const s=state(a);
 if(s.lastAt!=null&&at-s.lastAt<cooldown)return {error:'낚시 쿨타임 : '+Math.ceil((cooldown-at+s.lastAt)/1000)+'초'};
 const rod=RODS.find(x=>x.key===s.rod&&(x.key==='rod0'||itemQty(a,x.key)>0))||RODS[0];
 const catches=[];
 for(let i=0;i<count;i++){
  const bait=BAITS.find(x=>x.key===s.bait&&itemQty(a,x.key)>0);
  const potion=POTIONS.find(x=>x.key===s.potion?.key&&s.potion.remaining>0);
  const f=roll(random,rod.boost+(bait?.boost||0)+(potion?.boost||0));
  if(bait)stack(a,bait,-1);
  if(potion&&!--s.potion.remaining)s.potion=null;
  s.discovered??={};s.discovered[f.id]=true;
  stack(a,{key:'fish'+f.id,name:f.name,category:'물고기'},1,f.value);
  catches.push({...f,rod:rod.name,bait:bait?.name||'없음'});
 }
 s.lastAt=at;return {catches,discovered:Object.keys(s.discovered).length};
}
const caption=f=>'['+TIERS[f.tier]+'] '+f.name+' · '+f.size.toFixed(1)+'cm · '+num(f.value)+'코인';
// Resolve the installed Korean fonts explicitly in the deployed container.
const FONT_FAMILY='Noto Sans CJK KR';
let cardFontOptions;
function fishingFontOptions(Resvg){
 if(cardFontOptions)return cardFontOptions;
 const fontFiles=['Regular','Bold'].map(w=>'/usr/share/fonts/opentype/noto/NotoSansCJK-'+w+'.ttc').filter(p=>fs.existsSync(p));
 const font={loadSystemFonts:fontFiles.length===0,fontFiles,defaultFontFamily:FONT_FAMILY,sansSerifFamily:FONT_FAMILY};
 const {PNG}=require('pngjs');
 // Probe each text run on a transparent canvas in the actual runtime, not just the build.
 for(const sample of ['낚시 도감 물고기','123.4 cm 5%']){
  const probe='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="70"><text x="5" y="48" font-family="'+FONT_FAMILY+'" font-weight="700" font-size="32" fill="white">'+sample+'</text></svg>';
  const pixels=PNG.sync.read(new Resvg(probe,{font}).render().asPng()).data;
  let painted=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i]>80)painted++;
  if(painted<80)throw Error('Fishing card font render unavailable: '+sample);
 }
 return cardFontOptions=font;
}
async function renderCard(f,collected){
 const {Resvg}=require('@resvg/resvg-js');
 const base=await fs.promises.readFile(path.join(ASSETS,String(f.tier+1).padStart(2,'0')+'_'+KEYS[f.tier]+'.png'));
 const fish=await fs.promises.readFile(path.join(ASSETS,'fish',f.file));
 const uri=b=>'data:image/png;base64,'+b.toString('base64'),color=COLORS[f.tier],pct=Math.floor(collected*100/50);
 const tx=(x,y,size,t,fill='#f8fafc',weight=600)=>'<text x="'+x+'" y="'+y+'" font-family="Noto Sans CJK KR" font-size="'+size+'" font-weight="'+weight+'" fill="'+fill+'">'+esc(t)+'</text>';
 const rect=(x,y,w,h,fill,rx=0,stroke='none')=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="3"/>';
 // Use the uploaded tier card as the frame, replacing the sample data rather than showing stale sample numbers.
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="864" height="630" viewBox="0 0 1440 1050"><defs><linearGradient id="sea" x2="0%" y2="100%"><stop stop-color="#075b9f"/><stop offset="1" stop-color="#061c45"/></linearGradient></defs><image href="'+uri(base)+'" width="1440" height="1050" preserveAspectRatio="none"/>'
 +rect(104,269,511,440,'url(#sea)',42,color)+'<image href="'+uri(fish)+'" x="120" y="280" width="480" height="416" preserveAspectRatio="xMidYMid meet"/>'
 +rect(636,376,698,328,'#101b2d',14)+tx(666,480,f.name.length>8?65:85,f.name)+rect(666,516,637,3,color)+tx(678,590,45,'크기 :')+tx(905,590,50,f.size.toFixed(1)+'cm','#43b9ee')+tx(678,670,45,'판매가 :')+tx(905,670,47,num(f.value)+'코인','#ffe36c')
 +rect(299,744,420,115,'#101b2d',10)+tx(315,786,34,'사용한 낚시대')+tx(315,843,43,f.rod,'#ffe36c')
 +rect(1022,744,307,115,'#101b2d',10)+tx(1040,786,34,'사용한 미끼')+tx(1040,843,40,f.bait,'#d8a7ff')
 +rect(275,881,1063,115,'#101b2d',10)+tx(292,926,38,'도감 수집률 : '+collected+' / 50종',color)+rect(292,950,850,40,'#071326',20,color)+rect(297,955,840*pct/100,30,color,15)+tx(1165,986,39,pct+'%')+'</svg>';
 return new Resvg(svg,{font:fishingFontOptions(Resvg)}).render().asPng();
}
function registerFishing(core,{get,mutate,sendPhoto,canHandle=()=>true,now=Date.now,random=Math.random,cooldown=()=>30000,logger=console}={}){
 const message=s=>format('FISHING',s);
 const noArgs=e=>e.args.length===0;
 function read(e){return get(e.roomId,e.userId);}
 function change(e,fn){return mutate(e,fn);}
 async function fish(e,count){
  if(!noArgs(e))return message('사용법 : !'+(count===1?'낚시':'어망'));
  const out=change(e,a=>collect(a,count,random,now(),cooldown(e.roomId)));
  if(!out||typeof out==='string')return out;
  if(out.error)return message(out.error);
  const summary=message('낚시에 성공하였습니다!\n'+out.catches.map(caption).join('\n')+'\n도감 수집률 : '+out.discovered+' / 50종');
  if(count!==1||!sendPhoto)return count===1?summary:fold(message('어망으로 10마리를 잡았습니다.'),summary);
  let dir;
  try{
   const png=await renderCard(out.catches[0],out.discovered);
   if(!canHandle(e))return null;
   dir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'fish-card-'));
   const file=path.join(dir,'fishing.png');await fs.promises.writeFile(file,png);
   if(!canHandle(e))return null;
   const res=await sendPhoto(e.roomId,file,{filename:'fishing.png',mime:'image/png',timeoutMs:12000});
   if(!res?.complete||(typeof res.complete.status==='number'&&res.complete.status!==0))throw Error('image send not confirmed');
   return null;
  }catch(err){logger.error('[BOT] fishing card failed',err?.name||'Error');return canHandle(e)?summary:null;}
  finally{if(dir)await fs.promises.rm(dir,{recursive:true,force:true}).catch(()=>{});}
 }
 function book(e){if(!noArgs(e))return message('사용법 : !물고기도감');const a=read(e);if(!a)return message('먼저 !게임가입을 해주세요.');const d=a.fishing?.discovered||{},n=Object.keys(d).length;return fold(message('물고기 도감\n수집률 : '+n+' / 50종 ('+n*2+'%)'),TIERS.map((t,i)=>'[ '+t+' ]\n'+FISH.filter(f=>f.tier===i).map(f=>(d[f.id]?'✓ ':'□ ')+String(f.id).padStart(2,'0')+'. '+f.name).join('\n')).join('\n\n'));}
 function shop(e){if(!noArgs(e))return message('사용법 : !상점');return fold(message('낚시 상점'),['낚시대','미끼','물약'].map(c=>'[ '+c+' ]\n'+ITEMS.filter(x=>x.category===c).map(x=>x.name+' : '+num(x.price)+'코인').join('\n')).join('\n\n')+'\n\n!구매 이름 [수량]\n!낚시대구매 이름\n!낚시대장착 이름\n!미끼장착 이름\n!물약사용 이름');}
 function purchase(e,list=ITEMS){const args=[...e.args];let qty=1;if(args.length>1&&/^\d+$/.test(args.at(-1)))qty=Number(args.pop());const item=findItem(args.join(' '),list);
  if(!item||!Number.isSafeInteger(qty)||qty<1||qty>100||(item.category==='낚시대'&&qty!==1))return message('사용법 : !구매 아이템명 [수량]');
  return change(e,a=>{if(item.category==='낚시대'&&(item.key==='rod0'||itemQty(a,item.key)))return {error:'이미 보유한 낚시대입니다.'};const cost=item.price*qty;if(a.coins<cost)return {error:'보유 코인이 부족합니다.'};stack(a,item,qty);a.coins-=cost;return {text:message(item.name+' × '+qty+' 구매 완료\n남은 코인 : '+num(a.coins))};});
 }
 function equip(e,list,key){const name=e.args.join(' '),item=findItem(name,list);if(key==='bait'&&name==='해제')return change(e,a=>{state(a).bait=null;return {text:message('미끼 장착 해제')};});if(!item)return message('아이템 이름을 확인해 주세요.');
  return change(e,a=>{if(item.key!=='rod0'&&!itemQty(a,item.key))return {error:'보유하지 않은 아이템입니다.'};state(a)[key]=item.key;return {text:message(item.name+' 장착 완료')};});
 }
 function usePotion(e){const item=findItem(e.args.join(' '),POTIONS);if(!item)return message('사용법 : !물약사용 이름');return change(e,a=>{const s=state(a);if(s.potion?.remaining>0)return {error:'이미 사용 중인 물약이 있습니다.'};if(!itemQty(a,item.key))return {error:'보유하지 않은 물약입니다.'};stack(a,item,-1);s.potion={key:item.key,remaining:10};return {text:message(item.name+' 사용 완료 (다음 10마리까지)')};});}
 function sell(e){const args=[...e.args];const all=args.join(' ')==='전체';let count=1;if(!all&&args.length>1&&/^\d+$/.test(args.at(-1)))count=Number(args.pop());const f=all?null:findFish(args.join(' '));if(!all&&(!f||!Number.isSafeInteger(count)||count<1))return message('사용법 : !물고기판매 이름 [수량] / 전체');
  return change(e,a=>{let total=0,n=0;for(const x of all?FISH:[f]){const key='fish'+x.id,old=a.inventory?.[key];if(!old?.quantity){if(!all)return {error:'보유한 물고기가 없습니다.'};continue;}const q=all?old.quantity:count;if(q>old.quantity)return {error:'물고기 수량이 부족합니다.'};const v=q===old.quantity?old.totalValue:Number(BigInt(old.totalValue)*BigInt(q)/BigInt(old.quantity));total+=v;n+=q;if(!Number.isSafeInteger(total)||!Number.isSafeInteger(a.coins+total))return {error:'코인 한도를 초과합니다.'};stack(a,{key,name:x.name,category:'물고기'},-q,-v);}if(!n)return {error:'판매할 물고기가 없습니다.'};a.coins+=total;return {text:message(n+'마리 판매 완료\n판매 금액 : '+num(total)+'코인\n보유 코인 : '+num(a.coins))};});
 }
 const wrap=fn=>async e=>{if(e.msg?.room?.isOpenChat!==true||!canHandle(e))return null;const r=await fn(e);return r?.error?message(r.error):r?.text??r;};
 for(const [name,description,fn,hidden=false] of [
 ['낚시','물고기 1마리 낚기',e=>fish(e,1)],['어망','물고기 10마리 낚기',e=>fish(e,10)],['물고기도감','50종 수집 도감 (전체보기)',book],['상점','낚시대 5종 · 물약 3종 · 미끼 10종',shop],['구매','아이템 구매 (이름 [수량])',purchase],['낚시대구매','낚시대 구매 (이름)',e=>purchase(e,RODS)],['낚시대ㄱㅁ','낚시대 구매',e=>purchase(e,RODS),true],['낚시대장착','낚시대 장착',e=>equip(e,RODS,'rod')],['미끼장착','미끼 장착 / 해제',e=>equip(e,BAITS,'bait')],['물약사용','행운 물약 사용',usePotion],['물고기판매','물고기 판매 (이름 [수량] / 전체)',sell],['판매','물고기 판매',sell,true]
 ])core.register({name,description,hidden,section:'GAME',execute:wrap(fn)});
}
module.exports={FISH,TIERS,WEIGHTS,RODS,BAITS,POTIONS,roll,collect,registerFishing,renderCard};
