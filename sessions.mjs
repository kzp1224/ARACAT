import {randomUUID} from 'node:crypto'
import {visibleItem} from './codex.mjs'
import {openStore,publicJob} from './storage.mjs'

export const active=j=>['运行中','等待审批'].includes(j.state)
const now=()=>new Date().toISOString()
const status={completed:'已完成',failed:'失败',interrupted:'已中断',inProgress:'电脑端运行中'}
export function conversations(file,history,rpc){
  const store=openStore(file)
  const {sessions,jobs}=store.state
  const locks=new Set(),listed=new Set(),watchers=new Map()
  let closed=false,ready=()=>{}
  const lastRead=new Map()
  function release(id){locks.delete(id);if(!closed)ready()}
  function observe(id){
    const s=sessions.find(x=>x.id===id)
    if(!s?.threadId||current(s)||locks.has(s.threadId)||Date.now()-(lastRead.get(id)||0)<4000)return
    lastRead.set(id,Date.now())
    sync(s.threadId,false,true).catch(e=>{
      if(s.syncError!==e.message){s.syncError=e.message;touch(s)}
    })
  }
  const make=(engine,title='新对话',selectedModel)=>({id:randomUUID(),engine,title,...(selectedModel?{selectedModel}:{}),cwd:process.env.HUB_PROJECT||process.cwd(),updatedAt:now()})
  const current=s=>jobs.find(j=>j.sessionId===s.id&&(active(j)||j.desktopPending))
  const turns=s=>jobs.filter(j=>j.sessionId===s.id).reverse().sort((a,b)=>a.createdAt.localeCompare(b.createdAt))
  function touch(s){
    s.updatedAt=now()
    s.revision=(s.revision||0)+1
    store.schedule()
  }
  for(const old of [...history].reverse()){
    if(active(old)||jobs.some(j=>j.id===old.id))continue
    const s=make(old.engine,old.prompt.slice(0,50))
    s.legacy=true
    sessions.unshift(s)
    jobs.unshift({...old,sessionId:s.id,createdAt:old.createdAt||now(),items:old.items||[],requests:old.requests||[]})
  }
  for(const j of jobs)if(j.errorCode==='WRITER_CONFLICT'&&!j.turnId)
    j.answer=j.error='这条消息未发出，可重新填写并发送。'
  const index=()=>({storageError:store.error,sessions:sessions.map(s=>{
    const queued=jobs.filter(j=>j.sessionId===s.id&&j.state==='排队中').length
    const state=current(s)?.state||(s.desktopBusy?'电脑端运行中':s.unconfirmed?'等待电脑确认':queued?'排队中':'空闲')
    return {...s,queued,state}
  }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))})
  async function list(cursor){
    const page=await rpc('thread/list',{limit:30,currentAccountOnly:true,sourceKinds:['cli','vscode','appServer','exec'],sortKey:'updated_at',...(cursor?{cursor}:{})})
    const threads=page.data.filter(t=>!t.ephemeral).map(t=>{
      listed.add(t.id)
      return {id:t.id,title:t.name||t.preview?.slice(0,80)||'未命名会话',cwd:t.cwd,model:t.model}
    })
    return {threads,nextCursor:page.nextCursor}
  }
  async function sync(id,older=false,background=false){
    let s=sessions.find(x=>x.threadId===id)
    if(!s&&!listed.has(id))throw Error('请从电脑会话列表选择聊天')
    if(locks.has(id)||s&&jobs.some(j=>j.sessionId===s.id&&j.controller))throw Error('请等待当前轮次或同步结束')
    locks.add(id)
    try{
      const cursor=older?s?.historyCursor:null
      const pending=s&&current(s)?.desktopPending
      const {thread}=pending||background?{thread:{id,cwd:s.cwd,model:s.model}}:await rpc('thread/read',{threadId:id,includeTurns:false})
      if(thread.id!==id||thread.ephemeral)throw Error('无法接续该会话')
      const page=await rpc('thread/turns/list',{threadId:id,limit:25,itemsView:'full',sortDirection:'desc',...(cursor?{cursor}:{})})
      if(!s){
        s=make('Codex',thread.preview?.slice(0,50)||'电脑端会话')
        s.threadId=id
        sessions.unshift(s)
      }
      if(closed)return s
      const before=JSON.stringify([s,turns(s)])
      delete s.syncError
      s.cwd=thread.cwd
      s.title=thread.name||s.title
      s.model=thread.model
      if(!cursor){
        const latest=page.data[0]
        s.desktopBusy=latest?.status==='inProgress'
        s.unconfirmed=latest?.status==='interrupted'&&!latest.completedAt
      }
      if(!background)s.historyCursor=page.nextCursor||null
      for(const t of [...page.data].reverse()){
        const ids=t.items.filter(i=>i.type==='userMessage'&&i.clientId).map(i=>i.clientId)
        let j=jobs.find(j=>j.sessionId===s.id&&(j.turnId===t.id||ids.includes(j.desktopClientId)))
        const items=t.items.map(visibleItem).filter(Boolean)
        const user=items.filter(i=>i.type==='userMessage').map(i=>i.content.map(c=>c.text).join('\n')).filter(Boolean)
        if(!j){
          j={id:randomUUID(),engine:'Codex',sessionId:s.id,turnId:t.id,requests:[],createdAt:new Date((t.startedAt||thread.createdAt||Date.now()/1000)*1000).toISOString()}
          jobs.unshift(j)
        }
        j.turnId=t.id
        j.prompt=user[0]||j.prompt||'电脑端消息'
        j.followups=user.slice(1)
        j.items=items
        j.answer=items.filter(i=>i.type==='agentMessage').map(i=>i.text).join('\n\n')||j.answer||''
        j.state=t===page.data[0]&&!cursor&&s.unconfirmed?'等待电脑确认':status[t.status]||'未知状态'
        j.error=t.error?.message
        if(j.desktopPending){
          delete j.syncError
          // A different app-server can see an unfinished desktop rollout as interrupted.
          if(t.status==='inProgress'||(t===page.data[0]&&!cursor&&s.unconfirmed))j.state='等待桌面回复'
          else delete j.desktopPending
        }
      }
      if(before!==JSON.stringify([s,turns(s)])){touch(s);store.flush()}
      return s
    }finally{release(id)}
  }
  function watch(s,j){
    if(closed||!j.desktopPending||watchers.has(j.id))return
    const timer=setTimeout(async()=>{
      try{
        if(!closed&&j.desktopPending&&!locks.has(s.threadId))await sync(s.threadId,false,true)
      }catch(e){j.syncError=e.message;touch(s)}
      finally{
        watchers.delete(j.id)
        if(j.desktopPending)watch(s,j)
      }
    },Date.now()-Date.parse(j.createdAt)<600000?3000:15000)
    watchers.set(j.id,timer)
  }
  async function enqueue(s,j){
    const id=s.threadId
    if(!id||s.engine!=='Codex'||locks.has(id)||current(s)!==j)throw Error('会话状态已变更')
    locks.add(id)
    const prompt=j.prompt
    j.desktopClientId=randomUUID()
    j.desktopPending=true
    j.state='正在提交到桌面'
    try{
      touch(s)
      try{store.flush()}catch(e){delete j.desktopPending;j.state='失败';throw e}
      try{
        const r=await rpc('thread/queue/add',{threadId:id,clientUserMessageId:j.desktopClientId,input:[{type:'text',text:prompt}]})
        j.queuedId=r.queuedSubmission.id
        j.state='等待桌面回复'
      }catch(e){
        if(e.rpcRejected){
          delete j.desktopPending
          j.state='失败';j.error='桌面队列拒绝提交 · '+e.message
        }else{
          j.state='提交状态待确认'
          j.syncError=e.message
        }
      }
      touch(s);store.flush()
      return j
    }finally{release(id);if(jobs.includes(j))watch(s,j)}
  }
  async function withdraw(s,j){
    const threadId=s.threadId
    if(locks.has(threadId)||!j.desktopPending||j.turnId)throw Error('正在同步或已经开始执行，请刷新后查看')
    locks.add(threadId)
    try{
      if(!j.queuedId){
        const page=await rpc('thread/queue/list',{threadId})
        j.queuedId=page.data.find(q=>q.clientUserMessageId===j.desktopClientId)?.id
      }
      if(!j.queuedId||!(await rpc('thread/queue/delete',{threadId,queuedSubmissionId:j.queuedId})).deleted)
        throw Error('未能撤回，消息可能已开始执行。请同步电脑核对，避免重复发送。')
      delete j.desktopPending
      j.state='已撤回'
      touch(s);store.flush()
    }finally{release(threadId)}
  }
  function close(){closed=true;for(const timer of watchers.values())clearTimeout(timer)}
  for(const s of sessions){
    const j=current(s)
    if(j?.desktopPending)watch(s,j)
  }
  store.flush()
  return {observe,onReady:fn=>{ready=fn},store,sessions,jobs,locks,make,current,turns,touch,index,list,sync,enqueue,withdraw,close,
    detail:s=>({session:s,jobs:turns(s).map(publicJob),canSteer:!!current(s)?.control})}
}
