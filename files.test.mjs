import {createHub} from './server.mjs'
import {fileDownloads} from './files.mjs'
import {mkdtemp,writeFile,rm,symlink,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import assert from 'node:assert/strict'

const temp=await mkdtemp(join(tmpdir(),'aupaat-files-')),root=join(temp,'outputs')
await mkdir(root)
await writeFile(join(root,'测试.docx'),Buffer.from([80,75,3,4,0,255]))
await writeFile(join(temp,'private.txt'),'not shared')
await symlink(temp,join(root,'outside'),'junction')
const server=createHub('secret',['Codex'],async()=>'',{outputDir:root})
server.listen(0,'127.0.0.1');await once(server,'listening')
const base='http://127.0.0.1:'+server.address().port
const api=(path,data)=>fetch(base+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer secret'},body:data?JSON.stringify(data):undefined})
try{
  assert.equal((await fetch(base+'/files')).status,401)
  assert.equal((await fetch(base+'/files/ticket',{method:'POST',body:'{}'})).status,401)
  const {files}=await (await api('/files')).json()
  assert.equal(files.length,1);assert.equal(files[0].name,'测试.docx');assert.equal(files[0].path,undefined)
  const {url}=await (await api('/files/ticket',{id:files[0].id})).json()
  const response=await fetch(base+url)
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-disposition'),/UTF-8/)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from([80,75,3,4,0,255]))
  assert.equal((await fetch(base+url)).status,200,'WebView may fetch headers before native save')
  assert.equal((await fetch(base+'/downloads/'+'0'.repeat(48))).status,410)
  assert.notEqual((await api('/files/ticket',{id:'../private.txt'})).status,200)
  await writeFile(join(root,'测试.docx'),'changed')
  assert.equal((await fetch(base+url)).status,404,'old ticket cannot download changed content')
  const expired=fileDownloads(root,{ttl:-1})
  const expiredTicket=await expired.ticket((await expired.list())[0].id)
  let status;await expired.send(expiredTicket.url.split('/')[2].split('?')[0],{writeHead:s=>status=s,end:()=>{}})
  assert.equal(status,410)
  console.log('PASS file authentication, bytes, Unicode names, download retries, changed files, expiry and directory isolation')
}finally{await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true})}
