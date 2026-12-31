// Keep the mutating transfer commands offline and out of the HTTP API.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import {fileURLToPath} from 'node:url'
import {checkUpdate,claimServer,pcPort,portable} from '../lib/desktop.mjs'
import {recordsPath,transfer} from '../lib/storage.mjs'
const home=fileURLToPath(new URL('../',import.meta.url))
const [command,input,destination]=process.argv.slice(2)
async function main(){
  if(command==='status')return recordsPath(home)
  if(!input)throw Error('保存先のフォルダを選んでください。')
  checkUpdate()
  claimServer()
  if(!portable){
    const guard=net.createServer()
    await new Promise((resolve,reject)=>{
      guard.once('error',()=>reject(Error('FightLogを終了してからもう一度お試しください。')))
      guard.listen(pcPort,'127.0.0.1',resolve)
    })
    guard.unref()
  }
  if(['backup','change'].includes(command))fs.mkdirSync(recordsPath(home),{recursive:true})
  const result=transfer(home,command,input,destination)
  return result.path+(result.skipped?.length?'\n既存のため上書きしなかった項目　'+result.skipped.join('、'):'')
}
try{console.log(await main())}
catch(e){
  console.log(e.code==='ENOSPC'?'コピー先の空き容量が不足しています。':e.message)
  process.exitCode=1
}
