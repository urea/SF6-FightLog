// Local CLI and desktop server always agree on the URL. A staged smoke
// test can use its own high loopback port alongside an existing installation.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
export const portable=fs.existsSync(path.join(root,'release.json'))
const alternate=portable&&process.env.FIGHTLOG_VERIFY_PORT
export const pcPort=alternate?Number(alternate):4289
if(alternate&&(!Number.isInteger(pcPort)||pcPort<49152||pcPort>65535))throw Error('検証ポートが不正です')
export const pcOrigin='http://127.0.0.1:'+pcPort
const pidFile=path.join(root,'runtime/server.pid')
const fileStat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
function activePid(file){
  const s=fileStat(file)
  if(!s)return null
  if(!s.isFile()||s.nlink!==1)throw Error('サーバーの管理ファイルを確認してください')
  const pid=Number(fs.readFileSync(file,'ascii').trim())
  if(!Number.isInteger(pid)||pid<1||pid>2147483647)throw Error('サーバーのプロセス番号が不正です')
  try{process.kill(pid,0);return pid}catch(e){if(e.code==='ESRCH')return null;throw e}
}
export const owner=()=>activePid(pidFile)
export function checkUpdate(){
  if(['.fightlog-update.lock','.fightlog-pending.json'].some(f=>fileStat(path.join(root,f))))
    throw Error('更新中です。中断した場合は Update.cmd から復元してください。')
}
export function claimServer(){
  const runtime=path.dirname(pidFile)
  fs.mkdirSync(runtime,{recursive:true})
  if(!fileStat(runtime).isDirectory())throw Error('runtime のリンクは使用できません')
  checkUpdate()
  if(owner())throw Error('このフォルダでFightLogが起動中です')
  if(fileStat(pidFile))fs.unlinkSync(pidFile)
  fs.writeFileSync(pidFile,String(process.pid),{flag:'wx'})
  process.once('exit',()=>{
    try{if(fs.readFileSync(pidFile,'ascii')===String(process.pid))fs.unlinkSync(pidFile)}catch{}
  })
  checkUpdate()
  if(activePid(path.join(runtime,'setup.pid')))throw Error('セットアップ完了までお待ちください。')
}
export async function verifyServer(){
  const pid=owner()
  if(pid){
    const r=await fetch(pcOrigin+'/api/init',{redirect:'error',signal:AbortSignal.timeout(3500)}).catch(()=>null)
    if(r?.ok&&(await r.json()).desktopPid===pid)return
  }
  throw Error('このフォルダの start.cmd でFightLogを起動してから操作してください。')
}
