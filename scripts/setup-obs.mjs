// Installs only the upstream portable OBS package. Profiles and passwords stay local.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, lstatSync, mkdirSync, writeFileSync, renameSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {probeEncoders} from '../lib/capture-options.mjs'
import {applyQuality} from '../lib/obs-quality.mjs'

const runtime = fileURLToPath(new URL('../runtime/', import.meta.url))
const root = join(runtime,'obs')
const config = join(root,'config','obs-studio')
const video = join(runtime,'video').replaceAll('\\','/')
const required = ['bin/64bit/obs64.exe','core/obs-websocket/obs-websocket.dll',
  'core/win-capture/win-capture.dll','core/win-wasapi/win-wasapi.dll']
async function checksum(file){
  const stat=lstatSync(file,{throwIfNoEntry:false})
  if(!stat)return ''
  if(!stat.isFile()||stat.nlink!==1)throw Error('OBSのZIP保存先は通常のファイルにしてください')
  const hash=createHash('sha256')
  for await (const chunk of createReadStream(file))hash.update(chunk)
  return hash.digest('hex')
}

async function setup(){
  const state=lstatSync(runtime,{throwIfNoEntry:false})
  if(state&&!state.isDirectory())throw Error('runtime には実フォルダを使ってください')
  mkdirSync(video, {recursive:true})
  const existing=lstatSync(root,{throwIfNoEntry:false})
  if(existing&&!existing.isDirectory())throw Error('専用OBSのフォルダを確認してください')
  if (required.some(f=>!existsSync(join(root,f)))) {
    if(existing)throw Error('既存の専用OBSに不足があります。設定保護のため上書きせず停止しました。runtime/obs を退避して再実行してください')
    const cache=existsSync(join(runtime,'../release.json'))?join(runtime,'../tools/cache'):runtime
    mkdirSync(cache,{recursive:true})
    if(!lstatSync(cache).isDirectory())throw Error('ZIPの保存先を確認してください')
    const file = join(cache, 'OBS-Studio-33.0.3-Windows-x64.zip')
    const url = 'https://github.com/obsproject/obs-studio/releases/download/33.0.3/OBS-Studio-33.0.3-Windows-x64.zip'
    const sha256 = '18a68c325adbda6f6082d5281021a8d1e35a6432842800618e8690b71925c107'
    if(await checksum(file)!==sha256){
      const part=file+'.'+randomUUID()+'.part'
      try{
        execFileSync(join(process.env.SystemRoot,'System32','curl.exe'),['-q','-fL','--proto','=https','--retry','2','--connect-timeout','20','--max-time','900','--output',part,url],{stdio:'inherit',windowsHide:true})
      }catch(e){
        throw Error(e.code==='ENOENT'?'curl.exe が見つかりません。node scripts/doctor.mjs で確認してください':
          'OBS公式ZIPを取得できません。接続を確認して再実行してください。取得先 '+url)
      }
      if(await checksum(part)!==sha256)throw Error('OBS配布ファイルの照合に失敗したため、展開を中止しました')
      renameSync(part,file)
    }
    const stage=mkdtempSync(join(runtime,'obs-stage-'))
    try{
      execFileSync(join(process.env.SystemRoot,'System32','tar.exe'),['-xf',file,'-C',stage],{stdio:'inherit',windowsHide:true})
    }catch(e){
      throw Error(e.code==='ENOENT'?'Windows標準の tar.exe が見つかりません。':
        'OBSの展開に失敗しました。書き込み権限と空き容量を確認してください')
    }
    for(const f of required) if (!existsSync(join(stage,f))) throw Error('OBSのファイルが不足しています '+f)
    renameSync(stage,root)
  }

  function create(file, data) {
    if(existsSync(file)) return
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file, typeof data==='string'? data : JSON.stringify(data,null,2)+'\n', {flag:'wx'})
  }
  create(join(root,'portable_mode.txt'),'')
  create(join(config,'plugin_config/obs-websocket/config.json'),{
    first_load:false, server_enabled:true, server_port:4469, alerts_enabled:false,
    auth_required:true, server_password:randomBytes(24).toString('hex')
  })
  create(join(config,'global.ini'),'[General]\nEnableAutoUpdates=false\nFirstRun=false\nLastVersion=553648131\n')
  create(join(config,'user.ini'),`[General]
Language=ja-JP
FirstRun=false
LastVersion=553648131
[Basic]
Profile=FightLog
ProfileDir=FightLog
SceneCollection=FightLog
SceneCollectionFile=FightLog
[BasicWindow]
SysTrayEnabled=true
WarnBeforeStartingRecord=true
`)
  const ini=join(config,'basic/profiles/FightLog/basic.ini')
  const encoder=existsSync(ini)?null:(await probeEncoders()).find(c=>c.ok)?.key
  if(!existsSync(ini)&&!encoder)throw Error('録画用のH.264エンコーダを確認できません。node scripts/doctor.mjs で診断してください')
  create(ini,`[General]
Name=FightLog
[Output]
Mode=Simple
FilenameFormatting=FightLog_%CCYY-%MM-%DD_%hh-%mm-%ss
[SimpleOutput]
FilePath=${video}
RecFormat2=hybrid_mp4
RecQuality=Small
RecEncoder=${encoder}
RecTracks=1
RecAudioEncoder=aac
ABitrate=192
[Video]
BaseCX=1920
BaseCY=1080
OutputCX=1920
OutputCY=1080
FPSType=0
FPSCommon=60
[Audio]
SampleRate=48000
ChannelSetup=Stereo
`)
  // Only initialize the profile created above. A subsequent setup can run
  // while the existing OBS is open and must not mutate its configuration.
  if(encoder)await applyQuality(ini,encoder,'standard',()=>true)
  create(join(config,'basic/scenes/FightLog.json'),{
    name:'FightLog',current_scene:'FightLog',current_program_scene:'FightLog',current_transition:'Cut',
    transition_duration:0,scene_order:[{name:'FightLog'}],transitions:[],groups:[],
    sources:[{name:'FightLog',uuid:randomUUID(),id:'scene',versioned_id:'scene',settings:{items:[],id_counter:0}}]
  })
  console.log('FightLog 専用OBSを準備しました。')
}

try{await setup()}catch(e){console.error('FightLog　'+e.message);process.exitCode=1}
