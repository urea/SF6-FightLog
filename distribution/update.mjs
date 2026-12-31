// Portable installer maintenance. Only install a release from a trusted source.
// release.json checks local changes and copying errors, not publisher identity.
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'

// The repair copy runs independently even when the target's update.mjs is broken.
const args=process.argv.slice(2)
const targetRoot=args[0]==='--root'?args.splice(0,2)[1]:path.dirname(fileURLToPath(import.meta.url))
const here=targetRoot&&path.resolve(targetRoot)
const manifest='release.json'
const pending='.fightlog-pending.json',previous='.fightlog-previous.json'
const edits='.fightlog-edits.json',personal='.fightlog-personal.json'
const lock='.fightlog-update.lock',backups='.fightlog-backups'
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const sha=data=>createHash('sha256').update(data).digest('hex')
function requireThat(ok,why){if(!ok)throw Error(why)}
const normal=(s,label)=>requireThat(s?.isFile()&&s.nlink===1,'通常の単独ファイルが必要です　'+label)

function directory(file){
  const root=path.resolve(file)
  requireThat(stat(root)?.isDirectory()&&!path.relative(root,fs.realpathSync.native(root)),
    'リンクを含まない展開済みフォルダを指定してください　'+root)
  return root
}

// Only release files are managed. Never walk the rest of an installation.
function validName(name){
  const parts=name.split('/')
  if(parts.length===1){
    if(/^(release\.json|records|runtime|exports|personal|tools|work)$/i.test(name))return false
    if(name==='.gitignore')return true
  }else if(!/^(web|lib|scripts|setup|reference\/moves)\//.test(name)&&name!=='reference/export-match.md')return false
  return parts.every(s=>/^[\p{L}\p{Nd}_() .-]+$/u.test(s)&&!/^\.|^[ ]|[. ]$/.test(s)
    &&!/^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(s))
}

function locate(root,name,create=false){
  let dir=root
  const parts=name.split('/')
  for(const part of parts.slice(0,-1)){
    dir=path.join(dir,part)
    if(!stat(dir)){
      if(!create)return
      fs.mkdirSync(dir)
    }
    requireThat(stat(dir).isDirectory(),'フォルダ衝突またはリンク　'+name)
  }
  const file=path.join(dir,parts.at(-1))
  const s=stat(file)
  if(s)normal(s,name)
  return s||create?file:undefined
}

function read(root,name){
  const file=locate(root,name)
  return file&&fs.readFileSync(file)
}
function digest(root,name){
  const bytes=read(root,name)
  return bytes&&sha(bytes)
}
function exclusive(file,bytes){fs.writeFileSync(file,bytes,{flag:'wx',flush:true})}
function release(root,expected){
  const raw=read(root,manifest)
  requireThat(raw,'配布版の release.json が見つかりません　'+root)
  const hash=sha(raw)
  requireThat(!expected||expected===hash,'復元用のファイル一覧が変更されています　'+root)
  const {format,version,files}=JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''))
  requireThat(format===1&&typeof version==='string'&&version.trim()&&!/\p{Cc}/u.test(version)
    &&files?.['server.mjs']&&files['update.mjs'],'FightLog の配布情報が正しくありません　'+root)
  const seen=new Set()
  for(const [name,value] of Object.entries(files)){
    const key=name.normalize().toUpperCase()
    requireThat(validName(name)&&!seen.has(key)&&typeof value==='string'&&/^[0-9a-f]{64}$/.test(value),
      '配布対象外、重複または不正なファイル　'+name)
    seen.add(key)
  }
  // The manifest is replaced last and included in backups like any other file.
  return {root,version,hash,files:new Map([...Object.entries(files),[manifest,hash]])}
}

function inspect(build,label){
  const issues=[]
  for(const [name,hash] of build.files){
    const actual=digest(build.root,name)
    if(actual!==hash)issues.push(label+(actual?' 変更　':' 不足　')+name)
  }
  return issues
}

function differences(a,b){
  return [...new Set([...a.files.keys(),...b.files.keys()])].filter(n=>n!==manifest&&a.files.get(n)!==b.files.get(n))
    .concat(a.files.get(manifest)===b.files.get(manifest)?[]:[manifest])
}

function preview(current,next){
  console.log('現在の版　'+current.version)
  const issues=inspect(current,'現在の版')
  if(next){
    console.log('切替先　'+next.version)
    issues.push(...inspect(next,'切替先'))
    for(const n of differences(current,next)){
      if(!current.files.has(n)&&locate(here,n))issues.push('追加先に既存ファイルがあります　'+n)
      console.log((!current.files.has(n)?'追加':!next.files.has(n)?'除外':'更新')+'　'+n)
    }
  }
  requireThat(!issues.length,issues.join('\n')+'\n上書きしません。改造したファイルは残し、別フォルダの配布版と比較してください。')
  console.log('配布ファイルの照合が完了しました。')
}

function live(name){
  const raw=read(here,name)
  if(!raw)return false
  const text=raw.toString('ascii').trim(),pid=Number(text)
  requireThat(/^[1-9]\d*$/.test(text)&&pid<=2147483647,'プロセス情報を確認できません　'+name)
  try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}
}
function stopped(){
  requireThat(!live('runtime/server.pid'),'FightLog が起動中です。録画の保存後にサーバーを終了してください。')
  requireThat(!live('runtime/setup.pid'),'セットアップの完了を待ってから実行してください。')
}
function locked(fn){
  const file=locate(here,lock,true)
  if(stat(file)){
    requireThat(!live(lock),'更新処理が実行中です。')
    fs.unlinkSync(file)
  }
  exclusive(file,String(process.pid))
  try{stopped();fn()}finally{fs.unlinkSync(file)}
}

// The two reset operations must be able to restore the actual files (including
// deletions), not the pristine hashes recorded in the installed release.json.
// A private index never doubles as release.json, even during rollback.
function indexBytes(build){
  return Buffer.from(JSON.stringify({version:build.version,files:[...build.files]}))
}
function snapshot(dir,side,hash,kind){
  const data=read(dir,side+'.json')
  requireThat(data&&sha(data)===hash,'退避したファイル一覧を確認できません。')
  const {version,files}=JSON.parse(data)
  const names=new Set()
  for(const [name,digest] of files){
    const key=name.normalize().toUpperCase()
    const allowed=kind==='edits'?name===manifest||validName(name):personalName(name)
    requireThat(allowed&&!names.has(key)&&typeof digest==='string'&&/^[0-9a-f]{64}$/.test(digest),
      '退避したファイル名または内容が不正です　'+name)
    names.add(key)
  }
  const entries=new Map(files)
  if(kind==='edits')requireThat(entries.has(manifest),'本体の退避情報がありません。')
  return {version,files:entries,root:side==='before'?directory(path.join(dir,side)):here}
}
function history(marker){
  const raw=read(here,marker)
  if(!raw)return
  const {id,before,after,kind}=JSON.parse(raw)
  requireThat(typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)&&before&&after,'復元情報が不正です。')
  const dir=directory(path.join(here,backups,id))
  if(marker!==pending){
    requireThat(kind===(marker===personal?'personal':marker===edits?'edits':undefined),'退避情報の種類が違います。')
  }
  if(kind!==undefined){
    requireThat(kind==='edits'||kind==='personal','退避情報の種類が不正です。')
    return {dir,old:snapshot(dir,'before',before,kind),next:snapshot(dir,'after',after,kind)}
  }
  return {dir,old:release(directory(path.join(dir,'before')),before),
    next:release(directory(path.join(dir,'after')),after)}
}

function verified(build,name){
  const bytes=build.defaults?.get(name)??read(build.root,name)
  requireThat(bytes&&sha(bytes)===build.files.get(name),'処理中に変更されました　'+name)
  return bytes
}

// The marker is installed only after the previous release is completely saved.
function backup(current,next,kind){
  const id=randomUUID(),base=path.join(here,backups)
  if(!stat(base))fs.mkdirSync(base)
  const dir=path.join(directory(base),id)
  fs.mkdirSync(dir)
  fs.mkdirSync(path.join(dir,'before'))
  for(const name of current.files.keys())exclusive(locate(dir,'before/'+name,true),verified(current,name))
  let before=current.hash,after=next.hash
  if(kind){
    const a=indexBytes(current),b=indexBytes(next)
    exclusive(path.join(dir,'before.json'),a)
    exclusive(path.join(dir,'after.json'),b)
    before=sha(a)
    after=sha(b)
  }else exclusive(locate(dir,'after/'+manifest,true),verified(next,manifest))
  const marker=path.join(dir,'pending.tmp')
  exclusive(marker,JSON.stringify({id,before,after,kind}))
  fs.renameSync(marker,path.join(here,pending))
  return dir
}

// On recovery a file can already contain either side of the interrupted update.
// An unrecognised edit must survive even a retry.
function change(from,to,dir,recovering=false){
  for(const name of differences(from,to)){
    const actual=digest(here,name),target=to.files.get(name)
    if(recovering&&actual===target)continue
    requireThat(actual===from.files.get(name),'変更・衝突を検出しました　'+name)
    const dest=locate(here,name,true)
    if(!target){fs.unlinkSync(dest);continue}
    const tmp=path.join(dir,randomUUID()+'.tmp')
    exclusive(tmp,verified(to,name))
    requireThat(digest(here,name)===actual,'処理中に変更されました　'+name)
    fs.renameSync(tmp,dest)
  }
  const issues=inspect({...to,root:here},'切替後')
  requireThat(!issues.length,issues.join('\n'))
}

function recover(){
  const {old,next,dir}=history(pending)
  const issues=inspect(old,'復元元')
  for(const name of differences(next,old)){
    const actual=digest(here,name)
    if(actual!==old.files.get(name)&&actual!==next.files.get(name))issues.push('変更・衝突　'+name)
  }
  requireThat(!issues.length,issues.join('\n')+'\n復元元を確認してください　'+old.root)
  change(next,old,dir,true)
  fs.unlinkSync(path.join(here,pending))
  console.log('中断前の版に戻しました　'+old.version)
}

function switchTo(current,next,kind,saveAs=previous){
  if(!differences(current,next).length)return console.log('同じ内容のため変更はありません。')
  // Refuse names that would become indistinguishable on restore (including
  // case-only renames across two manifests and Unicode aliases in plug-ins).
  const names=new Set([...current.files.keys(),...next.files.keys()])
  requireThat(new Set([...names].map(n=>n.normalize().toUpperCase())).size===names.size,
    '更新対象に同名と判定されるファイルが複数あります。')
  const dir=backup(current,next,kind)
  try{
    stopped()
    change(current,next,dir)
    if(saveAs)fs.renameSync(path.join(here,pending),locate(here,saveAs,true))
    else fs.unlinkSync(path.join(here,pending))
  }catch(e){
    try{recover()}catch(r){
      throw Error(e.message+'\n自動復元を中断しました　'+r.message+'\n復元元　'+dir+'\n原因を確認して restore を実行してください。')
    }
    throw e
  }
  console.log('切替完了　'+next.version+'\n直前の版　'+path.join(dir,'before'))
}

function capture(names,version){
  const files=new Map()
  for(const name of new Set(names)){
    const hash=digest(here,name)
    if(hash)files.set(name,hash)
  }
  return {root:here,files,version}
}

// Normal updates never overwrite changes. Only explicit reinstallation may
// replace edited files or names newly claimed by the incoming release.
function reinstall(current,next){
  const issues=inspect(next,'再インストール元')
  requireThat(!issues.length,issues.join('\n'))
  const actual=capture([...current.files.keys(),...next.files.keys()],current.version)
  const changed=differences(actual,current)
  if(!changed.length)return switchTo(current,next)
  for(const name of changed)console.log('改造・不足を退避　'+name)
  switchTo(actual,next,'edits',edits)
}
function restoreEdits(current){
  const saved=history(edits)
  requireThat(saved,'退避した改造版がありません。')
  const issues=[...inspect(current,'現在の版'),...inspect(saved.old,'改造版')]
  // A later *clean* update must not invalidate the last saved edits. Never
  // overwrite a file created locally after that update.
  for(const n of saved.old.files.keys()){
    if(!current.files.has(n)&&locate(here,n))issues.push('復元先に既存ファイル　'+n)
  }
  requireThat(!issues.length,issues.join('\n')+'\n復元先を確認してください。')
  switchTo(current,saved.old,'edits',null)
}

// Match the files created on startup by fightlog.mjs. Recovering them must
// work even after the user has run the default settings once.
const defaults=new Map([
  ['personal/profile.md',Buffer.from('# 自分用の相談メモ\n\n持ちキャラ、操作タイプ、練習中の課題、参照したい自分の資料などを任意で記入できます。\n')],
  ['personal/style.css',Buffer.from('/* PCの表示調整用。例　.comboLine { font-size: 16px; }　保存後にブラウザを更新。 */\n')]
])
const singlePersonal=[...defaults.keys(),'personal/custom.js']
function personalName(name){
  if(singlePersonal.includes(name))return true
  return name.startsWith('personal/plugins/')&&name.split('/').slice(2).every(part=>
    part&&!/[:\\<>|"?*\p{Cc}~]|[. ]$/u.test(part)&&!/^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(part))
}
function personalFiles(){
  const parent=stat(path.join(here,'personal'))
  requireThat(!parent||parent.isDirectory(),'personal にリンクは使えません。')
  const files=[...singlePersonal]
  function collect(name){
    const dir=path.join(here,name),s=stat(dir)
    if(!s)return
    requireThat(s.isDirectory(),'拡張機能のリンクは使えません　'+name)
    for(const part of fs.readdirSync(dir)){
      const entry=name+'/'+part
      requireThat(personalName(entry),'拡張機能のファイル名を確認してください　'+entry)
      const meta=stat(path.join(here,entry))
      if(meta?.isDirectory())collect(entry)
      else{normal(meta,entry);files.push(entry)}
    }
  }
  collect('personal/plugins')
  return capture(files,'個人設定')
}
function handlePersonal(command){
  const current=personalFiles()
  if(command==='reset-personal'){
    const files=new Map([...defaults].map(([name,bytes])=>[name,sha(bytes)]))
    const initial={files,version:'個人設定の初期状態',defaults}
    if(!current.files.size)return console.log('初期化する個人設定はありません。')
    return switchTo(current,initial,'personal',personal)
  }
  const saved=history(personal)
  requireThat(saved,'退避した個人設定がありません。')
  const issues=inspect(saved.old,'退避した個人設定')
  requireThat(!issues.length,issues.join('\n'))
  requireThat(!differences(current,saved.next).length,'初期化後に個人設定が変更されています。上書きしません。')
  switchTo(current,saved.old,'personal',null)
}

function main([command,source,...rest]){
  requireThat(here,'本体フォルダを指定してください。')
  requireThat(!rest.length&&(['restore','status','verify','restore-edits','reset-personal','restore-personal'].includes(command)&&source===undefined||
    command==='check'||['apply','reinstall'].includes(command)&&source),
  'node update.mjs [--root 本体] status | verify | check [展開先] | apply <展開先> | restore | reinstall <展開先> | restore-edits | reset-personal | restore-personal')
  directory(here)
  if(read(here,pending)){
    requireThat(command==='restore','中断された更新があります。restore で元に戻してください。')
    return locked(recover)
  }
  // A process may die while copying the backup, or after the commit but before
  // releasing the lock. Neither state requires reverting a completed release.
  if(read(here,lock)){
    requireThat(!live(lock),'更新処理が実行中です。')
    if(command==='restore')return locked(()=>{
      if(read(here,pending))return recover()
      console.log('中断後のロックを解除しました。現在の版を維持します。')
    })
    if(command==='status')console.log('中断後のロックが残っています。restore で解除できます。')
  }
  const current=release(here)
  if(command==='verify')return preview(current)
  let next
  if(source!==undefined){
    const dir=directory(source)
    const inside=(a,b)=>{const rel=path.relative(a,b);return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)}
    const cache=path.join(here,'.fightlog-downloads')
    requireThat(!inside(dir,here)&&(!inside(here,dir)||inside(cache,dir)&&!!path.relative(cache,dir)),
      '新版は現在のフォルダとは別の場所に展開してください。')
    next=release(dir)
  }
  if(['reinstall','restore-edits','reset-personal','restore-personal'].includes(command))return locked(()=>{
    requireThat(!read(here,pending),'中断された更新があります。まず restore を実行してください。')
    requireThat(digest(here,manifest)===current.hash,'配布情報が変更されました。もう一度確認してください。')
    if(command==='reinstall')return reinstall(current,next)
    if(command==='restore-edits')return restoreEdits(current)
    return handlePersonal(command)
  })
  const last=history(previous)
  if(command==='status'){
    console.log(last&&current.hash===last.next.hash?'復元可能な版　'+last.old.version+'\n復元元　'+last.old.root:'復元履歴なし')
    for(const [marker,label] of [[edits,'改造版'],[personal,'個人設定']]){
      const saved=history(marker)
      if(saved)console.log(label+'の退避先　'+saved.old.root)
    }
    if(live('runtime/server.pid'))console.log('サーバー起動中')
    if(live('runtime/setup.pid'))console.log('セットアップ実行中')
  }
  if(command==='restore'){
    requireThat(last,'復元履歴がありません。')
    requireThat(current.hash===last.next.hash,'現在の配布情報が更新履歴と一致しません。')
    next=last.old
  }
  if(command==='status'||command==='check')return preview(current,next)
  locked(()=>{
    requireThat(!read(here,pending),'中断された更新があります。まず restore を実行してください。')
    preview(current,next)
    switchTo(current,next)
  })
}

try{main(args)}catch(e){
  console.error('FightLog 更新　'+e.message)
  process.exitCode=1
}
