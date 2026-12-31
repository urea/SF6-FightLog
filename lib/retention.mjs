import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {recordingUsage} from './maintenance.mjs'
import {isProtected,setProtected,purgeRecording} from './retention-files.mjs'

const GiB=1024**3
const defaults={enabled:true,limitGB:100}
const invalid='自動削除の設定を読み込めないため停止しました。設定を確認して保存してください。'
const unavailable='保存容量を確認できません。自動削除を見送りました。'
const blocked='削除できる古い録画がありません。最新の録画を優先して上限を超えることがあります。'
const failed='録画を安全に削除できません。録画先とファイルの使用状況を確認してください。'

function validate(data){
  if(typeof data?.enabled!=='boolean'||!Number.isSafeInteger(data.limitGB)||data.limitGB<1||data.limitGB>100000)
    throw Error('自動削除のオン・オフと、1〜100000 GBの整数を指定してください。')
  return {enabled:data.enabled,limitGB:data.limitGB}
}

// Settings and protection markers travel with the library, including on backup.
export function retention({lib,local,checkStorage=()=>{},inUse=()=>false,removed=()=>{},report=()=>{},
  measure=()=>recordingUsage(lib,local,{temporary:false}),purge=purgeRecording,now=Date.now}){
  const file=path.join(lib.base,'.fightlog-retention.json')
  let settings,warning='',generation=0,running=null,cache=null
  try{
    const s=fs.lstatSync(file,{throwIfNoEntry:false})
    if(s&&(!s.isFile()||s.nlink!==1))throw Error()
    settings=s?validate(JSON.parse(fs.readFileSync(file,'utf8'))):defaults
  }catch{settings={...defaults,enabled:false};warning=invalid}

  function save(input){
    const next=validate(input)
    checkStorage()
    const tmp=file+'.'+randomUUID()
    fs.writeFileSync(tmp,JSON.stringify(next),{flag:'wx',flush:true})
    fs.renameSync(tmp,file)
    settings=next
    generation++
    cache=null
    warning=''
  }
  function protect(id,value){
    checkStorage()
    setProtected(lib,id,value)
    generation++
    cache=null
    if(warning===blocked||warning===failed)warning=''
  }
  function notify(message){
    if(message&&message!==warning)report(message)
    warning=message
  }
  function threshold(){
    const limit=settings.limitGB*GiB
    return limit-Math.min(GiB,limit*.01)
  }
  async function snapshot(){
    checkStorage()
    const usage=await measure()
    const records=lib.list().sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt))
    const sizes=new Map(usage.map(r=>[r.id,r.bytes]))
    let usedBytes=0,protectedBytes=0
    const protectedIds=[]
    for(const r of records){
      const bytes=sizes.get(r.id)
      if(!Number.isSafeInteger(bytes)||bytes<0)throw Error(unavailable)
      usedBytes+=bytes
      if(isProtected(lib,r.id)){
        protectedIds.push(r.id)
        protectedBytes+=bytes
      }
    }
    return {records,usedBytes,protectedBytes,protectedIds}
  }
  async function status(){
    const {usedBytes,protectedBytes,protectedIds}=await snapshot()
    return {...settings,usedBytes,protectedBytes,protectedIds,warning}
  }

  // Never purge on a page view, settings change, library restore or import.
  // A confirmed recording (or its completion) supplies the anchor. While
  // well below quota, only stat its growing MP4, not every saved frame.
  async function run(anchor,current,liveBytes){
    const epoch=generation
    const allowed=()=>epoch===generation&&settings.enabled&&current()
    if(!allowed())return
    checkStorage()
    if(liveBytes&&cache?.anchor===anchor&&now()-cache.at<120000){
      const size=liveBytes()
      if(Number.isSafeInteger(size)&&size>=0&&cache.other+size<threshold())return
    }
    cache=null
    while(allowed()){
      const size=liveBytes?.()
      const {records,usedBytes,protectedIds}=await snapshot()
      if(!allowed())return
      const active=records.find(r=>r.id===anchor)
      if(!active||!['recording','ready','preparing','indexing'].includes(active.status))return
      if(usedBytes<threshold()){
        if(Number.isSafeInteger(size)&&size>=0)cache={anchor,other:usedBytes-size,at:now()}
        notify('')
        return
      }
      // Don't count temporary duplicates while a file is being imported.
      if(records.some(r=>r.id!==anchor&&['uploading','preparing'].includes(r.status)))return
      const target=records.find(r=>r.id!==anchor&&Date.parse(r.startedAt)<Date.parse(active.startedAt)&&
        r.status==='ready'&&!protectedIds.includes(r.id)&&!inUse(r.id))
      if(!target){notify(blocked);return}
      checkStorage()
      if(!allowed()||isProtected(lib,target.id)||inUse(target.id))return
      try{
        if(!await purge(lib,local,target))throw Error()
        removed(target.id)
      }catch{notify(failed);return}
      // Recount after every removal. A newer toggle or lock cancels the rest.
    }
  }
  function enforce(anchor,current=()=>true,liveBytes){
    if(!settings.enabled||!anchor)return Promise.resolve()
    if(running){
      if(liveBytes)return running
      return running.then(()=>enforce(anchor,current))
    }
    running=run(anchor,current,liveBytes).catch(()=>notify(unavailable)).finally(()=>{running=null})
    return running
  }
  return {status,save,protect,enforce,warning:()=>warning,busy:()=>!!running}
}
