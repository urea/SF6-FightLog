import fs from 'node:fs'
import path from 'node:path'
import {identity} from './fragments.mjs'
import {writeJSON} from './library.mjs'

const file=folder=>path.join(folder,'progress.json')
const ms=t=>Number.isSafeInteger(t)&&t>=0
const bounds=m=>[m.id,m.startMs,m.endMs]

// Commit only after the record contains every match the detector published.
// The file can grow and be renamed from FightLog_*.mp4 to video.mp4.
export function saveProgress(folder,r,source,bytes,observedMs,{throughMs,pending,final=false}){
  writeJSON(file(folder),{version:1,id:r.id,source,bytes,observedMs,throughMs,pending,final,published:r.matches.map(bounds)})
}

export function readProgress(folder,r,video,durationMs){
  try{
    const saved=JSON.parse(fs.readFileSync(file(folder),'utf8'))
    const stat=fs.statSync(video)
    const {version,id,source,bytes,observedMs,throughMs,pending,published}=saved
    if(version!==1||id!==r.id||!stat.ino||source!==identity(stat)||!ms(bytes)||!bytes||bytes>stat.size||
       !ms(observedMs)||observedMs>durationMs+500||!ms(throughMs)||throughMs>observedMs||
       !Array.isArray(pending)||!Array.isArray(published)||
       saved.final&&(bytes!==stat.size||throughMs!==durationMs))return
    let end=0
    for(const range of pending){
      if(!Array.isArray(range)||range.length!==2)return
      const [a,b]=range
      if(!ms(a)||!ms(b)||a<end||a>=b||b>throughMs)return
      end=b
    }
    // More matches may have been saved just before a power loss.
    const rows=new Map(r.matches.map(m=>[m.id,m]))
    for(const [id,a,b] of published){
      const m=rows.get(id)
      if(!m||m.startMs!==a||m.endMs!==b)return
    }
    return saved
  }catch{return}
}

// The detector samples twice per second. Keep one sample of lead-in at
// uncertain boundaries, but never feed a published match into OCR again.
export function remainingWindows({pending,throughMs,final},{durationMs,matches}){
  const ranges=[]
  function add(a,b){
    if(b<=a)return
    const last=ranges.at(-1)
    if(last&&last[1]>=a)last[1]=Math.max(last[1],b)
    else ranges.push([a,b])
  }
  // A short audio tail after the last video fragment cannot start a
  // round (the detector requires three HUD samples). Avoid a decoder launch.
  const windows=durationMs-throughMs<500?pending:[...pending,[throughMs,durationMs]]
  for(const [a,b] of windows){
    if(a>=b||a>=durationMs)continue
    let start=final?a:Math.max(0,Math.floor(a/500)*500-500)
    const end=Math.min(b,durationMs)
    for(const m of matches){
      if(m.startMs>=end)break
      if(m.endMs<=start)continue
      add(start,m.startMs)
      start=m.endMs
    }
    add(start,end)
  }
  return ranges
}
