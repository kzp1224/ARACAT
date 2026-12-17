import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,symlink,open} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createHub} from './server.mjs'
import {publicDeepSeekEvent} from './deepseek.mjs'
import {downloadId} from './files.mjs'

test('DeepSeek deliveries download through existing tickets with scope, persistence and path checks',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'aracat-deliveries-')),outputDir=join(dir,'outputs'),storeFile=join(dir,'sessions.json')
  const doc=join(dir,'测试3.docx'),empty=join(dir,'测试2.docx'),privateFile=join(dir,'private.txt'),linked=join(dir,'link','private.txt'),large=join(dir,'large.bin')
  await mkdir(outputDir);await mkdir(join(dir,'source'))
  const bytes=Buffer.from([80,75,3,4,0,255,1,2,3])
  await writeFile(doc,bytes);await writeFile(empty,'');await writeFile(privateFile,'not delivered')
  await writeFile(join(dir,'source','private.txt'),'symlink target');await symlink(join(dir,'source'),join(dir,'link'),'junction')
  const handle=await open(large,'w');await handle.truncate(100*1024*1024+1);await handle.close()
  const item=publicDeepSeekEvent({type:'deliverables/presented',seq:7,data:{files:[doc,empty,linked,large].map(path=>({path}))}})
  let server,base
  const api=(path,body)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify(body)})
  async function start(history=[]){
    server=createHub('test',['Codex','DeepSeek Harness'],async()=>'',{outputDir,storeFile,history})
    server.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port
  }
  async function stop(){server.closeAllConnections();await new Promise(r=>server.close(r));server=null}
  try{
    await start([{id:'delivery',engine:'DeepSeek Harness',prompt:'Send documents',state:'已完成',answer:'Sent',items:[item]}])
    const {sessions}=await (await api('/sessions')).json(),sessionId=sessions[0].id
    assert.equal((await fetch(base+'/files?sessionId='+sessionId)).status,401)
    assert.deepEqual((await (await api('/files')).json()).files,[],'no unscoped external files')
    const {files}=await (await api('/files?sessionId='+sessionId)).json()
    assert.deepEqual(files.map(f=>f.name).sort(),['测试2.docx','测试3.docx'])
    assert.ok(files.every(f=>!('path' in f)))
    const id=downloadId(doc)
    assert.notEqual((await api('/files/ticket',{id,sessionId:'wrong'})).status,200)
    assert.notEqual((await api('/files/ticket',{id:downloadId(privateFile),sessionId,path:privateFile})).status,200)
    const {url}=await (await api('/files/ticket',{id,sessionId})).json()
    let response=await fetch(base+url)
    assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/wordprocessingml/)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)
    assert.equal((await fetch(base+url)).status,200,'native downloader retries the ticket')
    const emptyTicket=await (await api('/files/ticket',{id:downloadId(empty),sessionId})).json()
    response=await fetch(base+emptyTicket.url);assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0)
    await writeFile(doc,'changed');assert.equal((await fetch(base+url)).status,404)
    await stop();await start()
    const restored=await (await api('/files?sessionId='+sessionId)).json()
    assert.equal(restored.files.find(f=>f.id===id).size,7,'durable delivery allowlist survives restart')
    const renewed=await (await api('/files/ticket',{id,sessionId})).json()
    assert.equal(await (await fetch(base+renewed.url)).text(),'changed')
  }finally{if(server)await stop();await rm(dir,{recursive:true,force:true})}
})
