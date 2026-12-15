// Standalone Codex PermissionRequest handler. Empty output keeps native approval.
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

export function signature(key,body){
  return createHmac('sha256',key).update(body).digest('hex')
}
export function matches(key,body,mac){
  return typeof mac==='string'&&/^[a-f0-9]{64}$/.test(mac)&&
    timingSafeEqual(Buffer.from(signature(key,body)),Buffer.from(mac))
}
export function validEvent(e){
  return e?.hook_event_name==='PermissionRequest'&&['Bash','apply_patch'].includes(e.tool_name)&&
    [e.session_id,e.turn_id,e.cwd,e.tool_input?.command].every(v=>typeof v==='string'&&v.trim())
}
export async function relay(event,key,port=8765){
  if(!validEvent(event)||!key)return
  const {session_id,turn_id,cwd,tool_name,tool_input,hook_event_name}=event
  const nonce=randomUUID()
  const body=JSON.stringify({nonce,at:Date.now(),event:{session_id,turn_id,cwd,tool_name,tool_input,hook_event_name}})
  if(Buffer.byteLength(body)>120000)return
  const url='http://127.0.0.1:'+port+'/local/permission'
  const r=await fetch(url,{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(48000),
    headers:{'X-Aupaat-Signature':signature(key,body)}})
  if(!r.ok)return
  const {behavior,mac}=await r.json()
  if(!['allow','deny'].includes(behavior)||!matches(key,nonce+'/'+behavior,mac))return
  return {hookSpecificOutput:{hookEventName:'PermissionRequest',decision:{behavior}}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    const key=readFileSync(join(homedir(),'.aupaat','native.key'),'utf8').trim()
    let raw=''
    process.stdin.setEncoding('utf8')
    for await(const part of process.stdin){raw+=part;if(raw.length>256000)throw Error()}
    const result=await relay(JSON.parse(raw),key)
    if(result)process.stdout.write(JSON.stringify(result))
  }catch{/* No decision. Codex continues its ordinary review flow. */}
}
