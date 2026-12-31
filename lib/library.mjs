import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {correctedWinner, resultForSide} from './detect-result.mjs'
const exec=promisify(execFile)
const number=(n,min,max)=>{
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('動画の時間範囲を確認してください')
  return n
}
const name=s=>String(s??'').replace(/[\x00-\x1f]/g,'').trim().slice(0,80)
const shortId=()=>randomUUID().slice(0,12)
export function normalize(matches,duration){
  if(!Array.isArray(matches)||matches.length>5000)throw Error('試合一覧が不正です')
  const ids=new Set()
  const list=matches.map(m=>{
    const startMs=number(m.startMs,0,duration-1),endMs=number(m.endMs,startMs+1,duration)
    const id=m.id||shortId()
    if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||ids.has(id))throw Error('試合IDが重複または不正です')
    ids.add(id)
    const source=m.rounds??[startMs]
    if(!Array.isArray(source))throw Error('ラウンド開始位置を確認してください')
    const rounds=[...new Set([startMs,...source.filter(t=>Number.isSafeInteger(t)&&t>startMs&&t<endMs)])].sort((a,b)=>a-b)
    const match={id,startMs,endMs,rounds,p1:name(m.p1),p2:name(m.p2),side:[1,2].includes(m.side)?m.side:0,
      result:['win','loss','draw'].includes(m.result)?m.result:'',opponent:name(m.opponent),mr:name(m.mr)}
    // Don't invent evidence for old recordings or rewrite their stored result.
    if(m.rank!==undefined)match.rank=name(m.rank)
    if(Array.isArray(m.ocrFields)){
      const fields=['opponent','mr','rank'].filter(k=>m.ocrFields.includes(k)&&match[k])
      if(fields.length)match.ocrFields=fields
    }
    if(m.roundWinners!==undefined){
      if(!Array.isArray(m.roundWinners)||m.roundWinners.length!==source.length||
        m.roundWinners.some(w=>![0,1,2].includes(w)))throw Error('各ラウンドの勝者を1、2、不明なら0で指定してください')
      const winners=new Map()
      source.forEach((t,i)=>{
        const w=m.roundWinners[i]
        winners.set(t,winners.has(t)&&winners.get(t)!==w?0:w)
      })
      match.roundWinners=rounds.map(t=>winners.get(t)??0)
      if([2,3].includes(m.firstRound)&&m.firstRound+rounds.length===4&&
         source.length===rounds.length&&source.every((t,i)=>t===rounds[i]))
        match.firstRound=m.firstRound
    }
    if([1,2,'win','loss','draw',''].includes(m.manualResult))
      match.manualResult=correctedWinner(match.side,m.manualResult)
    if(match.roundWinners||match.manualResult!==undefined)
      match.result=resultForSide(match.side,match.roundWinners,match.manualResult,match.firstRound)
    return match
  }).sort((a,b)=>a.startMs-b.startMs)
  if(list.some((m,i)=>i&&m.startMs<list[i-1].endMs))throw Error('試合の時間が重なっています。前後の試合の範囲を調整してください')
  return list
}

export function writeJSON(file,data){
  const tmp=file+'.new'
  fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n')
  fs.renameSync(tmp,file)
}
export function validateRecord(r,id){
  if(r?.id!==id||r.file!=='video.mp4'||typeof r.startedAt!=='string'||!Number.isFinite(Date.parse(r.startedAt))||
     !Array.isArray(r.matches)||!Array.isArray(r.notes)||!Number.isSafeInteger(r.revision)||
     !r.matches.every(m=>m&&typeof m.id==='string'&&Array.isArray(m.rounds))||
     !r.notes.every(n=>n&&typeof n.text==='string'))throw Error('録画情報が不正です')
  return r
}
export function library(base,checkStorage=()=>{}){
  fs.mkdirSync(base,{recursive:true})
  const dir=id=>{
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(id))throw Error('録画IDを確認してください')
    return path.join(base,id)
  }
  const save=r=>{
    checkStorage()
    const folder=dir(r.id)
    writeJSON(path.join(folder,'record.json'),r)
    // Keep an independent copy including the latest notes. Never let a
    // failed extra copy turn a successful OBS save into an error.
    if(['indexing','ready'].includes(r.status)&&r.durationMs>0){
      try{writeJSON(path.join(folder,'record.backup.json'),validateRecord(r,r.id))}
      catch{console.warn('録画情報の予備コピーを保存できませんでした')}
    }
    return r
  }
  const read=id=>{
    const r=JSON.parse(fs.readFileSync(path.join(dir(id),'record.json'),'utf8'))
    return validateRecord(r,id)
  }
  function list(){
    return fs.readdirSync(base,{withFileTypes:true}).filter(d=>d.isDirectory()).flatMap(d=>{
      try {return [read(d.name)]}catch{return []}
    }).sort((a,b)=>b.startedAt.localeCompare(a.startedAt))
  }
  function create(label,status,when=Date.now()){
    checkStorage()
    const startedAt=new Date(when).toISOString()
    const id=startedAt.replace(/\D/g,'').slice(0,14)+'_'+shortId()
    fs.mkdirSync(dir(id))
    return save({id,label:name(label),startedAt,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,status,durationMs:0,file:'video.mp4',matches:[],notes:[],revision:0})
  }
  function edit(data){
    const r=read(data.id)
    if(data.revision!==r.revision)throw Error('履歴が更新されました。開き直してください')
    if(!r.durationMs)throw Error('動画を準備中です')
    if(data.matches){
      r.matches=normalize(data.matches,r.durationMs)
      r.manual=true
      delete r.retryIndex
      r.warning=''
    }
    if(data.note){
      const timeMs=number(data.note.timeMs,0,r.durationMs),text=String(data.note.text??'').trim()
      if(!text||text.length>16000)throw Error('メモの文字数を確認してください')
      r.notes.push({id:shortId(),timeMs,text})
    }
    if(data.removeNote)r.notes=r.notes.filter(n=>n.id!==data.removeNote)
    r.revision++
    return save(r)
  }
  function current({id,paused,timeMs,owner}){
    checkStorage()
    const target=path.join(base,'current.json')
    if(!id&&owner&&fs.existsSync(target)&&JSON.parse(fs.readFileSync(target,'utf8')).owner!==owner)return
    const r=id?read(id):null
    const time=r?number(timeMs,0,r.durationMs):0
    const match=r?.matches.find(m=>m.startMs<=time&&time<m.endMs)
    writeJSON(target,{id:r?.id||'',timeMs:time,matchId:match?.id||'',paused:!!paused,updatedAt:new Date().toISOString(),owner:name(owner),...(r?.liveParts||r?.manualTrim&&!r.trim?{source:true}:{})})
  }
  function forgetCurrent(id){
    const file=path.join(base,'current.json')
    if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).id===id)current({id:''})
  }
  return {base,dir,save,read,list,create,edit,current,forgetCurrent}
}

export async function probe(file){
  const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm','-show_entries','format=duration:stream=codec_type,codec_name','-of','json',file],{windowsHide:true})
  const info=JSON.parse(stdout)
  const durationMs=Math.round(Number(info.format.duration)*1000)
  const video=info.streams.find(s=>s.codec_type==='video')?.codec_name
  const audio=info.streams.find(s=>s.codec_type==='audio')?.codec_name
  if(!video||!Number.isSafeInteger(durationMs)||durationMs<=0)throw Error('再生可能な動画を確認できません')
  return {video,audio,durationMs}
}
export async function prepare(source,target,info){
  info??=await probe(source)
  const compatible=['h264','av1','vp9'].includes(info.video)&&(!info.audio||info.audio==='aac')
  if(source!==target){
    if(compatible&&path.extname(source).toLowerCase()==='.mp4')fs.renameSync(source,target)
    else{
      const temp=target+'.part.mp4'
      await exec('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file','-i',source,'-map','0:v:0','-map','0:a:0?',
        ...(['h264','av1','vp9'].includes(info.video)?['-c:v','copy']:['-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p']),
        '-c:a',info.audio==='aac'?'copy':'aac','-movflags','+faststart',temp],{windowsHide:true})
      info=await probe(temp)
      fs.renameSync(temp,target)
    }
  }
  return info
}
export function range(header,size){
  if(!header)return [0,size-1]
  const m=/^bytes=(\d*)-(\d*)$/.exec(header)
  if(!m||!(m[1]||m[2]))return null
  const a=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
  const b=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
  return a<=b&&a>=0&&b<size?[a,b]:null
}
