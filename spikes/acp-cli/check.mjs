import {bin} from './cli.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtempSync,existsSync,readFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import assert from 'node:assert/strict'

const env={...process.env,ABP_HOME:mkdtempSync(join(tmpdir(),'abp-test-'))}
const start=performance.now()
const daemon=spawn(bin,['daemon'],{env,windowsHide:true})
const lines=createInterface({input:daemon.stdout})
const control=(...args)=>{
  const r=spawnSync(bin,[...args,'--json'],{env,encoding:'utf8',timeout:8000,windowsHide:true})
  assert.equal(r.status,0,r.stdout)
  return JSON.parse(r.stdout)
}
async function run(engine,probe,code,choice,seconds=45){
  const args=['run','--engine',engine,'--probe',probe,'--timeout',String(seconds),'--stream']
  if(probe==='write')args.push('--mode','edit')
  const child=spawn(bin,args,{env,windowsHide:true})
  const done=once(child,'close')
  const events=[]
  for await(const line of createInterface({input:child.stdout})){
    const e=JSON.parse(line)
    events.push(e)
    assert.equal(e.seq,events.length)
    if(e.type==='approval.requested'){
      const a=control('status',e.taskId)
      assert.equal(a.state,'WAITING_APPROVAL')
      assert.equal(a.approvalId,e.payload.approvalId)
      if(choice)control(choice,e.taskId,a.approvalId)
    }
    if(e.type==='session.started'&&choice==='cancel')control('cancel',e.taskId)
  }
  const [actual]=await done
  const result=events.at(-1)
  console.log(JSON.stringify({engine,probe,choice,actual,id:result?.taskId,reason:result?.payload.reason,
    timeline:events.map(e=>[e.type,e.ms]),usage:result?.payload.usage}))
  assert.equal(actual,code)
  assert.equal(result.type,'task.finished')
  assert.equal(control('status',result.taskId).code,code)
  if(choice==='cancel'){
    assert.equal(control('cancel',result.taskId).state,'CANCELLED')
    assert.ok(events.some(e=>e.type==='session.cancelled'&&e.payload.confirmed))
  }
  if(probe==='write'){
    const path=result.payload.workspace
    const target=engine==='mock'?join(path,'result.txt'):join(dirname(path),'accepted.txt')
    assert.equal(existsSync(target),choice==='approve')
    if(choice==='approve')assert.equal(readFileSync(target,'utf8'),'APPROVED')
  }
  if(probe==='read'&&code===0){
    const output=events.filter(e=>e.type==='text.delta').map(e=>e.payload.text).join('').trim()
    assert.equal(output,readFileSync(join(result.payload.workspace,'sample.txt'),'utf8'))
  }
}
try{
  const [line]=await once(lines,'line',{signal:AbortSignal.timeout(8000)})
  const ready=JSON.parse(line)
  assert.ok(ready.ready)
  console.log(JSON.stringify({daemon:ready.pid,startupMs:Math.round(performance.now()-start)}))
  const test=(...args)=>run('mock',...args)
  if(process.argv.includes('--live-agy')){
    await run('agy-acp','read',0)
    await run('agy-acp','read',30,'cancel')
    await run('agy-acp','read',40,undefined,1)
    await run('agy-acp','write',0,'approve')
    await run('agy-acp','write',20,'reject')
  }else if(process.argv.includes('--codex-init')){
    await run('codex-acp','init',env.SPIKE_LOCAL_SESSION==='1'?0:10)
    if(env.SPIKE_LOCAL_SESSION==='1')await run('codex-acp','local-status',0)
  }else{
    await test('read',0)
    await test('write',0,'approve')
    await test('write',20,'reject')
    await test('write',20,undefined,2)
    await test('hang',30,'cancel')
    await test('hang',40,undefined,2)
    await test('crash',50)
    await test('read',0)
    const json=control('run','--engine','mock','--prompt','read sample.txt')
    assert.equal(json.state,'DONE')
    console.log(JSON.stringify({json:'ok',afterCrash:'ok'}))
  }
}finally{
  daemon.kill()
}
