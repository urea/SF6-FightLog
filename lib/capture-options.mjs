import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {writeJSON} from './library.mjs'
import {qualities,readEncoder} from './obs-quality.mjs'

const run=promisify(execFile)
export const codecs={
  nvenc:{ffmpeg:'h264_nvenc',label:'NVIDIA NVENC'},
  qsv:{ffmpeg:'h264_qsv',label:'Intel Quick Sync'},
  amd:{ffmpeg:'h264_amf',label:'AMD AMF'},
  x264:{ffmpeg:'libx264',label:'CPU x264'}
}
// Preserve the installed portable OBS profile unless the user requests a change.
export const defaults=Object.freeze({autoStart:false,encoder:'profile',quality:'standard'})
export function captureOptions(input){
  const value={...defaults,...input}
  if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).some(k=>k!=='trim'&&!Object.hasOwn(defaults,k))||
    typeof value.autoStart!=='boolean'||('trim' in input&&typeof input.trim!=='boolean')||
    typeof value.quality!=='string'||!Object.hasOwn(qualities,value.quality)||
    !['profile',...Object.keys(codecs)].includes(value.encoder))
    throw Error('録画設定を確認してください')
  // Keep legacy capture.json readable without carrying over deletion consent.
  return {autoStart:value.autoStart,encoder:value.encoder,quality:value.quality}
}
export function preferences(file){
  let current=defaults,warning=''
  if(fs.existsSync(file)){
    try{current=captureOptions(JSON.parse(fs.readFileSync(file,'utf8')))}
    catch{warning='録画設定の読み込みに失敗しました。自動録画は無効です。設定を確認して保存してください。'}
  }
  return {
    read:()=>({...current}),warning:()=>warning,
    save(input){
      const value=captureOptions(input)
      fs.mkdirSync(path.dirname(file),{recursive:true})
      writeJSON(file,value)
      current=value;warning=''
      return {...value}
    }
  }
}

// Read just SimpleOutput. AdvOut may contain a second RecEncoder entry.
export function profileEncoder(text){
  return text.match(/^\[SimpleOutput\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/mi)?.[1]
    ?.match(/^RecEncoder=([^\r\n]+)/mi)?.[1].trim()??''
}
export function replaceEncoder(text,key){
  if(!Object.hasOwn(codecs,key))throw Error('使用できないエンコーダです')
  if(!/^\[General\]\s*$[\s\S]*?^Name=FightLog\s*$/mi.test(text)||
     !/^\[Output\]\s*$[\s\S]*?^Mode=Simple\s*$/mi.test(text)||!profileEncoder(text))
    throw Error('専用OBSの基本出力設定を確認してください')
  return text.replace(/^(\[SimpleOutput\]\s*$[\s\S]*?^RecEncoder=)[^\r\n]+/mi,'$1'+key)
}
export function encoderInProfile(file){
  // A locked or incomplete profile must not disable the Stop recording control.
  try{return readEncoder(fs.readFileSync(file,'utf8'))}catch{return ''}
}
export async function setProfileEncoder(file,key,idle){
  if(key==='profile')return
  const source=fs.readFileSync(file,'utf8')
  const changed=replaceEncoder(source,key)
  if(source===changed)return
  if(!await idle())throw Error('エンコーダの変更には専用OBSの終了が必要です')
  const temp=file+'.fightlog-new'
  fs.writeFileSync(temp,changed,{flag:'wx'})
  try{
    if(fs.readFileSync(file,'utf8')!==source)throw Error('OBS設定が更新されました。再試行してください')
    fs.renameSync(temp,file)
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}
}

// Probe actual device initialization, not just FFmpeg's compiled-in list.
export async function probeEncoder(key,exec=run){
  const codec=codecs[key]
  if(!Object.hasOwn(codecs,key))throw Error('不明なエンコーダです')
  try{
    await exec('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i',
      'color=c=black:s=1920x1080:r=60:d=0.1','-frames:v','3','-an','-pix_fmt','nv12',
      '-c:v',codec.ffmpeg,'-f','null','-'],{windowsHide:true,timeout:12000})
    return {key,ok:true}
  }catch(e){return {key,ok:false,reason:e.code==='ENOENT'?'FFmpegなし':e.killed?'時間切れ':'初期化不可'}}
}
export async function probeEncoders(){
  const results=[]
  for(const k of Object.keys(codecs))results.push(await probeEncoder(k))
  return results
}
