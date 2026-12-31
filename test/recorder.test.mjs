import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {OBS} from '../lib/obs.mjs'
import {launch,status,start,stop,recover,closeDedicated} from '../lib/recorder.mjs'

const window='Street Fighter 6:REENGINE:StreetFighter6.exe'

// No OBS process, network port, or real video needed.
function fake(t){
  const realExists=fs.existsSync
  t.mock.method(fs,'existsSync',p=>/obs64\.exe|obs-websocket[\\/]config\.json/.test(p)||realExists(p))
  const data={
    outputActive:false,outputDuration:0,profile:'FightLog',game:true,mic:false,track:true,
    inputs:[],sceneItems:[],settings:{},enabled:new Set(),calls:[],bootPending:0
  }
  t.mock.method(OBS.prototype,'call',async(type,d={})=>{
    data.calls.push(type)
    switch(type){
      case 'GetVersion':
        if(data.bootPending-->0)throw Object.assign(Error('OBS is not ready'),{code:207})
        return {}
      case 'GetProfileList':return {currentProfileName:data.profile}
      case 'GetSceneCollectionList':return {currentSceneCollectionName:data.profile}
      case 'GetCurrentProgramScene':return {currentProgramSceneName:data.profile}
      case 'GetRecordStatus':
        if(data.startPending>0){
          data.startPending--
          return {outputActive:false,outputDuration:0}
        }
        if(data.stopPending>0){
          data.stopPending--
          return {outputActive:true,outputDuration:data.outputDuration}
        }
        return {outputActive:data.outputActive,outputDuration:data.outputDuration,outputPaused:data.paused}
      case 'GetStreamStatus':case 'GetVirtualCamStatus':case 'GetReplayBufferStatus':return {outputActive:false}
      case 'GetSpecialInputs':return data.mic?{mic1:'Other'}:{}
      case 'GetInputList':return {inputs:data.inputs}
      case 'GetSceneItemList':return {sceneItems:data.sceneItems}
      case 'CreateInput':data.inputs.push(d);data.sceneItems.push({sourceName:d.inputName});return {}
      case 'GetInputPropertiesListPropertyItems':
        return {propertyItems:[
          {itemEnabled:true,itemValue:'Street Fighter 6:browser:chrome.exe'},
          {itemEnabled:data.game,itemValue:window}
        ]}
      case 'SetInputSettings':data.settings[d.inputName]=d.inputSettings;return {}
      case 'GetInputSettings':return {inputSettings:data.settings[d.inputName]}
      case 'GetInputMute':return {inputMuted:false}
      case 'SetInputAudioTracks':case 'SetInputMute':case 'SetInputVolume':
        assert.equal(d.inputName,'SF6 Audio')
        return {}
      case 'SetCurrentProgramScene':case 'SetSceneItemTransform':return {}
      case 'SetSceneItemEnabled':
        if(d.sceneItemEnabled)data.enabled.add(d.sceneItemId)
        else data.enabled.delete(d.sceneItemId)
        return {}
      case 'GetInputAudioTracks':return {inputAudioTracks:{1:data.track}}
      case 'GetSceneItemId':return {sceneItemId:d.sourceName==='SF6 Video'?1:2}
      case 'GetVideoSettings':return {baseWidth:1920,baseHeight:1080}
      case 'GetSceneItemTransform':return {sceneItemTransform:{sourceWidth:1920,sourceHeight:1080}}
      case 'GetRecordDirectory':return {recordDirectory:data.dir}
      case 'SetRecordDirectory':data.dir=d.recordDirectory;return {}
      case 'StartRecord':data.outputActive=true;data.startPending=data.startDelay;return {}
      case 'StopRecord':data.outputActive=false;data.stopPending=data.stopDelay;return {outputPath:data.output}
      default:throw Error(type)
    }
  })
  return data
}

function files(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'FightLog-OBS-'))
  const output=path.join(dir,'FightLog_2026-12-19_12-34-56.mp4')
  fs.writeFileSync(output,'test')
  t.after(()=>{fs.unlinkSync(output);fs.rmdirSync(dir)})
  return {dir,output}
}

test('OBS準備中の207を待ち、専用の映像とアプリ音声だけを準備する',async t=>{
  const s=fake(t)
  s.bootPending=2
  assert.equal((await launch()).ready,true)
  assert.equal(s.calls.filter(x=>x==='GetVersion').length,3)
  assert.deepEqual(s.inputs.map(x=>x.inputKind),['window_capture','wasapi_process_output_capture'])
})

test('別プロファイル・マイク・外部ソース・別アプリ・ゲーム音なしの録画を防ぐ',async t=>{
  const s=fake(t)
  s.profile='Other'
  await assert.rejects(start(process.cwd()),/プロファイル/)
  s.profile='FightLog'
  s.mic=true
  await assert.rejects(start(process.cwd()),/マイク/)
  s.mic=false
  s.inputs.push({inputName:'Other',inputKind:'wasapi_output_capture'})
  await assert.rejects(start(process.cwd()),/別の入力/)
  s.inputs.pop()
  s.game=false
  assert.equal((await status()).game,false)
  await assert.rejects(start(process.cwd()),/Street Fighter/)
  s.game=true
  s.track=false
  await assert.rejects(start(process.cwd()),/ゲーム音/)
  assert.equal(s.enabled.size,0)
  assert.ok(!s.calls.includes('StartRecord'))
})

test('録画中の重複開始・別の保存先の停止を防ぐ',async t=>{
  const s=fake(t)
  const {dir,output}=files(t)
  s.output=output
  await start(dir)
  assert.equal(s.settings['SF6 Video'].window,window)
  assert.equal(s.settings['SF6 Video'].capture_audio,false)
  assert.equal(s.settings['SF6 Audio'].window,window)
  await assert.rejects(start(dir),/別の出力/)
  assert.equal(s.enabled.size,2)
  s.outputDuration=15000
  s.paused=true
  assert.equal((await status()).paused,true)
  s.paused=false
  assert.equal((await status()).elapsedMs,15000)
  s.dir=process.cwd()
  await assert.rejects(stop(),/確認できません/)
  s.dir=dir
  assert.equal(await stop(),output)
  assert.equal(s.enabled.size,0)
  assert.equal(s.calls.filter(x=>x==='StartRecord').length,1)
  assert.equal(s.calls.filter(x=>x==='StopRecord').length,1)
})

test('常駐終了では専用プロファイルと全出力停止を確認してから終了要求する',async t=>{
  const s=fake(t)
  let closes=0
  const close=async()=>{closes++},absent=async()=>false
  await closeDedicated({close,absent:async()=>true})
  assert.equal(s.calls.length,0)
  s.profile='other'
  await assert.rejects(closeDedicated({close,absent}),/プロファイル/)
  s.profile='FightLog'
  s.outputActive=true
  await assert.rejects(closeDedicated({close,absent}),/別の出力/)
  s.outputActive=false
  await assert.rejects(closeDedicated({absent,close:async()=>{throw Error('not ours')}}),/終了を確認/)
  assert.equal(closes,0)
  await closeDedicated({close,absent})
  assert.equal(closes,1)
  assert.deepEqual(s.calls.slice(-4),['GetRecordStatus','GetStreamStatus','GetVirtualCamStatus','GetReplayBufferStatus'])
})

test('開始直後に録画中が遅れて反映されても状態確認と停止ができ、終了処理も待つ',async t=>{
  const s=fake(t)
  const {dir,output}=files(t)
  Object.assign(s,{output,startDelay:3,stopDelay:2})
  const [,first]=await Promise.all([start(dir),status()])
  assert.equal(first.recording,true)
  s.outputDuration=2500
  assert.equal((await status()).elapsedMs,2500)
  const [file,last]=await Promise.all([stop(),status()])
  assert.equal(file,output)
  assert.equal(last.ready,true)
  assert.equal(last.recording,false)
  assert.equal(s.enabled.size,0)
  for(const request of ['StartRecord','StopRecord'])assert.equal(s.calls.filter(x=>x===request).length,1)
})

test('録画元が一時的に不明でも再照合した録画だけ停止可能',async t=>{
  const s=fake(t)
  const {dir,output}=files(t)
  s.output=output
  await start(dir)
  const startedAt=new Date().toISOString()
  s.dir=process.cwd()
  assert.equal((await status()).unowned,true)
  assert.equal(await recover(dir,startedAt),false)
  await assert.rejects(stop(),/確認できません/)
  s.dir=dir
  assert.equal(await recover(dir,startedAt),true)
  assert.equal(await stop(),output)
  assert.equal(s.calls.filter(x=>x==='StopRecord').length,1)
})

test('復帰は保存先・日時・専用シーン・出力ファイルの一致時だけ',async t=>{
  const s=fake(t)
  const {dir,output}=files(t)
  s.outputActive=true
  s.output=output
  s.dir=dir
  const startedAt=new Date().toISOString()
  await assert.rejects(stop(),/確認できません/)
  assert.equal(await recover(dir,'2000-01-01'),false)
  assert.equal(await recover(process.cwd(),startedAt),false)
  const extra=path.join(dir,'FightLog_duplicate.mp4')
  fs.writeFileSync(extra,'test')
  try{assert.equal(await recover(dir,startedAt),false)}finally{fs.unlinkSync(extra)}
  assert.equal(await recover(dir,startedAt),true)
  assert.equal(await recover(dir,startedAt),false)
  assert.equal((await status()).recording,true)
  assert.equal(await stop(),output)
})
