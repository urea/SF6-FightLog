// Optional local Windows OCR. Only small, in-memory crops go to the local
// PowerShell child. Indexing, YOU and the round winners work without OCR.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { deflateSync, crc32 } from 'node:zlib'
import { applyReadings } from './detect-profile.mjs'
import { matchNameplate } from './nameplates.mjs'
import { queuePlayerName } from './player-name.mjs'

function pngChunk(name, data) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(name,4,'ascii')
  data.copy(bytes,8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4)
  return bytes
}

// Resample small white-on-colour lettering as black text. Use a range for
// anti-aliased strokes and a narrow threshold to test a higher-contrast view.
function nameImage(crop, low, high, sx, sy) {
  if (!crop) return
  const {width,height,gray}=crop
  let count=0
  const pixels=new Uint8ClampedArray(gray.length)
  for (let i=0;i<gray.length;i++) {
    if (gray[i] >= 160) count++
    pixels[i]=(high-gray[i])*255/(high-low)
  }
  if (count<28 || count>gray.length*.6) return
  const w=width*sx+32,h=height*sy+32
  const rows=Buffer.alloc((w+1)*h,255)
  for (let y=0;y<h;y++) rows[y*(w+1)]=0
  for (let y=0;y<height*sy;y++) {
    const v=Math.max(0,(y+.5)/sy-.5)
    const top=Math.floor(v)*width,bottom=Math.min(top+width,(height-1)*width)
    const fy=v-Math.floor(v)
    let dest=(16+y)*(w+1)+17
    for (let x=0;x<width*sx;x++) {
      const u=Math.max(0,(x+.5)/sx-.5)
      const l=Math.floor(u),r=Math.min(l+1,width-1),fx=u-l
      const a=pixels[top+l]*(1-fx)+pixels[top+r]*fx
      const b=pixels[bottom+l]*(1-fx)+pixels[bottom+r]*fx
      rows[dest++]=Math.round(a*(1-fy)+b*fy)
    }
  }
  const header=Buffer.alloc(13)
  header.writeUInt32BE(w)
  header.writeUInt32BE(h,4)
  header[8]=8
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(rows,{level:1})),pngChunk('IEND',Buffer.alloc(0))
  ]).toString('base64')
}

// Prefer one image from each round before adding another from the same one.
function selectFrames(game,samples) {
  const rounds=game.rounds.map(t=>samples.get(t)??[])
  return [1,2,0].flatMap(n=>rounds.map(round=>round[n]).filter(Boolean)).slice(0,4)
}

// The name grows inwards from the outside of the HUD. Clip the moving
// background after the last letter instead of giving it to OCR as text.
function playerCrop(crop,right) {
  if (!crop) return
  const {width:w,height:h,gray}=crop
  let end=0
  for (let i=0;i<w;i++) {
    const x=right?w-i-1:i
    let count=0
    for (let y=3;y<h-3;y++) if(gray[y*w+x]>182) count++
    if (count>=2) end=i+1
    if (i>30 && i-end>18) break
  }
  if (end>=w-3 || end<15) return
  const width=Math.min(w-4,Math.max(50,end+5))-4,height=h-4
  const start=right?w-width-4:4
  const data=new Uint8Array(width*height)
  for (let y=0;y<height;y++) {
    const from=(y+2)*w+start
    data.set(gray.subarray(from,from+width),y*width)
  }
  return {width,height,gray:data}
}

function part(crop,x,y,width,height){
  const gray=new Uint8Array(width*height)
  for(let i=0;i<height;i++){
    const from=(y+i)*crop.width+x
    gray.set(crop.gray.subarray(from,from+width),i*width)
  }
  return {width,height,gray}
}

// The label is stationary even when bar detection shifts a few pixels.
// Keep the unit in the crop so LP and other numeric displays cannot vote.
export function stableMrCrops(rounds,right){
  const groups=rounds.map(group=>group.filter(p=>p?.width===140&&p.height===36&&p.gray?.length===140*36))
    .filter(group=>group.length)
  // A bad boundary can put the start of the next match in the same game.
  // Check each round separately. For one visible round split its samples.
  if(groups.length===1&&groups[0].length>=3){
    const single=groups.pop()
    for(const k of [0,1])groups.push(single.filter((_,i)=>i%2===k))
  }
  if(groups.length<2)return []
  return groups.map(panels=>{
    const label=part(panels[0],right?20:40,5,86,23)
    for(let n=1;n<panels.length;n++){
      const other=part(panels[n],right?20:40,5,86,23)
      for(let i=0;i<label.gray.length;i++)label.gray[i]=Math.min(label.gray[i],other.gray[i])
    }
    return label
  })
}

// The name is bright on a moving stage. The dimmest value at each pixel
// suppresses brief flashes. Two disjoint groups must independently agree.
function fixedLabel(panels,right){
  const {width:w,height:h}=panels[0]
  const gray=panels[0].gray.slice()
  for(const panel of panels.slice(1))
    for(let i=0;i<gray.length;i++)gray[i]=Math.min(gray[i],panel.gray[i])
  let first=-1,last=-1
  for(let i=0;i<w;i++){
    let light=0
    const x=right?w-1-i:i
    for(let y=7;y<=25;y++)if(gray[y*w+x]>=192)light++
    // The long vowel mark can be a single bright pixel on the middle row.
    if(light>=2||(first>=0&&gray[16*w+x]>=192)){
      if(first<0)first=i
      last=i
    }
    if(i>33&&(last<0||i-last>13))break
  }
  if(first<4||first>33||last>w-5||last-first<14)return
  return part({width:w,height:h,gray},(right?w-1-last:first)-4,4,last-first+9,26)
}

// An underscore lies below the baseline, with a dark gap directly above.
// Do not infer punctuation merely from a gap between scripts.
function lowLine({width:w,gray:g}){
  const runs=[]
  let start=-1
  for(let x=0;x<=w;x++){
    let base=0,top=0
    if(x<w){
      for(let y=3;y<20;y++)top=Math.max(top,g[y*w+x])
      base=Math.min(g[22*w+x],g[23*w+x])
    }
    if(base>=111&&top<145&&base-top>=27){
      if(start<0)start=x
    }else if(start>=0){
      if(x-start>=6&&x-start<=13&&start>=15&&x<w-12)runs.push([start,x])
      start=-1
    }
  }
  return runs
}

export function stablePlayerCrops(panels,right,onOmit=()=>{}){
  if(panels.length<4||panels.some(p=>p?.width!==276||p.height!==36||p.gray?.length!==276*36))return []
  const groups=[0,1].map(n=>panels.filter((_,i)=>i%2===n))
  const pair=groups.map(group=>fixedLabel(group,right))
  if(!pair[0]||!pair[1])return []
  let omitted=-1
  if(Math.abs(pair[0].width-pair[1].width)>3){
    // One dim frame can erase a stroke in the minimum image and truncate
    // the label. Only retry the shorter group, leaving two independent
    // samples in it. A unique omission must restore the other group's width.
    const short=pair[0].width<pair[1].width?0:1
    const group=groups[short]
    if(group.length<3)return []
    for(let j=0;j<group.length;j++){
      const crop=fixedLabel(group.filter((_,i)=>i!==j),right)
      if(!crop||Math.abs(crop.width-pair[1-short].width)>3)continue
      if(omitted!==-1)return []
      omitted=2*j+short
      pair[short]=crop
    }
    if(omitted===-1)return []
  }
  const [a,b]=pair.map(lowLine)
  if(!a.length&&!b.length){
    if(omitted!==-1)onOmit(omitted)
    return pair.map(name=>({name}))
  }
  if(a.length!==1||b.length!==1||a[0].some((x,i)=>Math.abs(x-b[0][i])>2))return []
  return pair.map((crop,i)=>{
    const [start,end]=i?b[0]:a[0]
    return {prefix:part(crop,0,0,start,22),suffix:part(crop,end,0,crop.width-end,22)}
  })
}

function plan(game,shots,samples) {
  const rows=[],jobs=[]
  const plates=game.rounds.flatMap(t=>samples.get(t)??[])
  const playerShots=shots.slice()
  const right=game.side===1
  const readPlayer=process.platform==='win32'&&[1,2].includes(game.side)&&!game.opponent
  const labels=readPlayer?stablePlayerCrops(plates.map(shot=>shot[2-game.side]?.panel),right,omitted=>{
    // Reuse an unused shot from that same group for the independent OCR.
    // Do not change the frames used for MR, rank or character recognition.
    const index=shots.indexOf(plates[omitted])
    if(index>=0)playerShots[index]=plates.find((shot,i)=>i%2===omitted%2&&!shots.includes(shot))
  }):[]
  for(const [side,field] of ['p1','p2'].entries()){
    if(game[field])continue
    const name=matchNameplate(plates,side)
    if(name)game[field]=name
  }
  function enqueue(field,frame,crop,styles) {
    for (const [style,[low,high,sx,sy,language='en-US']] of styles.entries()) {
      const image=nameImage(crop,low,high,sx,sy)
      if (image) jobs.push({image,language,field,frame,style,rows})
    }
  }
  for (const [frame,shot] of shots.entries()) {
    for (const [i,field] of ['p1','p2'].entries()) {
      if(game[field])continue
      if (shot[i].jp) rows.push({field,frame,text:'JP',style:-1})
      if (process.platform==='win32' && frame<3)
        enqueue(field,frame,shot[i].fighter,[
          [192,193,5,3],[140,220,4,4],[192,193,6,4],[194,195,6,3],[210,211,6,4,'ja-JP']
        ])
    }
    // Unknown self side includes spectators and mirrors without a YOU tag.
    // Never read the player's own profile into the opponent fields.
    if (process.platform!=='win32' || ![1,2].includes(game.side)) continue
    const opponent=shot[2-game.side]
    if(!game.mr)enqueue('mr',frame,opponent.mr,[[116,240,5,3],[168,169,6,4],[192,193,4,4]])
    if(readPlayer)enqueue('opponent',frame,playerCrop(playerShots[frame]?.[2-game.side].opponent,right),[
      [138,194,4,3,'ja-JP'],[140,141,3,4,'ja-JP'],[138,194,4,4,'ja-JP'],
      [138,194,4,3],[120,242,3,3]
    ])
    if (frame<3) enqueue('rank',frame,opponent.rank,[[168,169,4,8],[146,215,3,5]])
  }
  if(process.platform==='win32'&&[1,2].includes(game.side)&&!game.mr){
    const panels=game.rounds.map(t=>(samples.get(t)??[]).map(shot=>shot[2-game.side]?.mrPanel))
    for(const [frame,crop] of stableMrCrops(panels,game.side===1).entries())
      enqueue('stableMr',frame,crop,[[90,202,5,3],[100,246,3,3],[128,220,5,4],[170,171,6,4]])
  }
  if(labels.length){
    const styles=[[128,215,6,5,'ja-JP'],[140,185,5,4,'ja-JP'],[90,191,4,3,'ja-JP'],[168,169,4,3,'ja-JP']]
    for(const [frame,pair] of labels.entries()){
      if(pair.name){
        enqueue('stableName',frame,pair.name,styles)
        queuePlayerName(pair.name,frame,enqueue,rows)
      }
      else{
        enqueue('stablePrefix',frame,pair.prefix,styles)
        enqueue('stableDigits',frame,pair.suffix,[[146,209,4,3],[128,215,6,5],[168,169,4,3]])
      }
    }
  }
  return {game,rows,jobs}
}

async function runOCR(jobs,progress) {
  if (!jobs.length) return
  const binary=path.join(process.env.SystemRoot||'','System32/WindowsPowerShell/v1.0/powershell.exe')
  const child=spawn(binary,[
    '-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./detect-ocr.ps1',import.meta.url))
  ],{windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:15_000+jobs.length*500})
  const closed=new Promise(resolve=>child.once('close',resolve))
  child.on('error',()=>{})
  child.stdin.on('error',()=>{})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    try {
      const {id,text,error}=JSON.parse(line)
      const job=jobs[id]
      if (!job) return
      job.decoded=typeof text==='string'
      job.missing=typeof error==='string'&&error.startsWith('Windows OCR language is unavailable')
      const {rows,field,frame,style}=job
      if (typeof text==='string' && text) rows.push({field,frame,style,text})
      progress((id+1)/jobs.length)
    } catch { /* Ignore unavailable languages and diagnostics. */ }
  })
  for (const [id,{image,language}] of jobs.entries()) child.stdin.write(JSON.stringify({id,image,language})+'\n')
  child.stdin.end()
  await closed
}

// A real PNG round-trip tests the same local worker as indexing, including
// PowerShell script execution. It does not require any video or sample data.
export async function probeOcr(){
  const width=36,height=16,gray=new Uint8Array(width*height)
  for(let y=2;y<14;y++)for(let x=3;x<33;x++)if(x%7<2||y===2||y===13)gray[y*width+x]=255
  const image=nameImage({width,height,gray},150,205,4,3)
  const jobs=['en-US','ja-JP'].map(language=>({language,image,rows:[]}))
  await runOCR(jobs,()=>{})
  return jobs.map(({language,decoded,missing})=>({language,ok:!!decoded,missing:!!missing}))
}

export async function readNames(games,samples,onProgress=()=>{}) {
  // Bound memory on long recordings. Keep the worker alive across many crops.
  const batch=12
  for (let i=0;i<games.length;i+=batch) {
    const tasks=games.slice(i,i+batch).map(game=>plan(game,selectFrames(game,samples),samples))
    await runOCR(tasks.flatMap(task=>task.jobs),r=>onProgress((i+tasks.length*r)/games.length))
    for (const {game,rows} of tasks) applyReadings(game,rows)
  }
}
