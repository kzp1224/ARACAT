import {randomUUID} from 'node:crypto'
import {DeepSeekClient,DEEPSEEK_ENGINE} from './deepseek-rpc.mjs'
import {textOf,openDeepSeekEvents,createDeepSeekOutput,openingFrame} from './deepseek.mjs'
import {createApprovalQueue} from './approvals.mjs'
import {modelId} from './deepseek-models.mjs'

export function deepSeekSessions(db,{clientFactory=()=>new DeepSeekClient(),onIdle=()=>{}}={}){
  const watchers=new Map(),listed=new Set()
  let closed=false
  async function list(){
    const client=clientFactory()
    try{
      await client.check()
      const {items}=await client.call('session/list')
      return {threads:items.filter(i=>!i.parentSessionId).map(i=>{
        listed.add(i.sessionId)
        return {id:i.sessionId,engine:DEEPSEEK_ENGINE,title:i.projections?.values?.title||i.sessionId,cwd:i.cwd,state:i.running?'电脑端运行中':'空闲'}
      }),nextCursor:null}
    }finally{client.close()}
  }
  function stop(s){watchers.get(s.id)?.abort();watchers.delete(s.id)}
  async function sync(id){
    let s=db.sessions.find(s=>s.engine===DEEPSEEK_ENGINE&&s.deepseekSessionId===id)
    if(!s&&!listed.has(id))throw Error('请先从 DeepSeek 电脑会话列表选择聊天')
    if(!s){s=db.make(DEEPSEEK_ENGINE,'DeepSeek 电脑会话');s.deepseekSessionId=id;db.sessions.unshift(s)}
    await observe(s)
    return s
  }
  async function observe(s){
    if(closed||!s?.deepseekSessionId)return
    const existing=watchers.get(s.id)
    if(existing){clearTimeout(existing.lease);existing.lease=setTimeout(()=>existing.abort(),10000);return}
    if(db.jobs.some(j=>j.sessionId===s.id&&j.controller&&!j.deepseekMirrored))return
    const controller=new AbortController(),signal=controller.signal,client=clientFactory()
    controller.lease=setTimeout(()=>controller.abort(),10000)
    watchers.set(s.id,controller)
    let current,queue,output,events,follow,lastSeq=-1
    const changed=()=>db.touch(s)
    const cleanQueue=()=>{queue?.close();queue=null;if(current){delete current.queue;delete current.controller}}
    const context=()=>{
      if(!current)return null
      queue||=createApprovalQueue(current,signal,changed)
      current.queue=queue
      return queue
    }
    function accept(event,history=false){
      if(event.seq<=lastSeq)return
      lastSeq=event.seq
      const d=event.data||{}
      if(event.type==='user/message'&&d.source?.kind==='user'){
        cleanQueue()
        current=db.jobs.find(j=>j.sessionId===s.id&&(j.deepseekUserId===d.id||d.source?.rpcId&&j.deepseekRequestId===d.source.rpcId))
        if(!current){
          current={id:randomUUID(),sessionId:s.id,engine:DEEPSEEK_ENGINE,prompt:textOf(d.content),answer:'',items:[],requests:[],state:history?'已完成':'运行中',createdAt:new Date(event.time).toISOString(),deepseekUserId:d.id,deepseekMirrored:true}
          db.jobs.unshift(current)
        }
        output=createDeepSeekOutput({output:text=>{current.answer=text;changed()},item:item=>{const old=current.items.find(i=>i.id===item.id);if(old)Object.assign(old,item);else current.items.push(item);changed()}})
        if(!history){current.state='运行中';s.desktopBusy=true}
      }
      if(current){
        output?.event(event)
        if(event.type==='turn/end'){
          current.state=event.data?.reason?.kind==='completed'?'已完成':'已中断'
          s.desktopBusy=false;cleanQueue();onIdle()
        }
      }
      if(event.type==='session/title'&&typeof d.title==='string')s.title=d.title
      changed()
    }
    const cancelCurrent=()=>{client.call('session/cancel',{sessionId:s.deepseekSessionId}).catch(e=>{s.syncError=e.message;changed()})}
    try{
      events=await openDeepSeekEvents(client,s.deepseekSessionId,{
        request:spec=>{const q=context();return q?q.request(spec):Promise.resolve({action:'delegate'})},
        withdraw:key=>queue?.withdraw(key),connectionError:e=>controller.abort(e)
      },signal)
      follow=await client.stream('session/follow',{request:{address:{kind:'session',sessionId:s.deepseekSessionId},maxMessages:100,assistantStream:true}},signal)
      const snapshot=await openingFrame(follow,'snapshot')
      s.cwd=snapshot.header.cwd||s.cwd
      const selected=modelId(snapshot.projections?.values?.modelSelection?.next)
      if(selected){s.model=selected;s.selectedModel=selected}
      for(const row of snapshot.records)if(row.type==='event')accept(row.event,true)
      s.deepseekHistoryTruncated=snapshot.hasMore
      const state=await client.call('session/state',{sessionId:s.deepseekSessionId},signal)
      s.desktopBusy=state.running
      if(current&&state.running){current.state='运行中';current.deepseekMirrored=true}
      const attachCancel=()=>{
        if(current&&['运行中','等待审批'].includes(current.state)&&!current.controller){
          const c=new AbortController();c.signal.addEventListener('abort',cancelCurrent,{once:true});current.controller=c
        }
      }
      attachCancel();delete s.syncError;changed();db.store.flush()
      const consume=(async()=>{
        for await(const frame of follow){
          if(frame.type==='event'){accept(frame.event);attachCancel()}
          if(frame.type==='assistant-stream')output?.frame(frame.frame)
        }
      })()
      Promise.race([consume,events.done]).catch(e=>{if(!signal.aborted){s.syncError=e.message;changed()}}).finally(cleanup)
      signal.addEventListener('abort',cleanup,{once:true})
    }catch(e){cleanup();s.syncError=e.message;changed();throw e}
    function cleanup(){
      clearTimeout(controller.lease)
      events?.close();follow?.close();client.close();cleanQueue()
      if(current?.deepseekMirrored&&['运行中','等待审批'].includes(current.state)){current.state='等待电脑同步';changed()}
      if(watchers.get(s.id)===controller)watchers.delete(s.id)
    }
  }
  return {list,sync,observe,stop,close(){closed=true;for(const c of watchers.values())c.abort();watchers.clear()}}
}
