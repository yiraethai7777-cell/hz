'use strict';
const fs=require('node:fs'),path=require('node:path');
const {startKakao}=require('./bot/kakao');
const {connectDatabase}=require('./bot/database');
const authPath=process.env.KAKAO_AUTH_PATH||'/app/data/auth.json';
async function main(){
 if(process.env.KAKAO_AUTH_B64){fs.mkdirSync(path.dirname(authPath),{recursive:true});const content=Buffer.from(process.env.KAKAO_AUTH_B64,'base64');JSON.parse(content.toString('utf8'));fs.writeFileSync(authPath,content,{mode:0o600});}
 const dataDir=process.env.BOT_DATA_DIR;
 if(!dataDir||!process.env.BOT_DATABASE_NAME||!process.env.BOT_DB_TABLE_PREFIX)throw Error('Bot storage configuration required');
 const database=await connectDatabase({dir:dataDir,url:process.env.BOT_DATABASE_URL,expectedDatabase:process.env.BOT_DATABASE_NAME,tablePrefix:process.env.BOT_DB_TABLE_PREFIX});
 await startKakao({authPath,dataDir,database,website:process.env.BOT_WEBSITE||'제작 예정',roomList:process.env.BOT_TEST_ROOMS});
}
main().catch(e=>{console.error('[BOT] startup failed',e?.name||'Error');process.exit(1);});
