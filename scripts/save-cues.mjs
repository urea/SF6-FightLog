// node scripts/save-cues.mjs <録画ID>  (UTF-8 JSON on stdin)
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {recordsPath} from '../lib/storage.mjs'

const home=fileURLToPath(new URL('../',import.meta.url))
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const fields=(v,keys)=>object(v)&&Object.keys(v).every(k=>keys.includes(k))
function check(ok,message){
  if(!ok)throw Error(message)
}
function read(file,optional=false){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false})
  if(optional&&!stat)return {}
  check(stat?.isFile(),'ファイルを確認してください: '+file)
  const data=JSON.parse(fs.readFileSync(file,'utf8'))
  check(object(data),'JSONの形式を確認してください: '+file)
  return data
}

function merge(r,context,patch){
  check(fields(patch,['comments','combos']),'comments または combos を指定してください')
  const time=t=>Number.isSafeInteger(t)&&t>=0&&t<r.durationMs
  const result={...context}
  for(const name of ['comments','combos']){
    const original=context[name]===undefined?[]:context[name]
    const update=patch[name]===undefined?[]:patch[name]
    check(Array.isArray(original)&&Array.isArray(update),name+' は配列で指定してください')
    const rows=new Map()
    for(const list of [original,update]){
      const seen=new Set()
      for(const item of list){
        let key
        if(name==='comments'){
          check(fields(item,['timeMs','text','tone','noteId'])&&time(item.timeMs)&&
            typeof item.text==='string'&&item.text.trim()&&[...item.text].length<=80&&
            !/[\x00-\x1f\x7f\u2028\u2029]/.test(item.text)&&['good','watch','neutral'].includes(item.tone),
            '一言コメントの時刻・短文・toneを確認してください')
          if(list===update&&r.liveParts)check(r.matches.some(m=>m.startMs<=item.timeMs&&item.timeMs<m.endMs),
            '録画中のコメントは終了した試合の中で指定してください')
          if('noteId' in item){
            // An older note may have been deleted since its comment was saved.
            check(typeof item.noteId==='string'&&item.noteId&&
              (list===original||r.notes.some(n=>n.id===item.noteId&&/^【(解説|試合全体)】/.test(n.text))),
              '指定した相談記録がありません')
          }
          key=item.timeMs
        }else{
          check(fields(item,['startMs','endMs','player','starter','finisher'])&&time(item.startMs)&&
            Number.isSafeInteger(item.endMs)&&item.startMs<item.endMs&&item.endMs<=r.durationMs&&
            [1,2].includes(item.player),'コンボ区間と攻撃側を確認してください')
          for(const field of ['starter','finisher']){
            if(!(field in item))continue
            const label=item[field]
            // Empty means "unconfirmed": suppress this end's automatic guess.
            check(typeof label==='string'&&label===label.trim()&&[...label].length<=40&&
              !/[\x00-\x1f\x7f\u2028\u2029]/.test(label),'始動技・締め技は各40文字以内の1行で指定してください')
          }
          // Editing a match boundary must not block unrelated new comments.
          if(list===update){
            const m=r.matches.find(m=>m.startMs<=item.startMs&&item.endMs<=m.endMs)
            check(m&&!m.rounds.some(t=>item.startMs<t&&t<item.endMs),'同一ラウンド内で区間を指定してください')
          }
          key=item.startMs+'-'+item.player
        }
        check(!seen.has(key),name+' の時刻が重複しています')
        seen.add(key)
        // Correcting just the finisher must retain the reviewed starter.
        rows.set(key,name==='combos'?{...rows.get(key),...item}:item)
      }
    }
    if(original.length||update.length){
      const sorted=[...rows.values()].sort((a,b)=>(a.timeMs??a.startMs)-(b.timeMs??b.startMs))
      if(name==='combos')check(sorted.every((v,i)=>!i||sorted[i-1].endMs<=v.startMs),'コンボ区間が重なっています')
      if(update.length)result[name]=sorted
    }
  }
  check(patch.comments?.length||patch.combos?.length,'追加するコメントかコンボを指定してください')
  return result
}

export function saveCues(id,patch,root=recordsPath(home)){
  check(typeof id==='string'&&/^[\w-]{1,80}$/.test(id),'録画IDを確認してください')
  const dir=path.join(root,id)
  check(fs.lstatSync(root).isDirectory()&&fs.lstatSync(dir).isDirectory(),'録画フォルダを確認してください')
  const r=read(path.join(dir,'record.json'))
  check(r.status!=='preparing','録画の保存中です。完了後の時刻を確認してください')
  check(r.id===id&&r.file==='video.mp4'&&Number.isSafeInteger(r.durationMs)&&r.durationMs>0,
    '録画ID・録画時間を確認してください')
  const file=path.join(dir,'timeline-context.json'),tmp=file+'.new'
  // Acquire the staging file exclusively before reading, so writers cannot lose each other's edits.
  const fd=fs.openSync(tmp,'wx')
  try{
    let result
    try{
      const latest=read(path.join(dir,'record.json'))
      check(latest.status!=='preparing'&&!!latest.liveParts===!!r.liveParts&&latest.revision===r.revision,
        '録画の状態が変わりました。試合と再生位置を確認してください')
      result=merge(r,read(file,true),patch)
      fs.writeFileSync(fd,JSON.stringify(result,null,2)+'\n')
    }finally{fs.closeSync(fd)}
    fs.renameSync(tmp,file)
    return {id,comments:result.comments?.length??0,combos:result.combos?.length??0}
  }catch(e){
    fs.unlinkSync(tmp)
    throw e
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    check(process.argv.length===3,'node scripts/save-cues.mjs <録画ID> にJSONを渡してください')
    const patch=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))
    console.log(JSON.stringify(saveCues(process.argv[2],patch)))
  }catch(e){console.error(e.message);process.exitCode=1}
}
