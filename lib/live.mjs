import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {scanFragments,writeWindow,identity} from './fragments.mjs'
import {liveDetector,detect} from './detect.mjs'
import {saveProgress,readProgress,remainingWindows} from './live-index.mjs'
import {stampLiveThumbnail} from './thumbs.mjs'
import {normalize,writeJSON,probe} from './library.mjs'
import {extract,validDrivePoints,validTimeline,appendWindow} from './timeline.mjs'
export {appendWindow}
import {remapTimeline} from './compact.mjs'

const exec=promisify(execFile)
const exists=file=>fs.existsSync(file)
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
const warn=e=>console.warn('先行解析',String(e.message).slice(-320))
const clean=file=>{try{fs.unlinkSync(file)}catch(e){if(e.code!=='ENOENT')warn(e)}}
const empty=()=>({points:[],events:[],markers:[],markerKinds:[],markerCoverage:[],warnings:[]})
const valid=s=>typeof s==='string'&&/^[\w-]{1,80}$/.test(s)
const overlap=(a,b)=>Math.min(a.endMs,b.endMs)-Math.max(a.startMs,b.startMs)
export const liveFolder=(local,id)=>{
  if(!valid(id))throw Error('録画IDが不正です')
  return path.join(local,'live',id)
}
export function partFile(local,r,mid){
  if(!valid(mid)||!r.liveParts?.some(p=>p.id===mid))throw Error('録画中に視聴できる試合ではありません')
  return path.join(liveFolder(local,r.id),mid+'.mp4')
}
export function liveData(local,r,dir){
  const file=path.join(liveFolder(local,r.id),'timeline.json')
  const data=exists(file)?read(file):empty()
  delete data.source
  delete data.ranges
  const context=path.join(dir,'timeline-context.json')
  if(exists(context))try{data.context=read(context)}catch{data.contextError=true}
  return {...data,status:'ready'}
}
// Published intervals have already been linked from history and may have notes.
// Any conflicting result of the second pass must not duplicate or move them.
export function reconcile(published,detected){
  const out=published.map(m=>{
    const row=detected.find(d=>Math.abs(d.startMs-m.startMs)<=3000&&overlap(m,d)>0)
    if(!row)return m
    const copy={...m}
    for(const k of ['p1','p2','opponent','rank','mr','side','result']){
      if(copy[k]||!row[k])continue
      if(['opponent','rank','mr','result'].includes(k)&&m.side&&row.side!==m.side)continue
      copy[k]=row[k]
      if(row.ocrFields?.includes(k))copy.ocrFields=[...new Set([...(copy.ocrFields??[]),k])]
    }
    return copy
  })
  for(const d of detected){
    let startMs=d.startMs,endMs=d.endMs
    for(const m of published){
      if(overlap(d,m)<=0)continue
      if(d.startMs<m.startMs&&d.endMs<=m.startMs+1500)endMs=m.startMs
      else if(d.endMs>m.endMs&&d.startMs>=m.endMs-1500)startMs=m.endMs
      else {endMs=startMs;break}
    }
    if(endMs>startMs)out.push({...d,startMs,endMs,rounds:d.rounds.map(t=>Math.max(startMs,t)).filter(t=>t<endMs)})
  }
  return out.sort((a,b)=>a.startMs-b.startMs)
}
function free(folder){
  const {bavail,bsize}=fs.statfsSync(folder)
  return bavail*bsize
}
async function low(args){
  const job=exec('ffmpeg',['-nostdin','-v','error','-n',...args],{windowsHide:true,timeout:120000})
  if(job.child?.pid)try{os.setPriority(job.child.pid,os.constants.priority.PRIORITY_BELOW_NORMAL)}catch{}
  return job
}
export function liveSession({lib,local,id,detector,analyze=extract,canRun=()=>true}){
  const folder=liveFolder(local,id),dir=lib.dir(id)
  fs.mkdirSync(folder,{recursive:true})
  const timeline=path.join(folder,'timeline.json')
  let scan,cursor=0,stopped=false,busy,timer,job,paused=false
  const failed=new Set()
  const active=()=>!stopped&&lib.read(id).status==='recording'
  async function publish(file,raw){
    const r=lib.read(id)
    if(r.matches.some(m=>overlap(m,raw)>0))return
    const [m]=normalize([raw],scan.durationMs)
    const temp=path.join(folder,m.id+'.window'),clip=path.join(folder,m.id+'.mp4')
    const bytes=scan.fragments.filter(f=>f.startMs<m.endMs&&f.endMs>m.startMs).reduce((s,f)=>s+f.endOffset-f.offset,0)
    if(free(folder)<bytes*2+4*1024**3)throw Error('先行解析の一時領域が不足しています')
    let saved=false
    try{
      const w=await writeWindow(file,scan,m.startMs,m.endMs,temp)
      if(!active())return
      await low(['-i',temp,'-map','0:v:0','-map','0:a:0?','-c','copy','-movflags','+faststart',clip])
      const info=await probe(clip)
      if(!active())return
      if(info.durationMs<m.endMs-w.startMs-100)throw Error('一時動画の範囲が不足しています')
      const current=lib.read(id)
      const parts=[...current.liveParts??[],{id:m.id,offsetMs:w.startMs,done:false}]
      const durationMs=Math.max(current.durationMs,m.endMs)
      const matches=normalize([...current.matches,m],durationMs)
      lib.save({...current,matches,liveParts:parts,durationMs,hasAudio:!!info.audio,revision:current.revision+1})
      saved=true
      const jpg=path.join(dir,'thumb-'+m.id+'.jpg')
      await low(['-threads','1','-ss',String((m.startMs-w.startMs+Math.min(4000,(m.endMs-m.startMs)/2))/1000),'-i',clip,'-frames:v','1','-vf','scale=384:-2',jpg])
        .then(()=>stampLiveThumbnail(file,m)).catch(warn)
      if(!exists(path.join(dir,'poster.jpg'))&&exists(jpg))fs.copyFileSync(jpg,path.join(dir,'poster.jpg'),fs.constants.COPYFILE_EXCL)
    }finally{clean(temp);if(!saved)clean(clip)}
  }
  function analyzeNext(){
    if(stopped||job||paused)return
    const r=lib.read(id),part=r.liveParts?.find(p=>!p.done&&!failed.has(p.id))
    if(!part)return
    const m=r.matches.find(m=>m.id===part.id)
    job=(async()=>{
      const data=await analyze(partFile(local,r,m.id),null,true)
      if(!data.points?.length)throw Error('先行解析の体力データを取得できません')
      if(!validDrivePoints(data.drivePoints))throw Error('先行解析のドライブゲージの形式が不正です')
      const current=lib.read(id)
      if(!['recording','preparing'].includes(current.status))return
      const previous=exists(timeline)?read(timeline):empty()
      // An interrupted write may leave data on disk before the done flag.
      const combined=appendWindow(empty(),previous,0,0,m.startMs)
      appendWindow(combined,data,part.offsetMs,m.startMs,m.endMs)
      appendWindow(combined,previous,0,m.endMs,Infinity)
      combined.source=scan.source
      combined.ranges={...previous.ranges,[m.id]:[m.startMs,m.endMs]}
      writeJSON(timeline,combined)
      current.liveParts.find(p=>p.id===m.id).done=true
      lib.save({...current,revision:current.revision+1})
    })().catch(e=>{failed.add(m.id);warn(e)}).finally(()=>{job=null;analyzeNext()})
  }
  async function advance(){
    if(!active())return
    paused=!canRun()||free(folder)<4*1024**3
    if(paused)return
    const entries=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/^FightLog_.*\.mp4$/i.test(e.name))
    if(entries.length!==1)return
    const file=path.join(dir,entries[0].name)
    const next=await scanFragments(file,scan)
    if(!active()||!next.source)return
    if(scan&&(scan.source!==next.source||next.durationMs<scan.durationMs))throw Error('録画中の動画が変更されました')
    scan=next
    if(!detector){
      const resume=readProgress(folder,lib.read(id),file,scan.durationMs)
      cursor=resume?.throughMs??0
      detector=liveDetector(resume)
    }
    analyzeNext()
    const tail=scan.fragments.at(-1)
    if(!tail||tail.endMs-cursor<4500)return
    const to=Math.min(cursor+16000,tail.endMs)
    const temp=path.join(folder,randomUUID()+'.window')
    try{
      const {startMs,endMs}=await writeWindow(file,scan,cursor,to,temp)
      if(!active())return
      const result=await detector.push(temp,startMs,endMs)
      if(!active())return
      for(const m of result.matches){
        if(m.endMs>endMs||!active())return
        await publish(file,m)
      }
      if(!active())return
      if(detector.checkpoint){
        const bytes=scan.fragments.find(f=>f.endMs===endMs).endOffset
        saveProgress(folder,lib.read(id),scan.source,bytes,endMs,detector.checkpoint())
      }
      cursor=endMs
      analyzeNext()
    }finally{clean(temp)}
  }
  function tick(){
    if(!busy)busy=advance().finally(()=>{busy=null})
    return busy
  }
  function start(){
    if(stopped||timer)return
    const poll=async()=>{
      try{await tick()}catch(e){warn(e)}
      if(!stopped)timer=setTimeout(poll,scan?.durationMs-cursor>16000?500:3000).unref()
    }
    timer=setTimeout(poll,1500).unref()
  }
  async function stop(){
    stopped=true
    clearTimeout(timer)
    await busy?.catch(warn)
    await job
  }
  return {tick,start,stop,idle:async()=>{while(job)await job}}
}

// Finish the metadata update only if a previous release already replaced
// the media. Never start a new cut or change a video on startup.
export function recoverLegacyTrim(lib,local,id){
  const dir=lib.dir(id),folder=liveFolder(local,id)
  const video=path.join(dir,'video.mp4'),context=path.join(dir,'timeline-context.json')
  const journal=path.join(folder,'commit.json')
  if(!exists(journal))return false
  const {before,after,record,hints}=read(journal)
  const size=fs.statSync(video).size
  if(size===before){clean(journal);return false}
  if(size!==after||record.id!==id)throw Error('旧版の録画情報を復元できません')
  if(hints)writeJSON(context,hints)
  lib.save(record)
  clean(journal)
  return true
}

export function finalRecord(r,info){
  const {liveParts,liveWarning,...rest}=r
  const analyzed=liveParts?.filter(p=>p.done).map(p=>p.id)
  return {...rest,status:'indexing',revision:r.revision+1,error:'',durationMs:info.durationMs,hasAudio:!!info.audio,
    ...(analyzed?.length?{preanalyzed:analyzed}:{})}
}

// Store the result before advancing the checkpoint. After an interruption
// remainingWindows also excludes matches committed just before that advance.
export async function finishIndex(lib,local,r,video,onProgress=()=>{},scan=detect){
  if(r.manual)return
  const folder=liveFolder(local,r.id)
  const saved=r.analysisScope==='matches'&&!r.trim&&readProgress(folder,r,video,r.durationMs)
  const windows=saved?remainingWindows(saved,r):[[0,r.durationMs]]
  const total=windows.reduce((sum,[a,b])=>sum+b-a,0)
  const failed=[]
  let completed=0,problem
  for(const [i,[a,b]] of windows.entries()){
    let rows
    try{
      rows=await scan(video,r.durationMs,pct=>onProgress((completed*100+pct*(b-a))/total),saved?[a,b]:undefined)
    }catch(e){
      if(!saved)throw e
      failed.push([a,b])
      problem??=e
    }
    const current=lib.read(r.id)
    if(current.manual)return
    if(rows?.length){
      current.matches=normalize(reconcile(current.matches,rows),r.durationMs)
      current.revision++
      lib.save(current)
    }
    completed+=b-a
    if(saved)try{
      saveProgress(folder,current,saved.source,fs.statSync(video).size,r.durationMs,
        {throughMs:r.durationMs,pending:[...failed,...windows.slice(i+1)],final:true})
    }catch(e){warn(e)}
  }
  if(problem)throw Object.assign(Error('未確認の区間は次回起動時に再試行します。'+problem.message),{retryIndex:true})
}

// Only reuse a published interval from the same video, with both boundaries intact.
// Return clip-relative measurements for the final builder and the player alike.
export function liveMeasurements(local,r,video){
  if(r.analysisScope!=='matches'||!r.preanalyzed?.length||r.trim)return
  let saved
  try{
    saved=read(path.join(liveFolder(local,r.id),'timeline.json'))
    if(saved.source!==identity(fs.statSync(video))||!validTimeline(saved))return
  }catch{return}
  const done=new Set(r.preanalyzed)
  return m=>{
    const a=m.startMs,b=m.endMs,range=saved.ranges?.[m.id]
    if(!done.has(m.id)||range?.[0]!==a||range[1]!==b)return
    const part=appendWindow(empty(),saved,-a,0,b-a)
    if(part.points.length)return {...part,fromLive:true}
  }
}

export function finishAnalysis(local,r,analyze=extract){
  const folder=liveFolder(local,r.id)
  const intervals=r.matches.filter(m=>r.preanalyzed?.includes(m.id))
  const file=path.join(folder,'timeline.json')
  if(!intervals.length||!exists(file))return
  if(r.analysisScope==='matches'){
    let cached
    return async (video,[a,b])=>{
      if(cached===undefined)cached=liveMeasurements(local,r,video)??null
      const m=intervals.find(m=>m.startMs===a&&m.endMs===b)
      return (m&&cached?.(m))??analyze(video,[a,b])
    }
  }
  // Older recordings (including legacy cuts) have whole-video timelines.
  return async video=>{
    let data
    try{data=remapTimeline(read(file),r.trim)}catch{return analyze(video)}
    if(!validTimeline(data))return analyze(video)
    const combined=empty()
    let start=0
    async function gap(end){
      if(end<=start)return
      const segment=await analyze(video,[start,end])
      appendWindow(combined,segment,start,start,end)
    }
    for(const m of intervals){
      if(!data.points.some(p=>p[0]>=m.startMs&&p[0]<m.endMs))continue
      await gap(m.startMs)
      appendWindow(combined,data,0,m.startMs,m.endMs)
      start=m.endMs
    }
    await gap(r.durationMs)
    return combined
  }
}

export function cleanupLive(local,id,includeAnalysis=false){
  const folder=liveFolder(local,id)
  if(!exists(folder)||!fs.lstatSync(folder).isDirectory()||exists(path.join(folder,'commit.json')))return
  for(const name of fs.readdirSync(folder)){
    if(/^[\w-]+\.(window|mp4)$/.test(name)||includeAnalysis&&/^(progress|timeline)\.json(\.new)?$/.test(name))
      clean(path.join(folder,name))
  }
  try{fs.rmdirSync(folder)}catch{}
}

export function loadGuard(){
  const sample=()=>os.cpus().reduce((s,c)=>{
    s[0]+=c.times.idle
    s[1]+=Object.values(c.times).reduce((n,t)=>n+t,0)
    return s
  },[0,0])
  let previous=sample()
  return ()=>{
    const now=sample(),total=now[1]-previous[1],idle=now[0]-previous[0]
    previous=now
    return (!total||idle/total>=0.15)&&os.freemem()>1024**3
  }
}
