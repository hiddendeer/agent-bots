// Optional Node launcher for existing Node workflows. All ACP logic lives in Go.
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const exeName=process.platform==='win32'?'abp.exe':'abp'
const localBin=fileURLToPath(new URL(exeName,import.meta.url))
export const bin=process.env.ABP_BIN || (existsSync(localBin)?localBin:exeName)
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const p=spawn(bin,process.argv.slice(2),{stdio:'inherit',windowsHide:true})
  p.on('error',()=>{console.log(JSON.stringify({code:10,error:'build_abp_first'}));process.exitCode=10})
  p.on('exit',code=>{process.exitCode=code??1})
}
