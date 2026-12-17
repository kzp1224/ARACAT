import {test} from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {WebSocketServer} from 'ws'
import {DeepSeekClient,validateConfig} from './deepseek-rpc.mjs'
import {executeDeepSeek,deepSeekApproval,deepSeekReply,publicDeepSeekEvent} from './deepseek.mjs'
import {createApprovalQueue} from './approvals.mjs'
import {deepSeekSessions} from './deepseek-sessions.mjs'
import {conversations} from './sessions.mjs'
import {listDeepSeekModels,modelId,modelSelection} from './deepseek-models.mjs'
import {createHub} from './server.mjs'
import {resolve} from 'node:path'

async function fixture(t,{approval=false,disconnect=false,hold=false,busy=false,presented=[],records=[]}={}){
  const token='x'.repeat(43),calls=[],replies=[],sockets=new Set()
  let next=0,prompt,activeSocket
  const send=(streamId,value)=>activeSocket.send(JSON.stringify({type:'item',streamId,value}))
  const event=(type,data)=>send(activeSocket.follow,{type:'event',event:{seq:next++,time:Date.now(),type,data}})
  const complete=()=>{
    if(presented.length)event('deliverables/presented',{turn:1,callId:'present',files:presented})
    send(activeSocket.follow,{type:'assistant-stream',frame:{type:'chunk',attemptId:'a',chunk:{type:'reasoning-delta',text:'PRIVATE'}}})
    send(activeSocket.follow,{type:'assistant-stream',frame:{type:'chunk',attemptId:'a',chunk:{type:'text-delta',text:'Hello'}}})
    event('assistant/message',{turn:1,message:{id:'a',content:[{type:'reasoning',text:'PRIVATE'},{type:'text',text:'Hello'}]}})
    event('turn/end',{turn:1,reason:{kind:'completed'}})
  }
  const server=http.createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401);res.end();return}
    res.setHeader('content-type','application/json')
    if(req.url==='/aracat/info'){res.end(JSON.stringify({bridge:'aracat-deepseek-bridge',protocol:1}));return}
    if(req.url==='/aracat/attach-session'){let body='';for await(const part of req)body+=part;assert.equal(JSON.parse(body).sessionId,'s');calls.push({method:'attach-session'});res.end(JSON.stringify({workspaceId:'w'}));return}
    let text='';for await(const part of req)text+=part
    const msg=JSON.parse(text),args=msg.payload.args
    calls.push({method:msg.method,args})
    let value={accepted:true}
    if(msg.method==='session/list'){assert.deepEqual(args,{_request:{}});value={items:[{sessionId:'s',cwd:'C:/project',running:false}]}}
    if(msg.method==='workspace/create')value={workspace:{workspaceId:'w'}}
    if(msg.method==='session/create'){assert.deepEqual(args.request,{workspaceId:'w'});value={sessionId:'s'}}
    if(msg.method==='models/catalog')value={default:{provider:'p',model:'m'},groups:[{id:'p',name:'Provider',models:[{id:'m',name:'Model'},{id:'other',name:'Other'}]}]}
    if(msg.method==='session/selectModel')value={selected:{provider:args.request.provider,model:args.request.model}}
    if(msg.method==='session/state')value={cursor:next,running:busy,queue:[],pendingInput:[]}
    if(msg.method==='session/prompt'){
      prompt=args.request
      assert.equal(prompt.sessionId,'s');assert.equal(prompt.mode,'queue')
      event('user/message',{id:'u',source:{kind:'user',rpcId:prompt.requestId},content:prompt.content})
      event('turn/start',{turn:1})
      if(disconnect)activeSocket.close()
      else if(approval){
        send(activeSocket.events,{type:'waterfall',eventId:'other',agentId:'unrelated',event:'approval/request',request:{toolName:'shell'}})
        send(activeSocket.events,{type:'waterfall',eventId:'ask',agentId:'s',event:'approval/request',request:{toolName:'shell',reason:'run test'}})
      }else if(!hold)complete()
    }
    if(msg.method==='$events/result'){replies.push(args);if(args.eventId==='ask')complete()}
    res.end(JSON.stringify({type:'server-response',rpcId:msg.rpcId,result:{ok:true,value}}))
  })
  const wss=new WebSocketServer({noServer:true})
  server.on('upgrade',(req,socket,head)=>{
    if(req.headers.authorization!=='Bearer '+token){socket.destroy();return}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req))
  })
  wss.on('connection',ws=>{
    sockets.add(ws);activeSocket=ws
    ws.on('message',raw=>{
      const m=JSON.parse(raw)
      if(m.type!=='open')return
      if(m.endpoint==='$events'){ws.events=m.streamId;send(m.streamId,{type:'ready',clientId:'client',host:{home:'C:/Users/test'}})}
      else if(m.endpoint==='session/follow'){
        assert.equal(m.payload.args.request.address.sessionId,'s');ws.follow=m.streamId
        send(m.streamId,{type:'snapshot',header:{id:'s',cwd:'C:/project'},cursor:0,records,hasMore:false,projections:{values:{}}})
      }
    })
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{for(const socket of sockets)socket.terminate();wss.close();server.closeAllConnections();server.close()})
  const config={url:'http://127.0.0.1:'+server.address().port,token,protocol:1}
  return {config,calls,replies,get prompt(){return prompt},client:()=>new DeepSeekClient(config),event}
}

test('real HTTP + WebSocket: create/resume, public output, approval isolation and exact replies',async t=>{
  const f=await fixture(t,{approval:true}),items=[],outputs=[],saved=[]
  const controller=new AbortController(),job={requests:[]},queue=createApprovalQueue(job,controller.signal,()=>{})
  const result=await executeDeepSeek('test',controller.signal,{
    session:{cwd:'C:/project'},deepseekSession:id=>saved.push(id),output:text=>outputs.push(text),item:i=>items.push(i),
    ...queue,async request(spec){const p=queue.request(spec);const id=job.requests.at(-1).id;assert.equal(queue.decide(id,{action:'allow'}).status,200);assert.equal(queue.decide(id,{action:'allow'}).status,409);return p}
  },{client:f.client()})
  assert.equal(result,'Hello');assert.deepEqual(saved,['s'])
  assert.ok(!JSON.stringify({outputs,items}).includes('PRIVATE'))
  assert.deepEqual(f.replies.find(r=>r.eventId==='other').outcome,{kind:'next'})
  assert.deepEqual(f.replies.find(r=>r.eventId==='ask').outcome,{kind:'result',value:'allowed-once'})
  assert.equal(f.calls.filter(c=>c.method==='session/prompt').length,1)
  assert.equal(f.calls[0].method,'workspace/create')
})

test('DeepSeek catalog and model selection use provider identity before sending',async t=>{
  const f=await fixture(t),selected=[]
  const models=await listDeepSeekModels(f.client())
  assert.equal(models[0].default,true)
  assert.deepEqual(modelSelection(models[0].id),{provider:'p',model:'m'})
  assert.notEqual(modelId({provider:'p',model:'m'}),modelId({provider:'q',model:'m'}))
  await executeDeepSeek('test',new AbortController().signal,{
    session:{cwd:'C:/project'},model:models[1].id,deepseekModel:id=>selected.push(id),output(){},request(){}
  },{client:f.client()})
  assert.deepEqual(selected,[models[1].id])
  const methods=f.calls.map(c=>c.method)
  assert.ok(methods.indexOf('session/selectModel')<methods.indexOf('session/prompt'))
  assert.deepEqual(f.calls.find(c=>c.method==='session/selectModel').args.request,{sessionId:'s',provider:'p',model:'other'})
})
test('connection loss never replays a possibly accepted prompt',async t=>{
  const f=await fixture(t,{disconnect:true})
  await assert.rejects(executeDeepSeek('x',new AbortController().signal,{session:{deepseekSessionId:'s'},output(){},request(){}},{client:f.client()}),/连接|事件/)
  assert.equal(f.calls.filter(c=>c.method==='session/create').length,0)
  assert.equal(f.calls.filter(c=>c.method==='session/prompt').length,1)
})

test('busy desktop session rejects model changes before prompt admission',async t=>{
  const f=await fixture(t,{busy:true})
  await assert.rejects(executeDeepSeek('test',new AbortController().signal,{
    session:{deepseekSessionId:'s'},model:modelId({provider:'p',model:'other'}),output(){},request(){}
  },{client:f.client()}),/正在运行/)
  assert.ok(!f.calls.some(c=>['session/selectModel','session/prompt','session/create'].includes(c.method)))
})

test('mobile HTTP routes expose DeepSeek models, validate selection and persist actual model',async t=>{
  const f=await fixture(t)
  const hub=createHub('test',['DeepSeek Harness'],(engine,prompt,signal,context)=>executeDeepSeek(prompt,signal,context,{client:f.client()}),{
    deepseekModels:()=>listDeepSeekModels(f.client()),desktopRequest:()=>{throw Error('Must not call Codex')}
  })
  hub.listen(0,'127.0.0.1');await once(hub,'listening')
  t.after(()=>{hub.closeAllConnections();hub.close()})
  const api=async(path,body)=>{
    const r=await fetch('http://127.0.0.1:'+hub.address().port+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify(body)})
    return {status:r.status,data:await r.json()}
  }
  const catalog=await api('/models?engine=DeepSeek%20Harness')
  assert.equal(catalog.status,200)
  const model=catalog.data.models[1].id
  assert.equal((await api('/jobs',{engine:'DeepSeek Harness',prompt:'test',model:'unknown'})).status,400)
  const started=await api('/jobs',{engine:'DeepSeek Harness',prompt:'test',model})
  assert.equal(started.status,202)
  let detail
  for(let n=0;n<100;n++){
    detail=(await api('/sessions/'+started.data.sessionId)).data
    if(detail.jobs[0]?.state==='已完成')break
    await new Promise(r=>setTimeout(r,10))
  }
  assert.equal(detail.jobs[0].state,'已完成')
  assert.equal(detail.session.deepseekSessionId,'s')
  assert.equal(detail.session.model,model)
  assert.equal(detail.session.selectedModel,model)
  assert.deepEqual(f.calls.find(c=>c.method==='session/create').args.request,{workspaceId:'w'})
})
test('cancel forwards to original session',async t=>{
  const f=await fixture(t,{hold:true}),controller=new AbortController()
  const running=executeDeepSeek('x',controller.signal,{session:{deepseekSessionId:'s'},output(){},request(){}},{client:f.client()})
  const rejection=assert.rejects(running)
  while(!f.prompt)await new Promise(r=>setTimeout(r,5))
  controller.abort()
  await rejection
  for(let i=0;i<100&&!f.calls.some(c=>c.method==='session/cancel');i++)await new Promise(r=>setTimeout(r,5))
  assert.ok(f.calls.some(c=>c.method==='session/cancel'&&c.args.request.sessionId==='s'))
})
test('desktop list/import uses separate identity and never calls Codex RPC',async t=>{
  const f=await fixture(t),db=conversations(undefined,[],()=>{throw Error('Codex must not be used')})
  const bridge=deepSeekSessions(db,{clientFactory:f.client});t.after(()=>{bridge.close();db.close()})
  await assert.rejects(bridge.sync('not-listed'),/先从/)
  const list=await bridge.list();assert.equal(list.threads[0].engine,'DeepSeek Harness')
  const s=await bridge.sync('s');assert.equal(s.deepseekSessionId,'s');assert.equal(s.threadId,undefined)
})

test('successful presentation events produce file cards live and on history replay',async t=>{
  const path=resolve('测试交付.docx'),files=[{path,description:'Word document'}],items=[]
  const live=await fixture(t,{presented:files})
  await executeDeepSeek('test',new AbortController().signal,{session:{cwd:process.cwd()},output(){},item:i=>items.push(i),request(){}},{client:live.client()})
  assert.equal(items.find(i=>i.type==='fileDelivery').files[0].path,path)
  assert.equal(publicDeepSeekEvent({type:'tool/call',data:{name:'present',files}}),null,'a call alone is not a successful delivery')
  const records=[
    {type:'user/message',data:{id:'u',source:{kind:'user'},content:[{type:'text',text:'Send file'}]}},
    {type:'deliverables/presented',data:{turn:1,callId:'present',files}},
    {type:'assistant/message',data:{message:{id:'a',content:[{type:'text',text:'Delivered'}]}}},
    {type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}
  ].map((event,seq)=>({type:'event',event:{...event,seq,time:Date.now()}}))
  const f=await fixture(t,{records}),db=conversations(undefined,[],()=>{throw Error('Codex must not be used')})
  const bridge=deepSeekSessions(db,{clientFactory:f.client});t.after(()=>{bridge.close();db.close()})
  await bridge.list();const s=await bridge.sync('s')
  assert.equal(db.jobs[0].items.find(i=>i.type==='fileDelivery').files[0].path,path)
  bridge.stop(s);await bridge.sync('s')
  assert.equal(db.jobs.length,1)
  assert.equal(db.jobs[0].items.filter(i=>i.type==='fileDelivery').length,1,'history replay does not duplicate file cards')
})
test('question schemas, unsupported requests, and private text filtering',()=>{
  assert.equal(deepSeekApproval({event:'unknown'}),null)
  assert.equal(deepSeekApproval({event:'user-questions/request',request:{questions:[{id:'q',question:'Q',multiSelect:true}]}}),null)
  const frame={event:'user-questions/request',request:{questions:[{id:'q',question:'Q',options:[{label:'A'}]}]}}
  assert.equal(deepSeekApproval(frame).fields[0].allowOther,true)
  assert.deepEqual(deepSeekReply(frame,{action:'submit',values:{q:'A'}}).value,{answers:[{id:'q',selected:['A']}]})
  assert.equal(publicDeepSeekEvent({type:'assistant/reasoning',data:{text:'hidden'}}),null)
  assert.throws(()=>validateConfig({url:'http://example.com',protocol:1,token:'x'.repeat(43)}),/本机/)
})
