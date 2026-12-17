import assert from 'node:assert/strict'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {createHub} from './server.mjs'
import {executeCodex,approvalSpec,approvalResponse} from './codex.mjs'

async function withHub(run,check,options){
 const server=createHub('test',['Codex'],run,options)
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const url='http://127.0.0.1:'+server.address().port
 const api=async(path='/jobs',body,authorized=true)=>{
  const r=await fetch(url+path,{method:body===undefined?'GET':'POST',headers:authorized?{Authorization:'Bearer test'}:{},body:JSON.stringify(body)})
  return {status:r.status,data:await r.json()}
 }
 const job=async()=> (await api()).data.jobs[0]
 const until=async(predicate)=>{
  for(let n=0;n<100;n++){const j=await job();if(predicate(j))return j;await delay(20)}
  throw Error('等待状态超时')
 }
 try{await check({api,job,until})}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
}
const command=approvalSpec('item/commandExecution/requestApproval',{command:'echo test',reason:'test'})
await withHub(async(e,p,s,c)=>{const r=await c.request(command);return r.action},async({api,job,until})=>{
 await api('/jobs',{engine:'Codex',prompt:'test'})
 const j=await until(j=>j.state==='等待审批')
 assert.equal(j.requests[0].details.command,'echo test')
 assert.equal(j.queue,undefined)
 const path='/jobs/'+j.id+'/requests/'+j.requests[0].id
 assert.equal((await api(path,{action:'allow'},false)).status,401)
 assert.equal((await api(path,{action:'allowForever'})).status,400)
 assert.equal((await api('/jobs/wrong/requests/'+j.requests[0].id,{action:'allow'})).status,404)
 const replies=await Promise.all([api(path,{action:'allow',permissions:{network:true}}),api(path,{action:'allow'})])
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
 const done=await until(j=>j.state==='已完成')
 assert.equal(done.answer,'allow')
 assert.equal(done.requests[0].decision,'允许本次')
})
for(const stop of [true,false])await withHub(async(e,p,s,c)=>{await c.request(command);return 'must not run'},async({api,until})=>{
 await api('/jobs',{engine:'Codex',prompt:'wait'})
 const j=await until(j=>j.state==='等待审批')
 if(stop)await api('/stop/'+j.id,{})
 const done=await until(j=>j.state===(stop?'已停止':'超时'))
 assert.equal(done.requests[0].status,'已失效')
 assert.equal((await api('/jobs/'+j.id+'/requests/'+j.requests[0].id,{action:'allow'})).status,409)
},{timeoutMs:stop?10000:200})
await withHub(async(e,p,s,c)=>{await c.request(command);return 'ok'},async({api,until})=>{
 for(let i=0;i<3;i++)assert.equal((await api('/jobs',{engine:'Codex',prompt:'wait'})).status,202)
 await until(j=>j.state==='等待审批')
 assert.equal((await api('/jobs',{engine:'Codex',prompt:'fourth'})).status,429)
})
const permissions={fileSystem:{write:['C:/project']},network:{enabled:true}}
assert.deepEqual(approvalResponse('item/permissions/requestApproval',{permissions},{action:'allow'}),{permissions,scope:'turn'})
assert.deepEqual(approvalResponse('item/permissions/requestApproval',{permissions},{action:'deny'}),{permissions:{},scope:'turn'})
assert.equal(approvalResponse('item/fileChange/requestApproval',{}, {action:'deny'}).decision,'decline')
assert.equal(approvalResponse('execCommandApproval',{}, {action:'deny'}).decision.denied.rejection.includes('拒绝'),true)
assert.equal(approvalSpec('unrecognized',{}),null)
const input=approvalSpec('item/tool/requestUserInput',{questions:[{id:'password',question:'test secret',isSecret:true}]})
await withHub(async(e,p,s,c)=>{const r=await c.request(input);assert.equal(r.values.password,'test-only-secret');return '收到回复'},async({api,until})=>{
 await api('/jobs',{engine:'Codex',prompt:'input'})
 const j=await until(j=>j.state==='等待审批')
 const path='/jobs/'+j.id+'/requests/'+j.requests[0].id
 assert.equal((await api(path,{action:'submit',values:{}})).status,400)
 assert.equal((await api(path,{action:'submit',values:{password:'test-only-secret'}})).status,200)
 const done=await until(j=>j.state==='已完成')
 assert.equal(JSON.stringify(done).includes('test-only-secret'),false)
})
for(const mode of ['allow','deny','unknown'])await withHub((e,p,s,c)=>executeCodex(p,s,c,{bin:process.execPath,args:[fileURLToPath(new URL('./test/agent-fixture.mjs',import.meta.url)),mode]}),async({api,until})=>{
 await api('/jobs',{engine:'Codex',prompt:'protocol'})
 if(mode==='unknown'){
  const j=await until(j=>j.state==='失败')
  assert.match(j.answer,/尚未适配/)
 }else{
  const j=await until(j=>j.state==='等待审批')
  await api('/jobs/'+j.id+'/requests/'+j.requests[0].id,{action:mode})
  const done=await until(j=>j.state==='已完成')
  assert.match(done.answer,mode==='allow'?/accept/:/decline/)
 }
})
await withHub((e,p,s,c)=>executeCodex(p,s,c,{bin:process.execPath,args:[fileURLToPath(new URL('./test/agent-fixture.mjs',import.meta.url)),'allow','gpt-test']}),async({api,until})=>{
 await api('/jobs',{engine:'Codex',prompt:'selected model',model:'gpt-test'})
 const j=await until(j=>j.state==='等待审批')
 await api('/jobs/'+j.id+'/requests/'+j.requests[0].id,{action:'allow'})
 await until(j=>j.state==='已完成')
},{desktopRequest:async(method)=>({data:[{model:'gpt-test',displayName:'GPT Test'}]})})
const form=approvalSpec('mcpServer/elicitation/request',{mode:'form',serverName:'test',message:'test',requestedSchema:{type:'object',properties:{confirm:{type:'boolean'}},required:['confirm']}})
assert.equal(form.actions[0].needsInput,true)
assert.equal(approvalResponse('mcpServer/elicitation/request',{mode:'form'},{action:'allow',values:{confirm:false}}).content.confirm,false)
const unsupported=approvalSpec('mcpServer/elicitation/request',{mode:'form',serverName:'test',requestedSchema:{type:'object',properties:{nested:{type:'object'}}}})
assert.equal(unsupported.actions.some(a=>a.id==='allow'),false)
console.log('PASS approval authentication, routing, replay, cancel, timeout, concurrency, input privacy, protocol approve/deny, unsupported requests, MCP forms')
