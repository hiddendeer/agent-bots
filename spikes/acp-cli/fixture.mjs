import {createInterface} from 'node:readline'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
const scenario=process.argv[2], sessionId='fixture'
const send=obj=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}))
let promptId
function done(content){
  send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:content}}}})
  send({id:promptId,result:{stopReason:'end_turn',usage:{inputTokens:1,outputTokens:2}}})
}
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,result}=JSON.parse(line)
  if(method==='initialize')send({id,result:{protocolVersion:1,agentCapabilities:{}}})
  if(method==='session/new')send({id,result:{sessionId}})
  if(method==='session/prompt'){
    promptId=id
    if(scenario==='crash')process.exit(23)
    if(scenario==='read')send({id:51,method:'fs/read_text_file',params:{sessionId,path:join(process.cwd(),'sample.txt')}})
    if(scenario==='write')send({id:52,method:'session/request_permission',params:{sessionId,
      toolCall:{toolCallId:'write-1',title:'create result.txt',kind:'edit'},
      options:['allow_once','reject_once'].map(kind=>({kind,optionId:kind,name:kind}))}})
  }
  if(method==='session/cancel')send({id:promptId,result:{stopReason:'cancelled'}})
  if(id===51)done(result.content)
  if(id===52){
    if(result.outcome.optionId==='allow_once')writeFileSync('result.txt','APPROVED',{flag:'wx'})
    done('completed')
  }
})
