import fs from 'node:fs'
import path from 'node:path'
import { spawn,execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { encoderInProfile } from './capture-options.mjs'
import { applyQuality,profileMatches,matchesVideo } from './obs-quality.mjs'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { OBS } from './obs.mjs'

const root=fileURLToPath(new URL('../runtime/obs/',import.meta.url))
const exe=path.join(root,'bin/64bit/obs64.exe')
const profileFile=path.join(root,'config/obs-studio/basic/profiles/FightLog/basic.ini')
export const configuredEncoder=()=>encoderInProfile(profileFile)
async function profileIdle(){
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const {stdout}=await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; $busy=0; foreach($p in [Diagnostics.Process]::GetProcessesByName('obs64')) { if(!$p.MainModule.FileName -or $p.MainModule.FileName -eq $env:FIGHTLOG_OBS){$busy=1} }; $busy"],
    {timeout:5000,windowsHide:true,env:{...process.env,FIGHTLOG_OBS:exe}})
  return stdout.trim()==='0'
}
export const dedicatedAbsent=profileIdle
const settings=path.join(root,'config/obs-studio/plugin_config/obs-websocket/config.json')
const profile='FightLog', sceneName=profile, video='SF6 Video', audio='SF6 Audio'
const sources=new Map([[video,'window_capture'],[audio,'wasapi_process_output_capture']])
const installed=()=>fs.existsSync(exe)&&fs.existsSync(settings)
const obs=new OBS({port:4469,timeoutMs:15000,password:()=>{
  const config=JSON.parse(fs.readFileSync(settings,'utf8').replace(/^\uFEFF/,''))
  if(config.auth_required!==true||config.server_port!==4469)throw Error('OBS認証設定が変更されています')
  return config.server_password
}})
const call=(type,data)=>obs.call(type,data)
const real=p=>fs.realpathSync(p).toLowerCase()
let active=null, lastLaunch=0
let pending=Promise.resolve()
function serialize(fn){
  const next=pending.then(fn)
  pending=next.catch(()=>{})
  return next
}

async function ensureDedicated() {
  const {currentProfileName}=await call('GetProfileList')
  const {currentSceneCollectionName}=await call('GetSceneCollectionList')
  if(currentProfileName!==profile||currentSceneCollectionName!==profile)
    throw Error('FightLog専用のプロファイルとシーンコレクションを選択してください')
}
async function checkOutputs(){
  for(const request of ['GetRecordStatus','GetStreamStatus','GetVirtualCamStatus','GetReplayBufferStatus']){
    const data=await call(request).catch(e=>{
      if(e.code===604&&['GetReplayBufferStatus','GetVirtualCamStatus'].includes(request))return {}
      throw e
    })
    if(data.outputActive)throw Error('OBSの別の出力が動作中です。専用OBSで状態を確認してください')
  }
}

// Capture the exact SF6 process. Never fall back to a similarly titled browser,
// a whole display, a microphone or system-wide desktop audio.
async function ensureInputs(){
  const {inputs}=await call('GetInputList')
  if(inputs.some(i=>sources.get(i.inputName)!==(i.unversionedInputKind||i.inputKind)))
    throw Error('専用OBSに別の入力があります。SF6の映像と音声のみにしてください')
  if(Object.values(await call('GetSpecialInputs')).some(Boolean))
    throw Error('専用OBSのマイク・デスクトップ音声を無効にしてください')
  const {sceneItems}=await call('GetSceneItemList',{sceneName})
  if(sceneItems.some(i=>!sources.has(i.sourceName))||new Set(sceneItems.map(i=>i.sourceName)).size!==sceneItems.length)
    throw Error('専用OBSのFightLogシーンに別のソースがあります')
  for(const [inputName,inputKind] of sources){
    if(!inputs.some(i=>i.inputName===inputName)){
      await call('CreateInput',{sceneName,inputName,inputKind,inputSettings:{window:'',capture_audio:false},sceneItemEnabled:false})
    }else if(!sceneItems.some(i=>i.sourceName===inputName)){
      throw Error('専用OBSのFightLogシーンに '+inputName+' がありません')
    }
  }
}
async function sf6Window(){
  const {propertyItems}=await call('GetInputPropertiesListPropertyItems',{inputName:video,propertyName:'window'})
  const games=propertyItems.filter(i=>i.itemEnabled&&/:StreetFighter6\.exe$/i.test(i.itemValue))
  return games.find(i=>/street\s*fighter\s*6/i.test(i.itemValue.split(':')[0]))?.itemValue||games[0]?.itemValue
}

async function show(enable){
  for(const sourceName of sources.keys()){
    const {sceneItemId}=await call('GetSceneItemId',{sceneName,sourceName})
    await call('SetSceneItemEnabled',{sceneName,sceneItemId,sceneItemEnabled:enable})
  }
}
async function setupCapture(){
  await ensureDedicated()
  await checkOutputs()
  await ensureInputs()
  const window=await sf6Window()
  if(!window)throw Error('Street Fighter 6を起動して最小化を解除してください')
  await call('SetCurrentProgramScene',{sceneName})
  // WGC with executable match and a separate per-process audio input on track 1.
  await call('SetInputSettings',{inputName:video,inputSettings:{
    window,priority:2,method:2,cursor:false,client_area:true,capture_audio:false,force_sdr:true
  },overlay:false})
  await call('SetInputSettings',{inputName:audio,inputSettings:{window,priority:2},overlay:false})
  await call('SetInputMute',{inputName:audio,inputMuted:false})
  await call('SetInputVolume',{inputName:audio,inputVolumeMul:1})
  await call('SetInputAudioTracks',{inputName:audio,inputAudioTracks:{1:true}})
  await show(true)
  const {baseWidth,baseHeight}=await call('GetVideoSettings')
  const {sceneItemId}=await call('GetSceneItemId',{sceneName,sourceName:video})
  const item={sceneName,sceneItemId}
  await call('SetSceneItemTransform',{...item,sceneItemTransform:{
    boundsType:'OBS_BOUNDS_SCALE_INNER',boundsWidth:baseWidth,boundsHeight:baseHeight,positionX:0,positionY:0,alignment:5
  }})
  let valid=false
  for(let n=0;n<15;n++){
    await wait(200)
    const {sceneItemTransform:t}=await call('GetSceneItemTransform',item)
    if(t.sourceWidth>0&&t.sourceHeight>0){valid=true;break}
  }
  if(!valid)throw Error('映像を取得できません。SF6をボーダーレスまたはウィンドウ表示で開いてください')
  for(const inputName of sources.keys()){
    const {inputSettings}=await call('GetInputSettings',{inputName})
    if(inputSettings.window!==window)throw Error('SF6の映像・音声の入力設定を確認できません')
  }
  const {inputAudioTracks}=await call('GetInputAudioTracks',{inputName:audio})
  const {inputMuted}=await call('GetInputMute',{inputName:audio})
  if(!inputAudioTracks['1']||inputMuted)throw Error('SF6のゲーム音を有効にできません')
}
async function releaseIfIdle(){
  try{
    await ensureDedicated()
    if((await call('GetRecordStatus')).outputActive)return
    const {inputs}=await call('GetInputList')
    if([...sources].every(([name,kind])=>inputs.some(i=>i.inputName===name&&(i.unversionedInputKind||i.inputKind)===kind)))await show(false)
  }catch{/* OBS might have closed. Never turn off the inputs of an active recording. */}
}

async function owns(s){
  if(!active||!s.outputActive||s.outputDuration+1000<active.elapsed)return false
  const target=await call('GetRecordDirectory')
  if(real(target.recordDirectory)!==active.dir)return false
  active.elapsed=s.outputDuration
  return true
}

// Called only for library entries the server previously saved as recording.
// An unrelated OBS output must never become stoppable from this server.
export const recover=(dir,startedAt)=>serialize(async()=>{
  const startTime=Date.parse(startedAt)
  if(active||!Number.isFinite(startTime)||!path.isAbsolute(dir))return false
  await ensureDedicated()
  const s=await call('GetRecordStatus')
  if(!s.outputActive||s.outputPaused||!Number.isFinite(s.outputDuration))return false
  if(Math.abs(Date.now()-startTime-s.outputDuration)>10000)return false
  const target=real(dir)
  if(real((await call('GetRecordDirectory')).recordDirectory)!==target)return false
  const {currentProgramSceneName}=await call('GetCurrentProgramScene')
  if(currentProgramSceneName!==sceneName)return false
  const entries=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/^FightLog_.*\.mp4$/i.test(e.name))
  if(entries.length!==1)return false
  const {birthtimeMs}=fs.statSync(path.join(dir,entries[0].name))
  if(Math.abs(birthtimeMs-startTime)>10000)return false
  active={dir:target,elapsed:s.outputDuration}
  return true
})
async function inspect(){
  const base={available:installed(),ready:false,game:false,recording:false,elapsedMs:0}
  if(!base.available)return {...base,message:fs.existsSync(path.join(root,'../../release.json'))?
    '専用OBSの準備が必要です。FightLogを終了し Setup.cmd を実行してください':
    '専用OBSの準備が必要です。node scripts/setup-obs.mjs を実行してください'}
  try{
    await ensureDedicated()
    const s=await call('GetRecordStatus')
    if(s.outputActive){
      if(!await owns(s)){
        active=null
        return {...base,connected:true,unowned:true,message:'録画元を確認できません。専用OBSで録画状態を確認してください'}
      }
      return {...base,ready:true,recording:true,game:true,elapsedMs:s.outputDuration,paused:!!s.outputPaused,
        message:s.outputPaused?'専用OBSで一時停止中です':'SF6 録画中'}
    }
    active=null
    await ensureInputs()
    const game=!!await sf6Window()
    return {...base,ready:true,game,message:game?'SF6を検出しました。ゲーム音込みで録画します':'OBS接続済み。SF6の起動を待っています'}
  }catch(e){
    return {...base,offline:e.message.startsWith('OBS に接続できません'),message:e.message.startsWith('OBS に接続できません')?'専用OBSを起動してください':e.message}
  }
}
export const status=()=>serialize(inspect)

async function closeWindow(){
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script=fileURLToPath(new URL('./windows-obs.ps1',import.meta.url))
  await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','RemoteSigned','-File',script],
    {windowsHide:true,timeout:18000})
}
// Tray exit or quality change. Never terminate OBS by image name, force it to stop or
// close another installation that happens to use a similarly named profile.
async function closeIdle({absent=profileIdle,close=closeWindow}={}){
  if(await absent())return
  await ensureDedicated()
  await checkOutputs()
  try{await close()}catch{
    if(!await absent())throw Error('専用OBSの終了を確認できません。出力を確認して専用OBSを終了してください。')
  }
  obs.close()
  lastLaunch=0
}
export const closeDedicated=options=>serialize(()=>closeIdle(options))
async function readyAfterLaunch(proc){
  // OBS can finish the WebSocket handshake before loading its profile (207).
  for(let n=0;n<60;n++){
    if(proc&&proc.exitCode!==null)throw Error('専用OBSが起動直後に終了しました')
    try{
      await call('GetVersion')
      await ensureDedicated()
      return
    }catch(err){
      if(err.code!==207&&!err.message.startsWith('OBS に接続できません'))throw err
      await wait(500)
    }
  }
  throw Error('専用OBSの応答待ちです。OBS側の画面をご確認ください')
}
async function launchIdle(encoder,quality){
  if(!installed())throw Error('先に node scripts/setup-obs.mjs を実行してください')
  try{
    await call('GetVersion')
  }catch(e){
    if(e.code===207){
      await readyAfterLaunch()
      return inspect()
    }
    if(!e.message.startsWith('OBS に接続できません'))throw e
    if(Date.now()-lastLaunch<30000)throw Error('専用OBSの起動を待っています')
    await applyQuality(profileFile,encoder,quality,profileIdle)
    lastLaunch=Date.now()
    const proc=spawn(exe,['--portable','--multi','--disable-shutdown-check','--minimize-to-tray',
        '--collection',profile,'--profile',profile,'--scene',sceneName],
      {cwd:path.dirname(exe),detached:true,windowsHide:true,stdio:'ignore'})
    await once(proc,'spawn')
    proc.unref()
    await readyAfterLaunch(proc)
  }
  await ensureDedicated()
  return inspect()
}
export const launch=(encoder='profile',quality='standard')=>serialize(()=>launchIdle(encoder,quality))

// A waiting OBS can still have Simple Output or the previous recording
// preset loaded. Only restart our own idle instance, before making a record.
export const prepareRecording=(encoder='profile',quality='standard')=>serialize(async()=>{
  await ensureDedicated()
  await checkOutputs()
  const configured=async()=>profileMatches(profileFile,encoder,quality)&&matchesVideo(await call('GetVideoSettings'),quality)
  if(await configured())return
  await closeIdle()
  const state=await launchIdle(encoder,quality)
  if(!state.ready)throw Error(state.message)
  if(!await configured())throw Error('専用OBSに録画画質を反映できませんでした。録画設定を確認してください。')
  for(let i=0;!state.game&&i<20;i++){
    if(await sf6Window())return
    await wait(250)
  }
  if(!state.game)throw Error('SF6の映像を確認できません。最小化を解除して再試行してください。')
})

export const start=dir=>serialize(async()=>{
  if(!path.isAbsolute(dir)||!fs.statSync(dir).isDirectory())throw Error('録画保存先を確認してください')
  const owner={dir:real(dir),elapsed:0}
  try{
    await setupCapture()
    await call('SetRecordDirectory',{recordDirectory:dir.replaceAll('\\','/')})
    if(real((await call('GetRecordDirectory')).recordDirectory)!==owner.dir)throw Error('録画先の変更に失敗しました')
    await checkOutputs()
    active=owner
    let startError
    try{
      await call('StartRecord')
    }catch(e){
      // A response can time out after recording started. Never retry StartRecord.
      if(typeof e.code==='number'){active=null;throw e}
      startError=e
    }
    // OBS acknowledges StartRecord before the encoder becomes active. Keep
    // status requests in the serialization queue until the output is confirmed.
    for(let i=0;i<50;i++){
      const s=await call('GetRecordStatus')
      if(s.outputActive){
        if(await owns(s))return
        active=null
        throw Error('録画の出力先が一致しません。専用OBSを確認してください')
      }
      await wait(100)
    }
    active=null
    throw startError||Error('録画の開始を確認できません。専用OBSを確認してください')
  }catch(e){
    await releaseIfIdle()
    throw e
  }
})
export const stop=()=>serialize(async()=>{
  await ensureDedicated()
  if(!await owns(await call('GetRecordStatus')))throw Error('FightLogから開始した録画を確認できません')
  const owner=active
  const {outputPath}=await call('StopRecord')
  // StopRecord can return while the MP4 muxer is still flushing the file.
  for(let i=0;(await call('GetRecordStatus')).outputActive;i++){
    if(i>=100)throw Error('OBSで録画を終了処理中です。少し待ってから状態を確認してください')
    await wait(100)
  }
  active=null
  await releaseIfIdle()
  if(!outputPath||!path.isAbsolute(outputPath)||real(path.dirname(outputPath))!==owner.dir)
    throw Error('録画出力先を特定できません。専用OBSの保存先を確認してください')
  for(let i=0;i<30;i++){
    if(fs.statSync(outputPath,{throwIfNoEntry:false})?.size)return path.resolve(outputPath)
    await wait(200)
  }
  throw Error('録画ファイルがありません。専用OBSの出力設定を確認してください')
})
