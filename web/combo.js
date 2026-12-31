import {normalize,recognized} from './fighters.js'

// HP and damage are evaluated from the video clock, including after a seek.
export function lastBefore(list,ms,stamp){
  let lo=0,hi=list.length
  while(lo<hi){
    const mid=(lo+hi)>>>1
    if(stamp(list[mid])<=ms)lo=mid+1
    else hi=mid
  }
  return lo-1
}

export function percentAt(points,t,start,p){
  let i=lastBefore(points,t,v=>v[0])
  while(i>=0&&points[i][p]==null){
    if(t-points[i][0]>500)return null
    i--
  }
  const pt=points[i]
  if(!pt)return null
  // The two full gauges can appear just before the detected FIGHT frame.
  if(pt[0]<start&&!(start-pt[0]<=500&&pt[1]===100&&pt[2]===100))return null
  return pt[p]
}

export function moveLabel(hit,actor,correction,superNames){
  if(typeof correction==='string')return [correction,'review']
  // Meter consumption alone does not imply a hit. The extractor assigns a
  // candidate to a *damage* sample after checking timing and interruptions.
  if([1,2,3].includes(hit.saCandidate)){
    const level='SA'+hit.saCandidate
    const name=recognized(actor)&&superNames?.[normalize(actor)]?.[level]
    return [name?level+' '+name:level,'meter']
  }
  if(!recognized(actor))return ['','']
  // Untagged samples on old timelines came from the Honda mirror only.
  if(hit.move&&normalize(hit.fighter??'EHONDA')===normalize(actor)){
    return [hit.move.replace(/^小技[①②]$/,'小技'),'sample']
  }
  return ['','']
}

// A combo ends at the last *visible* HP loss. hits counts distinct drops in
// health, not hits on the in-game counter. Times are absolute video times.
export function comboAt(record,data,t,player){
  if(!data||![1,2].includes(player)||t<data.context?.trainingUntilMs)return null
  const matches=record.matches??[]
  const match=matches.find(m=>m.startMs<=t&&t<m.endMs)
  if(matches.length&&!match)return null
  const start=Math.max(match?.rounds?.findLast(ms=>ms<=t)??match?.startMs??0,
    data.context?.trainingUntilMs??0)
  const actor=match?.['p'+player]||data.context?.fighters?.[player-1]
  const windows=data.context?.combos??[]
  const interval=at=>windows.find(w=>w.player===player&&w.startMs<=at&&at<w.endMs)
  const events=data.events
  for(let i=lastBefore(events,t,e=>e.timeMs);i>=0;i--){
    const last=events[i]
    if(last.timeMs<start||t-last.timeMs>4500)break
    if(!last.loss||last.player!==player)continue
    const window=interval(last.timeMs)
    let first=last,loss=last.loss,hits=1
    for(let j=i-1;j>=0;j--){
      const e=events[j]
      if(e.timeMs<start)break
      if(!e.loss)continue
      if(window){
        if(e.timeMs<window.startMs)break
        if(e.player!==player)continue
      }else{
        if(e.player!==player||interval(e.timeMs))break
        // An older timeline or an unreadable HITS display has no 'joined'.
        if(first.joined===false||(first.joined!==true&&first.timeMs-e.timeMs>700))break
      }
      first=e
      hits++
      loss+=e.loss
    }
    const before=percentAt(data.points,first.timeMs-1,start,3-player)
    if(before===0)continue
    let complete=true
    if(window){
      // Never reveal a manually named finisher before that hit lands.
      for(let j=i+1;j<events.length&&events[j].timeMs<window.endMs;j++){
        if(events[j].player===player&&events[j].loss){complete=false;break}
      }
    }
    const [starter,starterSource]=moveLabel(first,actor,window?.starter,data.superNames)
    const [finisher,finisherSource]=complete&&(hits>1||window?.finisher!=null)
      ?moveLabel(last,actor,window?.finisher,data.superNames):['','']
    return {startMs:first.timeMs,endMs:last.timeMs,player,loss:Math.min(loss,before??100),
      hits,starter,starterSource,finisher,finisherSource,reviewed:!!window}
  }
  return null
}

// Round times are half-open recording intervals. Keep the detected interval for
// playback, but never include the next pair of full bars in this round's stats.
export function roundStats(record,data,match,index){
  const startMs=match?.rounds?.[index],endMs=match?.rounds?.[index+1]??match?.endMs
  if(!Number.isInteger(index)||!Number.isFinite(startMs)||!(endMs>startMs))return null
  const from=Math.max(startMs,data?.context?.trainingUntilMs??0)
  const source=data?.points??[],points=[]
  const before=source[lastBefore(source,from,p=>p[0])]
  if(before&&before[0]<from&&from-before[0]<=500&&before[1]===100&&before[2]===100)
    points.push([from,100,100])
  let reset=endMs,zero=null
  for(const pt of source){
    if(pt[0]<from)continue
    if(pt[0]>=endMs)break
    if(zero&&pt[1]===100&&pt[2]===100){reset=pt[0];break}
    // A very short bar can look empty before the actual KO. Prefer the
    // final run of zero readings, ignoring missing frames between samples.
    if(zero&&pt[zero.side]>0)zero=null
    const side=pt[1]===0?1:pt[2]===0?2:0
    if(side&&side!==zero?.side)zero={side,index:points.length}
    points.push(pt)
  }
  if(zero)points.length=zero.index+1
  const ko=zero?points.at(-1):null
  const within=ms=>from<=ms&&ms<reset
  const groups=new Map(),timeline=data?.points?data:{...data,points:[]}
  for(const e of data?.events??[]){
    if(!e.loss||!within(e.timeMs)||(ko&&e.timeMs>ko[0]))continue
    const combo=comboAt(record,timeline,e.timeMs,e.player)
    if(combo)groups.set(combo.player+'-'+combo.startMs,combo)
  }
  const combos=[...groups.values()].sort((a,b)=>a.startMs-b.startMs)
  // A KO hit's text can appear after the HP drop. Preserve that label even
  // though the HP curve and the damage events stop at the finishing hit.
  const covered=!data?.markerCoverage||data.markerCoverage.some(within)
  const players=[1,2].map(p=>{
    const hits=combos.filter(c=>c.player===p)
    // Summing raw HUD drops can exceed 100% when the bar flickers. Prefer
    // the actual change from a known full bar to KO, even for a perfect.
    const full=points[0]?.[3-p]===100
    const measured=full&&ko?.[3-p]!=null
    const total=measured?100-ko[3-p]:hits.length?Math.min(100,hits.reduce((n,c)=>n+c.loss,0)):null
    const stats={hp:ko?.[p]??null,total}
    for(const kind of ['burnout','punish','counter','throwEscape']){
      const times=(data?.markers??[]).filter(m=>m.kind===kind&&m.player===p&&within(m.timeMs)).map(m=>m.timeMs)
      stats[kind]=times.length||covered&&data?.markerKinds?.includes(kind)?times:null
    }
    return stats
  })
  return {startMs,endMs,points,combos,players}
}
