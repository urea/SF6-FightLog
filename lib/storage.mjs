import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {validateRecord,probe} from './library.mjs'

const marker='.fightlog-library.json'
const config=root=>path.join(root,'runtime','storage.json')
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false})
function json(p){
  if(!stat(p)?.isFile())throw Error('データの管理ファイルがありません。')
  return JSON.parse(fs.readFileSync(p,'utf8'))
}
function localDir(dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\'))throw Error('ローカルのフォルダを選んでください。')
  for(let p=path.resolve(dir);;p=path.dirname(p)){
    if(!stat(p)?.isDirectory())throw Error('リンクや存在しないフォルダは使えません。')
    if(p===path.dirname(p))return
  }
}
function libraryId(dir){
  localDir(dir)
  const id=json(path.join(dir,marker)).libraryId
  if(!/^[0-9a-f-]{36}$/.test(id))throw Error('FightLogの録画フォルダを指定してください。')
  return id
}
export function recordsPath(root){
  const file=config(root)
  if(!stat(file))return path.join(root,'records')
  try{
    const setting=json(file)
    if(setting.libraryId===libraryId(setting.records))return path.resolve(setting.records)
  }catch{}
  throw Error('録画保存先を確認できません。ドライブを再接続するか、Data.cmd で録画フォルダを選び直してください。')
}
export function assertStorage(root,base){
  if(recordsPath(root)!==path.resolve(base))throw Error('録画保存先が変更されました。FightLogを再起動してください。')
}

const recordingId=/^\d{14}_[a-f\d]{8}-[a-f\d]{3}$/i
function backup(dir,id){
  try{
    const data=validateRecord(json(path.join(dir,'record.backup.json')),id)
    if(['ready','indexing'].includes(data.status)&&data.durationMs>0)return data
  }catch{}
}
function inspect(lib,id){
  const dir=lib.dir(id)
  if(!stat(dir)?.isDirectory())return
  const record=stat(path.join(dir,'record.json')),video=stat(path.join(dir,'video.mp4'))
  if((record&&!record.isFile())||(video&&!video.isFile()))
    return {id,problem:'特殊なファイルがあるため確認できません。',repairable:false}
  let data
  try{data=lib.read(id)}catch{}
  if(data&&!['indexing','ready'].includes(data.status))return
  if(!video?.size)return {id,problem:'動画がありません。元の video.mp4 を戻してください。',repairable:false}
  if(!data){
    const source=backup(dir,id)?'backup':'video'
    return {id,repairable:true,source,problem:source==='backup'?
      '録画情報が読めません。予備コピーから復元できます。':
      '録画情報が読めません。動画から再解析できます。相談記録は動画から復元できません。'}
  }
}
export function storageIssues(lib){
  const issues=[]
  for(const item of fs.readdirSync(lib.base,{withFileTypes:true})){
    if(!item.isDirectory()||!recordingId.test(item.name))continue
    try{
      const issue=inspect(lib,item.name)
      if(issue)issues.push(issue)
    }catch{issues.push({id:item.name,problem:'録画フォルダを確認できません。',repairable:false})}
  }
  return issues
}

export async function repairRecord(lib,id,readVideo=probe){
  if(!recordingId.test(id)||!inspect(lib,id)?.repairable)throw Error('修復できる録画情報がありません。')
  const dir=lib.dir(id),video=path.join(dir,'video.mp4'),file=path.join(dir,'record.json')
  const before=stat(video),info=await readVideo(video)
  const after=stat(video)
  if(!inspect(lib,id)?.repairable||before.size!==after.size||before.mtimeMs!==after.mtimeMs)
    throw Error('録画が変更されました。もう一度確認してください。')
  const saved=backup(dir,id)
  if(saved&&Math.abs(saved.durationMs-info.durationMs)>1000)
    throw Error('動画の長さが予備コピーと一致しません。元の録画を確認してください。')
  const r=saved??{id,label:'復旧した対戦録画',startedAt:new Date(before.birthtimeMs).toISOString(),
    durationMs:info.durationMs,hasAudio:!!info.audio,matches:[],notes:[],status:'indexing',
    revision:0,file:'video.mp4',analysisScope:'matches'}
  if(stat(file))fs.copyFileSync(file,path.join(dir,'record.damaged-'+randomUUID()+'.json'),fs.constants.COPYFILE_EXCL)
  lib.save({...r,revision:r.revision+1})
  return {id,source:saved?'backup':'video'}
}

// Offline operations create independent copies. The old library is never
// removed and the active path changes only after the last copy succeeds.
function inside(dir,p){
  const relative=path.relative(dir,p)
  return !relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep))
}
function bytes(source){
  const s=stat(source)
  if(s?.isFile())return s.size
  if(!s?.isDirectory())throw Error('リンクや特殊なファイルはコピーできません。')
  return fs.readdirSync(source).reduce((sum,name)=>sum+bytes(path.join(source,name)),0)
}
function ensureSpace(parent,needed){
  const {bsize,bavail}=fs.statfsSync(parent)
  if(bsize*bavail<needed+64*1024**2)
    throw Error('コピー先に十分な空き容量がありません。必要な容量は約 '+Math.ceil(needed/1024**2+64)+' MB です。')
}
function copy(source,destination){
  const s=stat(source)
  if(s?.isDirectory()){
    fs.mkdirSync(destination)
    for(const name of fs.readdirSync(source))copy(path.join(source,name),path.join(destination,name))
  }else if(s?.isFile()){
    fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL)
    if(stat(destination)?.size!==s.size||stat(source)?.mtimeMs!==s.mtimeMs)throw Error('コピー中にデータが変わりました。')
    fs.utimesSync(destination,s.atime,s.mtime)
  }else throw Error('リンクや特殊なファイルはコピーできません。')
}
function select(root,records){
  const dir=path.join(root,'runtime')
  fs.mkdirSync(dir,{recursive:true})
  localDir(dir)
  const file=config(root),tmp=file+'.'+randomUUID()
  fs.writeFileSync(tmp,JSON.stringify({records,libraryId:libraryId(records)}),{flag:'wx',flush:true})
  fs.renameSync(tmp,file)
}
const extras=['personal','exports','runtime/capture.json','runtime/windows.json']
function restoreExtra(src,dest,name,skipped){
  if(!stat(dest)){copy(src,dest);return}
  if(stat(src)?.isDirectory()&&stat(dest)?.isDirectory()){
    for(const item of fs.readdirSync(src))restoreExtra(path.join(src,item),path.join(dest,item),name+'/'+item,skipped)
    return
  }
  skipped.push(name)
}
export function transfer(root,mode,input,destination){
  root=path.resolve(root)
  localDir(input)
  const folder=path.resolve(input)
  if(inside(root,folder))throw Error('FightLog本体の外にあるフォルダを選んでください。')
  if(mode==='connect'){
    if(stat(path.join(folder,'..','.fightlog-backup.json')))throw Error('バックアップを使うには「復元」を選んでください。')
    select(root,folder)
    return {path:folder}
  }
  if(!['backup','change','restore'].includes(mode))throw Error('操作を選んでください。')
  const restoring=mode==='restore'
  if(restoring){
    if(json(path.join(folder,'.fightlog-backup.json')).format!==1)throw Error('FightLogのバックアップを選んでください。')
    libraryId(path.join(folder,'records'))
  }
  const source=restoring?path.join(folder,'records'):recordsPath(root)
  localDir(source)
  const destParent=restoring?(destination??path.dirname(folder)):folder
  localDir(destParent)
  if(inside(root,destParent)||restoring&&inside(folder,destParent))throw Error('本体とバックアップの外を選んでください。')
  if(inside(source,destParent))throw Error('現在の録画フォルダの外を選んでください。')
  const saving=mode==='backup'
  const entries=fs.readdirSync(source).filter(n=>!['current.json',marker].includes(n))
  const mainSize=entries.reduce((sum,n)=>sum+bytes(path.join(source,n)),0)
  const extraRoot=saving?root:folder
  let extraSize=0
  if(saving||restoring){
    localDir(path.join(extraRoot,'runtime'))
    for(const name of extras)if(stat(path.join(extraRoot,name)))extraSize+=bytes(path.join(extraRoot,name))
  }
  const sameVolume=fs.statSync(destParent).dev===fs.statSync(root).dev
  ensureSpace(destParent,mainSize+(saving||sameVolume?extraSize:0))
  if(restoring&&!sameVolume)ensureSpace(root,extraSize)
  const out=fs.mkdtempSync(path.join(destParent,saving?'FightLog-backup-':'FightLog-records-'))
  const target=saving?path.join(out,'records'):out
  if(saving)fs.mkdirSync(target)
  for(const name of entries)copy(path.join(source,name),path.join(target,name))
  fs.writeFileSync(path.join(target,marker),JSON.stringify({libraryId:randomUUID()}),{flag:'wx'})
  if(saving){
    fs.mkdirSync(path.join(out,'runtime'))
    for(const name of extras)if(stat(path.join(root,name)))copy(path.join(root,name),path.join(out,name))
    fs.writeFileSync(path.join(out,'.fightlog-backup.json'),JSON.stringify({format:1}),{flag:'wx'})
    return {path:out}
  }
  const skipped=[]
  if(restoring){
    for(const name of extras){
      const src=path.join(folder,name),dest=path.join(root,name)
      localDir(path.dirname(src))
      if(!stat(src))continue
      localDir(path.dirname(dest))
      restoreExtra(src,dest,name,skipped)
    }
  }
  select(root,target)
  return {path:target,skipped}
}
