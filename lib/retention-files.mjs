import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const marker='.fightlog-protected'
const recordingId=/^\d{14}_[a-f\d]{8}-[a-f\d]{3}$/
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false,bigint:true})
const unsafe='録画フォルダにリンクや管理対象外のファイルがあります。内容を確認してください。'

function folder(lib,id){
  if(typeof id!=='string'||!recordingId.test(id))throw Error('録画IDを確認してください。')
  const dir=path.resolve(lib.dir(id))
  if(dir!==path.join(path.resolve(lib.base),id))throw Error(unsafe)
  return dir
}

// Check every ancestor, including the external library and the cache roots.
function directory(dir){
  if(!path.isAbsolute(dir)||dir.startsWith('\\\\'))throw Error(unsafe)
  let current=path.parse(dir).root
  for(const name of dir.slice(current.length).split(path.sep)){
    current=path.join(current,name)
    const info=stat(current)
    if(!info)return false
    if(!info.isDirectory())throw Error(unsafe)
  }
  if(path.relative(dir,fs.realpathSync.native(dir))!=='')throw Error(unsafe)
  return true
}

export function isProtected(lib,id){
  // An unreadable or malformed marker is never permission to delete.
  try{return !!stat(path.join(folder(lib,id),marker))}
  catch{return true}
}

export function setProtected(lib,id,value){
  if(typeof value!=='boolean')throw Error('保護の設定を確認してください。')
  const dir=folder(lib,id)
  if(!directory(dir)||!stat(path.join(dir,'record.json'))?.isFile())throw Error(unsafe)
  lib.read(id)
  const file=path.join(dir,marker),info=stat(file),contents=id+'\n'
  if(info){
    if(!info.isFile()||info.nlink!==1n||info.size!==BigInt(contents.length)||fs.readFileSync(file,'utf8')!==contents)
      throw Error('保護ファイルを確認できないため変更できません。')
    if(!value)fs.unlinkSync(file)
  }else if(value)fs.writeFileSync(file,contents,{flag:'wx',flush:true})
  return value
}

// Match only files produced by the recorder, imports, repair and review tools.
// A new file type must be deliberately added here before automatic removal.
const files={
  recording:/^(?:record(?:\.backup|\.damaged-[a-f\d-]{36})?\.json|video\.mp4|source\.(?:mp4|mov|mkv|webm)|poster\.jpg|thumb-[\w-]{1,64}\.jpg|timeline(?:-context)?\.json)$/,
  analysis:/^(?:timeline|nameplates|profiles)\.json$/,
  live:/^(?:(?:progress|timeline)\.json|[a-f\d]{8}-[a-f\d]{3}\.(?:mp4|window))$/,
  review:/^auto-before-review-rev\d+\.json$/,
  frames:/^(?:frames\.json|sheet\.jpg(?:\.jpg)?|(?:overview|check)-\d+\.jpg|ms-\d+(?:(?:-hud\d+-\d+)+|\.jpg\.hud(?:-hud\d+-\d+)?)?\.jpg)$/
}

function inspect(dir,kind){
  const names=[],children=[]
  for(const name of fs.readdirSync(dir)){
    const file=path.join(dir,name),info=stat(file)
    if(info?.isFile()&&info.nlink===1n&&files[kind].test(name))names.push(name)
    else if(info?.isDirectory()&&kind==='recording'&&name==='review')children.push(inspect(file,'review'))
    else if(info?.isDirectory()&&kind==='review'&&/^\d+-\d+-[A-Za-z0-9]{6}$/.test(name))children.push(inspect(file,'frames'))
    else throw Error(unsafe)
  }
  return {dir,names,children,identity:stat(dir)}
}

function same(a,b){
  return a&&b&&a.dev===b.dev&&a.ino===b.ino
}

async function clean({dir,names,children,identity}){
  if(!directory(dir)||!same(identity,stat(dir)))throw Error(unsafe)
  for(const child of children)await clean(child)
  // Review folders may contain thousands of frames. Bounded asynchronous
  // removals keep OBS monitoring responsive. Never recursively delete extras.
  for(let i=0;i<names.length;i+=16){
    if(!same(identity,stat(dir)))throw Error(unsafe)
    await Promise.all(names.slice(i,i+16).map(name=>fs.promises.unlink(path.join(dir,name))))
  }
  await fs.promises.rmdir(dir)
}

export async function purgeRecording(lib,local,{id,revision,startedAt}){
  const dir=folder(lib,id)
  if(!directory(dir)||!stat(path.join(dir,'record.json'))?.isFile())throw Error(unsafe)
  if(isProtected(lib,id))throw Error('保護中の録画は削除できません。')
  const record=lib.read(id),video=stat(path.join(dir,'video.mp4'))
  if(record.status!=='ready'||record.liveParts||!video?.isFile()||!video.size||
     record.revision!==revision||record.startedAt!==startedAt)throw Error('録画の状態が変わったため自動削除を中止しました。')
  const sources=[['analysis',path.resolve(local,'analysis',id)],['live',path.resolve(local,'live',id)],['recording',dir]]
  const staged=[]
  // Rename within each parent so external drives need no copy or hard links.
  // No await before commit. No other server action can interleave a protect,
  // library edit or recording restart between the checks and the rename.
  try{
    for(const [kind,source] of sources){
      if(!directory(source)){
        if(kind==='recording')throw Error(unsafe)
        continue
      }
      const target=path.join(path.dirname(source),'.purge-'+randomUUID())
      const before=stat(source)
      if(stat(target))throw Error(unsafe)
      fs.renameSync(source,target)
      staged.push({source,target,kind,before})
    }
    for(const item of staged){
      if(!directory(item.target)||!same(item.before,stat(item.target)))throw Error(unsafe)
      item.tree=inspect(item.target,item.kind)
    }
    const main=staged.at(-1),file=path.join(main.target,'video.mp4')
    if(!same(video,stat(file))||!main.tree.names.includes('record.json'))throw Error(unsafe)
    main.tree.names=main.tree.names.filter(name=>name!=='video.mp4')
    // A locked recording should still have all its metadata when restored.
    fs.unlinkSync(file)
  }catch(error){
    let incomplete=false
    for(const {source,target,before} of staged.reverse()){
      try{
        if(stat(source)||!directory(target)||!same(before,stat(target)))throw Error(unsafe)
        fs.renameSync(target,source)
      }catch{incomplete=true}
    }
    if(incomplete)throw Error('録画を元の場所に戻せませんでした。保存先の .purge- フォルダを確認してください。')
    throw error
  }
  for(const item of staged)await clean(item.tree)
  return true
}
