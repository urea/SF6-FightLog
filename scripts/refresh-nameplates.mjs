// Opt-in offline pass for saved matches. Read only short round openings.
// No automatic scan on startup, recording edits or saved frame images.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {recordsPath} from '../lib/storage.mjs'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {library,writeJSON} from '../lib/library.mjs'
import {videoKey,matchKey} from '../lib/nameplate-cache.mjs'
import {readBars,roundTracker} from '../lib/detect.mjs'
import {hudFilter,frameSize} from '../lib/detect-hud.mjs'
import {matchNameplate} from '../lib/nameplates.mjs'

const exec=promisify(execFile)
const root=fileURLToPath(new URL('../',import.meta.url))

export async function opening(file,start,end){
  const frames=Math.min(17,Math.floor((end-start)/500))
  if(frames<3)return []
  const {stdout}=await exec('ffmpeg',['-v','error','-nostdin','-protocol_whitelist','file',
    '-threads','3','-ss',String(start/1000),'-i',file,'-an','-sn',
    '-filter_complex_threads','1','-filter_complex',hudFilter,'-map','[packed]',
    '-frames:v',String(frames),'-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {maxBuffer:frameSize*frames+1024,windowsHide:true,encoding:'buffer'})
  const scanner=roundTracker()
  for(let k=0;k+frameSize<=stdout.length;k+=frameSize){
    const rgb=stdout.subarray(k,k+frameSize)
    scanner.observe(start+500*k/frameSize,readBars(rgb,true),rgb)
  }
  return scanner.finish()[0]?.shots??[]
}

export async function inspectMatch(file,m,sample=opening){
  const shots=[]
  for(const [i,t] of m.rounds.entries()){
    shots.push(...await sample(file,t,m.rounds[i+1]??m.endMs))
  }
  // In older indexes some intervals start with training. Seek further into
  // the same interval only if none of the indexed rounds showed a battle.
  if(!shots.length&&m.startMs+33000<m.endMs)
    shots.push(...await sample(file,m.startMs+30000,m.endMs))
  return {p1:matchNameplate(shots,0),p2:matchNameplate(shots,1)}
}

export async function refresh(record,dir,local,{all=false,sample=opening}={}){
  if(record.status!=='ready')throw Error('整理済みの録画を指定してください')
  const file=path.join(dir,'video.mp4'),video=videoKey(file)
  const matches={},results=[]
  for(const m of record.matches){
    if(!all&&m.p1&&m.p2)continue
    const found=await inspectMatch(file,m,sample)
    results.push({id:m.id,...found})
    const fields={}
    for(const p of ['p1','p2'])if(!m[p]&&found[p])fields[p]=found[p]
    if(Object.keys(fields).length)matches[matchKey(m)]=fields
  }
  if(videoKey(file)!==video)throw Error('録画ファイルが変更されました')
  if(results.length){
    const folder=path.join(local,'analysis',record.id)
    fs.mkdirSync(folder,{recursive:true})
    writeJSON(path.join(folder,'nameplates.json'),{version:1,video,matches})
  }
  return results
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const id=process.argv[2],all=process.argv[3]==='--all-fields'
  if(!id||process.argv.length>(all?4:3))throw Error('録画ID または --all を指定してください')
  const lib=library(recordsPath(root))
  const list=id==='--all'?lib.list().filter(r=>r.status==='ready'):[lib.read(id)]
  for(const r of list){
    const results=await refresh(r,lib.dir(r.id),path.join(root,'runtime'),{all})
    console.log(JSON.stringify({id:r.id,results}))
  }
}
