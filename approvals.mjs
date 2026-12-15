import {randomUUID} from 'node:crypto'

// Agent adapters submit exact operations and translate the user's decision themselves.
// The browser never supplies executable commands or a replacement permission scope.
export function createApprovalQueue(job, signal, changed=()=>{}) {
  const pending=new Map()
  job.requests=[]
  const update=()=>{
    if(!signal.aborted) job.state=pending.size?'等待审批':'运行中'
    changed()
  }
  function cancelAll(message='申请已失效') {
    for(const entry of pending.values()) {
      entry.record.status='已失效'
      entry.record.resolvedAt=new Date().toISOString()
      entry.reject(Error(message))
    }
    pending.clear()
  }
  signal.addEventListener('abort',()=>cancelAll('任务已停止或超时'),{once:true})
  return {
    async request(spec) {
      if(signal.aborted) throw Error('任务已停止')
      if(pending.size>=16 || job.requests.length>=100) throw Error('权限申请数量超过限制')
      if(!spec.title || !Array.isArray(spec.actions) || !spec.actions.length) throw Error('申请缺少标题或可用操作')
      if(JSON.stringify(spec).length>256000) throw Error('权限申请内容过大，无法完整展示')
      const record={...structuredClone(spec),id:randomUUID(),status:'待处理',createdAt:new Date().toISOString()}
      job.requests.push(record)
      return new Promise((resolve,reject)=>{
        pending.set(record.id,{record,resolve,reject})
        update()
      })
    },
    decide(id,body) {
      const entry=pending.get(id)
      if(!entry || signal.aborted) return {status:409,error:'申请已处理或已失效，请刷新'}
      const {record}=entry
      const action=record.actions.find(a=>a.id===body?.action)
      if(!action) return {status:400,error:'无效的审批选项'}
      const values=Object.create(null)
      if(action.needsInput) {
        for(const field of record.fields||[]) {
          const value=body.values?.[field.id]
          if(value==null || value==='') {
            if(field.required) return {status:400,error:'请填写 '+field.label}
            continue
          }
          if(field.type==='boolean') {
            if(typeof value!=='boolean') return {status:400,error:'无效的选项值'}
          } else if(field.type==='number' || field.type==='integer') {
            if(typeof value!=='number' || !Number.isFinite(value) || (field.type==='integer'&&!Number.isInteger(value))) return {status:400,error:'请输入有效数字'}
            if((field.minimum!=null&&value<field.minimum)||(field.maximum!=null&&value>field.maximum)) return {status:400,error:'数字超出范围'}
          } else if(typeof value!=='string'||value.length>8000) return {status:400,error:'输入内容无效或过长'}
          if(field.options?.length && !field.allowOther && !field.options.some(o=>o.value===value)) return {status:400,error:'请选择提供的选项'}
          values[field.id]=value
        }
      }
      pending.delete(id)
      record.status=action.id==='deny'?'已拒绝':action.id==='cancel'?'已取消':'已回复'
      record.decision=action.label
      record.resolvedAt=new Date().toISOString()
      // Responses (especially passwords and tokens) are never included in job history.
      entry.resolve({action:action.id,values})
      update()
      return {status:200}
    },
    withdraw(requestKey) {
      for(const [id,entry] of pending)if(entry.record.requestKey===requestKey){
        pending.delete(id)
        entry.record.status='已失效'
        entry.record.resolvedAt=new Date().toISOString()
        entry.resolve({action:'cancel',withdrawn:true,values:{}})
      }
      update()
    },
    close:cancelAll
  }
}
