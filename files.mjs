import {readdir,realpath,stat,open} from 'node:fs/promises'
import {resolve,relative,isAbsolute,basename,extname} from 'node:path'
import {randomBytes,createHash} from 'node:crypto'

const types={'.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.pdf':'application/pdf','.txt':'text/plain','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation','.png':'image/png','.jpg':'image/jpeg','.zip':'application/zip'}
export const downloadId=path=>createHash('sha256').update(resolve(path)).digest('hex')
export function fileDownloads(directory,{ttl=10*60*1000,presentedFiles=()=>[]}={}){
  const root=resolve(directory),tickets=new Map()
  const inside=p=>{const r=relative(root,p);return r!==''&&!r.startsWith('..')&&!isAbsolute(r)}
  async function checked(path,presented=false){
    if(!isAbsolute(path)||process.platform==='win32'&&(!/^[a-z]:[\\/]/i.test(path)||path.slice(2).includes(':')))throw Error('文件路径不可用')
    if(!presented&&(!inside(path)||await realpath(root)!==root))throw Error('文件路径不可用')
    if(await realpath(path)!==path)throw Error('文件路径不可用')
    const s=await stat(path)
    if(!s.isFile()||s.size>100*1024*1024)throw Error('文件不可用或超过 100 MB')
    return s
  }
  async function list(sessionId){
    const files=[]
    async function walk(dir,depth=0){
      if(depth>8||files.length>=500)return
      for(const e of await readdir(dir,{withFileTypes:true})){
        if(e.name.startsWith('.')||e.isSymbolicLink())continue
        const path=resolve(dir,e.name)
        if(e.isDirectory()){await walk(path,depth+1);continue}
        try{const s=await checked(path);files.push({id:downloadId(path),name:basename(path),size:s.size,modified:s.mtime.toISOString(),path})}catch{}
        if(files.length>=500)break
      }
    }
    try{if(await realpath(root)===root)await walk(root)}catch(e){if(e.code!=='ENOENT')throw e}
    // Only durable, successful presentation events admit files outside outputs.
    // A caller supplies an opaque ID and session identity, never an arbitrary path.
    for(const file of presentedFiles(sessionId).slice(0,500)){
      if(typeof file.path!=='string'||!isAbsolute(file.path))continue
      const path=resolve(file.path),id=downloadId(path)
      if(files.some(f=>f.id===id))continue
      try{
        const s=await checked(path,true)
        files.push({id,name:basename(path),size:s.size,modified:s.mtime.toISOString(),path,presented:true,source:'DeepSeek 交付'})
      }catch{}
    }
    return files.sort((a,b)=>b.modified.localeCompare(a.modified))
  }
  return {
    async list(sessionId){return (await list(sessionId)).map(({path,presented,...f})=>f)},
    async ticket(id,sessionId){
      for(const [k,v] of tickets)if(v.expires<Date.now())tickets.delete(k)
      if(tickets.size>=1000)throw Error('下载请求过多，请稍后重试')
      const file=(await list(sessionId)).find(f=>f.id===id)
      if(!file)throw Error('文件不存在，请刷新列表')
      const token=randomBytes(24).toString('hex')
      tickets.set(token,{...file,expires:Date.now()+ttl})
      return {url:'/downloads/'+token+'?name='+encodeURIComponent(file.name)}
    },
    async send(token,res){
      const file=tickets.get(token)
      if(!file||file.expires<Date.now()){tickets.delete(token);res.writeHead(410);res.end('下载链接已过期，请重新点击下载');return}
      let handle
      try{
        await checked(file.path,file.presented)
        handle=await open(file.path,'r')
        const s=await handle.stat()
        if(!s.isFile()||s.size!==file.size||s.mtime.toISOString()!==file.modified)throw Error('文件已变化，请重新下载')
        res.writeHead(200,{'Content-Type':types[extname(file.name).toLowerCase()]||'application/octet-stream','Content-Length':s.size,'Content-Disposition':"attachment; filename=download; filename*=UTF-8''"+encodeURIComponent(file.name),'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'})
        const stream=handle.createReadStream();stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res)
      }catch{await handle?.close();if(!res.headersSent){res.writeHead(404);res.end('文件不可用')}else res.destroy()}
    }
  }
}
