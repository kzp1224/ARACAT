import {DeepSeekClient} from './deepseek-rpc.mjs'

export const modelId=selection=>selection?.provider&&selection?.model?JSON.stringify([selection.provider,selection.model]):undefined
export function modelSelection(id){
  let value
  try{value=JSON.parse(id)}catch{}
  if(!Array.isArray(value)||value.length!==2||value.some(v=>typeof v!=='string'||!v))throw Error('DeepSeek 模型选择无效')
  return {provider:value[0],model:value[1]}
}
export async function listDeepSeekModels(client=new DeepSeekClient()){
  try{
    const catalog=await client.rpc('models/catalog',{})
    return catalog.groups.flatMap(group=>group.models.map(model=>({
      id:modelId({provider:group.id,model:model.id}),name:group.name+' · '+model.name,
      default:group.id===catalog.default?.provider&&model.id===catalog.default?.model
    })))
  }finally{client.close()}
}
