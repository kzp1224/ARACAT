import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {createHub} from './server.mjs'

const dir=mkdtempSync(join(tmpdir(),'aracat-models-'))
const modelPages=[]
const runs=[]
const desktopRequest=async(method,params)=>{
  assert.equal(method,'model/list')
  modelPages.push(params)
  if(!params.cursor)return {data:[
    {model:'gpt-test-a',displayName:'Test A',isDefault:true},
    {model:'gpt-hidden',displayName:'Hidden',hidden:true},
    {model:'gpt-test-b',displayName:'Test B'}
  ],nextCursor:'page-2'}
  return {data:[{model:'gpt-test-c',displayName:'Test C'}],nextCursor:null}
}
const server=createHub('test',['Codex'],async(engine,prompt,signal,context)=>{
  runs.push({engine,prompt,model:context.model})
  context.thread({id:'thread-'+runs.length,cwd:process.cwd(),model:context.model})
  return 'done'
},{desktopRequest,storeFile:join(dir,'sessions.json')})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const base='http://127.0.0.1:'+server.address().port
const api=async(path,body)=>{
  const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify(body)})
  return {status:response.status,data:await response.json()}
}
async function until(test){
  for(let n=0;n<100;n++){
    const {data}=await api('/jobs')
    const result=test(data.jobs)
    if(result)return result
    await delay(10)
  }
  throw Error('模型选择任务未完成')
}
try{
  const catalog=await api('/models')
  assert.equal(catalog.status,200)
  assert.deepEqual(catalog.data.models.map(m=>m.id),['gpt-test-a','gpt-test-b','gpt-test-c'])
  assert.equal(catalog.data.models[0].default,true)
  assert.deepEqual(modelPages.map(p=>p.cursor||null),[null,'page-2'])

  const rejected=await api('/jobs',{engine:'Codex',prompt:'invalid',model:'not-listed'})
  assert.equal(rejected.status,400)

  const created=await api('/jobs',{engine:'Codex',prompt:'first',model:'gpt-test-c'})
  assert.equal(created.status,202)
  await until(jobs=>jobs.find(j=>j.id===created.data.id&&j.state==='已完成'))
  assert.equal(runs.at(-1).model,'gpt-test-c')
  let sessions=(await api('/sessions')).data.sessions
  const session=sessions.find(s=>s.id===created.data.sessionId)
  assert.equal(session.selectedModel,'gpt-test-c')
  assert.equal(session.model,'gpt-test-c')

  const next=await api('/sessions/'+session.id+'/messages',{engine:'Codex',prompt:'switch',model:'gpt-test-b'})
  assert.equal(next.status,202)
  await until(jobs=>jobs.find(j=>j.id===next.data.id&&j.state==='已完成'))
  assert.equal(runs.at(-1).model,'gpt-test-b')
  sessions=(await api('/sessions')).data.sessions
  assert.equal(sessions.find(s=>s.id===session.id).selectedModel,'gpt-test-b')
  console.log('PASS model catalog, pagination, validation, new session and session model switching')
}finally{
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  rmSync(dir,{recursive:true,force:true})
}
