import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const mode=process.argv[2]||'normal'
const sessionId='acp-session-1'
const write=message=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n')
let loaded=false,promptRequestId=null,pendingPermission=false
const lines=createInterface({input:process.stdin,crlfDelay:Infinity})
lines.on('line',line=>{
  if(!line.trim())return
  const message=JSON.parse(line)
  if(message.method==='initialize'&&Object.hasOwn(message,'id')){
    assert.equal(message.params.protocolVersion,2)
    assert.equal(message.params.clientCapabilities.fs.readTextFile,false)
    assert.equal(message.params.clientCapabilities.fs.writeTextFile,false)
    write({id:message.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[]}})
    return
  }
  if(message.method==='authenticate'&&Object.hasOwn(message,'id')){
    assert.equal(message.params.methodId,'external')
    write({method:'_codebuddy.ai/authUrl',params:{authUrl:'https://www.workbuddy.cn/login?state=fixture-state',provider:'external'}})
    write({id:message.id,result:{_meta:{'codebuddy.ai/userinfo':{userNickname:'模拟用户',userId:'fixture-user'}}}})
    return
  }
  if(message.method==='session/new'&&Object.hasOwn(message,'id')){
    assert.ok(message.params.cwd)
    assert.deepEqual(message.params.mcpServers,[])
    write({id:message.id,result:{sessionId}})
    return
  }
  if(message.method==='session/resume'&&Object.hasOwn(message,'id')){
    assert.equal(message.params.sessionId,sessionId)
    assert.ok(message.params.cwd)
    loaded=true
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'旧历史不应出现在回答中'}}}})
    write({id:message.id,result:{sessionId}})
    return
  }
  if(message.method==='session/prompt'&&Object.hasOwn(message,'id')){
    assert.equal(message.params.sessionId,sessionId)
    const text=message.params.prompt?.[0]?.text||''
    promptRequestId=message.id
    if(mode==='stop'){
      write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'开始'}}}})
      return
    }
    if(mode==='unknown'){
      write({id:'vendor-request-1',method:'fs/write_text_file',params:{sessionId,path:'test.txt',content:'x'}})
      return
    }
    if(mode==='refusal'){
      write({id:message.id,result:{stopReason:'refusal'}})
      return
    }
    if(['allow','deny','allow-always-only'].includes(mode)){
      const toolCall={toolCallId:'tool-1',title:'执行命令',kind:'execute',status:'pending',rawInput:{command:'echo test'}}
      write({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',...toolCall}}})
      const options=mode==='allow-always-only'
        ?[{optionId:'allow-always',name:'始终允许',kind:'allow_always'},{optionId:'reject-once',name:'拒绝',kind:'reject_once'}]
        :[{optionId:'allow-once',name:'允许一次',kind:'allow_once'},{optionId:'allow-always',name:'始终允许',kind:'allow_always'},{optionId:'reject-once',name:'拒绝',kind:'reject_once'},{optionId:'reject-always',name:'始终拒绝',kind:'reject_always'}]
      pendingPermission=true
      write({id:'permission-1',method:'session/request_permission',params:{sessionId,toolCall,options}})
      return
    }
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call',toolCallId:'tool-normal',title:'读取文件',kind:'read',status:'pending'}}})
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'tool-normal',status:'completed'}}})
    const prefix=loaded?'已恢复 · ':''
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:prefix+'回复：'}}}})
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    write({id:message.id,result:{stopReason:'end_turn'}})
    return
  }
  if(message.method==='session/cancel'){
    if(mode==='stop'&&promptRequestId!=null)write({id:promptRequestId,result:{stopReason:'cancelled'}})
    return
  }
  if(pendingPermission&&message.id==='permission-1'&&Object.hasOwn(message,'result')){
    pendingPermission=false
    const optionId=message.result?.outcome?.outcome==='selected'?message.result.outcome.optionId:''
    const answer=optionId==='allow-once'?'已允许':optionId==='reject-once'?'已拒绝':'错误选项：'+optionId
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed'}}})
    write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:answer}}}})
    write({id:promptRequestId,result:{stopReason:'end_turn'}})
    return
  }
})
lines.on('close',()=>process.exit(0))
