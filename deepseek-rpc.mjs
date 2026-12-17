import {readFileSync,existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import WebSocket from 'ws'

export const DEEPSEEK_ENGINE='DeepSeek Harness'
export const discoveryFile=()=>process.env.DEEPSEEK_BRIDGE_FILE||join(homedir(),'.aracat','deepseek-harness.json')
export const hasDeepSeek=()=>existsSync(discoveryFile())
export function readDeepSeekConfig(){
  let config
  try{config=JSON.parse(readFileSync(discoveryFile(),'utf8'))}catch{throw Error('请先在 DeepSeek Harness 桌面安装 ARACAT 桥接插件')}
  return validateConfig(config)
}
export function validateConfig(config){
  const url=new URL(config.url)
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('DeepSeek 桥接地址必须是本机根地址')
  if(config.protocol!==1||typeof config.token!=='string'||!/^[\w-]{43}$/.test(config.token))throw Error('DeepSeek 桥接配置无效或协议版本不兼容')
  return {...config,url:url.origin}
}

// Wire reference: deepseek-harness 9e7a095, client/connection + api/gateway.
export class DeepSeekClient{
  constructor(config=readDeepSeekConfig()){
    this.config=validateConfig(config);this.streams=new Map();this.closed=false
  }
  get headers(){return {Authorization:'Bearer '+this.config.token}}
  async check(){
    const r=await fetch(this.config.url+'/aracat/info',{headers:this.headers,redirect:'error',signal:AbortSignal.timeout(5000)})
    if(!r.ok)throw Error('DeepSeek 桌面桥接认证失败 · HTTP '+r.status)
    const info=await r.json()
    if(info.bridge!=='aracat-deepseek-bridge'||info.protocol!==1)throw Error('连接目标不是受支持的 DeepSeek 桌面桥接')
    return info
  }
  async rpc(method,args,signal){
    if(this.closed)throw Error('DeepSeek 连接已关闭')
    const rpcId=randomUUID()
    const r=await fetch(this.config.url+'/api/'+method,{method:'POST',redirect:'error',headers:{...this.headers,'Content-Type':'application/json'},
      body:JSON.stringify({type:'client-request',rpcId,method,payload:{args}}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)})
    if(!r.ok)throw Error('DeepSeek 接口失败 · '+method+' · HTTP '+r.status)
    const body=await r.json()
    if(body.type!=='server-response'||body.rpcId!==rpcId||typeof body.result?.ok!=='boolean')throw Error('DeepSeek 返回了不兼容的协议响应')
    if(!body.result.ok)throw Object.assign(Error(body.result.error?.message||'DeepSeek 请求失败'),{code:body.result.error?.code})
    return body.result.value
  }
  call(method,request={},signal){return this.rpc(method,{[method==='session/list'?'_request':'request']:request},signal)}
  async attachSession(sessionId,signal){
    const r=await fetch(this.config.url+'/aracat/attach-session',{method:'POST',headers:{...this.headers,'Content-Type':'application/json'},
      body:JSON.stringify({sessionId}),redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)})
    if(!r.ok)throw Error('DeepSeek 工作区关联失败，请更新桌面桥接插件 · HTTP '+r.status)
    return r.json()
  }
  async connect(){
    if(this.opening)return this.opening
    this.opening=(async()=>{
      await this.check()
      const ws=this.socket=new WebSocket(this.config.url.replace(/^http/,'ws')+'/api/remote.mux',{headers:this.headers,handshakeTimeout:10000,maxPayload:16*1024*1024})
      ws.on('message',data=>{
        try{
          const m=JSON.parse(data.toString()),s=this.streams.get(m.streamId)
          if(!s)return
          if(m.type==='item')s.push(m.value)
          else if(m.type==='error')s.fail(Object.assign(Error(m.error?.message||'DeepSeek 事件流失败'),{code:m.error?.code}))
          else if(m.type==='end')s.fail(Error('DeepSeek 事件流已结束'))
          else throw Error('未知 DeepSeek 流消息')
        }catch(e){this.fail(e)}
      })
      ws.on('close',()=>this.fail(Error('DeepSeek 桌面连接中断；请重连同步，已发送的消息不会自动重发')))
      ws.on('error',()=>this.fail(Error('DeepSeek 桌面连接失败')))
      await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);ws.once('close',()=>reject(Error('DeepSeek 连接已关闭')))})
      if(this.closed){ws.close();throw Error('DeepSeek 连接已关闭')}
    })()
    return this.opening
  }
  fail(error){for(const s of this.streams.values())s.fail(error)}
  async stream(endpoint,args,signal){
    await this.connect();signal?.throwIfAborted()
    if(this.closed||this.socket.readyState!==WebSocket.OPEN)throw Error('DeepSeek 事件连接不可用，请重连')
    const id=randomUUID(),queue=[];let failure,waiter,ended=false
    const wake=()=>{waiter?.();waiter=null}
    const entry={push:value=>{if(queue.length>=2048){entry.fail(Error('DeepSeek 事件积压，请重连同步'));return}queue.push(value);wake()},fail:error=>{failure=error;wake()}}
    this.streams.set(id,entry)
    const close=()=>{
      if(ended)return
      ended=true;this.streams.delete(id);signal?.removeEventListener('abort',abort)
      if(this.socket.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify({type:'cancel',streamId:id}))
      wake()
    }
    const abort=()=>{entry.fail(signal.reason||Error('已取消'));close()}
    signal?.addEventListener('abort',abort,{once:true})
    this.socket.send(JSON.stringify({type:'open',streamId:id,endpoint,payload:{args}}))
    return {close,[Symbol.asyncIterator](){return this},async next(){
      while(!failure&&!ended&&!queue.length)await new Promise(r=>{waiter=r})
      if(failure){close();throw failure}
      if(queue.length)return {done:false,value:queue.shift()}
      return {done:true}
    },async return(){close();return {done:true}}}
  }
  close(){this.closed=true;this.fail(Error('DeepSeek 连接已关闭'));this.socket?.close()}
}
