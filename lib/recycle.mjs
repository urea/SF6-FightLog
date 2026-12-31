import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const run=promisify(execFile)
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false})
const invalid='録画フォルダを確認してください。リンクや特殊なファイルは移動できません。'

async function windowsRecycle(folders){
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const helper=fileURLToPath(new URL('./recycle.ps1',import.meta.url))
  const payload=Buffer.from(JSON.stringify(folders)).toString('base64')
  const {stdout}=await run(shell,['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass',
    '-File',helper,'-Payload',payload],{windowsHide:true})
  if(stdout.trim()!=='RECYCLED')throw Error('Windows のごみ箱への移動を確認できません。')
}

// Do not follow a junction in the library, a cache directory or its ancestors.
function directory(folder){
  const {root}=path.parse(folder)
  let current=root
  for(const name of folder.slice(root.length).split(path.sep).filter(Boolean)){
    current=path.join(current,name)
    const info=stat(current)
    if(!info)return false
    if(!info.isDirectory())throw Error(invalid)
  }
  return true
}

// A volume can reject recycling (e.g. a movie larger than its bin quota).
// Keep temporary NTFS links until the shell confirms every folder. No video
// bytes are copied. A failure midway restores even the first moved directory.
function protect(source,backup,links){
  fs.mkdirSync(backup)
  for(const name of fs.readdirSync(source)){
    const file=path.join(source,name),copy=path.join(backup,name)
    const info=fs.lstatSync(file)
    if(info.isDirectory())protect(file,copy,links)
    else if(info.isFile()){
      fs.linkSync(file,copy)
      links.push(copy)
    }else throw Error(invalid)
  }
}

function restore(source,backup){
  if(!stat(source))return fs.renameSync(backup,source)
  if(!fs.lstatSync(source).isDirectory())throw Error(invalid)
  for(const name of fs.readdirSync(backup)){
    const copy=path.join(backup,name),file=path.join(source,name)
    if(fs.lstatSync(copy).isDirectory())restore(file,copy)
    else if(!stat(file))fs.linkSync(copy,file)
    else{
      const a=fs.lstatSync(copy,{bigint:true}),b=fs.lstatSync(file,{bigint:true})
      if(a.dev!==b.dev||a.ino!==b.ino)throw Error(invalid)
    }
  }
}

export async function recycleRecording(lib,local,{id,revision,startedAt},move=windowsRecycle){
  if(typeof id!=='string'||!id||id==='_local')throw Error(invalid)
  const record=lib.dir(id)
  if(!directory(record)||!stat(path.join(record,'record.json'))?.isFile())throw Error(invalid)
  const r=lib.read(id)
  if(!Number.isSafeInteger(revision)||revision!==r.revision||startedAt!==r.startedAt)
    throw Error('録画の情報が変わりました。内容を確認してからやり直してください。')
  if(!['ready','error'].includes(r.status))throw Error('録画・保存・整理中は削除できません。')
  const folders=[record,path.join(local,'analysis',id),path.join(local,'live',id)].filter(directory)
  // Protect each folder on its own volume. Media may live on a different
  // drive from the analysis cache and NTFS hard links cannot cross volumes.
  const backups=new Map(),copies=[]
  const links=[]
  let keep=false
  try{
    try{
      for(const folder of folders){
        const root=fs.realpathSync.native(path.dirname(folder))
        if(!backups.has(root))backups.set(root,fs.mkdtempSync(path.join(root,'.recycle-')))
        const copy=path.join(backups.get(root),String(copies.length))
        copies.push(copy)
        protect(folder,copy,links)
      }
    }
    catch{throw Error('安全に移動するための準備ができません。録画はそのままです。保存先の権限とハードリンク対応をご確認ください。')}
    try{
      await move(folders)
      if(folders.some(p=>stat(p))||links.some(p=>fs.lstatSync(p).nlink<2))throw Error('未完了')
    }catch{
      try{folders.forEach((folder,i)=>restore(folder,copies[i]))}
      catch{
        keep=true
        throw Error('移動が中断されました。保護用データを残しました。保存場所　'+[...backups.values()].join('、'))
      }
      throw Error('ごみ箱に移動できませんでした。録画は元の場所に残っています。使用中のファイルやごみ箱の容量をご確認ください。')
    }
  }finally{
    // Only the newly created private link tree may be cleaned up here.
    if(!keep)for(const [root,backup] of backups){
      const checked=fs.realpathSync.native(backup)
      if(checked!==backup||path.dirname(checked)!==root||!/^\.recycle-[a-zA-Z0-9]{6}$/.test(path.basename(checked)))
        throw Error('保護用フォルダの場所が変わったため、片付けを中止しました。')
      fs.rmSync(checked,{recursive:true,force:true,maxRetries:2})
    }
  }
}
