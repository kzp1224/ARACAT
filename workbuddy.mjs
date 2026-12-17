import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {existsSync,readdirSync,readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter,join,resolve} from 'node:path'

export const WORKBUDDY_ENGINE='WorkBuddy'

// WorkBuddy IDE 把会话端点发布在 ~/.codebuddy/ide-acp/*.json，cwd 采用 VS Code
// 风格的大小写（如 c: 小写盘符）。内置 CLI 查找端点时用区分大小写的字符串比较，
// Windows 上直接传项目路径会匹配失败：CLI 会改为拉起 IDE 窗口并等待最多 90 秒，
// ARACAT 这边表现为 initialize 协议请求超时。这里忽略大小写找到该目录的存活端点，
// 把端点里记录的 cwd 原样交给 --acp，CLI 的规范化结果即可与端点一致。
export function acpCwdFor(cwd,endpointDir=join(homedir(),'.codebuddy','ide-acp')){
  if(process.platform!=='win32')return cwd
  const normalize=value=>resolve(value).replace(/[\\/]+$/,'').toLowerCase()
  const target=normalize(cwd)
  try{
    let best=null
    for(const file of readdirSync(endpointDir)){
      if(!file.endsWith('.json'))continue
      let entry
      try{entry=JSON.parse(readFileSync(join(endpointDir,file),'utf8'))}catch{continue}
      if(typeof entry?.cwd!=='string'||typeof entry.pid!=='number'||!entry.cwd.trim())continue
      if(normalize(entry.cwd)!==target)continue
      try{process.kill(entry.pid,0)}catch(error){if(error?.code!=='EPERM')continue}
      const updatedAt=typeof entry.updatedAt==='number'?entry.updatedAt:0
      if(!best||updatedAt>best.updatedAt)best={cwd:entry.cwd,updatedAt}
    }
    return best?best.cwd:cwd
  }catch{return cwd}
}

// Resolve the WorkBuddy IDE's shared-session ACP entry point. The standalone
// CodeBuddy CLI is deliberately not a fallback: it creates an unrelated chat.
export function findWorkBuddyIDE(cwd=process.env.HUB_PROJECT||process.cwd()){
  const acpCwd=acpCwdFor(cwd)
  const configured=process.env.WORKBUDDY_IDE_BIN
  const pathDirs=(process.env.PATH||'').split(delimiter).filter(Boolean)
  // 国内版 WorkBuddy Code IDE 提供 buddycn，国际版提供 buddy；两者都接 ACP。
  const commandNames=['buddycn','buddy']
  const localPrograms=process.env.LOCALAPPDATA?join(process.env.LOCALAPPDATA,'Programs'):null
  const installDirs=process.platform==='win32'&&localPrograms
    ?[join(localPrograms,'CodeBuddy CN','bin'),join(localPrograms,'CodeBuddy','bin'),join(localPrograms,'WorkBuddy Code','bin')]
    :[]
  const searchDirs=[...pathDirs,...installDirs]
  const candidates=[]
  const addCommand=(dir,name)=>{
    if(process.platform==='win32'&&!/\.(?:exe|cmd|bat)$/i.test(name)){
      // Windows 上 IDE 的 bin 目录同时有无扩展名(macOS/Linux 用)和 .cmd 外壳，
      // 必须优先 .exe/.cmd/.bat，否则 Node 无法启动无扩展名脚本。
      candidates.push(join(dir,name+'.exe'),join(dir,name+'.cmd'),join(dir,name+'.bat'),join(dir,name))
    }else candidates.push(join(dir,name))
  }
  if(configured){
    if(/[\\/]/.test(configured))candidates.push(configured)
    else for(const dir of searchDirs)addCommand(dir,configured)
  }else{
    for(const dir of searchDirs)for(const name of commandNames)addCommand(dir,name)
  }
  const executable=candidates.find(candidate=>existsSync(candidate))
  if(!executable)return null
  if(process.platform==='win32'&&/\.(?:cmd|bat)$/i.test(executable)){
    // cmd 不识别 Node 默认的引号转义，必须用 /s /c ""入口" 参数" + verbatim 传递，
    // 否则包含空格的安装路径会被当成带反斜杠的命令名而启动失败。
    const command=`call "${executable}" --acp "${acpCwd.replace(/"/g,'')}"`
    return {bin:process.env.ComSpec||'cmd.exe',args:['/d','/s','/c',`"${command}"`],windowsVerbatimArguments:true,cli:executable}
  }
  const args=['--acp',acpCwd]
  return /\.(?:m?js|cjs)$/i.test(executable)
    ?{bin:process.execPath,args:[executable,...args],cli:executable}
    :{bin:executable,args,cli:executable}
}

// WorkBuddy/ACP approval requests are translated here; the browser only sees
// fixed actions and never supplies an optionId or replacement permission scope.
export function workbuddyApprovalSpec(method,p){
  if(method!=='session/request_permission')return null
  const options=Array.isArray(p?.options)?p.options:[]
  const allowOnce=options.find(option=>option?.kind==='allow_once'&&typeof option.optionId==='string')
  const rejectOnce=options.find(option=>option?.kind==='reject_once'&&typeof option.optionId==='string')
  const actions=[]
  if(allowOnce)actions.push({id:'allow',label:'允许本次'})
  if(rejectOnce)actions.push({id:'deny',label:'拒绝'})
  actions.push({id:'cancel',label:'取消申请'})
  const kind={execute:'command',edit:'filesystem',delete:'filesystem',move:'filesystem',fetch:'network'}[p?.toolCall?.kind]||'external'
  return {
    kind,
    title:'WorkBuddy 操作申请',
    details:{
      toolCall:p?.toolCall||{},
      options:options.map(option=>({optionId:option?.optionId,name:option?.name,kind:option?.kind}))
    },
    scope:allowOnce?'本次操作（单次允许）':'本次操作',
    ...(!allowOnce?{note:'WorkBuddy 未提供单次允许选项，ARACAT 不会代为授予永久权限；可拒绝或取消。'}:{}),
    actions
  }
}

export function workbuddyApprovalResponse(p,reply){
  const options=Array.isArray(p?.options)?p.options:[]
  if(reply?.action==='allow'){
    const allow=options.find(option=>option?.kind==='allow_once'&&typeof option.optionId==='string')
    if(allow)return {outcome:{outcome:'selected',optionId:allow.optionId}}
  }
  if(reply?.action==='deny'){
    const reject=options.find(option=>option?.kind==='reject_once'&&typeof option.optionId==='string')
    if(reject)return {outcome:{outcome:'selected',optionId:reject.optionId}}
  }
  return {outcome:{outcome:'cancelled'}}
}

function stopReasonError(stopReason){
  if(stopReason==='cancelled')return Error('WorkBuddy 任务已取消')
  if(stopReason==='refusal')return Error('WorkBuddy 拒绝执行该请求')
  if(stopReason==='max_tokens')return Error('WorkBuddy 达到输出上限，任务未完整完成')
  if(stopReason==='max_turn_requests')return Error('WorkBuddy 达到轮次上限，任务未完整完成')
  return Error('WorkBuddy 返回未知结束原因 · '+(stopReason||'空'))
}

export function executeWorkBuddy(prompt,signal,context,{spawnProcess=spawn,bin,args,cwd=context.session?.cwd||process.env.HUB_PROJECT||process.cwd()}={}){
  let launchEnv=process.env,spawnOptions={}
  if(!bin||!args){
    const launch=findWorkBuddyIDE(cwd)
    if(!launch)throw Error('未找到 WorkBuddy IDE 的 buddycn / buddy 命令。请安装支持共享会话 ACP 的 WorkBuddy Code IDE、将命令加入 PATH，或设置 WORKBUDDY_IDE_BIN')
    bin=launch.bin;args=launch.args
    launchEnv=launch.env||process.env
    if(launch.windowsVerbatimArguments)spawnOptions={windowsVerbatimArguments:true}
  }
  return new Promise((resolve,reject)=>{
    const child=spawnProcess(bin,args,{cwd,env:launchEnv,windowsHide:true,stdio:['pipe','pipe','pipe'],...spawnOptions})
    const rpc=new Map()
    let nextId=1,done=false,releasing=false,aborted=false,promptStarted=false
    let sessionId,answer=''
    const texts=new Map(),toolNames=new Map()
    const send=message=>{
      if(done||releasing)throw Error('WorkBuddy 会话已结束')
      child.stdin.write(JSON.stringify(message)+'\n')
    }
    const request=(method,params,timeout=30000)=>new Promise((resolve,reject)=>{
      const id=nextId++
      let timer=null
      const cleanup=()=>{if(timer){clearTimeout(timer);timer=null}}
      if(timeout>0)timer=setTimeout(()=>{rpc.delete(id);reject(Error('WorkBuddy 协议请求超时 · '+method))},timeout)
      rpc.set(id,{resolve:value=>{cleanup();resolve(value)},reject:error=>{cleanup();reject(error)},timer})
      try{send({jsonrpc:'2.0',id,method,params})}catch(error){cleanup();rpc.delete(id);reject(error)}
    })
    const kill=()=>{
      if(child.exitCode!==null||child.signalCode!==null)return
      if(process.platform==='win32'&&child.pid){
        const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
        killer.on('error',()=>child.kill())
        killer.on('exit',code=>{if(code!==0)child.kill()})
      }else child.kill()
    }
    const finish=async(error)=>{
      if(done||releasing)return
      releasing=true;done=true
      signal.removeEventListener('abort',abort)
      for(const pending of rpc.values())pending.reject(error||Error('WorkBuddy 会话已结束'))
      rpc.clear()
      context.close?.('WorkBuddy 会话已结束')
      try{lines.close()}catch{}
      try{child.stdin.end()}catch{}
      if(child.exitCode===null&&child.signalCode===null){
        await new Promise(resolveClose=>{
          const timer=setTimeout(()=>{kill();resolveClose()},2000)
          child.once('close',()=>{clearTimeout(timer);resolveClose()})
        })
      }
      if(error)reject(error)
      else resolve(answer||'任务已完成')
    }
    const abort=()=>{
      if(done||releasing||aborted)return
      aborted=true
      if(sessionId&&promptStarted){
        try{send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId}})}catch{}
        const timer=setTimeout(()=>finish(Error('任务已停止或超时')),3000)
        child.once('close',()=>{clearTimeout(timer);finish(Error('任务已停止或超时'))})
      }else finish(Error('任务已停止或超时'))
    }
    const update=(payload)=>{
      const session=payload?.sessionId
      if(!promptStarted||session!==sessionId)return
      const change=payload?.update||{}
      if(change.sessionUpdate==='agent_message_chunk'){
        const content=change.content
        if(content?.type!=='text'||typeof content.text!=='string')return
        const id=typeof change.messageId==='string'?change.messageId:'workbuddy-message'
        texts.set(id,(texts.get(id)||'')+content.text)
        answer=[...texts.values()].join('\n\n')
        context.output?.(answer)
        context.item?.({id,type:'agentMessage',text:texts.get(id)})
      }
      if(change.sessionUpdate==='tool_call'||change.sessionUpdate==='tool_call_update'){
        if(typeof change.toolCallId!=='string')return
        const id=change.toolCallId
        const tool=change.title||toolNames.get(id)
        if(tool)toolNames.set(id,tool)
        context.item?.({
          id,
          type:'mcpToolCall',
          server:'WorkBuddy',
          ...(tool?{tool}:{}),
          ...(change.status?{status:change.status}:{})
        })
      }
      if(change.sessionUpdate==='plan'&&Array.isArray(change.entries)){
        context.item?.({
          id:'workbuddy-plan',
          type:'plan',
          text:change.entries.map(entry=>[entry.status,entry.content].filter(Boolean).join(' · ')).filter(Boolean).join('\n')
        })
      }
    }
    const handleRequest=msg=>{
      if(msg.method==='session/request_permission'){
        const p=msg.params||{}
        if(p.sessionId!==sessionId){
          try{send({jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'会话编号不匹配'}})}catch{}
          return finish(Error('WorkBuddy 审批请求与会话不匹配，已停止发送'))
        }
        const spec=workbuddyApprovalSpec(msg.method,p)
        spec.requestKey=String(msg.id)
        context.request(spec).then(reply=>{
          if(done||releasing)return
          send({jsonrpc:'2.0',id:msg.id,result:workbuddyApprovalResponse(p,reply)})
        }).catch(error=>{
          try{if(!done&&!releasing)send({jsonrpc:'2.0',id:msg.id,result:{outcome:{outcome:'cancelled'}}})}catch{}
          if(!aborted)finish(error)
        })
        return
      }
      try{send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'ARACAT 尚未支持该 WorkBuddy 交互请求'}})}catch{}
      finish(Error('WorkBuddy 请求尚未适配 · '+msg.method+'，请在本机 WorkBuddy 处理'))
    }
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
    child.stderr.resume()
    child.stdin.on('error',()=>finish(Error('WorkBuddy 通信管道中断')))
    child.on('error',()=>finish(Error('无法启动 WorkBuddy IDE ACP，请检查 WORKBUDDY_IDE_BIN 或 buddycn / buddy 命令')))
    child.on('close',code=>{if(!done&&!releasing)finish(Error('WorkBuddy IDE ACP 提前退出（'+code+'），请确认 IDE 已启动、登录并打开目标项目'))})
    lines.on('line',line=>{
      if(done||releasing)return
      if(!line.trim())return
      let msg
      try{msg=JSON.parse(line)}catch{
        if(line.trimStart().startsWith('{'))finish(Error('WorkBuddy 返回了无效协议数据'))
        return
      }
      if(!msg||typeof msg!=='object')return
      if(typeof msg.method==='string'&&Object.hasOwn(msg,'id')){
        handleRequest(msg)
        return
      }
      if(Object.hasOwn(msg,'id')){
        const pending=rpc.get(msg.id)
        if(pending){
          rpc.delete(msg.id)
          if(msg.error){
            const message=msg.error.message||'协议错误'
            pending.reject(Error(/authentication required/i.test(message)
              ?'WorkBuddy IDE ACP 未能复用当前登录状态，请确认 IDE 已启动并登录'
              :'WorkBuddy IDE：'+message))
          }
          else pending.resolve(msg.result)
        }
        return
      }
      if(msg.method==='session/update')update(msg.params||{})
    })
    signal.addEventListener('abort',abort,{once:true})
    if(signal.aborted){abort();return}
    ;(async()=>{
      await request('initialize',{
        protocolVersion:2,
        clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},
        clientInfo:{name:'aracat',version:'0.2.0'}
      })
      const prior=context.session?.workbuddyIDESessionId
      if(context.session?.workbuddySessionId&&!prior)throw Error('这是旧版独立 CLI 会话，不能接续为 IDE 共享会话；请新建 WorkBuddy 对话')
      if(prior){
        const loaded=await request('session/resume',{sessionId:prior,cwd,mcpServers:[]})
        sessionId=loaded?.sessionId||prior
        if(sessionId!==prior)throw Error('WorkBuddy 会话编号不一致，已停止发送')
      }else{
        const created=await request('session/new',{cwd,mcpServers:[]})
        if(typeof created?.sessionId!=='string'||!created.sessionId)throw Error('WorkBuddy 未返回会话编号')
        sessionId=created.sessionId
        context.workbuddyIDESession?.(sessionId)
      }
      promptStarted=true
      const result=await request('session/prompt',{sessionId,prompt:[{type:'text',text:prompt}]},0)
      if(aborted)return finish(Error('任务已停止或超时'))
      if(result?.stopReason==='end_turn')return finish(null)
      finish(stopReasonError(result?.stopReason))
    })().catch(finish)
  })
}
