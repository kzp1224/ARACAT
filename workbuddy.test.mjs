import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {createHub,execute} from './server.mjs'
import {acpCwdFor,executeWorkBuddy,findWorkBuddyIDE,workbuddyApprovalSpec,workbuddyApprovalResponse} from './workbuddy.mjs'

const fixture=fileURLToPath(new URL('./test/workbuddy-fixture.mjs',import.meta.url))

const permissionParams={sessionId:'acp-session-1',toolCall:{toolCallId:'tool-1',title:'执行命令',kind:'execute',status:'pending',rawInput:{command:'echo test'}},options:[
  {optionId:'allow-once',name:'允许一次',kind:'allow_once'},
  {optionId:'allow-always',name:'始终允许',kind:'allow_always'},
  {optionId:'reject-once',name:'拒绝',kind:'reject_once'},
  {optionId:'reject-always',name:'始终拒绝',kind:'reject_always'}
]}
const spec=workbuddyApprovalSpec('session/request_permission',permissionParams)
assert.deepEqual(spec.actions.map(action=>action.id),['allow','deny','cancel'])
assert.equal(spec.kind,'command')
assert.deepEqual(workbuddyApprovalResponse(permissionParams,{action:'allow'}),{outcome:{outcome:'selected',optionId:'allow-once'}})
assert.deepEqual(workbuddyApprovalResponse(permissionParams,{action:'deny'}),{outcome:{outcome:'selected',optionId:'reject-once'}})
assert.deepEqual(workbuddyApprovalResponse(permissionParams,{action:'cancel'}),{outcome:{outcome:'cancelled'}})
const permanentOnly=workbuddyApprovalSpec('session/request_permission',{...permissionParams,options:[permissionParams.options[1]]})
assert.deepEqual(permanentOnly.actions.map(action=>action.id),['cancel'])
assert.ok(permanentOnly.note)
assert.deepEqual(workbuddyApprovalResponse({...permissionParams,options:[permissionParams.options[1]]},{action:'allow'}),{outcome:{outcome:'cancelled'}})
assert.equal(workbuddyApprovalSpec('fs/write_text_file',{}),null)

const previousBin=process.env.WORKBUDDY_IDE_BIN
const previousLegacyBin=process.env.WORKBUDDY_BIN
const previousPath=process.env.PATH
const launchDir=mkdtempSync(join(tmpdir(),'aracat-buddy-launch-'))
try{
  const fakeExe=join(launchDir,'buddy.exe')
  writeFileSync(fakeExe,'')
  process.env.WORKBUDDY_IDE_BIN=fakeExe
  const direct=findWorkBuddyIDE('C:/project')
  assert.equal(direct.bin,fakeExe)
  assert.deepEqual(direct.args,['--acp','C:/project'])
  delete process.env.WORKBUDDY_IDE_BIN
  process.env.PATH=launchDir
  const onPath=findWorkBuddyIDE('C:/project')
  assert.equal(onPath.bin,fakeExe)
  assert.deepEqual(onPath.args,['--acp','C:/project'])
  const cnDir=mkdtempSync(join(tmpdir(),'aracat-buddycn-'))
  try{
    const cnShim=join(cnDir,process.platform==='win32'?'buddycn.cmd':'buddycn')
    writeFileSync(cnShim,'')
    process.env.PATH=cnDir
    const cn=findWorkBuddyIDE('C:/project')
    assert.ok(cn,'应识别国内版 buddycn 命令')
    if(process.platform==='win32'){
      assert.equal(cn.bin,process.env.ComSpec||'cmd.exe')
      assert.equal(cn.windowsVerbatimArguments,true)
      assert.deepEqual(cn.args,['/d','/s','/c',`"call "${cnShim}" --acp "C:/project""`])
      assert.equal(cn.cli,cnShim)
    }else{
      assert.equal(cn.bin,cnShim)
    }
  }finally{
    rmSync(cnDir,{recursive:true,force:true})
    process.env.PATH=launchDir
  }
  if(process.platform==='win32'){
    const shim=join(launchDir,'buddy.cmd')
    writeFileSync(shim,'')
    process.env.WORKBUDDY_IDE_BIN=shim
    const wrapped=findWorkBuddyIDE('C:/project')
    assert.equal(wrapped.bin,process.env.ComSpec||'cmd.exe')
    assert.equal(wrapped.windowsVerbatimArguments,true)
    assert.deepEqual(wrapped.args,['/d','/s','/c',`"call "${shim}" --acp "C:/project""`])
    assert.equal(wrapped.cli,shim)
  }
  process.env.WORKBUDDY_IDE_BIN=fixture
  const script=findWorkBuddyIDE('C:/project')
  assert.equal(script.bin,process.execPath)
  assert.deepEqual(script.args,[fixture,'--acp','C:/project'])
  delete process.env.WORKBUDDY_IDE_BIN
  process.env.PATH=previousPath
  process.env.WORKBUDDY_BIN=fixture
  const legacy=findWorkBuddyIDE('C:/project')
  assert.ok(legacy===null||legacy.cli!==fixture,'旧 CLI 变量不应被当作 IDE 入口')
}finally{
  if(previousBin===undefined)delete process.env.WORKBUDDY_IDE_BIN
  else process.env.WORKBUDDY_IDE_BIN=previousBin
  if(previousLegacyBin===undefined)delete process.env.WORKBUDDY_BIN
  else process.env.WORKBUDDY_BIN=previousLegacyBin
  process.env.PATH=previousPath
  rmSync(launchDir,{recursive:true,force:true})
}

if(process.platform==='win32'){
  // 真实 cmd 外壳：验证带空格路径的 .cmd 能经 cmd /s /c 正确启动，不依赖 mock 的启动参数
  const dir=mkdtempSync(join(tmpdir(),'aracat buddy cn '))
  const previous=process.env.WORKBUDDY_IDE_BIN
  try{
    const shim=join(dir,'buddy cn.cmd')
    // 夹具复制到纯英文临时目录：cmd 以系统代码页读取 .cmd，非 ASCII 路径会乱码
    writeFileSync(join(dir,'workbuddy-fixture.mjs'),readFileSync(fixture))
    writeFileSync(shim,`@echo off\r\n"${process.execPath}" "%~dp0workbuddy-fixture.mjs" %*\r\n`)
    process.env.WORKBUDDY_IDE_BIN=shim
    const answer=await executeWorkBuddy('hello',new AbortController().signal,{
      session:{cwd:dir},
      output(){},
      item(){},
      request:async()=>({action:'allow'}),
      workbuddyIDESession(){}
    })
    assert.equal(answer,'回复：hello')
  }finally{
    if(previous===undefined)delete process.env.WORKBUDDY_IDE_BIN
    else process.env.WORKBUDDY_IDE_BIN=previous
    rmSync(dir,{recursive:true,force:true})
  }
}

{
  // IDE 端点 cwd 的大小写（VS Code 风格小写盘符）与项目路径不同，必须忽略大小写匹配，
  // 并把端点记录的 cwd 原样交给 --acp，否则内置 CLI 找不到端点导致初始化超时。
  const endpointDir=mkdtempSync(join(tmpdir(),'aracat-acp-endpoints-'))
  try{
    writeFileSync(join(endpointDir,'stale.json'),JSON.stringify({socket:'s',token:'t',cwd:'c:\\project\\demo',pid:2147483000,updatedAt:9}))
    writeFileSync(join(endpointDir,'older.json'),JSON.stringify({socket:'s',token:'t',cwd:'c:\\Project\\Demo',pid:process.pid,updatedAt:1}))
    writeFileSync(join(endpointDir,'live.json'),JSON.stringify({socket:'s',token:'t',cwd:'c:\\Project\\Demo\\',pid:process.pid,updatedAt:2}))
    writeFileSync(join(endpointDir,'other.json'),JSON.stringify({socket:'s',token:'t',cwd:'c:\\other',pid:process.pid,updatedAt:9}))
    if(process.platform==='win32'){
      assert.equal(acpCwdFor('C:\\project\\demo',endpointDir),'c:\\Project\\Demo\\')
      assert.equal(acpCwdFor('D:\\missing',endpointDir),'D:\\missing')
    }else{
      assert.equal(acpCwdFor('/project/demo',endpointDir),'/project/demo')
    }
  }finally{
    rmSync(endpointDir,{recursive:true,force:true})
  }
}

{
  const previous=process.env.WORKBUDDY_IDE_BIN
  process.env.WORKBUDDY_IDE_BIN=fixture
  try{
    const sessions=[]
    const answer=await execute('WorkBuddy','hello',new AbortController().signal,{
      session:{cwd:process.cwd()},
      output(){},
      item(){},
      request:async()=>({action:'allow'}),
      workbuddyIDESession:id=>sessions.push(id)
    })
    assert.equal(answer,'回复：hello')
    assert.deepEqual(sessions,['acp-session-1'])
  }finally{
    if(previous===undefined)delete process.env.WORKBUDDY_IDE_BIN
    else process.env.WORKBUDDY_IDE_BIN=previous
  }
}

async function withHub(mode,check,{engines=['WorkBuddy'],run}={}){
  const dir=mkdtempSync(join(tmpdir(),'aracat-workbuddy-'))
  const storeFile=join(dir,'sessions.json')
  const server=createHub('test',engines,run||((engine,prompt,signal,context)=>executeWorkBuddy(prompt,signal,context,{bin:process.execPath,args:[fixture,mode]})),{storeFile})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port
  const api=async(path='/jobs',body,authorized=true)=>{
    const response=await fetch(url+path,{method:body===undefined?'GET':'POST',headers:authorized?{Authorization:'Bearer test'}:{},body:JSON.stringify(body)})
    return {status:response.status,data:await response.json()}
  }
  const until=async predicate=>{
    for(let n=0;n<200;n++){
      const {data}=await api('/jobs')
      const result=predicate(data.jobs)
      if(result)return result
      await delay(20)
    }
    throw Error('等待 WorkBuddy 任务状态超时')
  }
  try{await check({api,until,storeFile,dir})}
  finally{
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve))
    rmSync(dir,{recursive:true,force:true})
  }
}

await withHub('normal',async({api,until,storeFile})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'hello'})
  assert.equal(created.status,202)
  const done=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='已完成'))
  assert.equal(done.answer,'回复：hello')
  assert.equal(done.engine,'WorkBuddy')
  assert.equal(done.model,undefined)
  assert.ok(done.items.some(item=>item.type==='agentMessage'&&item.text==='回复：hello'))
  assert.ok(done.items.some(item=>item.type==='mcpToolCall'&&item.server==='WorkBuddy'&&item.tool==='读取文件'))
  let sessions=(await api('/sessions')).data.sessions
  const session=sessions.find(item=>item.id===created.data.sessionId)
  assert.equal(session.engine,'WorkBuddy')
  assert.equal(session.workbuddyIDESessionId,'acp-session-1')
  assert.equal(session.threadId,undefined)
  assert.equal(session.selectedModel,undefined)
  assert.equal(JSON.parse(readFileSync(storeFile,'utf8')).sessions.find(item=>item.id===session.id).workbuddyIDESessionId,'acp-session-1')

  const resumed=await api('/sessions/'+session.id+'/messages',{engine:'Codex',prompt:'second'})
  assert.equal(resumed.status,202)
  const second=await until(jobs=>jobs.find(job=>job.id===resumed.data.id&&job.state==='已完成'))
  assert.equal(second.engine,'WorkBuddy')
  assert.equal(second.answer,'已恢复 · 回复：second')
  sessions=(await api('/sessions')).data.sessions
  assert.equal(sessions.find(item=>item.id===session.id).workbuddyIDESessionId,'acp-session-1')
})

await withHub('normal',async({api})=>{
  const rejected=await api('/jobs',{engine:'WorkBuddy',prompt:'invalid',model:'gpt-test'})
  assert.equal(rejected.status,400)
  assert.match(rejected.data.error,/模型选择仅适用于 Codex/)
})

await withHub('allow',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'permission'})
  const waiting=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='等待审批'))
  const request=waiting.requests[0]
  assert.equal(request.details.toolCall.title,'执行命令')
  assert.deepEqual(request.actions.map(action=>action.id),['allow','deny','cancel'])
  assert.ok(!request.actions.some(action=>action.label.includes('始终')))
  const path='/jobs/'+waiting.id+'/requests/'+request.id
  assert.equal((await api(path,{action:'allow'})).status,200)
  const done=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='已完成'))
  assert.equal(done.answer,'已允许')
  assert.equal(done.requests[0].decision,'允许本次')
})

await withHub('deny',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'permission'})
  const waiting=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='等待审批'))
  const path='/jobs/'+waiting.id+'/requests/'+waiting.requests[0].id
  assert.equal((await api(path,{action:'deny'})).status,200)
  const done=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='已完成'))
  assert.equal(done.answer,'已拒绝')
  assert.equal(done.requests[0].decision,'拒绝')
})

await withHub('allow-always-only',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'permission'})
  const waiting=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='等待审批'))
  const request=waiting.requests[0]
  assert.deepEqual(request.actions.map(action=>action.id),['deny','cancel'])
  assert.match(request.note,/不会代为授予永久权限/)
  const path='/jobs/'+waiting.id+'/requests/'+request.id
  assert.equal((await api(path,{action:'allow'})).status,400)
  assert.equal((await api(path,{action:'deny'})).status,200)
  const done=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='已完成'))
  assert.equal(done.answer,'已拒绝')
})

await withHub('unknown',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'unsupported'})
  const failed=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='失败'))
  assert.match(failed.answer,/尚未适配/)
  assert.match(failed.answer,/fs\/write_text_file/)
})

await withHub('stop',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'long task'})
  await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.answer==='开始'))
  assert.equal((await api('/stop/'+created.data.id,{})).status,200)
  const stopped=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='已停止'))
  assert.equal(stopped.engine,'WorkBuddy')
})

await withHub('refusal',async({api,until})=>{
  const created=await api('/jobs',{engine:'WorkBuddy',prompt:'refuse'})
  const failed=await until(jobs=>jobs.find(job=>job.id===created.data.id&&job.state==='失败'))
  assert.match(failed.answer,/拒绝执行/)
})

await withHub('unused',async({api,until})=>{
  const engines=await api('/jobs')
  assert.deepEqual(engines.data.engines,['Codex','WorkBuddy'])
  const codex=await api('/jobs',{engine:'Codex',prompt:'codex task'})
  const workbuddy=await api('/jobs',{engine:'WorkBuddy',prompt:'workbuddy task'})
  assert.equal(codex.status,202)
  assert.equal(workbuddy.status,202)
  const codexDone=await until(jobs=>jobs.find(job=>job.id===codex.data.id&&job.state==='已完成'))
  const workbuddyDone=await until(jobs=>jobs.find(job=>job.id===workbuddy.data.id&&job.state==='已完成'))
  assert.equal(codexDone.answer,'Codex:codex task')
  assert.equal(workbuddyDone.answer,'WorkBuddy:workbuddy task')
  const sessions=(await api('/sessions')).data.sessions
  const codexSession=sessions.find(item=>item.id===codex.data.sessionId)
  const workbuddySession=sessions.find(item=>item.id===workbuddy.data.sessionId)
  assert.equal(codexSession.engine,'Codex')
  assert.equal(workbuddySession.engine,'WorkBuddy')
  assert.notEqual(codexSession.id,workbuddySession.id)
  const bound=await api('/sessions/'+codexSession.id+'/messages',{engine:'WorkBuddy',prompt:'still codex'})
  assert.equal(bound.status,202)
  const boundDone=await until(jobs=>jobs.find(job=>job.id===bound.data.id&&job.state==='已完成'))
  assert.equal(boundDone.engine,'Codex')
  assert.equal(boundDone.answer,'Codex:still codex')
},{engines:['Codex','WorkBuddy'],run:(engine,prompt)=>engine+':'+prompt})

{
  await assert.rejects(executeWorkBuddy('continue old session',new AbortController().signal,{
    session:{cwd:process.cwd(),workbuddySessionId:'old-standalone-cli-session'},
    output(){},item(){},request:async()=>({action:'allow'})
  },{bin:process.execPath,args:[fixture,'normal']}),/旧版独立 CLI 会话/)
}

console.log('PASS WorkBuddy IDE ACP v2 discovery, shared session, resume, approval once-only, unsupported requests, cancel and stop')
