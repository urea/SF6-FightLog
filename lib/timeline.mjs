import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import os from 'node:os'
import {writeJSON} from './library.mjs'
const exec=promisify(execFile)
const script=fileURLToPath(new URL('../scripts/timeline.py',import.meta.url))
export async function extract(video,window,background=false){
  const env={...process.env,FIGHTLOG_BACKGROUND:background?'1':'0'}
  if(window)env.FIGHTLOG_WINDOW=JSON.stringify(window)
  else delete env.FIGHTLOG_WINDOW
  const task=exec('python',['-X','utf8',script,video],{windowsHide:true,maxBuffer:64*1024*1024,env})
  if(background&&task.child?.pid)try{os.setPriority(task.child.pid,os.constants.priority.PRIORITY_BELOW_NORMAL)}catch{}
  const {stdout}=await task
  return JSON.parse(stdout)
}
function signature(video){
  const {size,mtimeMs}=fs.statSync(video)
  return [2,size,mtimeMs].join('-')
}
// Read a half-open interval on the source or a clip, preserving the original
// recording clock. Shared by live publication and the saved timeline.
export function appendWindow(dest,src,offset,a,b){
  const within=t=>t>=a&&t<b
  for(const k of ['points','drivePoints']){
    if(!src[k])continue
    dest[k]??=[]
    for(const point of src[k]){
      const ms=point[0]+offset
      if(within(ms))dest[k].push(offset?[ms,...point.slice(1)]:point)
    }
  }
  for(const k of ['events','markers'])for(const e of src[k]??[]){
    const timeMs=e.timeMs+offset
    if(within(timeMs))dest[k].push(offset?{...e,timeMs}:e)
  }
  dest.markerKinds=[...new Set([...dest.markerKinds,...src.markerKinds??[]])]
  for(const t of src.markerCoverage??[])if(within(t+offset))dest.markerCoverage.push(t+offset)
  for(const w of src.warnings??[])if(!dest.warnings.includes(w))dest.warnings.push(w)
  return dest
}
// Existing v2 timelines can omit the gauge. Null readings are gaps, not zero.
export function validDrivePoints(rows){
  const level=v=>v===null||Number.isFinite(v)&&v>=0&&v<=6
  return rows===undefined||Array.isArray(rows)&&rows.every((p,i)=>
    Array.isArray(p)&&p.length===3&&Number.isSafeInteger(p[0])&&p[0]>=0&&
    (!i||p[0]>rows[i-1][0])&&level(p[1])&&level(p[2]))
}
function indexEntry(data){
  const {markers=[],markerKinds=[],markerCoverage}=data
  return {status:'ready',markers,markerKinds,markerCoverage}
}
function covers(record,data){
  if(record.analysisScope!=='matches')return data.matchRanges===undefined
  return record.status==='ready'&&Array.isArray(data.matchRanges)&&data.matchRanges.length===record.matches.length&&
    record.matches.every((m,i)=>m.startMs===data.matchRanges[i]?.[0]&&m.endMs===data.matchRanges[i]?.[1])
}
export function validTimeline(data){
  return Array.isArray(data?.points)&&data.points.every(p=>Array.isArray(p)&&Number.isFinite(p[0]))&&
    Array.isArray(data.events)&&data.events.every(e=>Number.isFinite(e?.timeMs))&&validDrivePoints(data.drivePoints)&&
    ['markers','markerKinds','markerCoverage','warnings'].every(k=>Array.isArray(data[k]??[]))&&
    (data.markers??[]).every(e=>Number.isFinite(e?.timeMs))
}
function loadCache(file,key){
  try{
    const data=JSON.parse(fs.readFileSync(file,'utf8'))
    if(data.key===key&&validTimeline(data))return data
  }catch{}
}
// Used by offline searches. A missing, invalid or out-of-date file is not
// evidence of zero events. Reading the index never schedules analysis.
export function savedMarkers(video,file,record){
  const none={status:'waiting',markers:[],markerKinds:[],markerCoverage:[]}
  try{
    if(!fs.lstatSync(file).isFile()||!fs.lstatSync(video).isFile())return none
    const data=loadCache(file,signature(video))
    return data&&(!record||covers(record,data))?indexEntry(data):none
  }catch{return none}
}

// Persist one line per completed interval. A stopped machine can leave a
// truncated final line without invalidating the preceding work. A partial
// file never serves as a complete offline marker index.
function recoverParts(file,key){
  const parts=new Map()
  if(fs.existsSync(file)){
    for(const line of fs.readFileSync(file,'utf8').split('\n')){
      if(!line)continue
      try{
        const item=JSON.parse(line)
        if(item.key===key&&validTimeline(item.data))parts.set(item.range,item.data)
      }catch{}
    }
  }
  return parts
}
// Playback can use completed intervals before the recording-wide index is ready.
// Never publish this view as a complete cache or use it for offline search.
function partialPlayback(r,file,video,job,live,since){
  const key=signature(video)
  if(job.key&&job.key!==key)return
  const parts=file+'.parts'
  const stamp=f=>{
    const s=fs.statSync(f,{throwIfNoEntry:false})
    return s&&[s.size,s.mtimeMs]
  }
  const version=createHash('sha256').update(JSON.stringify([r.id,r.revision,r.status,key,
    job.status,stamp(parts),stamp(file),r.matches.map(m=>[m.id,m.startMs,m.endMs])])).digest('hex')
  // A long recording can be several MB. Poll only for changes between matches.
  if(since===version)return {status:'unchanged'}
  const done=recoverParts(parts,key)
  const previous=fs.existsSync(file)?loadCache(file,key):null
  const cached=new Set(Array.isArray(previous?.matchRanges)?previous.matchRanges.map(String):[])
  const lookup=live?.(r,video)
  const data={key,points:[],events:[],markers:[],markerKinds:[],markerCoverage:[],warnings:[],
    availableRanges:[],partialVersion:version}
  for(const m of r.matches){
    const a=m.startMs,b=m.endMs,range=String([a,b])
    if(cached.has(range))appendWindow(data,previous,0,a,b)
    else{
      const part=done.get(range)??lookup?.(m)
      if(!part)continue
      appendWindow(data,part,a,a,b)
    }
    data.availableRanges.push([a,b])
  }
  if(job.status==='error'&&!data.availableRanges.length)return
  return {...data,status:'partial',...(job.error&&{upgradeError:job.error})}
}
async function buildMatches(video,file,job,builder,previous,isCurrent){
  const {key,matchRanges}=job
  const data={points:[],events:[],markers:[],markerKinds:[],markerCoverage:[],warnings:[]}
  const partial=file+'.parts'
  const done=recoverParts(partial,key)
  const cached=new Set(Array.isArray(previous?.matchRanges)?previous.matchRanges.map(String):[])
  for(const [a,b] of matchRanges){
    if(!isCurrent())return
    const range=String([a,b])
    if(cached.has(range)){
      appendWindow(data,previous,0,a,b)
      continue
    }
    let part=done.get(range)
    if(!part){
      part=await builder(video,[a,b])
      if(!isCurrent())return
      if(!validTimeline(part))throw Error('試合のタイムラインの形式が不正です')
      if(signature(video)!==key)throw Error('動画が変更されています')
      // Live results are already durable until the final cache is committed.
      if(!part.fromLive)fs.appendFileSync(partial,'\n'+JSON.stringify({key,range,data:part}))
    }
    appendWindow(data,part,a,a,b)
  }
  return data
}
export function timelineQueue(lib,analyze=extract,cacheRoot=null){
  const jobs=new Map(),index=new Map()
  const cachePath=id=>path.join(cacheRoot?path.join(cacheRoot,id):lib.dir(id),'timeline.json')
  function remember(id,data){
    index.set(id,indexEntry(data))
  }
  let tail=Promise.resolve()
  function schedule(r,retry=false,builder=analyze){
    const {id,durationMs}=r
    const scoped=r.analysisScope==='matches'
    if(!durationMs||scoped&&r.status!=='ready')return {status:'waiting'}
    const folder=lib.dir(id),video=path.join(folder,'video.mp4'),file=cachePath(id)
    const key=signature(video)
    const old=jobs.get(id)
    if(old?.key===key&&covers(r,old)&&(!retry||old.status==='building'))return old
    const cache=(!retry||scoped)&&fs.existsSync(file)?loadCache(file,key):null
    const complete=cache&&covers(r,cache)
    const scope=scoped?{matchRanges:r.matches.map(m=>[m.startMs,m.endMs])}:{}
    if(complete&&!retry){
      remember(id,cache)
      const done={key,...scope,status:'ready'}
      jobs.set(id,done)
      return done
    }
    const job={key,...scope,status:'building'}
    jobs.set(id,job)
    const isCurrent=()=>jobs.get(id)===job
    tail=tail.then(async()=>{
      if(!isCurrent())return
      fs.mkdirSync(path.dirname(file),{recursive:true})
      // A retry after an edit can still use unchanged intervals in the last good file.
      const built=scoped?await buildMatches(video,file,job,builder,complete?null:cache,isCurrent):await builder(video)
      if(!isCurrent())return
      const {points,drivePoints,events,markers=[],markerKinds=[],markerCoverage,warnings=[]}=built
      if(!Array.isArray(points)||!Array.isArray(events)||!validDrivePoints(drivePoints))throw Error('タイムラインの形式が不正です')
      if(signature(video)!==key)throw Error('動画が変更されています')
      if(!Array.isArray(markers)||!Array.isArray(markerKinds))throw Error('イベントの形式が不正です')
      const data={key,...scope,points,drivePoints,events,markers,markerKinds,markerCoverage,warnings}
      writeJSON(file,data)
      if(scoped)try{fs.rmSync(file+'.parts',{force:true})}catch(e){console.warn('timeline parts',id,e.message)}
      remember(id,data)
      job.status='ready'
    }).catch(e=>{
      job.status='error'
      job.error='タイムラインを作成できませんでした。Python・NumPy・OpenCV・FFmpegを確認してください。'
      console.warn('timeline',id,e.message.slice(-500))
    })
    return job
  }
  function read(r,{passive=false,partial=false,live,since}={}){
    const job=passive?jobs.get(r.id):schedule(r)
    const folder=lib.dir(r.id)
    let data
    const indexing=partial&&r.analysisScope==='matches'&&r.status==='indexing'
    if(!indexing&&(!job||!covers(r,job)))return {status:'waiting'}
    if(indexing||partial&&r.analysisScope==='matches'&&job.status!=='ready'){
      const current=indexing?{status:'waiting'}:job
      data=partialPlayback(r,cachePath(r.id),path.join(folder,'video.mp4'),current,live,since)
      if(!data)return current
    }else if(job.status!=='ready'){
      if(r.analysisScope==='matches'||!cacheRoot||!job.key||!['building','error'].includes(job.status))return job
      // The previous readout stays usable if a feature upgrade fails or is in progress.
      // Never attach old measurements to a replaced recording.
      const building=job.status==='building'
      for(const [file,key] of [[cachePath(r.id),job.key],[path.join(folder,'timeline.json'),job.key.replace(/^2-/,'1-')]]){
        try{
          const old=JSON.parse(fs.readFileSync(file,'utf8'))
          if(old.key!==key||!covers(r,old)||!Array.isArray(old.points)||!Array.isArray(old.events))continue
          data={...old,upgrading:building,...(!building&&{upgradeError:job.error})}
          break
        }catch{}
      }
      if(!data)return job
    }else{
      data=JSON.parse(fs.readFileSync(cachePath(r.id),'utf8'))
      if(data.key!==job.key||!covers(r,data)){
        jobs.delete(r.id)
        index.delete(r.id)
        return passive?{status:'waiting'}:schedule(r)
      }
    }
    if(data.status==='unchanged')return data
    const hints=path.join(folder,'timeline-context.json')
    if(fs.existsSync(hints))try{
      data.context=JSON.parse(fs.readFileSync(hints,'utf8'))
    }catch{data.contextError=true}
    return {...data,status:data.partialVersion?'partial':'ready'}
  }
  function summary(r){
    const job=jobs.get(r.id)
    const status=job&&covers(r,job)?job.status:'waiting'
    if(status==='ready')return index.get(r.id)
    return {status,markers:[],markerKinds:[],markerCoverage:[]}
  }
  return {schedule,read,summary,idle:()=>tail,
    building:id=>jobs.get(id)?.status==='building',
    forget(id){jobs.delete(id);index.delete(id)}}
}
