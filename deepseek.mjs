import {randomUUID} from 'node:crypto'
import {DeepSeekClient} from './deepseek-rpc.mjs'
import {modelId,modelSelection} from './deepseek-models.mjs'
import {basename,isAbsolute} from 'node:path'
import {downloadId} from './files.mjs'

export const textOf=content=>(Array.isArray(content)?content:[]).filter(b=>b.type==='text'&&typeof b.text==='string').map(b=>b.text).join('\n')
export async function openingFrame(stream,type){
  let timer
  try{
    const result=await Promise.race([stream.next(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('DeepSeek '+type+' 握手超时')),10000)})])
    if(result.done||result.value?.type!==type)throw Error('DeepSeek '+type+' 协议不兼容')
    return result.value
  }catch(e){stream.close();throw e}finally{clearTimeout(timer)}
}
export function deepSeekApproval(frame){
  const p=frame.request||{},base={requestKey:frame.eventId,scope:'当前申请',details:p}
  if(frame.event==='approval/request')return {...base,kind:'permissions',title:'DeepSeek 操作申请 · '+(p.toolName||'工具'),actions:[{id:'allow',label:'允许本次'},{id:'deny',label:'拒绝'},{id:'cancel',label:'取消申请'}]}
  if(frame.event!=='user-questions/request'||!Array.isArray(p.questions)||!p.questions.length)return null
  // Timed waits and multi-select have separate Host lifecycle/API contracts.
  // Delegate unsupported forms to Desktop instead of guessing or claiming them.
  if(p.wait||p.timeout||p.questions.some(q=>q.multiSelect||typeof q.id!=='string'||typeof q.question!=='string'))return null
  return {...base,kind:'input',title:'DeepSeek 需要你的回复',fields:p.questions.map(q=>({
    id:q.id,label:q.question,description:q.detail,type:'string',required:true,
    allowOther:q.intent?.kind!=='approval',options:(q.options||[]).filter(o=>q.intent?.kind!=='approval'||[q.intent.approve,q.intent.reject].includes(o.label)).map(o=>({value:o.label,label:o.label}))
  })),actions:[{id:'submit',label:'提交回复',needsInput:true},{id:'cancel',label:'在电脑上处理'}]}
}
export function deepSeekReply(frame,reply){
  if(reply.action==='delegate')return {kind:'next'}
  if(reply.withdrawn)return null
  if(frame.event==='approval/request')return {kind:'result',value:{allow:'allowed-once',deny:'rejected',cancel:'cancelled'}[reply.action]||'cancelled'}
  if(reply.action!=='submit')return {kind:'next'}
  return {kind:'result',value:{answers:frame.request.questions.map(q=>{
    const value=reply.values[q.id],selected=(q.options||[]).some(o=>o.label===value)
    return {id:q.id,selected:selected?[value]:[],...(!selected?{custom:value}:{})}
  })}}
}

// Every waterfall not owned by this session is immediately delegated.
export async function openDeepSeekEvents(client,sessionId,context,signal){
  const stream=await client.stream('$events',{},signal)
  const first=await openingFrame(stream,'ready')
  if(typeof first.clientId!=='string')throw Error('DeepSeek 事件握手不兼容')
  const clientId=first.clientId,tasks=new Set(),pending=new Set()
  const done=(async()=>{
    try{
      for await(const frame of stream){
        if(frame.type==='cancel'){pending.delete(frame.eventId);context.withdraw?.(frame.eventId);continue}
        if(frame.type!=='waterfall')continue
        pending.add(frame.eventId)
        const task=(async()=>{
          let outcome={kind:'next'}
          const spec=frame.agentId===sessionId?deepSeekApproval(frame):null
          if(spec){
            try{outcome=deepSeekReply(frame,await context.request(spec))}catch{outcome={kind:'next'}}
          }
          if(!pending.delete(frame.eventId)||signal.aborted||!outcome)return
          await client.rpc('$events/result',{clientId,eventId:frame.eventId,outcome},signal)
        })()
        tasks.add(task);task.finally(()=>tasks.delete(task)).catch(()=>{})
        // Any failed reply invalidates this generation instead of silently hanging an approval.
        task.catch(e=>context.connectionError?.(e))
      }
    }finally{for(const id of pending)context.withdraw?.(id);pending.clear()}
  })()
  done.catch(()=>{})
  return {done,close:()=>stream.close()}
}

export function publicDeepSeekEvent(event){
  const d=event.data||{},message=d.message||d
  if(event.type==='deliverables/presented'&&Array.isArray(d.files))return {
    id:'delivery-'+event.seq,type:'fileDelivery',files:d.files.filter(f=>f&&typeof f.path==='string'&&isAbsolute(f.path)).map(f=>({
      id:downloadId(f.path),path:f.path,name:basename(f.path),...(typeof f.description==='string'?{description:f.description}:{})
    }))
  }
  if(event.type==='user/message')return {id:message.id||'user-'+event.seq,type:'userMessage',content:[{type:'text',text:textOf(message.content)}]}
  if(event.type==='assistant/message')return {id:message.id||'assistant-'+event.seq,type:'agentMessage',text:textOf(message.content)}
  if(event.type==='tool/result')return {id:d.callId||d.toolCallId||message.callId||'tool-'+event.seq,type:'mcpToolCall',server:'DeepSeek Harness',tool:d.toolName||d.name,status:'completed'}
  return null
}
export function createDeepSeekOutput(context){
  const messages=new Map(),attempts=new Map()
  const publish=()=>context.output([...messages.values(),...attempts.values()].filter(Boolean).join('\n\n'))
  return {
    get text(){return [...messages.values(),...attempts.values()].filter(Boolean).join('\n\n')},
    event(event){
      const item=publicDeepSeekEvent(event)
      if(item){context.item?.(item);if(item.type==='agentMessage'){messages.set(item.id,item.text);attempts.clear();publish()}}
      if(event.type==='assistant/message')for(const block of (event.data?.message?.content||[]))if(block.type==='tool-call')context.item?.({id:block.id,type:'mcpToolCall',server:'DeepSeek Harness',tool:block.name,status:'inProgress'})
    },
    frame(frame){
      if(frame.type==='start')attempts.set(frame.attemptId,'')
      if(frame.type==='chunk'&&frame.chunk?.type==='text-delta'){
        attempts.set(frame.attemptId,(attempts.get(frame.attemptId)||'')+frame.chunk.text);publish()
      }
      if(frame.type==='chunk'&&frame.chunk?.type==='tool-call-delta'&&frame.chunk.name)context.item?.({id:frame.chunk.id,type:'mcpToolCall',server:'DeepSeek Harness',tool:frame.chunk.name,status:'inProgress'})
      if(frame.type==='end'&&frame.outcome?.kind==='abandoned'){attempts.delete(frame.attemptId);publish()}
    }
  }
}

export async function executeDeepSeek(prompt,signal,context,{client=new DeepSeekClient()}={}){
  const lifetime=new AbortController(),combined=AbortSignal.any([signal,lifetime.signal])
  let id=context.session?.deepseekSessionId,submitted=false,events,follow
  const abort=()=>{if(id&&submitted)client.call('session/cancel',{sessionId:id}).catch(()=>{})}
  signal.addEventListener('abort',abort,{once:true})
  try{
    await client.connect();combined.throwIfAborted()
    if(!id){
      const {workspace}=await client.call('workspace/create',{path:context.session?.cwd||process.cwd()},combined)
      if(!workspace?.workspaceId)throw Error('DeepSeek 未返回工作区 ID')
      const result=await client.call('session/create',{workspaceId:workspace.workspaceId},combined)
      id=result.sessionId;if(!id)throw Error('DeepSeek 未返回会话 ID');context.deepseekSession?.(id)
    }else await client.attachSession(id,combined)
    events=await openDeepSeekEvents(client,id,{...context,connectionError:e=>lifetime.abort(e)},combined)
    follow=await client.stream('session/follow',{request:{address:{kind:'session',sessionId:id},assistantStream:true,maxMessages:10}},combined)
    const snapshot=await openingFrame(follow,'snapshot')
    const current=snapshot.projections?.values?.modelSelection?.next
    if(context.model&&context.model!==modelId(current)){
      const state=await client.call('session/state',{sessionId:id},combined)
      if(state.running)throw Error('DeepSeek 电脑端正在运行，请等待完成后切换模型')
      const {selected}=await client.call('session/selectModel',{sessionId:id,...modelSelection(context.model)},combined)
      context.deepseekModel?.(modelId(selected))
    }else if(current)context.deepseekModel?.(modelId(current))
    const requestId=randomUUID(),output=createDeepSeekOutput(context)
    context.deepseekRequest?.(requestId)
    let matched=false,turn
    const consume=(async()=>{
      for await(const frame of follow){
        if(frame.type==='assistant-stream'){if(matched)output.frame(frame.frame);continue}
        if(frame.type!=='event')continue
        const event=frame.event
        if(event.type==='user/message'&&event.data?.source?.rpcId===requestId)matched=true
        if(!matched)continue
        if(event.data?.turn!=null&&turn===undefined)turn=event.data.turn
        output.event(event)
        if(event.type==='turn/end'&&(turn===undefined||event.data.turn===turn)){
          const reason=event.data.reason?.kind
          if(reason&&reason!=='completed')throw Error('DeepSeek 轮次结束 · '+reason)
          return output.text||'任务已完成'
        }
      }
      throw Error('DeepSeek 会话流提前结束')
    })()
    consume.catch(()=>{})
    // Queue on the existing desktop Agent; no second writer is created.
    submitted=true
    await client.call('session/prompt',{sessionId:id,requestId,mode:'queue',content:[{type:'text',text:prompt}]},combined)
    context.controls?.({steer:text=>client.call('session/prompt',{sessionId:id,requestId:randomUUID(),mode:'steer',content:[{type:'text',text}]},combined)})
    return await Promise.race([consume,events.done.then(()=>{throw Error('DeepSeek 交互流已结束')})])
  }finally{
    signal.removeEventListener('abort',abort);lifetime.abort();events?.close();follow?.close();client.close()
  }
}
