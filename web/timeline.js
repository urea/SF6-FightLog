import {comboAt,lastBefore,percentAt} from './combo.js'
import {normalize,recognized} from './fighters.js'

export const maxHP=name=>recognized(name)?({EHONDA:10500,MARISA:10500,ARJUN:10500,ALEX:10500,AKUMA:9000,GOUKI:9000,ZANGIEF:11000}[normalize(name)]||10000):null
const matchAt=(r,t)=>r.matches.find(m=>m.startMs<=t&&t<m.endMs)

// /api/list is newest first. An indexing recording already has playable video.
export function resumeReview(entries,saved){
  let latest
  for(const r of entries){
    if((!r.liveParts?.length&&!['ready','indexing'].includes(r.status))||!Number.isSafeInteger(r.durationMs)||r.durationMs<=0)continue
    latest??=r
    if(r.id===saved?.id&&Number.isSafeInteger(saved.timeMs)&&saved.timeMs>=0){
      if(saved.source||r.liveParts||r.manualTrim&&!r.trim)return {id:r.id,timeMs:saved.timeMs,source:true}
      return {id:r.id,timeMs:Math.min(saved.timeMs,r.durationMs)}
    }
  }
  return latest?{id:latest.id,timeMs:latest.matches?.[0]?.startMs??0,...(latest.liveParts||latest.manualTrim&&!latest.trim?{source:true}:{})}:null
}

// Links made during recording stay on the original OBS clock.
// A media timestamp is in a half-open retained range. The recording's end
// itself is also addressable, for bookmarks and exclusive interval ends.
export function clockMap(trim){
  if(!trim?.ranges?.length)return null
  let cumulative=0
  const ranges=trim.ranges.map(([a,b],i)=>{
    const from=Math.round(a),to=Math.round(b)
    const start=trim.outputStarts?.[i]??Math.round(cumulative)
    cumulative+=b-a
    return {from,to,start}
  })
  const duration=trim.durationMs??Math.round(cumulative)
  for(const [i,r] of ranges.entries()){
    r.end=ranges[i+1]?.start??duration
    if(![r.from,r.to,r.start,r.end].every(Number.isSafeInteger)||r.from<0||r.from>=r.to||
       r.start<0||r.start>=r.end||r.from<ranges[i-1]?.to)throw Error('トレモ除去区間を確認してください')
  }
  const last=ranges.at(-1)
  function locate(ms,field){
    let lo=0,hi=ranges.length
    while(lo<hi){
      const middle=(lo+hi)>>>1
      if(ranges[middle][field]<=ms)lo=middle+1
      else hi=middle
    }
    return ranges[lo-1]
  }
  // Timestamp rounding and AAC padding may leave a small discrepancy at the
  // very end of a range. Don't move an event into the following round.
  function forward(ms){
    if(ms===last.to)return duration
    const r=locate(ms,'from')
    return r&&ms<r.to?Math.min(r.end-1,r.start+ms-r.from):null
  }
  function backward(ms){
    if(ms===duration)return last.to
    const r=locate(ms,'start')
    return r&&ms<r.end?Math.min(r.to-1,r.from+ms-r.start):null
  }
  function required(ms){
    const result=forward(ms)
    if(result==null)throw Error('保護した位置が除去区間に含まれます')
    return result
  }
  function interval(item){
    const r=locate(item.startMs,'from')
    if(!r||item.startMs>=r.to||item.endMs>r.to)throw Error('保護した区間が除去区間と重なります')
    const startMs=required(item.startMs)
    const endMs=item.endMs===r.to?r.end:required(item.endMs)
    if(!(endMs>startMs))throw Error('保護した区間が短すぎます')
    return {...item,startMs,endMs}
  }
  return {forward,backward,required,interval,duration,ranges}
}
export function savedTime(trim,ms){
  const map=clockMap(trim)
  return map?map.forward(ms):ms
}
export function partPosition(r,ms){
  if(!r.liveParts?.length)return null
  const m=r.matches.findLast(v=>v.startMs<=ms)??r.matches[0]
  const part=r.liveParts.find(p=>p.id===m.id)
  return {m,offset:part.offsetMs,ms:Math.max(m.startMs,Math.min(ms,m.endMs-1))}
}

// Match ranges are ordered and non-overlapping. In a gap show only the
// nearest match, without treating the gap itself as part of that match.
export function timelineMatch(matches,t){
  const i=matches.findIndex(m=>t<m.endMs)
  if(i<0)return matches.at(-1)
  const next=matches[i],prev=matches[i-1]
  return prev&&t<next.startMs&&t-prev.endMs<=next.startMs-t?prev:next
}

// Recording-wide reviews can share their timestamp with the first match.
export function reviewMatch(matches,note){
  if(/^【試合全体】\s*(?:(?:[0-9０-９]+試合|全試合|連戦)の?総評|録画全体)/.test(note.text))return null
  return matches.find(m=>m.startMs<=note.timeMs&&note.timeMs<m.endMs)?.id??null
}

function reviewHeading(text,match){
  const title=text.slice('【試合全体】'.length).split(/[\r\n]/,1)[0].trim()
  const split=title.search(/[｜|]/)
  if(split<0)return title
  const prefix=title.slice(0,split).trim().normalize('NFKC')
  // Only strip a match label. Other prefixes can describe a drill or a set.
  const numbered=/^第\d+試合(?:\s+.+\s+\d\s*[-−–]\s*\d\s*(?:勝ち?|負け?|引き分け))?$/.test(prefix)
  const vs=prefix.endsWith('戦')&&[match.p1,match.p2].some(name=>name&&normalize(name)===normalize(prefix.slice(0,-1)))
  return numbered||vs?title.slice(split+1).trim()||title:title
}

export function reviewSummaries(matches,notes=[]){
  const summaries=Object.fromEntries(matches.map(m=>[m.id,{count:0,title:''}]))
  for(const note of notes){
    const whole=note.text.startsWith('【試合全体】')
    if(!whole&&!note.text.startsWith('【解説】'))continue
    const id=reviewMatch(matches,note)
    if(id==null)continue
    const summary=summaries[id]
    summary.count++
    if(whole&&!summary.title)summary.title=reviewHeading(note.text,matches.find(m=>m.id===id))
  }
  return summaries
}

const cueDuration=4500
// A scene can start before its first comment. A newer scene takes priority
// over a comment still visible from the previous exchange.
export function currentReview(rows,match,t,cue){
  const start=match?.rounds?.findLast(ms=>ms<=t)??match?.startMs??0
  const scope=match?.id??null
  const scene=rows.findLast(r=>!r.overview&&r.matchId===scope&&r.timeMs>=start&&
    r.timeMs<=t&&t-r.timeMs<cueDuration)
  if(!cue?.noteId||scene&&scene.timeMs>=cue.timeMs)return scene
  return rows.find(r=>r.id===cue.noteId&&r.matchId===scope)??scene
}

export function groups(r,data,start,end,combine=true){
  const rows=[]
  for(const e of data.events){
    const t=e.timeMs
    if(t<start||t>=end)continue
    const m=matchAt(r,t),training=t<data.context?.trainingUntilMs
    const side=training?0:m?.side
    const enemy=3-e.player
    const name=m?.['p'+enemy]||data.context?.fighters?.[enemy-1]||''
    const actor=m?.['p'+e.player]||data.context?.fighters?.[e.player-1]
    const move=e.move&&recognized(actor)&&normalize(actor)===normalize(e.fighter??'EHONDA')?e.move+'候補':''
    const loss=e.loss?(maxHP(name)?Math.round(maxHP(name)*e.loss/100):null):0
    const col=side?(e.player===side?0:1):e.player-1
    let row=rows.at(-1)
    if(!row||row.t!==t){
      row={t,end:t,cells:[[],[]],side,training,match:m?.id}
      rows.push(row)
    }
    row.cells[col].push({player:e.player,loss,move:e.sa?'SA '+e.sa+'本消費':move,unknown:!!e.loss&&!recognized(name),lossPercent:e.loss??0})
  }
  if(!combine)return rows
  const compact=[]
  for(const row of rows){
    const prev=compact.at(-1)
    const col=row.cells[0].length?0:1
    const a=prev?.cells[col][0],b=row.cells[col][0]
    if(a&&b&&prev.match===row.match&&prev.side===row.side&&!prev.cells[1-col].length&&
       !row.cells[1-col].length&&row.t-prev.end<=500&&a.player===b.player&&
       a.loss&&b.loss&&prev.cells[col].length===1&&row.cells[col].length===1){
      const pair=a.move+' / '+b.move
      const label={
        'OD頭突き候補 / OD頭突き候補':'OD頭突き候補（2段）',
        '小技①候補 / 小技②候補':'小技×2候補',
        '小技×2候補 / 頭突き候補':'小技×2 → 頭突き候補'
      }[pair]
      if(label){
        a.move=label
        a.loss+=b.loss
        prev.end=row.t
        continue
      }
    }
    compact.push(row)
  }
  return compact
}

// The player consumes HP, damage and cues without a separate chart or event list.
export function createTimeline({request,retry,onReady,onError}){
  let record=null,data=null,serial=0,timer
  function clear(){
    serial++
    clearTimeout(timer)
    record=data=null
  }
  async function load(rebuild=false,poll=false){
    const n=++serial,id=record.id
    clearTimeout(timer)
    try{
      if(rebuild){
        await retry(id)
        if(n!==serial)return
      }
      let url='/api/timeline?id='+encodeURIComponent(id)
      if(record.analysisScope==='matches'&&!record.liveParts){
        url+='&partial=1'
        if(poll&&data?.partialVersion)url+='&since='+encodeURIComponent(data.partialVersion)
      }
      const result=await request(url)
      if(n!==serial)return
      if(result.status==='error')throw Error(result.error)
      if(result.status!=='ready'){
        if(!result.upgradeError)timer=setTimeout(()=>load(false,true),3000)
        if(result.status!=='partial')return
      }
      data=removeKoFlicker(result)
      if(result.upgrading)timer=setTimeout(()=>load(),12000)
    }catch(err){
      if(n===serial)onError?.(err,()=>{if(n===serial)return load(true)})
      return
    }
    onReady?.(data,()=>{if(n===serial)return load(true)})
  }
  function set(r){
    if(!r.durationMs)return
    const fresh=r.id!==record?.id||!!record?.liveParts!==!!r.liveParts||!!record?.trim!==!!r.trim
    const updated=r.liveParts&&r.revision!==record?.revision
    const changed=!fresh&&r.analysisScope==='matches'&&!r.liveParts&&
      (r.status!==record.status||r.matches.length!==record.matches.length||
       r.matches.some((m,i)=>m.startMs!==record.matches[i].startMs||m.endMs!==record.matches[i].endMs))
    const newReview=!fresh&&r.notes?.some(note=>
      /^【(解説|試合全体)】/.test(note.text)&&!record.notes?.some(old=>old.id===note.id))
    if(fresh||changed)clear()
    record=r
    if(fresh||newReview||updated||changed)load()
  }
  return {clear,set,get data(){return data}}
}

// Only suppress a short 0 → nonzero → 0 flash on the *same* gauge.
// Stop at a fresh round. A near-empty reading alone does not imply a KO.
export function removeKoFlicker(data){
  const points=data.points.slice(),spans=[]
  for(const p of [1,2]){
    let zero=-1
    for(let i=0;i<points.length;i++){
      const pt=points[i]
      if(pt[1]===100&&pt[2]===100)zero=-1
      if(pt[p]!==0)continue
      if(zero>=0&&pt[0]-points[zero][0]<=3000){
        let flash=false
        for(let j=zero+1;j<i;j++){
          if(!(points[j][p]>0))continue
          points[j]=points[j].slice()
          points[j][p]=0
          flash=true
        }
        if(flash)spans.push({start:points[zero][0],end:pt[0],attacker:3-p})
      }
      zero=i
    }
  }
  if(!spans.length)return data
  const events=data.events.filter(e=>!e.loss||!spans.some(s=>
    e.player===s.attacker&&s.start<e.timeMs&&e.timeMs<=s.end))
  return {...data,points,events}
}

// The yellow strip can be too short to resolve. A later finishing hit by
// this player in the same round contradicts a reading of zero.
function unresolvedLife(data,p,t,start,end){
  if(!end)return false
  let i=lastBefore(data.points,t,v=>v[0])
  while(i>=0&&data.points[i][0]>=start&&data.points[i][p]==null)i--
  const pt=data.points[i]
  if(!pt||pt[0]<start||pt[p]!==0)return false
  for(let j=lastBefore(data.events,end-1,e=>e.timeMs);j>=0;j--){
    const hit=data.events[j]
    if(hit.timeMs<=pt[0])break
    if(hit.loss&&hit.player===p&&percentAt(data.points,hit.timeMs,start,3-p)===0)return true
  }
  return false
}

export function measurementPending(record,data,m){
  if(!m)return false
  if(record.liveParts)return !record.liveParts.find(p=>p.id===m.id)?.done
  return !!data?.availableRanges&&!data.availableRanges.some(([a,b])=>a===m.startMs&&b===m.endMs)
}
export function playbackAt(record,data,t){
  const m=matchAt(record,t)
  if(!data||measurementPending(record,data,m)||(record.matches.length&&!m)||t<data.context?.trainingUntilMs)return null
  const start=m?.rounds?.findLast(ms=>ms<=t)??m?.startMs??data.context?.trainingUntilMs??0
  const end=m?.rounds?.find(ms=>ms>t)??m?.endMs
  const names=[null,...[1,2].map(p=>m?.['p'+p]||data.context?.fighters?.[p-1]||'')]
  const players=[1,2].map(p=>{
    const reading=percentAt(data.points,t,start,p)
    const low=(reading===0||reading==null)&&unresolvedLife(data,p,t,start,end)
    const percent=low?null:reading
    const max=maxHP(names[p]),defenderMax=maxHP(names[3-p])
    const combo=comboAt(record,data,t,p)
    return {name:names[p],known:recognized(names[p]),self:m?.side===p,max,percent,low,
      hp:percent==null||!max?null:Math.round(max*percent/100),combo,
      damage:!combo||!defenderMax?null:Math.round(combo.loss*defenderMax/100)}
  })
  const comments=(data.context?.comments??[]).filter(c=>
    (!m||(m.startMs<=c.timeMs&&c.timeMs<m.endMs))&&
    (!c.noteId||record.notes.some(n=>n.id===c.noteId)))
  const i=lastBefore(comments,t,c=>c.timeMs)
  const active=comments[i]?.timeMs>=start&&t-comments[i].timeMs<cueDuration?comments[i]:null
  return {players,side:m?.side,active,note:active?.noteId?record.notes.find(n=>n.id===active.noteId):null,
    previous:comments[active?i-1:i],next:comments[i+1],count:comments.length}
}

// Both live parts and completed recordings use the recording clock.
// null means an older timeline without a saved trace. An empty array means
// this interval was processed but had no readable samples.
export function roundDrive(data,{startMs,endMs,points}){
  const source=data?.drivePoints
  if(!Array.isArray(source))return null
  const from=Math.max(startMs,data.context?.trainingUntilMs??0)
  const last=points.at(-1)
  const ko=last&&(last[1]===0||last[2]===0)?last[0]:Infinity
  const level=n=>Number.isFinite(n)&&n>=0&&n<=6?n:null
  const samples=[]
  for(let i=lastBefore(source,from-1,s=>s?.[0])+1;i<source.length;i++){
    const sample=source[i],ms=sample?.[0]
    if(!Number.isFinite(ms)||ms<from)continue
    if(ms>=endMs||ms>ko)break
    samples.push([ms,level(sample[1]),level(sample[2])])
  }
  return samples
}
