import http from 'node:http'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {conversations,active} from './sessions.mjs'
import {publicJob} from './storage.mjs'
import {homedir} from 'node:os'
import {executeCodex,codexRequest} from './codex.mjs'
import {createApprovalQueue} from './approvals.mjs'
import {nativeApprovals} from './native-approvals.mjs'
import {fileDownloads} from './files.mjs'

const page=readFileSync(new URL('./index.html',import.meta.url))
const iconPath='/src/main/res/mipmap-xxxhdpi/ic_launcher.png'
const icon=readFileSync(new URL('.'+iconPath,import.meta.url))
export async function execute(engine,prompt,signal,context){
  if(engine==='Ollama'){
    const r=await fetch('http://127.0.0.1:11434/api/chat',{
      method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.OLLAMA_MODEL,messages:[...context.messages,{role:'user',content:prompt}],stream:true})
    })
    if(!r.ok) throw Error('请检查 Ollama 服务和模型名')
    let answer=''
    const {createInterface}=await import('node:readline')
    const {Readable}=await import('node:stream')
    for await(const line of createInterface({input:Readable.fromWeb(r.body)})){
      if(!line.trim())continue
      const part=JSON.parse(line)
      if(part.error)throw Error(part.error)
      answer+=part.message?.content||''
      context.output(answer)
    }
    return answer
  }
  if(engine!=='Codex')throw Error('未知工具')
  return executeCodex(prompt,signal,context)
}
export function createHub(key,engines,run=execute,{timeoutMs=0,history=[],storeFile,desktopRequest=codexRequest,nativeKey,nativeTimeout,outputDir=resolve(process.env.HUB_PROJECT||process.cwd(),'outputs')}={}){
  const downloads=fileDownloads(outputDir)
  const db=conversations(storeFile,history,desktopRequest)
  const native=nativeApprovals(db,nativeKey,nativeTimeout)
  const {jobs,sessions,store,touch}=db
  let closed=false
  // Reserve synchronously before the first await, in server receipt order.
  function pump(){
    if(closed||store.error)return
    let slots=3-jobs.filter(j=>j.controller||j.desktopPending).length
    for(const job of [...jobs].reverse()){
      if(slots<=0)break
      if(job.state!=='排队中')continue
      const s=sessions.find(x=>x.id===job.sessionId)
      if(!s||db.locks.has(s.threadId)||db.current(s)||jobs.some(j=>j.sessionId===s.id&&j.controller))continue
      slots--
      start(s,job).catch(e=>{
        if(!job.desktopPending&&active(job)){job.state='失败';job.error=e.message}
        touch(s)
      }).finally(()=>{if(!closed)setImmediate(pump)})
    }
  }
  async function start(s,job){
      const {engine,prompt}=job
      const messages=db.turns(s).filter(j=>j.state==='已完成').flatMap(j=>[{role:'user',content:j.prompt},{role:'assistant',content:j.answer}])
      const controller=new AbortController()
      job.controller=controller
      job.state='运行中'
      const changed=()=>touch(s)
      job.queue=createApprovalQueue(job,controller.signal,changed)
      changed()
      const timer=timeoutMs?setTimeout(()=>{job.state='超时';controller.abort();changed()},timeoutMs):null
      try{
        store.flush()
        if(job.desktopOnly||(job.shared&&s.desktopBusy)){
          clearTimeout(timer)
          await db.enqueue(s,job)
          return
        }
        const input=s.legacy&&engine==='Codex'?'以下为旧会话的对话记录，仅作为上下文。\\n'+JSON.stringify(messages)+'\\n当前消息\\n'+prompt:prompt
        const result=await run(engine,input,controller.signal,{
          ...job.queue,session:s,messages,
          thread:t=>{s.threadId=t.id;s.cwd=t.cwd||s.cwd;s.model=t.model;s.legacy=false;changed()},
          turn:id=>{job.turnId=id;changed()},
          controls:c=>{job.control=c;changed()},
          output:text=>{if(!controller.signal.aborted){job.answer=String(text);changed()}},
          item:item=>{
            if(controller.signal.aborted)return
            const prev=job.items.find(i=>i.id===item.id)
            if(prev)Object.assign(prev,item)
            else job.items.push(item)
            changed()
          },
          delta:(id,delta)=>{
            const item=job.items.find(i=>i.id===id)
            if(item&&!controller.signal.aborted){item.aggregatedOutput=(item.aggregatedOutput||'')+delta;changed()}
          }
        })
        if(!controller.signal.aborted){
          if(!result?.trim())throw Error('未收到输出')
          job.answer=result
          job.state='已完成'
        }
      }catch(e){
        if(!controller.signal.aborted&&job.shared&&s.threadId&&!job.turnId&&e.code==='WRITER_CONFLICT'){
          clearTimeout(timer)
          await db.enqueue(s,job)
        }else if(!controller.signal.aborted){job.state='失败';job.error=e.message;job.errorCode=e.code;job.answer||=e.message}
      }finally{clearTimeout(timer);job.queue.close();delete job.control;delete job.controller;delete job.queue;changed();store.flush()}
  }
  db.onReady(pump)
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    if(req.method==='GET'&&(req.url===iconPath||req.url==='/favicon.ico')){
      res.writeHead(200,{'Content-Type':'image/png'});return res.end(icon)
    }
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    if(req.method==='GET'&&req.url==='/'){
      res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});return res.end(page)
    }
    if(req.url==='/local/permission'){
      try{return await native.receive(req,res,send)}catch{if(!res.headersSent)return send(400,{})}
      return
    }
    const downloadPath=new URL(req.url,'http://localhost').pathname.match(/^\/downloads\/([a-f0-9]{48})$/)
    if(req.method==='GET'&&downloadPath)return downloads.send(downloadPath[1],res)
    if(req.headers.authorization!=='Bearer '+key)return send(401,{})
    try{
      const {pathname:path,searchParams}=new URL(req.url,'http://localhost')
      const route=path.match(/^\/sessions\/([^/]+)(?:\/(messages|sync|older))?$/)
      const session=route&&sessions.find(s=>s.id===route[1])
      if(route&&!session)return send(404,{error:'找不到该会话'})
      if(req.method==='GET'){
        if(path==='/files')return send(200,{files:await downloads.list()})
        if(path==='/jobs')return send(200,{engines,jobs:jobs.map(publicJob)})
        if(path==='/sessions'){
          const viewed=searchParams.get('view')
          if(viewed){native.view(viewed);db.observe(viewed)}
          const index=db.index()
          for(const s of index.sessions)if(native.jobs(s).length)s.state='等待审批'
          return send(200,{engines,...index})
        }
        if(path==='/desktop'&&engines.includes('Codex'))return send(200,await db.list(searchParams.get('cursor')))
        if(session)return send(200,{...db.detail(session),nativeEnabled:native.enabled,nativeJobs:native.jobs(session)})
        return send(404,{})
      }
      if(req.method!=='POST')return send(404,{})
      const cancel=jobs.find(j=>path==='/stop/'+j.id)
      if(cancel){
        if(searchParams.has('queued')&&cancel.state!=='排队中'&&!cancel.desktopPending)
          return send(409,{error:'消息已离开队列，未打断当前任务'})
        if(cancel.state==='排队中'){
          cancel.state='已撤回'
          touch(sessions.find(s=>s.id===cancel.sessionId))
          store.flush()
          return send(200,{})
        }
        if(cancel.desktopPending){
          await db.withdraw(sessions.find(s=>s.id===cancel.sessionId),cancel)
          return send(200,{})
        }
        if(active(cancel)){
          cancel.state='已停止'
          cancel.controller.abort()
          touch(sessions.find(s=>s.id===cancel.sessionId))
          store.flush()
        }
        return send(200,{})
      }
      const approvalRoute=path.match(/^\/jobs\/([^/]+)\/requests\/([^/]+)$/)
      let body=''
      req.setEncoding('utf8')
      for await(const part of req){body+=part;if(body.length>128000)return send(413,{error:'请求内容过大'})}
      const data=JSON.parse(body||'{}')
      if(path==='/files/ticket')return send(200,await downloads.ticket(data.id))
      if(path==='/desktop'&&engines.includes('Codex')){
        if(typeof data.threadId!=='string')return send(400,{})
        return send(200,{session:await db.sync(data.threadId)})
      }
      if(session&&['sync','older'].includes(route[2])&&session.threadId){
        return send(200,{session:await db.sync(session.threadId,route[2]==='older')})
      }
      if(approvalRoute){
        const decision=native.decide(approvalRoute[1],approvalRoute[2],data)
        if(decision)return send(decision.status,{error:decision.error})
        const job=jobs.find(j=>j.id===approvalRoute[1])
        if(!job)return send(404,{error:'任务不存在'})
        if(!active(job))return send(409,{error:'任务已结束，申请已失效'})
        const result=job.queue.decide(approvalRoute[2],data)
        return send(result.status,{error:result.error})
      }
      if(path!=='/jobs'&&route?.[2]!=='messages')return send(404,{})
      const {prompt,messageId}=data
      const engine=session?.engine||data.engine
      if(!engines.includes(engine)||typeof prompt!=='string'||!prompt.trim()||prompt.length>16000)return send(400,{error:'请检查消息和智能体'})
      if(messageId&&(typeof messageId!=='string'||messageId.length>100))return send(400,{})
      const duplicate=messageId&&jobs.find(j=>j.messageId===messageId||j.followupIds?.includes(messageId))
      if(duplicate)return send(200,{id:duplicate.id,sessionId:duplicate.sessionId})
      const s=session||db.make(engine,prompt.slice(0,50))
      const running=db.current(s)
      if(running&&data.expectedJob){
        if(!running.control||running.steering||data.expectedJob!==running.id)return send(409,{error:'当前轮次暂时无法接收补充，请稍后再试'})
        running.steering=true
        try{
          await running.control.steer(prompt)
          ;(running.followups||=[]).push(prompt)
          if(messageId)(running.followupIds||=[]).push(messageId)
          touch(s)
        }finally{delete running.steering}
        return send(202,{id:running.id,sessionId:s.id})
      }
      if(data.expectedJob)return send(409,{error:'上一轮已结束，请重新发送'})
      if(!session&&jobs.filter(j=>active(j)||j.desktopPending).length>=3)return send(429,{})
      if(data.desktop===true&&!s.threadId)return send(409,{error:'请先选择电脑会话'})
      if(!session)sessions.unshift(s)
      if(jobs.filter(j=>j.sessionId===s.id&&j.state==='排队中').length>=50)return send(429,{error:'此会话已有 50 条消息排队'})
      const job={id:randomUUID(),sessionId:s.id,engine,prompt,messageId,state:'排队中',answer:'',items:[],requests:[],
        shared:engine==='Codex'&&data.shared===true,desktopOnly:data.desktop===true,createdAt:new Date().toISOString()}
      jobs.unshift(job);touch(s)
      try{store.flush()}catch(e){jobs.shift();if(!session)sessions.shift();throw e}
      send(202,{id:job.id,sessionId:s.id})
      pump()
    }catch(e){if(!res.headersSent)send(e instanceof SyntaxError?400:500,{error:e.message})}
  })
  server.once('listening',pump)
  server.on('close',()=>{
    closed=true;native.close();db.close()
    for(const job of jobs)if(active(job)){job.state='已中断';job.controller.abort()}
    store.flush()
  })
  return server
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const key=process.env.HUB_SESSION_KEY||randomBytes(12).toString('base64url')
  delete process.env.HUB_SESSION_KEY
  const engines=[]
  if(process.env.HUB_PROJECT)engines.push('Codex')
  if(process.env.OLLAMA_MODEL)engines.push('Ollama')
  if(!engines.length)throw Error('请配置 HUB_PROJECT 或 OLLAMA_MODEL，见 README.md')
  const storeFile=resolve(process.env.HUB_DATA_DIR||resolve(homedir(),'.aupaat'),'sessions.json')
  const history=process.env.HUB_IMPORT_FILE?JSON.parse(readFileSync(process.env.HUB_IMPORT_FILE,'utf8').replace(/^\uFEFF/,'')).jobs:[]
  delete process.env.HUB_IMPORT_FILE
  let nativeKey
  try{nativeKey=readFileSync(resolve(homedir(),'.aupaat','native.key'),'utf8').trim()}catch(e){if(e.code!=='ENOENT')throw e}
  createHub(key,engines,execute,{storeFile,history,nativeKey}).listen(8765,'127.0.0.1',()=>console.log('http://127.0.0.1:8765  连接码',key))
}
