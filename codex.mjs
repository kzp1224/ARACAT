import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {codexRequest} from './codex-rpc.mjs'
export {codexRequest} from './codex-rpc.mjs'

// Only public messages and visible tool activity are exposed to clients.
export function visibleItem(item) {
  if(!item||!['agentMessage','userMessage','commandExecution','fileChange','mcpToolCall','webSearch','imageView','plan'].includes(item.type))return null
  const result={id:item.id,type:item.type}
  const fields={agentMessage:['text','phase'],userMessage:['content'],commandExecution:['command','cwd','status','aggregatedOutput','exitCode','durationMs'],fileChange:['changes','status'],mcpToolCall:['server','tool','status'],webSearch:['query','status'],imageView:['path'],plan:['text']}
  for(const key of fields[item.type])if(item[key]!=null)result[key]=item[key]
  if(item.type==='userMessage')result.content=(item.content||[]).filter(c=>c.type==='text'&&typeof c.text==='string').map(c=>({type:'text',text:c.text}))
  return result
}

const deny={id:'deny',label:'拒绝'}
const cancel={id:'cancel',label:'取消申请'}
const allow={id:'allow',label:'允许本次'}

export function approvalSpec(method,p,items=new Map()) {
  const details={...p}
  if(method==='item/commandExecution/requestApproval') {
    return {kind:p.networkApprovalContext?'network':'command',title:p.kind==='writeStdin'?'向运行中的命令发送输入':'执行命令申请',details,scope:'本次操作',actions:[allow,deny]}
  }
  if(method==='item/fileChange/requestApproval') {
    details.changes=items.get(p.itemId)?.changes||[]
    return {kind:'filesystem',title:'文件修改申请',details,scope:p.grantRoot?'请核对申请中的 grantRoot 目录范围':'本次文件修改',actions:[allow,deny]}
  }
  if(method==='item/permissions/requestApproval') {
    return {kind:'permissions',title:'扩展权限申请',details,scope:'当前任务轮次，范围以申请原文为准',actions:[{...allow,label:'允许本轮申请范围'},deny]}
  }
  if(method==='execCommandApproval'||method==='applyPatchApproval') {
    return {kind:method==='execCommandApproval'?'command':'filesystem',title:'操作权限申请',details,scope:'本次操作',actions:[allow,deny]}
  }
  if(method==='item/tool/requestUserInput') {
    return {kind:'input',title:'智能体需要你的回复',details:{itemId:p.itemId},scope:'回复当前问题',fields:(p.questions||[]).map(q=>({id:q.id,label:q.question,type:q.isSecret?'password':'string',required:true,allowOther:true,options:(q.options||[]).map(o=>({value:o.label,label:o.label+' '+o.description}))})),actions:[{id:'submit',label:'提交回复',needsInput:true},cancel]}
  }
  if(method==='mcpServer/elicitation/request') {
    if(p.mode==='url') return {kind:'external',title:'外部服务需要授权',details:{serverName:p.serverName,message:p.message,url:p.url},scope:'在授权页面完成后返回，确认已完成',url:p.url,actions:[{id:'allow',label:'我已完成授权'},deny,cancel]}
    const schema=p.requestedSchema
    const fields=[]
    let supported=p.mode==='form'&&schema?.type==='object'
    for(const [id,f] of Object.entries(schema?.properties||{})) {
      if(!['string','boolean','number','integer'].includes(f.type) || Object.keys(f).some(k=>!['type','title','description','enum','enumNames','default','minimum','maximum'].includes(k))) supported=false
      fields.push({id,label:f.title||id,description:f.description,type:f.type,required:schema.required?.includes(id)||false,minimum:f.minimum,maximum:f.maximum,options:f.enum?.map((value,i)=>({value,label:f.enumNames?.[i]||String(value)}))})
    }
    return {kind:'external',title:'外部工具确认 · '+p.serverName,details:{serverName:p.serverName,message:p.message,...(!supported?{requestedSchema:schema,note:'此表单结构尚未适配，无法在控制台提交，请在电脑端处理或拒绝。'}:{})},scope:'仅当前外部工具请求',fields:supported?fields:[],actions:[...(supported?[{id:'allow',label:'确认提交',needsInput:true}]:[]),deny,cancel]}
  }
  return null
}

export function approvalResponse(method,p,reply) {
  if(method==='item/permissions/requestApproval') return {permissions:reply.action==='allow'?p.permissions:{},scope:'turn'}
  if(method==='item/tool/requestUserInput') return {answers:Object.fromEntries((p.questions||[]).map(q=>[q.id,{answers:reply.action==='submit'?[reply.values[q.id]]:[]}]))}
  if(method==='mcpServer/elicitation/request') return {action:reply.action==='allow'?'accept':reply.action==='deny'?'decline':'cancel',...(reply.action==='allow'&&p.mode!=='url'?{content:reply.values}:{})}
  if(method==='execCommandApproval'||method==='applyPatchApproval') return {decision:reply.action==='allow'?'approved':{denied:{rejection:'用户在 ARACAT 中拒绝了本次申请'}}}
  return {decision:reply.action==='allow'?'accept':'decline'}
}

export function executeCodex(prompt,signal,context,{spawnProcess=spawn,bin=process.env.CODEX_BIN||'codex',args=['app-server','--listen','stdio://'],cwd=context.session?.cwd||process.env.HUB_PROJECT}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawnProcess(bin,args,{cwd,windowsHide:true,stdio:['pipe','pipe','pipe']})
    const rpc=new Map(),items=new Map()
    let nextId=1,done=false,threadId,turnId,answer='',interrupting=false
    const texts=new Map()
    let releasing=false,notifyClosed
    const closed=new Promise(resolve=>{notifyClosed=resolve})
    const finish=async(error)=>{
      if(done||releasing)return
      releasing=true
      if(threadId&&child.exitCode===null&&!child.stdin.destroyed){
        try{
          const result=await request('thread/unsubscribe',{threadId},2500)
          if(result.status==='unsubscribed'){
            let timer
            await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(resolve,5000)})])
            clearTimeout(timer)
          }
        }catch{}
      }
      done=true
      signal.removeEventListener('abort',abort)
      for(const pending of rpc.values()) {clearTimeout(pending.timer);pending.reject(error||Error('会话已结束'))}
      rpc.clear()
      context.close?.('智能体会话已结束')
      lines.close()
      child.stdin.end()
      const kill=()=>{if(child.exitCode===null&&child.signalCode===null){
        if(process.platform==='win32'&&child.pid){
          const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
          killer.on('error',()=>child.kill())
          killer.on('exit',code=>{if(code!==0)child.kill()})
        }else child.kill()
      }}
      // EOF allows app-server to flush its durable thread before forced cleanup.
      if(child.pid&&child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>{
        const killTimer=setTimeout(kill,5000)
        child.once('close',()=>{clearTimeout(killTimer);resolve()})
      })
      if(!threadId&&/already has an active writer/i.test(error?.message)){
        error=Object.assign(Error('Codex 未开放独立写入。消息尚未发送，可交给桌面 Codex 在原会话执行。'),{code:'WRITER_CONFLICT'})
      }
      if(error)reject(error)
      else resolve(answer||'任务已完成')
    }
    const abort=()=>{
      if(interrupting)return
      interrupting=true
      if(threadId&&turnId){
        request('turn/interrupt',{threadId,turnId}).catch(()=>{})
        const timer=setTimeout(()=>finish(Error('任务已停止或超时')),3000)
        child.once('close',()=>clearTimeout(timer))
      }else finish(Error('任务已停止或超时'))
    }
    const send=message=>{
      if(done)throw Error('会话已结束')
      child.stdin.write(JSON.stringify(message)+'\n')
    }
    const request=(method,params,timeout=30000)=>new Promise((resolve,reject)=>{
      const id=nextId++
      const timer=setTimeout(()=>{rpc.delete(id);reject(Error('Codex 协议请求超时 · '+method))},timeout)
      rpc.set(id,{resolve,reject,timer})
      try{send({id,method,params})}catch(e){clearTimeout(timer);rpc.delete(id);reject(e)}
    })
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
    child.stderr.resume()
    child.stdin.on('error',()=>finish(Error('Codex 通信管道中断')))
    child.on('error',()=>finish(Error('无法启动 Codex，请检查 CODEX_BIN')))
    child.on('close',code=>finish(Error('Codex 提前退出（'+code+'），请检查电脑端登录、配置及 app-server 支持情况')))
    lines.on('line',line=>{
      if(done)return
      let msg
      try{msg=JSON.parse(line)}catch{return finish(Error('Codex 返回了无效协议数据'))}
      if(msg.method==='thread/closed'&&msg.params?.threadId===threadId)notifyClosed()
      if(releasing&&(!rpc.has(msg.id)||msg.method))return
      if(msg.method && Object.hasOwn(msg,'id')) {
        const spec=approvalSpec(msg.method,msg.params||{},items)
        if(!spec) {
          send({id:msg.id,error:{code:-32601,message:'ARACAT 尚未支持该交互请求'}})
          return finish(Error('智能体请求尚未适配 · '+msg.method+'，请在电脑端处理'))
        }
        spec.requestKey=String(msg.id)
        context.request(spec).then(reply=>{
          if(!done&&!reply.withdrawn)send({id:msg.id,result:approvalResponse(msg.method,msg.params,reply)})
        }).catch(e=>{if(!done)finish(e)})
        return
      }
      if(Object.hasOwn(msg,'id')) {
        const pending=rpc.get(msg.id)
        if(pending){rpc.delete(msg.id);clearTimeout(pending.timer);msg.error?pending.reject(Error(msg.error.message||'Codex 协议错误')):pending.resolve(msg.result)}
        return
      }
      const p=msg.params||{}
      if(threadId&&p.threadId&&p.threadId!==threadId)return
      if(msg.method==='serverRequest/resolved')context.withdraw?.(String(p.requestId))
      if(msg.method==='turn/started'){
        turnId=p.turn.id
        context.turn?.(turnId)
      }
      if(msg.method==='item/agentMessage/delta'){
        texts.set(p.itemId,(texts.get(p.itemId)||'')+p.delta)
        answer=[...texts.values()].join('\n\n')
        context.output?.(answer)
        context.item?.({id:p.itemId,type:'agentMessage',text:texts.get(p.itemId)})
      }
      if(msg.method==='item/commandExecution/outputDelta')context.delta?.(p.itemId,p.delta)
      if(msg.method==='turn/plan/updated')context.item?.({id:'plan-'+(p.turnId||turnId),type:'plan',text:[p.explanation,...(p.plan||[]).map(step=>step.status+' · '+step.step)].filter(Boolean).join('\n')})
      if(msg.method==='item/started'||msg.method==='item/completed') {
        if(p.item)items.set(p.item.id,p.item)
        const visible=visibleItem(p.item)
        if(visible)context.item?.(visible)
        if(p.item?.type==='agentMessage'&&msg.method==='item/completed') {
          texts.set(p.item.id,p.item.text)
          answer=[...texts.values()].join('\n\n')
          context.output?.(answer)
        }
      }
      if(msg.method==='turn/completed') {
        finish(p.turn?.status==='failed'?Error(p.turn.error?.message||'Codex 执行失败'):p.turn?.status==='interrupted'?Error('Codex 任务已中断'):null)
      }
      if(msg.method==='error'&&!p.willRetry)finish(Error(p.error?.message||'Codex 执行失败'))
    })
    signal.addEventListener('abort',abort,{once:true})
    if(signal.aborted){abort();return}
    ;(async()=>{
      await request('initialize',{clientInfo:{name:'aracat',version:'0.1.0'},capabilities:{experimentalApi:true,requiredHumanApproval:true}})
      send({method:'initialized',params:{}})
      const prior=context.session?.threadId
      const result=prior
        ?await request('thread/resume',{threadId:prior,sandbox:'read-only',approvalPolicy:'on-request',approvalsReviewer:'user'})
        :await request('thread/start',{cwd,ephemeral:false,sandbox:'read-only',approvalPolicy:'on-request',approvalsReviewer:'user',...(context.model?{model:context.model}:{})})
      threadId=result.thread.id
      if(prior&&threadId!==prior)throw Error('电脑会话编号不一致，已停止发送')
      context.thread?.(result.thread)
      if(prior&&result.thread.turns?.some(t=>t.status==='inProgress'))throw Error('电脑端会话仍在执行，请先在电脑端停止或等待完成再接续')
      const turn=await request('turn/start',{threadId,input:[{type:'text',text:prompt}],approvalPolicy:'on-request',approvalsReviewer:'user',...(context.model?{model:context.model}:{})})
      turnId=turn.turn.id
      context.turn?.(turnId)
      context.controls?.({steer:async text=>{
        if(done||releasing||interrupting)throw Error('本轮已结束，请重新发送')
        return request('turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text}]})
      }})
    })().catch(finish)
  })
}
