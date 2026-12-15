import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {createApprovalQueue} from './approvals.mjs'
import {matches,signature,validEvent} from './native-hook.mjs'

// Pending decisions are scoped to one live hook connection, never restored from disk.
export function nativeApprovals(db,key,timeout=40000){
  const viewers=new Map(),pending=new Map(),seen=new Map()
  const entries=s=>[...pending.values()].filter(a=>a.job.sessionId===s.id)
  function view(id){if(key&&db.sessions.some(s=>s.id===id))viewers.set(id,Date.now())}
  function invalidate(s){s.revision=(s.revision||0)+1}
  async function receive(req,res,send){
    const fallback=()=>{if(!res.destroyed&&!res.headersSent)send(200,{})}
    if(!key||req.method!=='POST'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return send(403,{})
    req.setEncoding('utf8')
    let body=''
    for await(const chunk of req){body+=chunk;if(body.length>120000)return send(413,{})}
    if(!matches(key,body,req.headers['x-aupaat-signature']))return send(403,{})
    const {nonce,at,event}=JSON.parse(body)
    const now=Date.now()
    for(const [id,time] of seen)if(now-time>30000)seen.delete(id)
    if(!Number.isFinite(at)||Math.abs(now-at)>10000||typeof nonce!=='string'||seen.has(nonce)||!validEvent(event))return fallback()
    seen.set(nonce,now)
    const s=db.sessions.find(x=>x.engine==='Codex'&&x.threadId===event.session_id)
    if(!s||!s.cwd||resolve(s.cwd)!==resolve(event.cwd)||now-(viewers.get(s.id)||0)>6000)return fallback()
    if(db.current(s)?.controller||entries(s).length>=8||res.destroyed)return fallback()
    const controller=new AbortController()
    const job={id:randomUUID(),sessionId:s.id,engine:'原生 Codex',turnId:event.turn_id,prompt:s.title}
    const queue=createApprovalQueue(job,controller.signal,()=>invalidate(s))
    const cancel=()=>controller.abort()
    const timer=setTimeout(cancel,timeout)
    res.once('close',cancel)
    pending.set(job.id,{job,queue,cancel})
    try{
      const patch=event.tool_name==='apply_patch'
      const result=await queue.request({
        kind:patch?'filesystem':'command',title:patch?'原生 Codex · 文件修改':'原生 Codex · 命令执行',
        scope:'仅本次操作，超时交回电脑审批',
        details:{cwd:event.cwd,tool:event.tool_name,input:event.tool_input,turnId:event.turn_id},
        actions:[{id:'allow',label:'允许本次'},{id:'deny',label:'拒绝'}]
      })
      if(controller.signal.aborted||res.destroyed)return fallback()
      const behavior=result.action
      send(200,{behavior,mac:signature(key,nonce+'/'+behavior)})
    }catch{fallback()}finally{
      clearTimeout(timer);res.off('close',cancel)
      pending.delete(job.id);invalidate(s)
    }
  }
  return {view,receive,enabled:!!key,
    jobs:s=>entries(s).map(a=>a.job),
    decide:(id,rid,body)=>pending.get(id)?.queue.decide(rid,body),
    close:()=>{for(const a of pending.values())a.cancel()}
  }
}
