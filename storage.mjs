import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {dirname} from 'node:path'

export function publicJob({controller,queue,control,completion,steering,...job}) { return job }

function storedJob(job){
  const requests=(job.requests||[]).map(({id,kind,title,status,decision,createdAt,resolvedAt})=>
    ({id,kind,title,status,decision,createdAt,resolvedAt}))
  return {...publicJob(job),requests}
}

export function openStore(file) {
  let state={version:1,sessions:[],jobs:[]}
  if(file&&existsSync(file)) {
    state=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
    if(state.version!==1||!Array.isArray(state.sessions)||!Array.isArray(state.jobs))throw Error('会话存档格式无效，未覆盖原文件')
  }
  for(const job of state.jobs){
    if(['运行中','等待审批'].includes(job.state)){
      job.state='已中断'
      job.error='电脑服务已重启。已保存的内容仍在，可以继续发送消息。'
    }
    for(const request of job.requests||[])if(request.status==='待处理')request.status='已失效'
  }
  let timer,error
  const flush=()=>{
    clearTimeout(timer);timer=null
    if(!file)return
    try{
      mkdirSync(dirname(file),{recursive:true})
      writeFileSync(file+'.tmp',JSON.stringify({...state,jobs:state.jobs.map(storedJob)}),{encoding:'utf8',mode:0o600})
      renameSync(file+'.tmp',file)
      error=null
    }catch(e){error=e;throw Error('会话保存失败 · '+e.message)}
  }
  return {state,flush,get error(){return error?.message},schedule(){
    if(!timer)timer=setTimeout(()=>{try{flush()}catch{}},150)
  }}
}
