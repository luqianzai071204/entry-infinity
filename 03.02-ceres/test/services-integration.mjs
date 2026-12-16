import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID,createHash,scryptSync,randomBytes} from 'node:crypto';
import http from 'node:http';
import {spawn} from 'node:child_process';
import net from 'node:net';
const root=process.argv[2],dir=fs.mkdtempSync(path.join(os.tmpdir(),'ei-services-qa-'));
const ids=[randomUUID(),randomUUID(),randomUUID()],keys=ids.map(()=>randomUUID());
const auth={version:1,sessionSecret:randomUUID(),users:ids.map((uid,i)=>({uid,username:'qa-'+uid,role:i===2?'viewer':'user',sessionVersion:0,tokenHash:createHash('sha256').update(keys[i]).digest('hex')}))};
const password=randomUUID(),salt=randomBytes(16);
auth.users[0].password={algo:'scrypt',N:16384,r:8,p:1,keylen:64,salt:salt.toString('base64'),hash:scryptSync(password,salt,64).toString('base64')};
fs.writeFileSync(path.join(dir,'auth.json'),JSON.stringify(auth));
const listener=net.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));const port=listener.address().port;await new Promise(r=>listener.close(r));
const proc=spawn(process.execPath,[root+'/server/server.mjs'],{env:{PATH:'/usr/bin:/bin',HOME:dir,EI_HOST:'127.0.0.1',EI_PORT:String(port),EI_DATA_DIR:dir,EI_LIBRARY_DIR:dir+'/library'},stdio:'ignore'});
const base='http://127.0.0.1:'+port;
async function req(route,i=0,method='GET',body){return fetch(base+route,{method,headers:{Authorization:'Bearer '+keys[i],...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});}
try{
 for(let i=0;i<80;i++){try{if((await fetch(base+'/healthz')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 let r=await req('/api/memos',0,'POST',{content:'QA '+ids[0]+' 私人随笔'});assert.equal(r.status,201,await r.clone().text());const memo=(await r.json()).memo;
 const id=memo.name.split('/')[1];assert.ok(id);
 const list=await(await req('/api/memos')).json();assert.ok(list.memos.some(x=>x.name===memo.name));
 const other=await(await req('/api/memos',1)).json();assert.ok(!other.memos.some(x=>x.name===memo.name));
 assert.equal((await req('/api/memos/'+id,1,'PATCH',{content:'cross-account'})).status,503);
 assert.equal((await req('/api/memos/'+id,0,'PATCH',{content:'QA edited '+ids[0]})).status,200);
 assert.equal((await(await req('/api/memos?q='+ids[0])).json()).memos.length,1);
 assert.equal((await req('/api/memos',2,'POST',{content:'viewer'})).status,403);
 assert.equal((await req('/api/ntfy',0,'POST',{message:'QA '+ids[0]})).status,201);
 const notifications=await(await req('/api/ntfy')).json();assert.ok(notifications.messages.some(x=>x.message==='QA '+ids[0]));
 const otherNotifications=await(await req('/api/ntfy',1)).json();assert.ok(!otherNotifications.messages.some(x=>x.message==='QA '+ids[0]));
 assert.equal((await req('/ntfy/'+notifications.topic+'/json?poll=1',1)).status,404);
 assert.equal((await req('/ntfy/ei-alerts/json?poll=1')).status,404);
 assert.equal((await req('/ntfy/'+notifications.topic+'/json?poll=1')).status,200);
 assert.equal((await req('/ntfy/'+notifications.topic+'/auth')).status,200);
 const basic='Basic '+Buffer.from(auth.users[0].username+':'+password).toString('base64');
 assert.equal((await fetch(base+'/ntfy/'+notifications.topic+'/auth',{headers:{Authorization:basic,'X-Forwarded-Proto':'https'}})).status,200);
 const ws=await new Promise((resolve,reject)=>{
  const request=http.request(base+'/ntfy/'+notifications.topic+'/ws',{headers:{Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Key':randomBytes(16).toString('base64'),'Sec-WebSocket-Version':'13',Authorization:basic,'X-Forwarded-Proto':'https'}});
  request.on('upgrade',(r,socket)=>resolve(socket));request.on('response',r=>reject(Error('WS response '+r.statusCode)));request.on('error',reject);request.setTimeout(8000,()=>request.destroy(Error('WS timed out')));request.end();
 });
 const closed=new Promise(resolve=>ws.once('close',resolve));ws.on('data',()=>{});
 assert.equal((await req('/api/memos/'+id,0,'DELETE')).status,200);
 auth.users[0].disabled=true;fs.writeFileSync(path.join(dir,'auth.json'),JSON.stringify(auth));
 await Promise.race([closed,new Promise((_,reject)=>setTimeout(()=>reject(Error('Revoked websocket stayed open')),5000))]);
 assert.equal((await req('/api/memos')).status,401);assert.equal((await req('/api/ntfy')).status,401);
 console.log('Live Memos CRUD/search, two-user isolation, viewer restrictions, ntfy publish/poll/native gateway, and site revocation passed.');
}finally{proc.kill('SIGTERM');await new Promise(r=>{proc.once('exit',r);setTimeout(r,4000).unref();});fs.rmSync(dir,{recursive:true,force:true});}
