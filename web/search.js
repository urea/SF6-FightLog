import {normalize,recognized,matchScore,fighterLabel} from './fighters.js'
import {reviewMatch} from './timeline.js'

export const eventNames={burnout:'バーンアウト',punish:'パニッシュカウンター',counter:'カウンター',throwEscape:'投げ抜け'}
// Use the same units as the available space reported on the recording page.
export function recordingSize(bytes){
  if(!Number.isSafeInteger(bytes)||bytes<0)return '—'
  if(bytes<1024)return bytes+' B'
  if(bytes<1024**2)return Math.round(bytes/1024)+' KB'
  if(bytes<1024**3)return (bytes/1024**2).toFixed(1)+' MB'
  return (bytes/1024**3).toFixed(2)+' GB'
}
const pad=n=>String(n).padStart(2,'0')
const clean=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[−–]/g,'-')
const words=v=>clean(v).trim().split(/\s+/).filter(Boolean)
const isScore=s=>/^[012]-[012][勝負]?$/.test(s)
// A known mirror establishes both characters without telling us which side won.
const roles=(m,them=false)=>m.side===1||m.side===2?m['p'+(them?3-m.side:m.side)]:
  recognized(m.p1)&&normalize(m.p1)===normalize(m.p2)?m.p1:''
const ownSide=(m,f,them=false)=>!f||(f==='?'?!recognized(roles(m,them)):
  recognized(roles(m,them))&&normalize(roles(m,them))===normalize(f))
function localDay(time){
  const d=new Date(time)
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
}
function dateText(time){
  const d=localDay(time),dt=new Date(time)
  return d+' '+d.replaceAll('-','/')+' '+pad(dt.getHours())+':'+pad(dt.getMinutes())
}
function noteLinks(notes,find,m){
  return notes.filter(n=>find(n.text)).map(n=>{
    const whole=n.text.startsWith('【試合全体】')
    return {id:n.id,text:n.text.replace(/^【(試合全体|解説)】\s*/,''),whole,
      timeMs:whole?(m?.startMs??0):n.timeMs}
  }).sort((a,b)=>a.timeMs-b.timeMs)
}
function byPeriod(rows,days,anchor){
  if(!days||!anchor)return []
  const day=86400000,latest=Date.parse(anchor),n=Number(days)
  const from=latest-day*(n-1)
  const show=v=>new Date(v).toISOString().slice(0,10).replaceAll('-','/')
  const windows=[
    [from,latest,n===1?show(latest):show(from)+'〜'+show(latest)],
    [n===1?-Infinity:from-day*n,from-day,n===1?'それ以前':show(from-day*n)+'〜'+show(from-day)]
  ]
  return windows.map(([start,end,label])=>{
    const batch=rows.filter(row=>row.date>=start&&row.date<=end)
    const count=fn=>batch.filter(fn).length
    return {label,total:batch.length,losses:count(v=>v.m.result==='loss'),undecided:count(v=>!v.m.result),
      discussed:count(v=>v.discussed),mentioned:count(v=>v.links.length),scenes:batch.flatMap(v=>v.links).length,
      eventGames:count(v=>v.events.length),events:batch.flatMap(v=>v.events).length,
      untested:count(v=>!v.tested),matched:count(v=>v.hit)}
  })
}
export function optionsFor(records){
  const fighters=new Set(),ranks=new Set()
  for(const r of records)for(const m of r.matches){
    for(const name of [m.p1,m.p2])if(recognized(name))fighters.add(fighterLabel(name))
    if(m.rank)ranks.add(m.rank)
  }
  const sort=set=>[...set].sort((a,b)=>a.localeCompare(b,'ja'))
  return {fighters:sort(fighters),ranks:sort(ranks)}
}
// Build links and denominators in the same pass. Never associate notes about
// the whole recording with an individual game just because the times coincide.
export function searchHistory(records,filters={}){
  const f=filters,terms=words(f.text),groups=[],rows=[],queue=[],general=[]
  const filtered=Object.entries(f).some(([k,v])=>k!=='period'&&k!=='who'&&v!==''&&v!=null)
  const matchFilters=['self','enemy','result','rank','min','max','event'].some(k=>f[k]!==''&&f[k]!=null)
  const noScore=!terms.some(isScore)
  const contains=(v,w)=>clean(v).includes(w)
  let anchor='',unknown=0,totalNotes=0
  for(const r of records){
    const recording=Date.parse(r.startedAt),day=localDay(recording)
    const outside=f.from&&day<f.from||f.to&&day>f.to
    const notes=new Map()
    for(const n of r.notes??[]){
      if(!/^【(試合全体|解説)】/.test(n.text))continue
      const key=reviewMatch(r.matches,n)
      if(!notes.has(key))notes.set(key,[])
      notes.get(key).push(n)
    }
    const session=r.label+' '+dateText(recording)
    const generalTerms=terms.filter(k=>!contains(session,k))
    if(!outside&&!matchFilters&&noScore){
      if(generalTerms.length){
        const links=noteLinks(notes.get(null)??[],s=>generalTerms.every(k=>contains(s,k)))
        if(links.length){general.push({r,links});totalNotes+=links.length}
      }
      if(!r.matches.length&&!generalTerms.length)groups.push({r,found:[]})
    }
    const found=[]
    for(const [index,m] of r.matches.entries()){
      const time=recording+(m.sourceStartMs??m.startMs),date=localDay(time)
      if(f.from&&date<f.from||f.to&&date>f.to)continue
      if(!ownSide(m,f.self)||!ownSide(m,f.enemy,true))continue
      if(f.result&&(f.result==='?'?!!m.result:m.result!==f.result))continue
      if(f.rank&&(f.rank==='?'?!!m.rank:m.rank!==f.rank))continue
      const mr=clean(m.mr).replaceAll(',','').trim()
      if((f.min||f.max)&&(!/^\d+$/.test(mr)||f.min&&+mr<+f.min||f.max&&+mr>+f.max))continue
      const description=clean([r.label,dateText(time),m.p1,m.p2,m.opponent,m.mr,m.mr?'MR':'',m.rank,
        {win:'勝ち',loss:'負け',draw:'引き分け'}[m.result]].join(' '))
      const missing=terms.filter(k=>isScore(k)?!matchScore(m).startsWith(k):
        !description.includes(k)&&![m.p1,m.p2].some(c=>recognized(c)&&normalize(k)===normalize(c)))
      if(missing.some(isScore))continue
      const scoped=notes.get(m.id)??[]
      const links=noteLinks(scoped,s=>(missing.length?missing:terms).every(k=>contains(s,k)),m)
      const relevant=!!f.event&&f.who
      const player=relevant&&m.side?(f.who==='self'?m.side:3-m.side):0
      const analysis=r.analysis??{}
      const events=!f.event||relevant&&!player?[]:(analysis.markers??[]).filter(e=>
        e.kind===f.event&&m.startMs<=e.timeMs&&e.timeMs<m.endMs&&(!player||e.player===player))
      const covered=!analysis.markerCoverage||analysis.markerCoverage.some(t=>t>=m.startMs&&t<m.endMs)
      const tested=!f.event||!!events.length||(covered&&(!relevant||!!player)&&analysis.status==='ready'&&
        !!analysis.markerKinds?.includes(f.event))
      const textHit=!missing.length||links.length>0
      if(textHit&&!tested)unknown++
      const hit=textHit&&(!f.event||events.length>0)
      const row={m,index,links,events,discussed:!!scoped.length,hit,tested,date:Date.parse(date)}
      if(date>anchor)anchor=date
      rows.push(row)
      if(!hit)continue
      found.push(row)
      if(terms.length)totalNotes+=links.length
      if(r.durationMs&&['indexing','ready'].includes(r.status))
        queue.push({id:r.id,mid:m.id,startMs:m.startMs,endMs:m.endMs,time})
    }
    // Newest first in history only. Keep the original match indices and
    // the chronological recording/playlist used by the player.
    if(found.length)groups.push({r,found:found.sort((a,b)=>b.m.startMs-a.m.startMs)})
  }
  queue.sort((a,b)=>a.time-b.time)
  return {groups,general,queue,filtered,unknown,totalNotes,periods:byPeriod(rows,f.period,anchor)}
}

export function excerpt(text,query){
  const one=text.replace(/\s+/g,' ').trim()
  const hits=words(query).map(w=>clean(one).indexOf(w)).filter(n=>n>=0)
  const start=hits.length?Math.max(0,Math.min(...hits)-22):0
  return (start?'…':'')+one.slice(start,start+94)+(one.length>start+94?'…':'')
}
