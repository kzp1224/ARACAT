import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const mode=process.argv[2]||'allow'
const selectedModel=process.argv[3]||''
const write=m=>process.stdout.write(JSON.stringify(m)+'\n')
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line)
  if(m.method==='thread/unsubscribe'){
    write({id:m.id,result:{status:'unsubscribed'}})
    write({method:'thread/closed',params:m.params})
  }
  if(m.method==='initialize'){
    assert.equal(m.params.capabilities.requiredHumanApproval,true)
    write({id:m.id,result:{userAgent:'fixture'}})
  }
  if(m.method==='thread/start'){
    assert.equal(m.params.sandbox,'read-only')
    assert.equal(m.params.approvalPolicy,'on-request')
    assert.equal(m.params.approvalsReviewer,'user')
    if(selectedModel)assert.equal(m.params.model,selectedModel)
    write({id:m.id,result:{thread:{id:'thread-1'}}})
  }
  if(m.method==='turn/start'){
    if(selectedModel)assert.equal(m.params.model,selectedModel)
    write({id:m.id,result:{turn:{id:'turn-1'}}})
    write({id:'permission-1',method:mode==='unknown'?'vendor/unknown':'item/commandExecution/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',itemId:'cmd-1',command:'Write-Output AUPAAT_TEST',cwd:'test',reason:'协议通道测试',startedAtMs:Date.now()}})
  }
  if(m.id==='permission-1'&&m.result){
    assert.equal(m.result.decision,mode==='deny'?'decline':'accept')
    write({method:'item/completed',params:{threadId:'thread-1',item:{id:'reply',type:'agentMessage',text:'协议审批已收到 '+m.result.decision}}})
    write({method:'turn/completed',params:{threadId:'thread-1',turn:{status:'completed'}}})
  }
})
