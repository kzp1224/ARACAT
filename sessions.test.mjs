import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHub} from './server.mjs'
import {openStore} from './storage.mjs'
const dir=mkdtempSync(join(tmpdir(),'aupaat-test-'))
const storeFile=join(dir,'sessions.json')
const thread={id:'desktop',name:'电脑记录',cwd:process.cwd()}
const turn=n=>({id:'turn'+n,startedAt:n,status:'completed',items:[
 {type:'userMessage',content:[{type:'text',text:'问题'+n},{type:'image',url:'hidden-image'}]},
 {type:'agentMessage',text:'回复'+n}
]})
let queued,reply,submissions=0
const desktopRequest=async(method,p)=>{
 if(method==='thread/list')return {data:[thread]}
 assert.equal(p.threadId,thread.id)
 if(method==='thread/read')return {thread:{...thread,status:{type:'active'}}}
 if(method==='thread/queue/add'){
  submissions++
  queued=p
  return {queuedSubmission:{id:'queued'}}
 }
 if(method==='thread/queue/delete'){
  assert.equal(p.queuedSubmissionId,'queued')
  return {deleted:true}
 }
 assert.equal(method,'thread/turns/list')
 if(reply)return {data:[reply,turn(2)]}
 return p.cursor?{data:[turn(1)]}:{data:[turn(2)],nextCursor:'older'}
}
let server,steered
const starts=[]
async function run(engine,prompt,signal,c){
 starts.push(prompt)
 if(prompt==='写入冲突')throw Object.assign(Error('conflict'),{code:'WRITER_CONFLICT'})
 if(prompt.startsWith('排队'))return prompt
 if(prompt==='新对话'){assert.equal(c.session.threadId,undefined);return '新回复'}
 assert.equal(c.session.threadId,thread.id)
 if(prompt==='运行'){
  c.controls({steer:async text=>{steered=text}})
  return new Promise(resolve=>signal.addEventListener('abort',()=>resolve('停止')))
 }
 if(prompt==='审批'){
  const reply=await c.request({kind:'input',title:'确认',details:{url:'hidden-url'},fields:[{id:'secret',type:'password'}],actions:[{id:'submit',label:'确认',needsInput:true}]})
  assert.equal(reply.values.secret,'hidden-password')
  return '完成'
 }
 c.output('部分结果')
 throw Error('中断测试')
}
async function start(){
 server=createHub('test',['Codex'],run,{storeFile,desktopRequest})
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
}
async function api(path,data,status=200){
 const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer test'},body:JSON.stringify(data)})
 assert.equal(r.status,status)
 return r.json()
}
const stop=()=>new Promise(resolve=>server.close(resolve))
try{
 await start()
 await api('/desktop')
 const {session}=await api('/desktop',{threadId:thread.id})
 const url='/sessions/'+session.id
 await api(url+'/older',{})
 await api(url+'/sync',{})
 assert.deepEqual((await api(url)).jobs.map(j=>j.prompt),['问题1','问题2'])
 await api('/jobs',{engine:'Codex',prompt:'新对话'},202)
 await stop()
 await start()
 assert.equal((await api('/sessions')).sessions.length,2)
 const send=(prompt,extra={},status=202)=>api(url+'/messages',{prompt,...extra},status)
 const {id}=await send('运行',{messageId:'once'})
 await send('运行',{messageId:'once'},200)
 await send('补充',{expectedJob:'wrong'},409)
 await send('补充',{expectedJob:id})
 assert.equal(steered,'补充')
 await api('/stop/'+id,{})
 assert.equal((await api(url)).jobs.at(-1).state,'已停止')
 const approval=await send('审批')
 const req=(await api(url)).jobs.at(-1).requests[0]
 await api('/jobs/'+approval.id+'/requests/'+req.id,{action:'submit',values:{secret:'hidden-password'}})
 await send('失败')
 const jobs=(await api(url)).jobs
 assert.equal(jobs.at(-2).answer,'完成')
 assert.equal(jobs.at(-1).answer,'部分结果')
 assert.equal(jobs.at(-1).error,'中断测试')
 assert.equal((await api(url)).session.desktopBusy,false)
 const desktop={desktop:true,messageId:'desktop-1'}
 const queuedJob=await send('接续',desktop)
 await send('接续',desktop,200)
 assert.equal(submissions,1)
 assert.equal(queued.input[0].text,'接续')
 await stop()
 await start()
 reply=turn(3)
 reply.items[0].clientId=queued.clientUserMessageId
 reply.items[0].content[0].text='接续'
 reply.status='interrupted'
 await api(url+'/sync',{})
 const getQueued=async()=> (await api(url)).jobs.find(j=>j.id===queuedJob.id)
 assert.equal((await getQueued()).desktopPending,true)
 reply.status='completed'
 await api(url+'/sync',{})
 assert.equal((await getQueued()).answer,'回复3')
 assert.equal((await getQueued()).desktopPending,undefined)
 assert.equal((await api(url)).jobs.filter(j=>j.turnId==='turn3').length,1)
 assert.equal(submissions,1)
 const pending=await send('撤回测试',{desktop:true})
 await api('/stop/'+pending.id,{})
 assert.equal((await api(url)).jobs.at(-1).state,'已撤回')
 const owner=await send('审批',{shared:true})
 const second=await send('排队二',{shared:true,messageId:'fifo-2'})
 await send('排队二',{shared:true,messageId:'fifo-2'},200)
 const removed=await send('排队撤回',{shared:true})
 await api('/stop/'+removed.id+'?queued=1',{})
 await send('排队三',{shared:true})
 const clients=await Promise.all([api(url),api(url)])
 assert.deepEqual(clients[0],clients[1])
 assert.deepEqual(clients[0].jobs.filter(j=>j.state==='排队中').map(j=>j.prompt),['排队二','排队三'])
 assert.equal(starts.at(-1),'审批')
 const request=clients[0].jobs.find(j=>j.id===owner.id).requests[0]
 await api('/jobs/'+owner.id+'/requests/'+request.id,{action:'submit',values:{secret:'hidden-password'}})
 for(let i=0;i<30&&starts.at(-1)!=='排队三';i++)await new Promise(r=>setTimeout(r,10))
 assert.deepEqual(starts.slice(-3),['审批','排队二','排队三'])
 await api('/stop/'+second.id+'?queued=1',{},409)
 const conflict=await send('写入冲突',{shared:true})
 assert.equal((await api(url)).jobs.find(j=>j.id===conflict.id).desktopPending,true)
 await send('排队四',{shared:true})
 assert.equal(starts.at(-1),'写入冲突')
 reply=turn(4)
 reply.items[0].clientId=queued.clientUserMessageId
 await api(url+'/sync',{})
 assert.equal(starts.at(-1),'排队四')
 reply=turn(5)
 reply.status='inProgress'
 await api('/sessions?view='+session.id)
 assert.equal((await api(url)).session.desktopBusy,true)
 const count=starts.length
 await send('桌面执行期间',{shared:true})
 assert.equal(starts.length,count)
 assert.equal(queued.input[0].text,'桌面执行期间')
 await stop()
 assert.doesNotMatch(readFileSync(storeFile,'utf8'),/hidden-|"controller":|"queue":/)
 const db=openStore(storeFile)
 db.state.jobs.unshift({state:'等待审批',requests:[{status:'待处理'}]})
 db.flush()
 const j=openStore(storeFile).state.jobs[0]
 assert.equal(j.state,'已中断')
 assert.equal(j.requests[0].status,'已失效')
 console.log('PASS session import, paging, restart, isolation, steering, approvals, privacy, interruption')
}finally{
 if(server?.listening)await stop()
 rmSync(dir,{recursive:true,force:true})
}
