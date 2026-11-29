'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createProfileRoster}=require('../manage/profile-roster');
test('roster falls back to complete live MEMLIST and avoids repeated primary failures',async()=>{
 let primary=0,alternate=0;const rows=[{id:'3000',name:'회원',ptp:3,pli:'4000'}],client={connected:true,_cacheMembers(){},_carriage:{chatOnRoom:async()=>{primary++;return {status:0,body:{}};},memList:async()=>{alternate++;return {status:0,body:{members:rows}};}}};
 const r=createProfileRoster(client);
 assert.deepEqual(await r.fetch('1000'),rows);assert.deepEqual(await r.fetch('1000'),rows);assert.equal(primary,1);assert.equal(alternate,2);
});
test('rate-limit response does not trigger extra request; incomplete roster rejected',async()=>{
 let calls=0;const client={connected:true,_cacheMembers(){throw Error('must not cache');},_carriage:{chatOnRoom:async()=>({status:-401,body:{}}),memList:async()=>{calls++;return {status:0,body:{memberIds:['3000']}};}}};
 const r=createProfileRoster(client);
 await assert.rejects(r.fetch('1000'),/CHATONROOM:status:-401/);assert.equal(calls,0);
 client._carriage.chatOnRoom=async()=>({status:0,body:{}});
 await assert.rejects(r.fetch('1000'),/MEMLIST:profiles-incomplete/);assert.equal(calls,1);
});
