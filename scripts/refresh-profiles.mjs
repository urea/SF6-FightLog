// Explicit local refresh for saved match profiles. Never edit records or reuse
// another match's reading, even when the two player names happen to agree.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {recordsPath} from '../lib/storage.mjs'
import {library} from '../lib/library.mjs'
import {withNameplates,writeProfiles,videoKey,needsProfile} from '../lib/nameplate-cache.mjs'
import {readNames} from '../lib/detect-names.mjs'
import {opening} from './refresh-nameplates.mjs'

export async function refreshProfiles(record,dir,local,{sample=opening,read=readNames,save=false}={}){
  if(record.status!=='ready'||record.manual)throw Error('手動編集していない整理済み録画を指定してください')
  const file=path.join(dir,'video.mp4')
  const video=videoKey(file)
  const current=withNameplates(record,dir,local)
  const pending=current.matches.filter(needsProfile)
  const results=[]
  for(let i=0;i<pending.length;i+=12){
    const batch=pending.slice(i,i+12)
    const samples=new Map(),games=[]
    for(const m of batch){
      const times=[]
      for(const [k,t] of m.rounds.entries()){
        const end=m.rounds[k+1]??m.endMs
        if(t<m.startMs||t>=end||end>m.endMs)continue
        // Use independent keys even if two imported intervals share a timestamp.
        const key=samples.size
        times.push(key)
        samples.set(key,await sample(file,t,end))
      }
      games.push({...m,rounds:times,ocrFields:[]})
    }
    await read(games,samples)
    for(const [j,m] of batch.entries()){
      const {opponent,mr}=games[j]
      if((!m.opponent&&opponent)||(!m.mr&&mr))
        results.push({id:m.id,opponent:!m.opponent?opponent:undefined,mr:!m.mr?mr:undefined})
    }
  }
  if(videoKey(file)!==video)throw Error('読み取り中に録画ファイルが変わりました')
  if(save&&results.length){
    const latest=JSON.parse(fs.readFileSync(path.join(dir,'record.json'),'utf8'))
    if(latest.id!==record.id||latest.status!=='ready'||latest.manual||
       JSON.stringify(latest.matches)!==JSON.stringify(record.matches))throw Error('試合情報が変わりました。再実行してください')
    writeProfiles(record,dir,local,video,results)
  }
  return {examined:pending.length,opponent:results.filter(r=>r.opponent).length,mr:results.filter(r=>r.mr).length,
    saved:save&&results.length>0}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [id,mode,...extra]=process.argv.slice(2)
  if(!id||extra.length||(mode!==undefined&&mode!=='--save'))throw Error('録画ID [--save] を指定してください')
  const root=fileURLToPath(new URL('../',import.meta.url))
  const lib=library(recordsPath(root))
  console.log(JSON.stringify(await refreshProfiles(lib.read(id),lib.dir(id),path.join(root,'runtime'),{save:mode==='--save'})))
}
