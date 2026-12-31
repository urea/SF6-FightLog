import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {writeJSON} from './library.mjs'
import {version} from './version.mjs'

// Persist only known events. OBS, ffmpeg and OS messages can contain private
// paths, addresses and player names, so they never enter a support report.
const messages={
  retention:'自動削除の対象または保存先を確認してください',
  start:'録画を開始できませんでした',stop:'録画の停止を確認できませんでした',
  save:'保存した動画を確認できませんでした',obs_launch:'専用OBSを起動できませんでした',
  obs_close:'専用OBSの終了を確認できませんでした',obs_lost:'専用OBSに接続できません',
  obs_stopped:'録画が途中で止まりました',obs_stalled:'録画の進行を確認できません',
  disk_warning:'録画先の空き容量が少なくなっています',disk_stop:'容量不足のため録画停止を要求しました',
  disk_stop_failed:'容量不足時の録画停止に失敗しました',disk_error:'空き容量を確認できません',
  disk_preflight:'空き容量不足で録画を開始できませんでした',offline:'録画先にアクセスできません',
  recording:'録画が中断されました',indexing:'試合を整理できませんでした',analysis:'先行解析を保留しました',
  upload:'動画の取り込みに失敗しました',repair:'録画を修復できませんでした',export:'試合を書き出せませんでした',
  settings:'設定を保存できませんでした',watch:'録画の監視に失敗しました',diagnose:'診断を完了できませんでした'
}
const known=code=>typeof code==='string'&&Object.hasOwn(messages,code)
export function incidentLog(local,now=Date.now){
  const file=path.join(local,'incidents.json')
  let items=[]
  try{
    const data=JSON.parse(fs.readFileSync(file,'utf8'))
    items=data.filter(e=>known(e?.code)&&Number.isSafeInteger(e.at)&&e.at>0&&e.at<=8640000000000000)
      .slice(-100).map(({at,code})=>({at,code}))
  }catch{}
  return {
    add(code){
      if(!known(code))return
      const at=now()
      if(items.some(e=>e.code===code&&at>=e.at&&at-e.at<60000))return
      items.push({at,code})
      items=items.slice(-100)
      try{
        fs.mkdirSync(local,{recursive:true})
        writeJSON(file,items)
      }catch{console.warn('障害履歴を保存できません。')}
    },
    recent:()=>items.slice().reverse().map(({at,code})=>({at:new Date(at).toISOString(),code,message:messages[code]}))
  }
}

export function diagnosticReport(result,log){
  const checks=result.checks.map(({group,key,ok,message,fix})=>{
    const check={group,key,ok:!!ok}
    // Show component versions only when their entire value is a version.
    if(['Node.js','ffmpeg','ffprobe','Python / NumPy / OpenCV'].includes(key)){
      if(/^v?\d[\d. ]{0,60}$/.test(message))check.detail=message
    }else if(key==='専用OBS'||key==='H.264 の合成映像出力'||key==='技・フレーム検索')check.detail=message
    if(!ok&&fix)check.fix=fix
    return check
  })
  return {version,platform:process.platform,arch:process.arch,checks,
    encoders:result.targets.map(({key,ok})=>({key,ok})),events:log.recent()}
}

// Count the files managed by recycleRecording, not exports, backups or links.
async function folderBytes(folder){
  const stat=await fs.promises.lstat(folder).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(!stat)return 0
  if(stat.isFile())return stat.size
  if(!stat.isDirectory())return 0
  let bytes=0
  for(const name of await fs.promises.readdir(folder))bytes+=await folderBytes(path.join(folder,name))
  return bytes
}
export async function recordingUsage(lib,local,{temporary=true}={}){
  const usage=[]
  const roots=(temporary?['analysis','live']:['analysis']).map(name=>path.join(local,name))
    .filter(folder=>fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory())
  for(const {id} of lib.list()){
    try{
      let bytes=await folderBytes(lib.dir(id))
      for(const folder of roots)bytes+=await folderBytes(path.join(folder,id))
      usage.push({id,bytes})
    }catch{usage.push({id,bytes:null})}
  }
  return usage
}

export function openFolder(kind,root,records){
  const folder=new Map([['app',root],['records',records],['exports',path.join(root,'exports')]]).get(kind)
  if(!folder||process.platform!=='win32')throw Error('開くフォルダを確認してください。')
  if(kind==='exports')fs.mkdirSync(folder,{recursive:true})
  if(!fs.lstatSync(folder).isDirectory())throw Error('保存先が見つかりません。')
  return new Promise((resolve,reject)=>{
    const child=spawn(path.join(process.env.SystemRoot,'explorer.exe'),[folder],{windowsHide:true,stdio:'ignore'})
    child.once('spawn',()=>{child.unref();resolve({})})
    child.once('error',()=>reject(Error('フォルダを開けませんでした。')))
  })
}
