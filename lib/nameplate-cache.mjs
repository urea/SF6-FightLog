import fs from 'node:fs'
import path from 'node:path'
import {writeJSON} from './library.mjs'
import {recognized} from '../web/fighters.js'

export function videoKey(file){
  const stat=fs.lstatSync(file)
  if(!stat.isFile())throw Error('録画ファイルを確認してください')
  return [stat.size,stat.mtimeMs].join('/')
}
export function matchKey(m){
  return JSON.stringify([m.id,m.startMs,m.endMs,m.rounds])
}

function cacheRows(file,video){
  try{
    if(!fs.existsSync(file))return
    const cache=JSON.parse(fs.readFileSync(file,'utf8'))
    if(cache.version===1&&cache.video===video)return cache.matches
  }catch{} // A missing or malformed cache cannot hide the other one.
}

// A profile belongs to the opponent in one specific match. Never reuse it
// when the player side, fighters or round boundaries have been corrected.
const profileKey=m=>JSON.stringify([m.id,m.startMs,m.endMs,m.rounds,m.side,m.p1,m.p2,m.rank])
const mrRank=rank=>!rank||/^(?:(?:HIGH |GRAND |ULTIMATE )?MASTER|LEGEND)$/i.test(rank)
export const needsProfile=m=>[1,2].includes(m.side)&&(!m.opponent||(!m.mr&&mrRank(m.rank)))
function missingFields(m,row){
  const fields={}
  if(!m.opponent&&typeof row?.opponent==='string'&&row.opponent.trim()&&
     row.opponent.length<=80&&!/[\x00-\x1f\x7f]/.test(row.opponent))fields.opponent=row.opponent.trim()
  if(!m.mr&&mrRank(m.rank)&&typeof row?.mr==='string'&&/^[1-9]\d{2,3}$/.test(row.mr))fields.mr=row.mr
  return fields
}

// Called only by an explicit offline refresh. The requested recording must
// still match the original video stamp after all samples have been processed.
export function writeProfiles(record,dir,local,video,results){
  if(record.status!=='ready'||record.manual||!results.length)return 0
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(record.id))throw Error('録画IDを確認してください')
  if(videoKey(path.join(dir,'video.mp4'))!==video)throw Error('録画ファイルが変更されました')
  const folder=path.join(local,'analysis',record.id),file=path.join(folder,'profiles.json')
  const existing=cacheRows(file,video),fresh=new Map(results.map(row=>[row.id,row]))
  const matches={}
  for(const m of record.matches){
    if(!needsProfile(m))continue
    const key=profileKey(m)
    const fields={...missingFields(m,existing?.[key]),...missingFields(m,fresh.get(m.id))}
    if(Object.keys(fields).length)matches[key]=fields
  }
  const count=Object.keys(matches).length
  if(count){
    fs.mkdirSync(folder,{recursive:true})
    writeJSON(file,{version:1,video,matches})
  }
  return count
}

// Project optional OCR fields for the browser and the consultation tools.
// A manually edited recording may contain intentional blanks.
export function withNameplates(record,dir,local){
  if(record.status!=='ready'||!record.matches?.length)return record
  const fighters=record.matches.some(m=>!m.p1||!m.p2)
  const profiles=!record.manual&&record.matches.some(needsProfile)
  if(!fighters&&!profiles)return record
  const folder=path.join(local,'analysis',record.id)
  let video
  try{video=videoKey(path.join(dir,'video.mp4'))}catch{return record}
  const plates=fighters&&cacheRows(path.join(folder,'nameplates.json'),video)
  const people=profiles&&cacheRows(path.join(folder,'profiles.json'),video)
  if(!plates&&!people)return record
  const matches=record.matches.map(m=>{
    const fields=plates?.[matchKey(m)]
    const extra=people&&needsProfile(m)?missingFields(m,people[profileKey(m)]):{}
    const keys=Object.keys(extra)
    if(keys.length)extra.ocrFields=[...new Set([...(m.ocrFields??[]),...keys])]
    for(const p of ['p1','p2']){
      const name=fields?.[p]
      if(!m[p]&&typeof name==='string'&&recognized(name))extra[p]=name
    }
    return fields||keys.length?{...m,...extra}:m
  })
  return {...record,matches}
}
