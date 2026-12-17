import {randomBytes,timingSafeEqual} from 'node:crypto'
import {mkdirSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'

export const name='aracat-deepseek-bridge'
export const inject=['connection','connection.authentication','webServer']
export const protocol=1

// Installs an independent credential through the supported provider registry.
// No Desktop private credential is read and no second Host is launched.
export function apply(ctx,config={}){
  const url=ctx.webServer.getOrigin()
  if(!['127.0.0.1','[::1]','localhost'].includes(new URL(url).hostname))throw Error('ARACAT bridge requires a loopback Host')
  const token=randomBytes(32).toString('base64url')
  const expected=Buffer.from('Bearer '+token)
  const peer=ctx.connection.createPeer({principal:{kind:'owner'},interactions:'answer'})
  ctx.connection.authentication.register({authenticate(request){
    const header=request.headers instanceof Headers?request.headers.get('authorization'):request.headers.authorization
    if(typeof header!=='string')return
    const actual=Buffer.from(header)
    if(actual.length===expected.length&&timingSafeEqual(actual,expected))return peer
  }})
  const removeRoute=ctx.webServer.register({
    path:'/aracat/info',kind:'exact',auth:'required',
    handler(req,res){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify({bridge:'aracat-deepseek-bridge',protocol,pid:process.pid}))
    }
  })
  const file=config.discoveryFile||join(homedir(),'.aracat','deepseek-harness.json')
  mkdirSync(dirname(file),{recursive:true,mode:0o700})
  writeFileSync(file,JSON.stringify({url,token,protocol,pid:process.pid}),{mode:0o600})
  ctx.effect(()=>()=>{
    removeRoute()
    try{if(JSON.parse(readFileSync(file,'utf8')).token===token)unlinkSync(file)}catch{}
  },'aracat discovery')
}
