// Runs out of process, even if the local web UI cannot start. Offline by default
// in development builds without a pinned public release source.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {configured,fetchRelease,stageRelease} from './releases.mjs'

const here=path.dirname(fileURLToPath(import.meta.url))
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false})
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const fail=why=>{throw Error(why)}
function folder(dir){
  if(!stat(dir)?.isDirectory()||path.relative(dir,fs.realpathSync.native(dir)))fail('通常のフォルダが必要です　'+dir)
  return dir
}
function file(f){
  const s=stat(f)
  if(!s?.isFile()||s.nlink!==1)fail('通常のファイルが必要です　'+f)
  return fs.readFileSync(f)
}
const parse=buf=>JSON.parse(buf.toString('utf8').replace(/^\uFEFF/,''))
const readJson=f=>parse(file(f))
const unavailable='公式の更新先と署名用公開鍵が未設定です。展開済みの配布版から更新できます。'
const paused='本体の変更または不足を検出しました。上書きせず更新を保留しています。'
const cmd=(exe,args)=>spawnSync(process.execPath,[exe,...args],{encoding:'utf8',windowsHide:true,timeout:120000})
const validVersion=v=>typeof v==='string'&&/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v)

export function maintenance(root,{fetcher=fetchRelease,stager=stageRelease,clock=Date.now,log=console.log}={}){
  root=folder(path.resolve(root))
  const runtime=folder(path.join(root,'runtime'))
  const stateFile=path.join(runtime,'updates.json')
  const config=path.join(here,'update-source.json')
  const pins=readJson(config)
  const online=configured(pins)
  function save(values){
    const tmp=stateFile+'.'+randomUUID()
    fs.writeFileSync(tmp,JSON.stringify({...state(),...values},null,2)+'\n',{flag:'wx',flush:true})
    fs.renameSync(tmp,stateFile)
  }
  function state(){
    if(!stat(stateFile))return {enabled:true}
    const obj=readJson(stateFile)
    if(typeof obj?.enabled!=='boolean')fail('更新設定を確認してください　runtime/updates.json')
    return obj
  }
  function manifest(){
    const raw=file(path.join(root,'release.json'))
    return {...parse(raw),hash:sha(raw)}
  }
  function run(action,source,quiet=false){
    const args=['--root',root,action]
    if(source)args.push(source)
    const result=cmd(path.join(here,'update.mjs'),args)
    if(quiet)return result.status===0
    if(result.stdout)log(result.stdout.trimEnd())
    if(result.status!==0)fail(result.stderr?.trim()||result.error?.message||'更新処理が完了しませんでした。')
  }
  // A pristine per-version tree, never a recursive copy of the user's installation.
  // The same tree also provides an independent copy of the recovery program.
  function baseline(create){
    const {hash,files}=manifest()
    const parent=path.join(root,'.fightlog-downloads')
    if(!stat(parent)&&create)fs.mkdirSync(parent)
    const target=path.join(folder(parent),hash)
    if(stat(target)){
      folder(target)
      if(sha(file(path.join(target,'release.json')))!==hash)fail('保存した配布一覧が一致しません。')
      return target
    }
    if(!create)fail('元の版の控えがありません。公式の展開済みフォルダから再インストールしてください。')
    // verify enforces the distribution path allowlist and refuses links.
    run('verify')
    const tmp=fs.mkdtempSync(path.join(parent,'copy-'))
    try{
      for(const [name,digest] of [...Object.entries(files),['release.json',hash]]){
        const dest=path.resolve(tmp,name)
        if(!dest.startsWith(tmp+path.sep))fail('配布パスを確認してください。')
        const bytes=file(path.join(root,name))
        if(sha(bytes)!==digest)fail('配布元の内容が変わりました。')
        fs.mkdirSync(path.dirname(dest),{recursive:true})
        fs.writeFileSync(dest,bytes,{flag:'wx'})
      }
      fs.renameSync(tmp,target)
      return target
    }finally{if(stat(tmp))fs.rmSync(tmp,{recursive:true,force:true})}
  }
  function changed(){return !run('verify',null,true)}
  async function check(auto){
    const s=state(),now=clock()
    if(auto&&(!s.enabled||!online||s.ready||(now>=s.checked&&now-s.checked<86400000)))return
    if(!online)fail(unavailable)
    const {version:currentVersion,hash}=manifest()
    if(auto)save({checked:now})
    try{
      const found=await fetcher({root,pins,currentVersion,signal:AbortSignal.timeout(90000)})
      if(!found){
        save({checked:now,message:'最新の正式版を確認しました。',ready:null,manual:false})
        return
      }
      try{
        if(manifest().hash!==hash||auto&&!state().enabled)return
        const blocked=changed()
        const message=blocked?'新しい版 '+found.version+' があります。'+paused:
          found.version+' の取得が完了しました。'+(state().enabled?'次回の起動時に更新します。':'「更新と復元」から適用できます。')
        save({checked:now,ready:blocked?null:found.version,base:hash,message,manual:false})
        log(message)
      }finally{found.dispose()}
    }catch(e){
      save({message:'更新を確認できませんでした。現在の版を引き続き使えます。'})
      throw e
    }
  }
  async function applyReady(auto){
    const {ready,base,enabled}=state()
    if(auto&&(!enabled||!ready||!online))return
    if(!online)fail(unavailable)
    if(!validVersion(ready))fail('取得済みの更新がありません。先に更新を確認してください。')
    const current=manifest()
    if(base!==current.hash||changed()){
      save({ready:null,message:paused})
      fail(paused)
    }
    let next
    try{
      next=await stager({root,pins,version:ready,currentVersion:current.version})
      if(!next||next.version!==ready)fail('更新候補の版が一致しません。')
      if(auto&&!state().enabled)return
      // A dependency upgrade requires interactive setup, not a background
      // installation just before a match.
      const before=current.files,after=readJson(path.join(next.dir,'release.json')).files
      if(auto&&['setup/node.ps1','setup/media.ps1','setup/python.ps1','scripts/setup-obs.mjs'].some(f=>before[f]!==after[f])){
        save({message:'実行環境の確認が必要な新版です。「更新と復元」で適用してください。',manual:true})
        return
      }
      run('apply',next.dir)
      try{
        run('verify')
        for(const name of ['fightlog.mjs','server.mjs','update.mjs','maintenance.mjs']){
          if(after[name]&&cmd('--check',[path.join(root,name)]).status!==0)fail('新版を起動できません　'+name)
        }
        if(auto){
          const stamp=path.join(runtime,'setup.version')
          const tmp=stamp+'.'+randomUUID()
          fs.writeFileSync(tmp,manifest().hash.toUpperCase(),{flag:'wx',flush:true})
          fs.renameSync(tmp,stamp)
        }
      }catch(error){run('restore');throw error}
      save({ready:null,manual:false,message:ready+' に更新しました。'})
    }catch(error){
      save({ready:null,manual:false,checked:clock(),message:'更新を保留しました。「更新と復元」で確認してください。'})
      throw error
    }finally{next?.dispose()}
  }
  async function execute(action,source){
    switch(action){
      case 'cache':return baseline(true)
      case 'describe':{
        const {enabled,message,ready}=state()
        log(JSON.stringify({enabled,online,ready,message,version:manifest().version,modified:changed()}))
        break
      }
      case 'enable':case 'disable':
        save({enabled:action==='enable',message:action==='enable'?'自動更新を有効にしました。':'自動更新を無効にしました。',checked:0})
        break
      case 'poll':case 'fetch':return check(action==='poll')
      case 'startup':if(!state().manual)return applyReady(true);break
      case 'apply-ready':return applyReady(false)
      case 'official':{
        let local
        try{local=baseline(false)}catch(e){if(!online)throw e}
        if(local)run('reinstall',local)
        else{
          const pkg=await fetcher({root,pins,version:manifest().version})
          if(!pkg)fail('同じ版を取得できませんでした。')
          try{run('reinstall',pkg.dir)}finally{pkg.dispose()}
        }
        save({ready:null,manual:false,checked:0,message:'本体を同じ版の公式状態に戻しました。'})
        break
      }
      case 'latest':{
        if(!online)fail(unavailable)
        const pkg=await fetcher({root,pins,currentVersion:'0.0.0'})
        if(!pkg)fail('最新版を確認できませんでした。')
        try{run('reinstall',pkg.dir)}finally{pkg.dispose()}
        save({ready:null,manual:false,message:'公式の最新版を再インストールしました。'})
        break
      }
      case 'restore':case 'restore-edits':
        run(action)
        save({enabled:false,ready:null,manual:false,message:'復元しました。自動更新はオフです。'})
        break
      case 'reinstall':case 'apply':case 'check':
        if(!source)fail('配布フォルダを指定してください。')
        run(action,source)
        if(action!=='check')save({ready:null,manual:false,message:'配布フォルダから適用しました。'})
        break
      case 'reset-personal':case 'restore-personal':case 'status':run(action);break
      default:fail('更新操作を確認してください。')
    }
  }
  return {execute,state}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [action,...args]=process.argv.slice(2)
    await maintenance(process.cwd()).execute(action,...args)
  }catch(e){console.error(e.message);process.exitCode=1}
}
