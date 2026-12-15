import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {createHub} from './server.mjs'
import {relay,signature} from './native-hook.mjs'
import {randomUUID} from 'node:crypto'

const thread={id:'test-thread',cwd:process.cwd(),name:'原生测试'}
const desktopRequest=async method=>method==='thread/list'?{data:[thread]}:method==='thread/read'?{thread}:{data:[]}
const server=createHub('mobile',['Codex'],undefined,{desktopRequest,nativeKey:'test-only',nativeTimeout:800})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const port=server.address().port
const api=async(path,data,key='mobile')=>{
 const r=await fetch('http://127.0.0.1:'+port+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+key},body:JSON.stringify(data)})
 return {status:r.status,...await r.json()}
}
const event={session_id:thread.id,cwd:thread.cwd,turn_id:'t1',hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'echo sample'}}
const ask=(overrides={},key='test-only')=>relay({...event,...overrides},key,port)
try{
 await api('/desktop')
 const {session}=await api('/desktop',{threadId:thread.id})
 const url='/sessions/'+session.id
 assert.equal(await ask(),undefined)
 await api('/sessions?view='+session.id)
 assert.equal(await ask({session_id:'wrong'}),undefined)
 assert.equal(await ask({cwd:'wrong'}),undefined)
 assert.equal(await ask({},'wrong-key'),undefined)
 assert.equal(await ask({tool_name:'unknown'}),undefined)
 const body=JSON.stringify({at:Date.now(),nonce:randomUUID(),event})
 const controller=new AbortController()
 const submit=signal=>fetch('http://127.0.0.1:'+port+'/local/permission',{
   method:'POST',signal,body,headers:{'X-Aupaat-Signature':signature('test-only',body)}
 })
 const disconnected=submit(controller.signal).catch(e=>e.name)
 let stale
 for(let i=0;i<30&&!stale;i++){await sleep(10);stale=(await api(url)).nativeJobs[0]}
 assert.ok(stale)
 assert.deepEqual(await (await submit()).json(),{})
 controller.abort()
 assert.equal(await disconnected,'AbortError')
 for(let i=0;i<30&&(await api(url)).nativeJobs.length;i++)await sleep(10)
 assert.equal((await api(url)).nativeJobs.length,0)
 assert.notEqual((await api('/jobs/'+stale.id+'/requests/'+stale.requests[0].id,{action:'allow'})).status,200)
 for(const action of ['deny','allow']){
   const answer=ask({tool_name:action==='allow'?'apply_patch':'Bash'})
   let job
   for(let i=0;i<30&&!job;i++){await sleep(10);job=(await api(url)).nativeJobs[0]}
   assert.equal(job.turnId,'t1')
   assert.equal(job.requests[0].details.input.command,'echo sample')
   assert.equal((await api('/sessions')).sessions[0].state,'等待审批')
   const path='/jobs/'+job.id+'/requests/'+job.requests[0].id
   assert.equal((await api(path,{action},'wrong')).status,401)
   assert.equal((await api(path,{action:'allowAlways'})).status,400)
   const responses=await Promise.all([api(path,{action}),api(path,{action})])
   assert.equal(responses.filter(x=>x.status===200).length,1)
   assert.equal((await answer).hookSpecificOutput.decision.behavior,action)
   assert.equal((await api(url)).nativeJobs.length,0)
 }
 assert.equal(await ask(),undefined)
 assert.equal((await api(url)).nativeJobs.length,0)
 assert.equal((await api('/jobs')).jobs.length,0)
 console.log('PASS native relay, scope, signature, one decision, timeout, no job pollution')
}finally{server.close()}
