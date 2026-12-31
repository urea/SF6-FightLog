// Run explicitly with node test/identity-eval.mjs --record <録画ID>.
// Never write the index, extract images to disk or log a player's identity.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {detect} from '../lib/detect.mjs'
import {normalize,recognized} from '../web/fighters.js'

const columns=['side','result','p1','p2','opponent','mr','rank']
function value(field,raw) {
  if (field==='p1'||field==='p2') return recognized(raw)?normalize(raw):''
  if (field==='side') return [1,2].includes(raw)?raw:''
  return String(raw??'').normalize('NFKC').trim()
}

// A saved match is a comparison point, not infallible ground truth. Pair
// overlapping intervals one-to-one and distinguish omissions from wrong values.
export function compareMatches(saved,detected) {
  const fields=Object.fromEntries(columns.map(k=>[k,{agree:0,different:0,blank:0,noReference:0}]))
  const remaining=new Set(detected)
  const stats={saved:saved.length,detected:detected.length,paired:0,roundCountAgrees:0,
    missing:0,extra:0,profilesOnWrongSide:0,fields}
  for (const old of saved) {
    const estimate=[...remaining].filter(m=>Math.abs(m.startMs-old.startMs)<=3000 &&
      m.startMs<old.endMs && m.endMs>old.startMs).sort((a,b)=>
      Math.abs(a.startMs-old.startMs)-Math.abs(b.startMs-old.startMs))[0]
    if (!estimate) { stats.missing++; continue }
    remaining.delete(estimate)
    stats.paired++
    if (old.rounds?.length===estimate.rounds?.length) stats.roundCountAgrees++
    if (old.side&&estimate.side&&old.side!==estimate.side &&
      (estimate.opponent||estimate.mr||estimate.rank)) stats.profilesOnWrongSide++
    for (const k of columns) {
      const reference=value(k,old[k]),current=value(k,estimate[k])
      if (!reference) fields[k].noReference++
      else if (!current) fields[k].blank++
      else if (current===reference) fields[k].agree++
      else fields[k].different++
    }
  }
  stats.extra=remaining.size
  return stats
}

export async function evaluateRecording(id,root=fileURLToPath(new URL('../records/',import.meta.url))) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('録画IDを確認してください')
  const dir=path.join(root,id),video=path.join(dir,'video.mp4'),file=path.join(dir,'record.json')
  if (!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(video).isFile()||!fs.lstatSync(file).isFile())
    throw Error('対象ファイルを確認してください')
  const r=JSON.parse(fs.readFileSync(file,'utf8'))
  if (r.id!==id||r.file!=='video.mp4'||r.status!=='ready'||!Array.isArray(r.matches)||
      !Number.isSafeInteger(r.durationMs)||r.durationMs<=0) throw Error('整理済みの録画を指定してください')
  const detected=await detect(video,r.durationMs)
  return {manuallyEdited:!!r.manual,...compareMatches(r.matches,detected)}
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url) &&
    !process.env.NODE_TEST_CONTEXT) {
  if (process.argv[2]!=='--record' || process.argv.length!==4) {
    console.error('node test/identity-eval.mjs --record <録画ID>')
    process.exitCode=1
  } else {
    try { console.log(JSON.stringify(await evaluateRecording(process.argv[3]),null,2)) }
    catch {
      console.error('比較できませんでした。整理済み録画のID、FFmpeg、読取権限を確認してください。')
      process.exitCode=1
    }
  }
}
