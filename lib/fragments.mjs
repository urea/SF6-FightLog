// A growing OBS Hybrid MP4 contains an initialization segment followed by
// moof/mdat pairs. Read sample metadata only, never the moving mdat tail.
import {open,unlink} from 'node:fs/promises'

const metadataLimit=8*1024*1024
const empty=()=>({durationMs:0,fragments:[]})
function valid(ok){
  if(!ok)throw Error('録画中のMP4の構造を確認できません')
}
function uint64(b,i){
  const n=Number(b.readBigUInt64BE(i))
  valid(Number.isSafeInteger(n))
  return n
}
async function read(file,offset,size){
  valid(size>=0&&size<=metadataLimit)
  const data=Buffer.allocUnsafe(size)
  for(let n=0;n<size;){
    const {bytesRead}=await file.read(data,n,size-n,offset+n)
    valid(bytesRead>0)
    n+=bytesRead
  }
  return data
}
function box(bytes,offset=0){
  const kind=bytes.toString('latin1',offset+4,offset+8)
  const n=bytes.readUInt32BE(offset)
  const size=n===1?uint64(bytes,offset+8):n
  return {kind,size,head:n===1?16:8}
}
async function header(file,offset,size){
  if(size-offset<8)return null
  const data=await read(file,offset,Math.min(16,size-offset))
  if(data.readUInt32BE()===1&&data.length<16)return null
  const h=box(data)
  return h.size>=h.head&&h.size<=size-offset?h:null
}
function children(bytes,kind){
  const out=[]
  for(let i=0;i<bytes.length;){
    const h=box(bytes,i)
    valid(h.size>=h.head&&i+h.size<=bytes.length)
    if(h.kind===kind)out.push(bytes.subarray(i+h.head,i+h.size))
    i+=h.size
  }
  return out
}
function child(bytes,kind){
  const parts=children(bytes,kind)
  valid(parts.length===1)
  return parts[0]
}
function readTracks(moov){
  const tracks={}
  const defaults=children(child(moov,'mvex'),'trex')
  for(const trak of children(moov,'trak')){
    const idBox=child(trak,'tkhd')
    const id=idBox.readUInt32BE(idBox[0]===1?20:12)
    const media=child(trak,'mdia'),mdhd=child(media,'mdhd')
    const scale=mdhd.readUInt32BE(mdhd[0]===1?20:12)
    valid(scale>0)
    const video=child(media,'hdlr').toString('ascii',8,12)==='vide'
    const trex=defaults.find(b=>b.readUInt32BE(4)===id)
    tracks[id]={scale,video,duration:trex?.readUInt32BE(12)??0}
  }
  return tracks
}
function runDuration(run,defaultDuration){
  const flags=run.readUInt32BE()&0xffffff,n=run.readUInt32BE(4)
  let offset=8+(flags&1?4:0)+(flags&4?4:0)
  const stride=[0x100,0x200,0x400,0x800].filter(flag=>flags&flag).length*4
  valid(offset+n*stride<=run.length)
  if(!(flags&0x100))return n*defaultDuration
  let ticks=0
  for(let i=0;i<n;i++,offset+=stride)ticks+=run.readUInt32BE(offset)
  return ticks
}
function timing(moof,tracks){
  for(const traf of children(moof,'traf')){
    const tfhd=child(traf,'tfhd')
    const track=tracks[tfhd.readUInt32BE(4)]
    if(!track?.video)continue
    const flags=tfhd.readUInt32BE()&0xffffff
    const durationOffset=8+(flags&1?8:0)+(flags&2?4:0)
    const duration=flags&8?tfhd.readUInt32BE(durationOffset):track.duration
    const tfdt=child(traf,'tfdt')
    const start=tfdt[0]===1?uint64(tfdt,4):tfdt.readUInt32BE(4)
    const len=children(traf,'trun').reduce((n,r)=>n+runDuration(r,duration),0)
    valid(len>0&&Number.isSafeInteger(start+len))
    return {startMs:Math.round(start*1000/track.scale),endMs:Math.round((start+len)*1000/track.scale)}
  }
  throw Error('録画中の映像トラックを確認できません')
}
export const identity=s=>[s.dev,s.ino,s.birthtimeMs].join('/')

export async function scanFragments(file,previous=null){
  const f=await open(file,'r')
  try{
    const stat=await f.stat(),size=stat.size,source=identity(stat)
    let initSize=0,tracks
    while(!tracks){
      const h=await header(f,initSize,size)
      if(!h||!['ftyp','free','skip','moov'].includes(h.kind)||initSize+h.size>metadataLimit)return empty()
      if(h.kind==='moov'){
        const moov=await read(f,initSize+h.head,h.size-h.head)
        if(!children(moov,'mvex').length)return empty()
        tracks=readTracks(moov)
      }
      initSize+=h.size
    }
    const resume=previous?.source===source&&previous.initSize===initSize&&previous.cursor<=size
    const fragments=resume?previous.fragments.slice():[]
    let cursor=resume?previous.cursor:initSize
    for(;;){
      const h=await header(f,cursor,size)
      if(!h)break
      if(['free','sidx','styp'].includes(h.kind)){cursor+=h.size;continue}
      if(h.kind!=='moof')break
      const mdat=await header(f,cursor+h.size,size)
      if(!mdat||mdat.kind!=='mdat'||mdat.size<=mdat.head)break
      const moof=await read(f,cursor+h.head,h.size-h.head)
      const t=timing(moof,tracks)
      valid(t.endMs>t.startMs&&t.startMs>=(fragments.at(-1)?.endMs??0))
      const endOffset=cursor+h.size+mdat.size
      fragments.push({...t,offset:cursor,endOffset,moofSize:h.size})
      cursor=endOffset
    }
    return {durationMs:fragments.at(-1)?.endMs??0,fragments,tracks,source,cursor,initSize}
  }finally{await f.close()}
}

function rebase(bytes,tracks,delta,startMs,sequence){
  const moof=child(bytes,'moof')
  child(moof,'mfhd').writeUInt32BE(sequence,4)
  for(const traf of children(moof,'traf')){
    const tfhd=child(traf,'tfhd'),track=tracks[tfhd.readUInt32BE(4)]
    valid(track)
    // OBS stores absolute file offsets, unlike default-base-is-moof encoders.
    if(tfhd.readUInt32BE()&1)tfhd.writeBigUInt64BE(BigInt(uint64(tfhd,8)+delta),8)
    const tfdt=child(traf,'tfdt'),wide=tfdt[0]===1
    const base=wide?uint64(tfdt,4):tfdt.readUInt32BE(4)
    const ticks=Math.max(0,base-Math.round(track.scale*startMs/1000))
    if(wide)tfdt.writeBigUInt64BE(BigInt(ticks),4)
    else tfdt.writeUInt32BE(ticks,4)
  }
}

// Write a new, bounded working file. Never rename, truncate or open the OBS
// file for writing. Keep the AVC and AAC packets intact.
export async function writeWindow(file,scan,fromMs,toMs,output){
  valid(Number.isFinite(fromMs)&&Number.isFinite(toMs)&&fromMs<toMs)
  const parts=scan.fragments.filter(f=>f.startMs<toMs&&f.endMs>fromMs)
  valid(parts.length)
  const startMs=parts[0].startMs,endMs=parts.at(-1).endMs
  const input=await open(file,'r')
  let created=false
  try{
    const stat=await input.stat()
    valid(identity(stat)===scan.source&&stat.size>=parts.at(-1).endOffset)
    const init=await read(input,0,scan.initSize)
    child(init,'moov')
    const out=await open(output,'wx')
    created=true
    try{
      await out.writeFile(init)
      let dest=init.length,sequence=0
      const chunk=Buffer.allocUnsafe(1024*1024)
      for(const part of parts){
        const moof=await read(input,part.offset,part.moofSize)
        rebase(moof,scan.tracks,dest-part.offset,startMs,++sequence)
        await out.writeFile(moof)
        for(let pos=part.offset+part.moofSize;pos<part.endOffset;){
          const {bytesRead}=await input.read(chunk,0,Math.min(chunk.length,part.endOffset-pos),pos)
          valid(bytesRead>0)
          await out.writeFile(chunk.subarray(0,bytesRead))
          pos+=bytesRead
        }
        dest+=part.endOffset-part.offset
      }
    }finally{await out.close()}
    return {startMs,endMs}
  }catch(e){
    if(created)await unlink(output).catch(()=>{})
    throw e
  }finally{await input.close()}
}
