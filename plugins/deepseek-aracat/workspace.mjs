import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {timingSafeEqual} from 'node:crypto'
export const name='aracat-deepseek-workspace'
export const inject=['webServer','sessionController','workspaceRegistry']
export function apply(ctx,config={}){
  // Repair only explicitly named sessions; retain existing desktop grouping and archive state.
  const dispose=ctx.webServer.register({
    path:'/aracat/attach-session',kind:'exact',auth:'required',
    async handler(req,res){
      res.setHeader('Content-Type','application/json')
      if(req.method!=='POST'){res.writeHead(405);res.end('{}');return}
      try{
        const {token}=JSON.parse(readFileSync(config.discoveryFile||join(homedir(),'.aracat','deepseek-harness.json'),'utf8'))
        const expected=Buffer.from('Bearer '+token),actual=Buffer.from(req.headers.authorization||'')
        if(actual.length!==expected.length||!timingSafeEqual(actual,expected)){res.writeHead(403);res.end('{}');return}
        let body=''
        for await(const chunk of req){body+=chunk;if(body.length>4096)throw Error('Request too large')}
        const {sessionId}=JSON.parse(body)
        if(typeof sessionId!=='string'||!sessionId)throw Error('Session ID required')
        let workspace=ctx.workspaceRegistry.list().find(w=>w.sessionIds.includes(sessionId))
        if(!workspace){
          const result=await ctx.sessionController.resolveAgent(sessionId)
          if(result.error)throw result.error
          const path=result.agent.session.header.cwd
          if(!path)throw Error('Session has no working directory')
          workspace=await ctx.workspaceRegistry.resolveByPath(path)||await ctx.workspaceRegistry.create(path)
          await workspace.attachSession(sessionId)
        }
        res.writeHead(200);res.end(JSON.stringify({workspaceId:workspace.id}))
      }catch(e){res.writeHead(400);res.end(JSON.stringify({error:e.message}))}
    }
  })
  ctx.effect(()=>dispose,'aracat workspace route')
}
