import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

export const qualities=Object.freeze({
  high:{width:1920,height:1080,qp:23},
  standard:{width:1920,height:1080,qp:30},
  compact:{width:1280,height:720,qp:26}
})

// OBS 33.0.3 frontend/utility/{SimpleOutput,AdvancedOutput}.cpp. Simple
// recording derives QP from a fixed quality class and the output size.
// Advanced recording reads its own encoder ID and recordEncoder.json.
const ids={nvenc:'obs_nvenc_h264_tex',amd:'h264_texture_amf',qsv:'obs_qsv11_v2',x264:'obs_x264'}
const invalid=()=>Error('専用OBSのFightLogプロファイルと録画エンコーダを確認してください。')
const optionsFile=file=>path.join(path.dirname(file),'recordEncoder.json')

function parse(text){
  const sections=new Map()
  let section
  for(const line of text.split(/\r?\n/)){
    const header=/^\[([^\]]+)\]$/.exec(line.trim())
    if(header){
      section=new Map()
      sections.set(header[1],section)
    }else if(section&&line.includes('=')){
      const pos=line.indexOf('=')
      section.set(line.slice(0,pos).trim(),line.slice(pos+1).trim())
    }
  }
  return (group,key)=>sections.get(group)?.get(key)
}
function changedIni(text,values){
  const eol=text.includes('\r\n')?'\r\n':'\n'
  let section
  const lines=[]
  function finish(){
    if(!section)return
    for(const [key,value] of Object.entries(section))lines.push(key+'='+value)
  }
  for(const line of text.trimEnd().split(/\r?\n/)){
    const header=/^\[([^\]]+)\]$/.exec(line.trim())
    if(header){
      finish()
      section=Object.hasOwn(values,header[1])?values[header[1]]:undefined
      delete values[header[1]]
    }
    const key=line.split('=',1)[0].trim()
    if(section&&Object.hasOwn(section,key)){
      lines.push(key+'='+section[key])
      delete section[key]
    }else lines.push(line)
  }
  finish()
  for(const [name,entries] of Object.entries(values)){
    lines.push('['+name+']')
    section=entries
    finish()
  }
  return lines.join(eol)+eol
}
function selected(get){
  if(get('Output','Mode')==='Advanced'){
    const id=get('AdvOut','RecEncoder')
    return Object.keys(ids).find(k=>ids[k]===id)||''
  }
  return get('SimpleOutput','RecEncoder')||''
}
export const readEncoder=text=>selected(parse(text))

function encoderData(encoder,qp){
  if(encoder==='x264')return {rate_control:'CRF',crf:qp,profile:'high',preset:'veryfast'}
  const data={rate_control:'CQP',cqp:qp,profile:'high'}
  if(encoder==='nvenc')Object.assign(data,{preset:'p5',tune:'hq',multipass:'qres',bf:2,lookahead:true,adaptive_quantization:true})
  if(encoder==='amd')data.preset='quality'
  return data
}
function settings(encoder,quality){
  if(!Object.hasOwn(ids,encoder)||!Object.hasOwn(qualities,quality))throw invalid()
  const {width,height}=qualities[quality]
  return {
    Output:{Mode:'Advanced'},
    SimpleOutput:{RecEncoder:encoder},
    AdvOut:{RecType:'Standard',RecEncoder:ids[encoder],RecFormat2:'hybrid_mp4',
      RecUseRescale:false,RecRescaleFilter:0,RecTracks:1,RecAudioEncoder:'ffmpeg_aac',
      Track1Bitrate:192,RecSplitFile:false},
    Video:{BaseCX:1920,BaseCY:1080,OutputCX:width,OutputCY:height,FPSType:0,FPSCommon:60}
  }
}
function fileContent(file,optional=false){
  const info=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!info&&optional)return null
  if(!info?.isFile()||info.nlink!==1)throw invalid()
  return fs.readFileSync(file,'utf8')
}
function plan(file,key,quality){
  const ini=fileContent(file),get=parse(ini)
  if(get('General','Name')!=='FightLog'||!['Simple','Advanced'].includes(get('Output','Mode')))throw invalid()
  const encoder=key==='profile'?selected(get):key
  const values=settings(encoder,quality)
  if(!get('AdvOut','RecFilePath')&&get('SimpleOutput','FilePath'))values.AdvOut.RecFilePath=get('SimpleOutput','FilePath')
  const expected=encoderData(encoder,qualities[quality].qp)
  const json=fileContent(optionsFile(file),true)
  let data
  try{data=JSON.parse(json?.replace(/^\uFEFF/,'' )||'{}')}catch{throw invalid()}
  if(!data||typeof data!=='object'||Array.isArray(data))throw invalid()
  const matches=Object.entries(values).every(([group,fields])=>
    Object.entries(fields).every(([k,v])=>get(group,k)===String(v)))&&
    Object.entries(expected).every(([k,v])=>data[k]===v)
  return {ini,json,expected,values,encoder,matches}
}
export const profileMatches=(file,encoder,quality)=>plan(file,encoder,quality).matches

function replace(file,previous,next){
  const temp=file+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(temp,next,{flag:'wx'})
  try{
    if(fileContent(file,true)!==previous)throw Error('OBSの設定が変更されました。再試行してください。')
    fs.renameSync(temp,file)
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}
}
export async function applyQuality(file,encoder,quality,idle){
  if(!await idle())throw Error('録画画質の変更には専用OBSの終了が必要です。')
  const {ini,json,values,expected,matches}=plan(file,encoder,quality)
  if(matches)return
  const next=changedIni(ini,values)
  const target=optionsFile(file),payload=JSON.stringify(expected,null,2)+'\n'
  replace(target,json,payload)
  try{replace(file,ini,next)}
  catch(e){
    if(json!==null)replace(target,payload,json)
    else if(fileContent(target)===payload)fs.unlinkSync(target)
    throw e
  }
}

export function matchesVideo(video,quality){
  const {width,height}=qualities[quality]
  return video.outputWidth===width&&video.outputHeight===height&&
    video.fpsDenominator>0&&video.fpsNumerator===60*video.fpsDenominator
}
