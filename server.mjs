import http from 'node:http'
import {randomBytes,randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const page=readFileSync(new URL('./index.html',import.meta.url))
export async function execute(engine,prompt,signal){
  if(engine==='Ollama'){
    const r=await fetch('http://127.0.0.1:11434/api/generate',{
      method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.OLLAMA_MODEL,prompt,stream:false})
    })
    if(!r.ok) throw Error('请检查 Ollama 服务和模型名')
    return (await r.json()).response
  }
  if(engine!=='Codex')throw Error('未知工具')
  return new Promise((ok,fail)=>{
    const child=spawn(process.env.CODEX_BIN||'codex',
      ['exec','--ephemeral','--skip-git-repo-check','--sandbox','read-only','-'],
      {cwd:process.env.HUB_PROJECT,signal,windowsHide:true})
    let out=''
    child.stdout.setEncoding('utf8').on('data',x=>{out=(out+x).slice(-64000)})
    child.stderr.resume()
    child.stdin.on('error',()=>{})
    child.on('error',()=>fail(Error('请检查 Codex 可执行文件')))
    child.on('close',code=>code===0?ok(out):fail(Error('Codex 执行失败，请检查电脑端登录和项目路径')))
    child.stdin.end(prompt)
  })
}
export function createHub(key,engines,run=execute){
  const jobs=[]
  return http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    if(req.method==='GET'&&req.url==='/'){
      res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});return res.end(page)
    }
    if(req.headers.authorization!=='Bearer '+key)return send(401,{})
    if(req.method==='GET'&&req.url==='/jobs')return send(200,{engines,jobs:jobs.map(({controller,...j})=>j)})
    if(req.method!=='POST')return send(404,{})
    const cancel=jobs.find(j=>req.url==='/stop/'+j.id)
    if(cancel){
      if(cancel.state==='运行中'){cancel.state='已停止';cancel.controller.abort()}
      return send(200,{})
    }
    if(req.url!=='/jobs')return send(404,{})
    try{
      let body=''
      req.setEncoding('utf8')
      for await(const part of req){body+=part;if(body.length>16000)return send(413,{})}
      const {engine,prompt}=JSON.parse(body)
      if(!engines.includes(engine)||typeof prompt!=='string'||!prompt.trim()||prompt.length>4000)return send(400,{})
      if(jobs.filter(j=>j.state==='运行中').length>=3)return send(429,{})
      if(jobs.length>=30)jobs.splice(jobs.findLastIndex(j=>j.state!=='运行中'),1)
      const controller=new AbortController()
      const job={id:randomUUID(),engine,prompt,state:'运行中',answer:'',controller}
      jobs.unshift(job)
      send(202,{id:job.id})
      const timer=setTimeout(()=>{job.state='超时';controller.abort()},600000)
      try{
        const result=await run(engine,prompt,controller.signal)
        if(!controller.signal.aborted){
          if(!result?.trim())throw Error('未收到输出')
          job.answer=result.slice(0,64000)
          job.state='已完成'
        }
      }catch(e){
        if(!controller.signal.aborted){job.state='失败';job.answer=e.message}
      }finally{clearTimeout(timer)}
    }catch{if(!res.headersSent)send(400,{})}
  })
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const key=randomBytes(12).toString('base64url')
  const engines=[]
  if(process.env.HUB_PROJECT)engines.push('Codex')
  if(process.env.OLLAMA_MODEL)engines.push('Ollama')
  if(!engines.length)throw Error('请配置 HUB_PROJECT 或 OLLAMA_MODEL，见 README.md')
  createHub(key,engines).listen(8765,'127.0.0.1',()=>console.log('http://127.0.0.1:8765  连接码',key))
}
