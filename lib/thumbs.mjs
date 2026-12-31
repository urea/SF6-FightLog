import { execFile } from 'node:child_process'
import { stat, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

const run=promisify(execFile)
const queues=new Map()
export const thumbnailsBusy=file=>queues.has(file)

// A JPEG comment ties the cached image to the source and the match bounds.
// Keeping the two together avoids a second, potentially stale metadata file.
function comment(value) {
  const text=Buffer.from(value,'ascii')
  const header=Buffer.from([0xff,0xd8,0xff,0xfe,0,0])
  header.writeUInt16BE(text.length+2,4)
  return Buffer.concat([header,text])
}

function thumbPath(file,{id,startMs,endMs}) {
  if (typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
      !Number.isSafeInteger(startMs) || startMs<0 || !Number.isSafeInteger(endMs) || endMs<=startMs) {
    throw Error('試合IDまたはサムネイルの時刻が不正です')
  }
  return join(dirname(file),`thumb-${id}.jpg`)
}

const isJpeg=b=>b?.[0]===255&&b[1]===216&&b.at(-2)===255&&b.at(-1)===217

async function writeImage(dest,signature,body) {
  const tmp=dest+'.'+randomUUID()+'.tmp'
  try {
    await writeFile(tmp,Buffer.concat([signature,body]),{flag:'wx'})
    await rename(tmp,dest)
  } finally {
    await unlink(tmp).catch(()=>{})
  }
}

// The recording grows during play, so its final size/mtime are not available
// yet. An ordinary rename preserves file identity. A remux or replacement
// does not, and must go through normal frame extraction.
async function liveKey(file,body) {
  const info=await stat(file,{bigint:true})
  if(!info.isFile()||!info.ino||info.birthtimeNs<=0n)return null
  return createHash('sha256').update(`${info.dev}:${info.ino}:${info.birthtimeNs}:`).update(body).digest('hex')
}
const liveComment=(key,m)=>comment(`FightLog:live1:${key}:${m.id}:${m.startMs}:${m.endMs}`)

export async function stampLiveThumbnail(file,match) {
  const dest=thumbPath(file,match)
  const jpeg=await readFile(dest)
  if(!isJpeg(jpeg))throw Error('先行解析のサムネイルを読み取れませんでした')
  const body=jpeg.subarray(2),key=await liveKey(file,body)
  if(key)await writeImage(dest,liveComment(key,match),body)
}

async function savedOrLive(file,dest,signature,matches) {
  const jpeg=await readFile(dest).catch(err=>{if(err.code!=='ENOENT')throw err})
  if(!isJpeg(jpeg))return false
  if(jpeg.subarray(0,signature.length).equals(signature))return true
  if(!matches.length||jpeg.length<8||jpeg.readUInt16BE(2)!==0xfffe)return false
  // Both a live thumbnail and the poster copied from it carry this JPEG
  // comment. Replace just the comment, without decoding a video frame.
  const offset=4+jpeg.readUInt16BE(4)
  if(offset>jpeg.length-2)return false
  const body=jpeg.subarray(offset),key=await liveKey(file,body)
  if(!key||!matches.some(m=>jpeg.subarray(0,offset).equals(liveComment(key,m))))return false
  await writeImage(dest,signature,body)
  return true
}

async function extractImage(file,dest,signature,ms) {
  const {stdout}=await run('ffmpeg',[
    '-nostdin','-loglevel','error','-protocol_whitelist','file','-ss',String(ms/1000),
    '-threads','2','-i',file,'-map','0:v:0','-frames:v','1','-vf','scale=384:-2',
    '-c:v','mjpeg','-q:v','4','-f','image2pipe','pipe:1'
  ],{windowsHide:true,encoding:'buffer',timeout:30000})
  if(!isJpeg(stdout))throw Error('試合内の画像を抽出できませんでした')
  await writeImage(dest,signature,stdout.subarray(2))
}

export async function ensurePoster(file,durationMs,matches=[]) {
  const video=await stat(file)
  const dest=join(dirname(file),'poster.jpg')
  const signature=comment(`FightLog:poster1:${video.size}:${video.mtimeMs}:${durationMs}`)
  if(!await savedOrLive(file,dest,signature,matches))
    await extractImage(file,dest,signature,Math.min(8000,durationMs/2))
  return dest
}

async function render(file,matches,force) {
  const video=await stat(file)
  const files=[]
  for (const match of matches) {
    const {startMs,endMs}=match
    const dest=thumbPath(file,match)
    const signature=comment(`FightLog:1:${video.size}:${video.mtimeMs}:${startMs}:${endMs}`)
    files.push(dest)
    if(!force&&await savedOrLive(file,dest,signature,[match]))continue
    // Avoid the introductory text and the post-KO freeze.
    const ms=startMs+Math.min(5500,Math.floor((endMs-startMs)/3))
    await extractImage(file,dest,signature,ms)
  }
  return files
}

export async function thumbnails(file,matches,{force=false}={}) {
  const task=(queues.get(file)??Promise.resolve()).catch(()=>{}).then(()=>render(file,matches,force))
  queues.set(file,task)
  try {return await task}
  finally {if(queues.get(file)===task)queues.delete(file)}
}
