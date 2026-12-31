// Attach a short explanation to a fixed recording position via the running server.
// The server serializes edits together with indexing and edits from the player.
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {reviewMatch,savedTime} from '../web/timeline.js'
import {pcPort,portable,verifyServer} from '../lib/desktop.mjs'

export async function saveReview(id,ms,body,sandbox=false,whole=false,send=fetch,source=false){
  // For whole-match reviews the timestamp anchors the match internally only.
  const text=(whole?'【試合全体】':'【解説】')+body.trim()
  if(!/^[\w-]{1,80}$/.test(id||'')||!/^\d+$/.test(ms)||!Number.isSafeInteger(Number(ms))||!body.trim())
    throw Error('録画ID・動画内の時刻（ms）・解説を指定してください')
  if(portable&&!sandbox&&send===fetch)await verifyServer()
  const origin='http://127.0.0.1:'+(sandbox?4291:pcPort)
  async function request(url,options={}){
    const response=await send(origin+url,{...options,redirect:'error',signal:AbortSignal.timeout(5000)})
    const data=await response.json()
    if(!response.ok)throw Error(data.error||'FightLogに接続できません')
    return data
  }
  const {token,sandbox:mode}=await request('/api/init')
  if(!token||mode!==sandbox)throw Error('FightLogの保存先を確認してください')
  const r=await request('/api/detail?id='+id)
  const timeMs=source?savedTime(r.trim,Number(ms)):Number(ms)
  if(r.id!==id||timeMs==null||timeMs<0||timeMs>r.durationMs||!r.durationMs)throw Error('動画の範囲を確認してください')
  const live=['recording','preparing'].includes(r.status)
  if(live&&!r.matches.some(m=>m.startMs<=timeMs&&timeMs<m.endMs&&r.liveParts?.some(p=>p.id===m.id)))
    throw Error('録画中の相談は確定した試合の時刻を指定してください')
  const find=record=>record.notes.find(n=>n.timeMs===timeMs&&n.text===text)
  let note=find(r)
  if(!note){
    const saved=await request('/api/action',{method:'POST',headers:{origin,'X-FightLog':token,'Content-Type':'application/json'},
      body:JSON.stringify({id,action:'edit',revision:r.revision,note:{timeMs,text}})})
    note=find(saved)
    if(!note)throw Error('保存した相談記録を確認できません')
  }
  const matchId=reviewMatch(r.matches,note)
  const jump=whole?(r.matches.find(m=>m.id===matchId)?.startMs??0):timeMs
  return origin+(live||r.manualTrim&&!r.trim?'/#source/':'/#view/')+id+'/'+jump+'/note/'+encodeURIComponent(note.id)
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [id,ms,...rest]=process.argv.slice(2)
  const source=rest[0]==='--source'
  if(source)rest.shift()
  const whole=rest[0]==='--whole'
  if(whole)rest.shift()
  try{console.log(await saveReview(id,ms,rest.join(' '),false,whole,fetch,source))}
  catch(e){console.error(e.message);process.exitCode=1}
}
