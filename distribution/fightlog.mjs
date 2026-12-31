// Portable CLI for both Codex and normal local use. No system-wide PATH changes.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {checkUpdate,owner,verifyServer,pcOrigin,portable} from './lib/desktop.mjs'

const root=path.dirname(fileURLToPath(import.meta.url))
const scripts=['review','moves','save-review','save-cues','correct','edit-match','export-match','doctor','moves-update','setup-obs','refresh-profiles']
const [command,...args]=process.argv.slice(2)
function bootstrap(){
  if(!portable)throw Error('配布版のルートで実行してください')
  process.chdir(root)
  const folders=['node','python','ffmpeg/bin'].map(p=>path.join(root,'tools',p))
  for(const key of ['PYTHONHOME','PYTHONPATH','NODE_PATH','NODE_OPTIONS'])delete process.env[key]
  process.env.PATH=[...folders,path.join(process.env.SystemRoot,'System32'),process.env.SystemRoot].join(path.delimiter)
  process.env.PYTHONUTF8='1'
}
function personalFiles(){
  const dir=path.join(root,'personal')
  fs.mkdirSync(dir,{recursive:true})
  if(!fs.lstatSync(dir).isDirectory())throw Error('personal には実フォルダを使ってください')
  for(const [file,text] of [
    ['profile.md','# 自分用の相談メモ\n\n持ちキャラ、操作タイプ、練習中の課題、参照したい自分の資料などを任意で記入できます。\n'],
    ['style.css','/* PCの表示調整用。例　.comboLine { font-size: 16px; }　保存後にブラウザを更新。 */\n']
  ]){
    const dest=path.join(dir,file)
    if(!fs.lstatSync(dest,{throwIfNoEntry:false}))fs.writeFileSync(dest,text,{flag:'wx'})
  }
}
function openBrowser(){
  spawn(path.join(process.env.SystemRoot,'explorer.exe'),[pcOrigin+'/'],{stdio:'ignore',windowsHide:true})
    .on('error',()=>console.log('ブラウザで開いてください　'+pcOrigin)).unref()
}
async function main(){
  bootstrap()
  checkUpdate()
  if(command==='start'){
    if(!args.every(arg=>arg==='--open'))throw Error('start [--open]')
    if(owner()){
      await verifyServer()
      console.log('起動済み　'+pcOrigin)
      if(args.includes('--open'))openBrowser()
      return
    }
    personalFiles()
    console.log('Codexで開くフォルダ　'+root+'\n録画中はこのウィンドウを閉じないでください。')
    await import('./server.mjs')
    if(!process.env.FIGHTLOG_VERIFY_PORT){
      // The background process only stages downloads. Replacement must
      // happen before a subsequent launch, never on game exit.
      const poll=()=>spawn(process.execPath,['maintenance.mjs','poll'],
        {cwd:root,windowsHide:true,stdio:'ignore'}).on('error',()=>{}).unref()
      setTimeout(poll,5000).unref()
      setInterval(poll,86400000).unref()
    }
    return
  }
  if(command==='status'){
    const {version}=JSON.parse(fs.readFileSync('release.json','utf8'))
    const current=await verifyServer().then(()=>true,()=>false)
    console.log(JSON.stringify({version,running:current,origin:pcOrigin,
      tools:['node/node.exe','python/python.exe','ffmpeg/bin/ffmpeg.exe','ffmpeg/bin/ffprobe.exe'].map(name=>({name,installed:fs.existsSync(path.join('tools',name))})),
      obs:fs.existsSync('runtime/obs/bin/64bit/obs64.exe'),personal:fs.existsSync('personal/profile.md')}))
    return
  }
  if(!scripts.includes(command))throw Error('fightlog.mjs status | '+scripts.join(' | '))
  if(command==='review'&&args[0]==='current')await verifyServer()
  if(command==='setup-obs'&&owner())throw Error('専用OBSの準備前にFightLogを終了してください')
  const script=path.join(root,'scripts',command+'.mjs')
  process.argv=[process.execPath,script,...args]
  await import(pathToFileURL(script))
}
main().catch(e=>{console.error('FightLog　'+e.message);process.exitCode=1})
