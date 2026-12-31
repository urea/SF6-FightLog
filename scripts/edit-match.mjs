// Save through FightLog so revision checks and thumbnail updates still apply.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {editMatches} from '../lib/match-edit.mjs'
import {pcOrigin as origin,portable,verifyServer} from '../lib/desktop.mjs'

export async function saveMatchEdit(id,op,{preview=false,send=fetch,expectedRevision}={}){
  if(!/^[\w-]{1,80}$/.test(id||''))throw Error('録画IDを確認してください')
  if(portable&&send===fetch)await verifyServer()
  async function request(endpoint,options={}){
    const response=await send(origin+endpoint,{...options,redirect:'error',signal:AbortSignal.timeout(10000)})
    const data=await response.json()
    if(!response.ok)throw Error(data.error||'FightLogに接続できません')
    return data
  }
  const {token,sandbox}=await request('/api/init')
  if(!token||sandbox!==false)throw Error('FightLogの保存先を確認してください')
  const record=await request('/api/detail?id='+id)
  if(record.id!==id||record.status!=='ready'||!record.durationMs)throw Error('対象の録画と試合の整理状況を確認してください')
  if(expectedRevision!==undefined&&record.revision!==expectedRevision)throw Error('試合情報が更新されました。一覧から確認してください')
  const matches=editMatches(record,op)
  const {revision}=record
  if(preview||isDeepStrictEqual(record.matches,matches))return {id,revision,saved:false,matches}
  const saved=await request('/api/action',{method:'POST',headers:{origin,'X-FightLog':token,'Content-Type':'application/json'},
    body:JSON.stringify({action:'edit',id,revision,matches})})
  if(saved.id!==id||!isDeepStrictEqual(saved.matches,matches))throw Error('保存結果を確認できません。録画情報を読み直してください')
  return {id,revision:saved.revision,saved:true,matches:saved.matches}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [id,flag,...extra]=process.argv.slice(2)
    if(!id||extra.length||(flag&&flag!=='--preview'))throw Error('node scripts/edit-match.mjs <録画ID> [--preview] にJSONを渡してください')
    const op=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))
    console.log(JSON.stringify(await saveMatchEdit(id,op,{preview:flag==='--preview'})))
  }catch(e){console.error(e.message);process.exitCode=1}
}
