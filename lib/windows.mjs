import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline'
import {writeJSON} from './library.mjs'

const dir=path.dirname(fileURLToPath(import.meta.url))
const ps=path.join(process.env.SystemRoot||'','System32','WindowsPowerShell','v1.0','powershell.exe')
const args=['-NoLogo','-NoProfile','-NonInteractive','-STA','-WindowStyle','Hidden','-ExecutionPolicy','RemoteSigned','-File']
export async function loginItem(mode){
  const {stdout}=await promisify(execFile)(ps,[...args,path.join(dir,'windows-login.ps1'),'-Mode',mode,'-NodePath',process.execPath],
    {windowsHide:true,timeout:10000})
  if(!/^(enabled|disabled)$/.test(stdout.trim()))throw Error('スタートアップの登録状態を確認できません')
  return stdout.trim()==='enabled'
}

function tray({origin,recording,onExit,warning}){
  const child=spawn(ps,[...args,path.join(dir,'windows-tray.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe']})
  const unavailable=()=>warning('通知領域の起動に失敗しました。録画はブラウザから操作できます。')
  const timeout=setTimeout(unavailable,12000)
  timeout.unref()
  child.on('error',unavailable)
  child.stdin.on('error',unavailable)
  child.on('close',unavailable)
  child.stderr.on('data',data=>console.warn('FightLog tray',String(data).trim().slice(0,300)))
  const send=data=>{
    if(child.stdin.writable)child.stdin.write(JSON.stringify(data)+'\n')
  }
  let exiting=false
  createInterface({input:child.stdout}).on('line',async line=>{
    if(line==='active'){
      clearTimeout(timeout)
      warning('')
    }
    if(line==='exit-request'&&!exiting){
      exiting=true
      let body='録画や保存などの処理が終わってからお試しください。'
      try{
        if(await onExit()){
          child.stdin.end('{"type":"quit"}\n')
          return
        }
      }catch{
        body='専用OBSの出力と録画状態を確認し、専用OBSを終了してからお試しください。'
      }
      exiting=false
      send({type:'notify',title:'FightLogを終了できません',body,url:origin+'/#record'})
    }
  })
  send({type:'init',origin,recording})
  return send
}

function options(input){
  if(!input||typeof input.notifications!=='boolean')
    throw Error('Windowsの通知設定を確認してください')
  return {notifications:input.notifications}
}

function details(ms,bytes){
  const seconds=Math.round(ms/1000)
  const h=Math.floor(seconds/3600),m=Math.floor(seconds/60)%60
  const time=(h?h+'時間':'')+m+'分'+seconds%60+'秒'
  const size=bytes>=1e9?(bytes/1e9).toFixed(2)+' GB':Math.ceil(bytes/1e6)+' MB'
  return '録画時間 '+time+'　容量 '+size
}

export function windowsIntegration({local,origin,recording,onExit,connect=tray,login=loginItem}){
  const file=path.join(local,'windows.json')
  let prefs={notifications:true},registered=false,warning='',loginWarning='',failed=false
  if(fs.existsSync(file)){
    try{prefs=options(JSON.parse(fs.readFileSync(file,'utf8')))}
    catch{warning='Windowsの通知設定を読み込めません。設定を確認して保存してください。'}
  }
  const checked=login('Check').then(on=>{registered=on}).catch(()=>{
    loginWarning='Windowsのスタートアップにある「SF6 FightLog」の登録先を確認してください。'
  })
  let trayWarning='通知領域にFightLogを起動しています。'
  const send=connect({origin,recording,onExit,warning:message=>{trayWarning=message}})
  const notify=(title,body,route='record')=>{
    if(prefs.notifications)send({type:'notify',title,body,url:origin+'/#'+route})
  }
  let live=recording,saving=false,issue=false
  function update(){
    const phase=issue||failed?'failed':live?'recording':saving?'saving':'waiting'
    send({type:'state',recording:live,saving,phase})
  }
  return {
    read:async()=>{
      await checked
      return {...prefs,login:registered,warning:loginWarning||trayWarning||warning}
    },
    async save(input){
      const next=options(input)
      if(typeof input.login!=='boolean')throw Error('Windowsの起動設定を確認してください')
      await checked
      fs.mkdirSync(local,{recursive:true})
      if(input.login!==registered){
        try{
          registered=await login(input.login?'Enable':'Disable')
          if(registered!==input.login)throw Error()
          loginWarning=''
        }catch{throw Error('Windowsのスタートアップを変更できません。登録先を確認してください。')}
      }
      writeJSON(file,next)
      prefs=next
      warning=''
    },
    started(){
      failed=false
      live=true
      saving=issue=false
      update()
      notify('録画を開始しました','クリックして録画画面を開く')
    },
    startFailure(detail){
      if(failed)return
      failed=true
      update()
      notify('録画の開始を確認できません',detail||'録画画面で専用OBSの状態を確認してください。')
    },
    resetFailure(){if(failed){failed=false;update()}},
    alert(title,body){
      issue=true
      update()
      notify(title,body)
    },
    recovered(){if(issue){issue=false;update()}},
    stopped(){live=false;saving=true;update()},
    saved(id,durationMs,bytes){
      saving=false
      update()
      notify(issue?'停止までの動画を保存しました':'録画を終了し、動画を保存しました',details(durationMs,bytes),'history/'+id)
    },
    saveFailure(){
      saving=false
      issue=true
      update()
      notify('録画の保存を確認できません','専用OBSと録画の状態を確認してください。')
    }
  }
}
