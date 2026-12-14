import {createHub} from './server.mjs'
import assert from 'node:assert/strict'
import {once} from 'node:events'
const server=createHub('test',['Codex','Ollama'],async(e,p,s)=>{
 if(p==='wait')return new Promise((_,fail)=>s.addEventListener('abort',()=>fail(Error())))
 return e+' '+p
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const url='http://127.0.0.1:'+server.address().port
const api=(body,path='/jobs')=>fetch(url+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer test'},body:JSON.stringify(body)})
try{
 assert.equal((await fetch(url+'/jobs')).status,401)
 assert.equal((await api({engine:'bad',prompt:'x'})).status,400)
 assert.equal((await api({engine:'Codex',prompt:'hello'})).status,202)
 assert.equal((await (await api()).json()).jobs[0].answer,'Codex hello')
 const {id}=await (await api({engine:'Ollama',prompt:'wait'})).json()
 await api({},'/stop/'+id)
 assert.equal((await (await api()).json()).jobs[0].state,'已停止')
 console.log('PASS')
}finally{server.close()}
