import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

// Read/list requests share the same Codex home and account as the desktop CLI.
export function codexRequest(method,params,{bin=process.env.CODEX_BIN||'codex',args=['app-server','--listen','stdio://'],cwd=process.env.HUB_PROJECT}={}) {
 return new Promise((resolve,reject)=>{
  const child=spawn(bin,args,{cwd,windowsHide:true,stdio:['pipe','pipe','pipe']})
  let done=false
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const finish=(error,result)=>{
   if(done)return
   done=true;clearTimeout(timer);lines.close();child.stdin.end()
   const cleanup=setTimeout(()=>child.kill(),3000)
   child.once('close',()=>clearTimeout(cleanup))
   error?reject(error):resolve(result)
  }
  const send=m=>child.stdin.write(JSON.stringify(m)+'\n')
  const timer=setTimeout(()=>finish(Error('读取电脑会话超时')),30000)
  child.stderr.resume()
  child.on('error',e=>finish(Error('无法连接电脑 Codex · '+e.message)))
  child.stdin.on('error',()=>finish(Error('电脑 Codex 通信中断')))
  child.on('close',()=>finish(Error('电脑 Codex 连接已关闭')))
  lines.on('line',line=>{
   let m
   try{m=JSON.parse(line)}catch{return finish(Error('无效的 Codex 协议数据'))}
   if(m.error)return finish(Object.assign(Error(m.error.message),{rpcRejected:true}))
   if(m.id===1&&m.result){send({method:'initialized',params:{}});send({id:2,method,params})}
   else if(m.id===2&&m.result)finish(null,m.result)
   else if(m.method&&Object.hasOwn(m,'id'))send({id:m.id,error:{code:-32601,message:'此连接仅用于读取会话'}})
  })
  send({id:1,method:'initialize',params:{clientInfo:{name:'aracat',version:'0.2.0'},capabilities:{experimentalApi:true}}})
 })
}
