// OCR is optional and fallible. A result from the same image at a different
// scale is useful evidence, but it does not count as a second video frame.
import {normalize, recognized} from '../web/fighters.js'
import {confirmedPlayerTag,supplementalPlayerName} from './player-name.mjs'

const fighters = [
  'AKI','BLANKA','CAMMY','CHUN-LI','C. VIPER','DEE JAY','DHALSIM','ED','ELENA',
  'GUILE','JAMIE','JP','JURI','KEN','KIMBERLY','LILY','LUKE','MAI','MANON',
  'M. BISON','RASHID','RYU','SAGAT','TERRY','VEGA','INGRID','YASMIN','YASMINE',
  'E. HONDA','AKUMA','GOUKI','ZANGIEF','MARISA','ALEX','ARJUN'
]
const key = value => value.normalize('NFKC').toUpperCase().replace(/[\s.\-・]/gu,'')
const roster = new Map(fighters.map(label=>[key(label),label]))
const ranks = new Map([
  'ROOKIE','IRON','BRONZE','SILVER','GOLD','PLATINUM','DIAMOND','MASTER',
  'HIGH MASTER','GRAND MASTER','ULTIMATE MASTER','LEGEND'
].map(rank=>[key(rank),rank]))

function fighter(text) {
  const k=key(text)
  if (roster.has(k)) return roster.get(k)
  if (recognized(k)) return roster.get(normalize(k))
  return ''
}

// Treat a single misread, missing or extra letter as weak evidence only.
// Do not guess short names such as JP, ED, MAI and KEN.
function nearFighter(text) {
  const k=key(text)
  if (!/^[A-Z0-9]{5,10}$/.test(k)) return ''
  const matches=[]
  for (const [name,label] of roster) {
    if (name.length<5 || Math.abs(name.length-k.length)>1) continue
    let i=0
    while(i<name.length && k[i]===name[i]) i++
    if (name.length===k.length) {
      // The same stylized glyph can be misread identically twice. Require
      // one consistent substitution, three untouched letters and no rival.
      let changed=0,consistent=true
      for(let j=i;j<k.length;j++) {
        if (name[j]===k[j]) continue
        if (name[j]!==name[i] || k[j]!==k[i]) consistent=false
        changed++
      }
      if (consistent && changed<=2 && name.length-changed>=3) matches.push(label)
      continue
    }
    const skipName=name.length>=k.length?1:0,skipOCR=k.length>=name.length?1:0
    if (name.slice(i+skipName)===k.slice(i+skipOCR)) matches.push(label)
  }
  return matches.length===1 ? matches[0] : ''
}

const cjk=/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
function player(text) {
  let name=text.normalize('NFKC').trim()
  if (cjk.test(name)) {
    name=name.replace(/\s+/gu,'')
    // OCR can silently drop separators between Latin and Japanese runs.
    // Several kanji and katakana are also indistinguishable at HUD size.
    if (/[A-Za-z0-9]/u.test(name)) return ''
    if (/\p{Script=Han}/u.test(name) && /\p{Script=Katakana}/u.test(name) &&
      /[カ力ロ口タ夕エ工ニ二ハ八ト卜ヌ又チ千]/u.test(name)) return ''
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.'\-・ー]{1,22}$/u.test(name)) return ''
  if (/^(?:CPU|PLAYER[12]?|UNKNOWN|YOU|\d{3,5}(?:MR|LP))$/iu.test(name)) return ''
  return name
}

function vote(rows, parse, {frames=2, styles=1, share=.6}={}) {
  const choices=new Map()
  let total=0
  for (const row of rows) {
    const value=parse(row.text)
    if (!value) continue
    let votes=choices.get(value)
    if (!votes) choices.set(value,votes={frames:new Set(),styles:new Set(),count:0})
    votes.frames.add(row.frame)
    votes.styles.add(row.style)
    votes.count++
    total++
  }
  for (const [value,votes] of choices)
    if (votes.count>=total*share && votes.frames.size>=frames && votes.styles.size>=styles) return value
  return ''
}

function readFighter(rows) {
  const exact=rows.filter(row=>fighter(row.text))
  if (exact.length) return vote(exact,fighter,{frames:1})
  return vote(rows,nearFighter,{styles:2,share:.75}) ||
    vote(rows,nearFighter,{frames:3,share:1})
}

function stationaryName(rows,original) {
  const squeeze=s=>s.normalize('NFKC').replace(/\s+/gu,'')
  function agree(field) {
    const candidates=rows.filter(r=>r.field===field)
    const value=vote(candidates,squeeze,{styles:2,share:.75})
    if(!value)return ''
    // A single strong image plus one stray vote on the other image is
    // insufficient. Require multiple resamplings on each independent group.
    for(const i of [0,1]){
      const matching=candidates.filter(r=>r.frame===i&&squeeze(r.text)===value)
      if(new Set(matching.map(r=>r.style)).size<2)return ''
    }
    return value
  }
  const name=agree('stableName')
  if(name&&cjk.test(name))return player(name)
  const prefix=player(agree('stablePrefix')),digits=agree('stableDigits')
  if(!cjk.test(prefix)||!/^\d{2,8}$/.test(digits)||prefix.length+digits.length+1>23)return ''
  // Both groups saw the low stroke; the unsegmented reading must also
  // support the same letters and digits. Never guess a missing separator.
  const joined=prefix+'_'+digits
  return original.some(row=>[joined,prefix+digits].includes(squeeze(row.text)))?joined:''
}

function readOpponent(rows){
  const tag=confirmedPlayerTag(rows)
  if(tag!==undefined)return tag
  const names=rows.filter(row=>row.field==='opponent')
  const japanese=names.filter(row=>cjk.test(row.text))
  const opponent=japanese.length>=3
    ? player(vote(japanese,s=>s.normalize('NFKC').replace(/\s+/gu,''),{styles:2,share:.6}))
    : vote(names,player,{styles:2,share:.75})
  return opponent||stationaryName(rows,names)||supplementalPlayerName(rows,player)
}

const readMR=s=>/^([1-9]\d{2,3})MR$/.exec(s.normalize('NFKC').toUpperCase().replace(/\s/g,''))?.[1]

function stationaryMr(rows){
  // OCR can drop a narrow leading 1. Keep the original path for three
  // digits and only supplement with a complete four-digit reading.
  const stable=rows.filter(r=>r.field==='stableMr')
  const confirmed=new Set()
  for(const frame of new Set(stable.map(r=>r.frame))){
    const value=vote(stable.filter(r=>r.frame===frame),readMR,{frames:1,styles:2,share:.6})
    if(value?.length===4)confirmed.add(value)
  }
  if(confirmed.size>1)return null
  const value=vote(stable,readMR,{styles:2,share:.7})
  if(value?.length!==4)return ''
  const frames=new Set(stable.filter(r=>readMR(r.text)===value).map(r=>r.frame))
  const strong=[...frames].filter(frame=>new Set(stable.filter(r=>r.frame===frame&&readMR(r.text)===value).map(r=>r.style)).size>=2)
  return strong.length>=2?value:''
}

export function applyReadings(game,rows) {
  for (const field of ['p1','p2']) {
    const name=readFighter(rows.filter(row=>row.field===field))
    if (!game[field] && name) game[field]=name
  }
  if (![1,2].includes(game.side)) return
  const numberRows=rows.filter(row=>row.field==='mr')
  const raw=vote(numberRows,readMR,{share:.7}),stable=stationaryMr(rows)
  const mr=stable===null||(raw&&stable&&raw!==stable)?'':raw||stable
  const badge=vote(rows.filter(row=>row.field==='rank'),s=>ranks.get(key(s)))
  // MR identifies the Master band but is not sufficient to name a sub-tier.
  const master=mr?'MASTER':vote(numberRows,s=>readMR(s)?'MASTER':'')
  const conflict=master&&[game.rank,badge].some(rank=>rank&&!rank.includes('MASTER')&&rank!=='LEGEND')
  const fields={opponent:readOpponent(rows),mr:conflict?'':mr,rank:conflict?'':badge||master}
  for (const [field,value] of Object.entries(fields)) {
    if (!game[field] && value) {
      game[field]=value
      game.ocrFields??=[]
      game.ocrFields.push(field)
    }
  }
}
