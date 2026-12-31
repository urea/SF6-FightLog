import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {library} from '../lib/library.mjs'
import {exportMatch} from '../lib/export-match.mjs'

const exec=(bin,args,options={})=>execFileSync(bin,args,{windowsHide:true,maxBuffer:4*1024*1024,...options})
const ffmpeg=(...args)=>exec('ffmpeg',['-v','error','-nostdin','-n',...args])
const synthetic=(file,audio=true)=>{
  const picture="color=green:size=160x90:rate=10:duration=7,"+
    "drawbox=color=red:t=fill:enable='lt(n,32)',drawbox=color=blue:t=fill:enable='gte(n,52)',"+
    "drawbox=color=white:t=fill:enable='eq(n,32)',drawbox=color=yellow:t=fill:enable='eq(n,51)'"
  // Loud neighbouring tones and one pulse beginning 417 ms inside the match.
  const sound="aevalsrc='if(lt(t,3.183)+gte(t,5.141)+between(t,3.6,3.8),sin(2*PI*440*t)*0.5,0)':s=48000:d=7"
  ffmpeg('-f','lavfi','-i',picture,...(audio?['-f','lavfi','-i',sound,'-c:a','alac']:[]),
    '-c:v','libx264','-pix_fmt','yuv420p','-g','150','-sc_threshold','0','-metadata','title=PRIVATE_TITLE',
    '-metadata:s:v:0','title=PRIVATE_STREAM','-metadata','comment=PRIVATE_COMMENT',file)
}
function fixture(t,{valid=true,audio=true}={}){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-export-'))
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}))
  const lib=library(path.join(tmp,'records'))
  const out=path.join(tmp,'出力 先')
  const r=lib.create('PRIVATE_LABEL','ready')
  Object.assign(r,{revision:7,durationMs:7000,matches:[
    {id:'first',startMs:0,endMs:3183,rounds:[0]},
    {id:'focus',startMs:3183,endMs:5141,rounds:[3183,4000],p1:'KEN',p2:'E.HONDA',side:2,result:'win',opponent:'PRIVATE_NAME'},
    {id:'after',startMs:5141,endMs:7000,rounds:[5141]}
  ],notes:[
    {id:'one',timeMs:3182,text:'【解説】前の試合'},
    {id:'whole',timeMs:3183,text:'【試合全体】3試合の総評\n全体のみ'},
    {id:'s',timeMs:3300,text:'【試合全体】反撃の選択\n試合の要点'},
    {id:'m',timeMs:3183,text:'【解説】開幕'},
    {id:'z',timeMs:5140,text:'【解説】終了直前\n![image](https://example.invalid/) <iframe>'},
    {id:'private',timeMs:3900,text:'PRIVATE_MEMO'},
    {id:'b',timeMs:5141,text:'【試合全体】次の試合'}
  ]})
  lib.save(r)
  const id=r.id,dir=lib.dir(id),file=path.join(dir,'video.mp4')
  const context=path.join(dir,'timeline-context.json')
  fs.writeFileSync(context,JSON.stringify({comments:[
    {timeMs:3170,text:'範囲外1'}, {timeMs:3183,text:'開始'},
    {timeMs:3300,text:'別の試合',noteId:'one'}, {timeMs:3800,text:'削除済み',noteId:'gone'},
    {timeMs:4500,text:'おしい！',noteId:'z'}, {timeMs:5141,text:'範囲外2'}
  ]}))
  if(valid)synthetic(file,audio)
  else fs.writeFileSync(file,'bad mp4')
  return {tmp,lib,r,dir,out,file,context,request:{id,matchId:'focus',revision:7}}
}

test('最終ラウンドだけの書き出しは3Rを示し、録画されなかったラウンドを加えない',async t=>{
  const {lib,r,request,out}=fixture(t)
  Object.assign(r.matches[1],{rounds:[3183],roundWinners:[2],firstRound:3})
  lib.save(r)
  const result=await exportMatch(lib,request,out)
  const notes=fs.readFileSync(path.join(out,result.folder,'notes.md'),'utf8')
  assert.match(notes,/2-1勝/)
  assert.match(notes,/最終ラウンドだけ/)
  assert.match(notes,/3R　00:00\.000/)
  assert.doesNotMatch(notes,/[12]R　/)
})

test('between keyframes: exact 20 frames, no neighbour audio or metadata, relative explanation only',async t=>{
  const {lib,request,out,file,dir}=fixture(t)
  const original=fs.readdirSync(dir).map(name=>fs.readFileSync(path.join(dir,name)))
  const keys=exec('ffprobe',['-v','error','-select_streams','v','-skip_frame','nokey','-show_entries','frame=pts_time','-of','json',file])
  assert.equal(JSON.parse(keys).frames.length,1)
  const result=await exportMatch(lib,{...request,startMs:0,endMs:7000,folder:'../unsafe'},out)
  const target=path.join(out,result.folder)
  assert.match(result.folder,/^FightLog-[a-f0-9-]+$/)
  assert.deepEqual(fs.readdirSync(target).sort(),['match.mp4','notes.md'])
  assert.deepEqual(result.counts,{summaries:1,scenes:2,comments:2})
  assert.equal(result.frames,20)
  assert.ok(result.hasAudio)
  assert.ok(Math.abs(result.durationMs-1958)<100)
  const clip=path.join(target,result.video)
  const raw=ffmpeg('-i',clip,'-vf','scale=2:2','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-')
  assert.equal(raw.length,20*12)
  for(let n=0;n<20;n++){
    const [r,g,b]=raw.subarray(n*12,n*12+3)
    if(n===0)assert.ok(r>230&&g>230&&b>230,'first selected frame should be white')
    else if(n===19)assert.ok(r>220&&g>220&&b<25,'last selected frame should be yellow')
    else assert.ok(g>95&&r<20&&b<20,'interior should be green')
  }
  const sound=ffmpeg('-i',clip,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-')
  const pulse=[]
  for(let i=0;i<sound.length;i+=2)if(Math.abs(sound.readInt16LE(i))>1000)pulse.push(i/96)
  assert.ok(pulse.length>1000)
  assert.ok(Math.abs(pulse[0]-417)<10,'audio starts at 417 ms, no preceding tone')
  assert.ok(Math.abs(pulse.at(-1)-617)<10,'audio ends at 617 ms, no following tone')
  const metadata=exec('ffprobe',['-v','error','-of','json','-show_format','-show_streams',clip]).toString()
  assert.doesNotMatch(metadata,/PRIVATE_/)
  const notes=fs.readFileSync(path.join(target,result.notes),'utf8')
  assert.match(notes,/試合の要点/)
  assert.match(notes,/00:00\.000\s+> 開幕/)
  assert.match(notes,/00:00\.817/)
  assert.match(notes,/00:01\.957\s+> 終了直前/)
  assert.match(notes,/00:01\.317　おしい！/)
  assert.doesNotMatch(notes,/PRIVATE_|前の試合|次の試合|別の試合|全体のみ|範囲外|削除済み|!\[|<iframe>/)
  assert.deepEqual(fs.readdirSync(dir).map(name=>fs.readFileSync(path.join(dir,name))),original)
})

test('whole-session summary omitted, muted video valid, repeat exports kept separate',async t=>{
  const {lib,r,request,out}=fixture(t,{audio:false})
  r.notes=r.notes.filter(n=>n.id==='whole')
  lib.save(r)
  const result=await exportMatch(lib,request,out)
  assert.equal(result.hasAudio,false)
  assert.deepEqual(result.counts,{summaries:0,scenes:0,comments:1})
  const first=path.join(out,result.folder,result.notes)
  fs.writeFileSync(first,'do not replace')
  const again=await exportMatch(lib,request,out)
  assert.notEqual(again.folder,result.folder)
  assert.equal(fs.readFileSync(first,'utf8'),'do not replace')
})

test('reject invalid/stale/missing/overlapping selections and unsafe paths before encoding',async t=>{
  const {lib,r,request,out,dir}=fixture(t,{valid:false})
  for(const patch of [{id:'../unsafe'},{matchId:'..\\..'},{matchId:'missing'},{revision:6},{revision:'7'},{revision:undefined}]){
    await assert.rejects(exportMatch(lib,{...request,...patch},out),/ID|録画の版|試合が見つかりません|履歴が更新/)
  }
  await assert.rejects(exportMatch(lib,request,path.join(dir,'export')),/ライブラリ/)
  await assert.rejects(exportMatch(lib,request,'\\\\host\\share'),/PC内/)
  const next=structuredClone(r)
  next.matches[2].startMs--
  lib.save(next)
  await assert.rejects(exportMatch(lib,request,out),/重複/)
  lib.save({...r,status:'recording'})
  await assert.rejects(exportMatch(lib,request,out),/整理/)
  assert.equal(fs.existsSync(out),false)
})

test('failed encode and concurrent record or comment changes do not publish partial files',async t=>{
  const {lib,r,request,out,file,context}=fixture(t,{valid:false})
  await assert.rejects(exportMatch(lib,request,out),/書き出し/)
  assert.deepEqual(fs.readdirSync(out),[])
  fs.unlinkSync(file)
  synthetic(file)
  const changed=exportMatch(lib,request,out)
  lib.save({...r,revision:8})
  await assert.rejects(changed,/更新/)
  assert.deepEqual(fs.readdirSync(out),[])
  const changedContext=exportMatch(lib,{...request,revision:8},out)
  fs.writeFileSync(context,'{}')
  await assert.rejects(changedContext,/更新/)
  assert.deepEqual(fs.readdirSync(out),[])
})

test('59.94 fps with a shifted movie clock and a seek several GOPs in',async t=>{
  const {lib,r,request,out,file}=fixture(t,{valid:false})
  fs.unlinkSync(file)
  const startMs=7337,endMs=9166
  const frame=ms=>Math.ceil(ms*60/1001)
  const first=frame(startMs),after=frame(endMs)
  const picture="color=black:size=160x90:rate=60000/1001:duration=11,"+
    "drawbox=color=green:t=fill:enable='between(n,"+first+","+(after-1)+")',"+
    "drawbox=color=white:t=fill:enable='eq(n,"+first+")',drawbox=color=yellow:t=fill:enable='eq(n,"+(after-1)+")'"
  ffmpeg('-f','lavfi','-i',picture,'-c:v','libx264','-g','120','-sc_threshold','0','-output_ts_offset','1.25',file)
  r.durationMs=11000
  r.matches=[{id:'focus',startMs,endMs,rounds:[startMs]}]
  lib.save(r)
  const result=await exportMatch(lib,request,out)
  assert.equal(result.frames,after-first)
  assert.ok(Math.abs(result.durationMs-(endMs-startMs))<18)
  const raw=ffmpeg('-i',path.join(out,result.folder,result.video),'-vf','scale=2:2','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-')
  assert.ok(raw.subarray(0,3).every(x=>x>230))
  const [red,green,blue]=raw.subarray(-3)
  assert.ok(red>225&&green>225&&blue<20)
})

test('a link into a recording cannot be used as the output root',async t=>{
  const {lib,dir,request,out}=fixture(t,{valid:false})
  try{
    fs.symlinkSync(dir,out,'junction')
  }catch(e){
    if(!['EPERM','EACCES'].includes(e.code))throw e
    // Restricted test runners cannot create junctions. Exercise the same
    // lstat rejection without requesting a change to Windows permissions.
    t.diagnostic('Junction creation unavailable, using a synthetic lstat result')
    const original=fs.lstatSync
    t.mock.method(fs,'lstatSync',(name,...args)=>name===out?
      {isDirectory:()=>false,isSymbolicLink:()=>true}:original(name,...args))
    await assert.rejects(exportMatch(lib,request,path.join(out,'subdir')),/リンク/)
    assert.equal(fs.existsSync(out),false)
    return
  }
  try{
    await assert.rejects(exportMatch(lib,request,path.join(out,'subdir')),/リンク/)
    assert.equal(fs.existsSync(path.join(dir,'subdir')),false)
  }finally{fs.unlinkSync(out)}
})

test('CLI works in a separate fixture with no real library or network access',t=>{
  const {tmp,request}=fixture(t)
  const source=fileURLToPath(new URL('../',import.meta.url))
  for(const name of ['package.json','scripts/export-match.mjs','lib/export-match.mjs','lib/library.mjs','lib/storage.mjs',
    'lib/detect-result.mjs','web/timeline.js','web/combo.js','web/fighters.js']){
    const target=path.join(tmp,name)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.copyFileSync(path.join(source,name),target)
  }
  const output=exec(process.execPath,['scripts/export-match.mjs',request.id,'after','7'],{cwd:tmp})
  const result=JSON.parse(output)
  assert.equal(result.frames,18)
  assert.equal(result.outputDir,path.join(tmp,'exports')+path.sep)
  const notes=fs.readFileSync(path.join(result.outputDir,result.folder,result.notes),'utf8')
  assert.match(notes,/次の試合/)
  assert.doesNotMatch(notes,/試合の要点/)
})
