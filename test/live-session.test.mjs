import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {library,probe} from '../lib/library.mjs'
import {identity,scanFragments} from '../lib/fragments.mjs'
import {liveSession,liveData,liveFolder,partFile,reconcile,finishIndex,finalRecord,finishAnalysis} from '../lib/live.mjs'
import {readProgress,saveProgress,remainingWindows} from '../lib/live-index.mjs'

test('録画後に補った相手欄の自動認識フラグを残し、左右が違う再判定を混ぜない',()=>{
  const first={startMs:5000,endMs:40000,side:1,opponent:'Player',rank:'MASTER',ocrFields:['rank']}
  const later={...first,mr:'1530',opponent:'Other',result:'win',ocrFields:['opponent','rank','mr']}
  assert.deepEqual(reconcile([first],[later]),[{...first,mr:'1530',result:'win',ocrFields:['rank','mr']}])
  assert.deepEqual(reconcile([first],[{...later,side:2}]),[first])
  assert.deepEqual(first.ocrFields,['rank'])
})

test('recording: publish only complete matches, map window times and resume without duplicates',async t=>{
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(work,{recursive:true})
  const root=fs.mkdtempSync(path.join(work,'live-session-'))
  const local=path.join(root,'runtime'),lib=library(path.join(root,'records'))
  const {id}=lib.create('先行解析テスト','recording')
  const dir=lib.dir(id),source=path.join(dir,'FightLog_test.mp4')
  const fixture=path.join(root,'fixture.mp4')
  const sessions=[]
  t.after(async()=>{
    for(const session of sessions)await session.stop()
    if(path.dirname(fs.realpathSync(root))===fs.realpathSync(work))fs.rmSync(root,{recursive:true,force:true})
  })

  // Three seconds without a HUD, two full games (two KOs each), then an
  // unfinished third game. Each match starts halfway into a two-second GOP.
  const filters=[
    "drawbox=x=162:y=58:w=575:h=20:c=0xfce446:t=fill:enable='gte(t,3)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0xfce446:t=fill:enable='gte(t,3)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0x2242c8:t=fill:enable='gte(t,3)*gte(mod(t-3,5),3)'"
  ]
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=1600x900:r=2:d=26',
    '-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=26','-vf',filters.join(','),
    '-c:v','libx264','-threads','2','-preset','ultrafast','-g','4','-sc_threshold','0',
    '-c:a','aac','-movflags','empty_moov+frag_keyframe',fixture],{windowsHide:true})
  const {fragments}=await scanFragments(fixture)
  const bytes=fs.readFileSync(fixture)
  assert.equal(fragments.length,13)
  const calls=[]
  async function analyze(file){
    calls.push(file)
    return {
      points:[[0,100,100],[1500,100,80],[11600,100,0]],
      drivePoints:[[0,6,6],[1500,5.4,null],[1600,5.5,0],[11600,6,6]],
      events:[{timeMs:1500,player:1,loss:20}],
      markers:[{timeMs:1600,player:2,kind:'burnout'}],
      markerKinds:['burnout'],markerCoverage:[0,1500,11600]
    }
  }
  const start=()=>{
    const s=liveSession({lib,local,id,analyze})
    sessions.push(s)
    return s
  }
  let end=0
  async function grow(session,until){
    fs.appendFileSync(source,bytes.subarray(end,until))
    end=until
    await Promise.all([session.tick(),session.tick()])
    await session.idle()
    assert.deepEqual(fs.readFileSync(source),bytes.subarray(0,end))
    return lib.read(id)
  }
  const session=start()
  // A partially written ninth second must not turn one KO into a match.
  const partial=await grow(session,fragments[4].endOffset-1)
  assert.deepEqual(partial.matches,[])
  assert.equal(calls.length,0)
  const one=await grow(session,fragments[8].endOffset-1)
  assert.equal(one.status,'recording')
  assert.equal(one.matches.length,1)
  assert.equal(one.liveParts[0].done,true)
  assert.equal(one.durationMs,one.matches[0].endMs)
  const first=one.matches[0]
  assert.ok(Math.abs(first.startMs-3000)<50)
  assert.ok(Math.abs(first.endMs-13000)<50)
  assert.deepEqual(first.roundWinners,[1,1])
  const offset=one.liveParts[0].offsetMs
  assert.equal(offset,fragments[1].startMs)
  assert.ok(offset<first.startMs)
  assert.deepEqual(calls,[partFile(local,one,first.id)])
  const info=await probe(calls[0])
  assert.equal(info.video,'h264')
  assert.equal(info.audio,'aac')
  const data=liveData(local,one,dir)
  assert.deepEqual(data.points,[[offset+1500,100,80]])
  assert.deepEqual(data.drivePoints,[[offset+1500,5.4,null],[offset+1600,5.5,0]])
  assert.deepEqual(data.events,[{timeMs:offset+1500,player:1,loss:20}])
  assert.deepEqual(data.markers,[{timeMs:offset+1600,player:2,kind:'burnout'}])
  assert.deepEqual(data.markerCoverage,[offset+1500])

  lib.edit({id,revision:one.revision,note:{timeMs:offset+1500,text:'【解説】テスト'}})
  const both=await grow(session,bytes.length)
  assert.equal(both.matches.length,2)
  assert.deepEqual(both.matches[0],first)
  assert.equal(both.notes[0].timeMs,offset+1500)
  assert.equal(both.liveParts[1].offsetMs,fragments[6].startMs)
  assert.equal(calls.length,2)
  assert.deepEqual(liveData(local,both,dir).points,both.liveParts.map(p=>[p.offsetMs+1500,100,80]))
  const drive=both.liveParts.flatMap(p=>[[p.offsetMs+1500,5.4,null],[p.offsetMs+1600,5.5,0]])
  assert.deepEqual(liveData(local,both,dir).drivePoints,drive)
  assert.deepEqual(await grow(session,bytes.length),both)
  await session.stop()

  // A new session may revisit already published windows after a restart.
  const restart=start()
  for(let i=0;i<2;i++)await restart.tick()
  await restart.idle()
  await restart.stop()
  assert.deepEqual(lib.read(id),both)
  assert.deepEqual(liveData(local,both,dir).drivePoints,drive)
  assert.equal(calls.length,2)
  assert.deepEqual(fs.readFileSync(source),bytes)
  assert.equal(fs.readdirSync(liveFolder(local,id)).some(f=>f.endsWith('.window')),false)
  const r=finalRecord({...both,analysisScope:'matches'},await probe(source))
  const saved=readProgress(liveFolder(local,id),r,source,r.durationMs)
  assert.ok(saved)
  assert.deepEqual(remainingWindows(saved,r),[[both.matches[1].endMs,r.durationMs]])
  const fromLive=finishAnalysis(local,r,()=>assert.fail('公開済み試合は再計測しない'))
  for(const m of r.matches){
    const part=await fromLive(source,[m.startMs,m.endMs])
    assert.equal(part.points.length,1)
    assert.equal(part.drivePoints.length,2)
    assert.equal(part.events.length,1)
  }
})

test('録画終了後は保留区間と末尾だけを調べ、失敗した区間だけを次回に回す',async t=>{
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(work,{recursive:true})
  const root=fs.mkdtempSync(path.join(work,'index-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(root))===fs.realpathSync(work))fs.rmSync(root,{recursive:true,force:true})
  })
  const local=path.join(root,'runtime'),lib=library(path.join(root,'records'))
  const {id}=lib.create('先行解析','indexing')
  const folder=liveFolder(local,id),video=path.join(lib.dir(id),'video.mp4')
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(video,'fixture')
  const stat=fs.statSync(video)
  const first={id:'preserve',rounds:[10000],startMs:10000,endMs:20000,mr:'1500',opponent:'例',p1:'',p2:'',result:'',side:0}
  const r=lib.save({...lib.read(id),analysisScope:'matches',durationMs:60000,matches:[first]})
  const save=progress=>saveProgress(folder,r,identity(stat),stat.size,60000,progress)
  assert.deepEqual(remainingWindows({throughMs:59980,pending:[]},r),[])
  save({pending:[[1500,10000],[20000,24000]],throughMs:55000})
  const calls=[]
  const run=()=>finishIndex(lib,local,lib.read(id),video,undefined,async (file,ms,cb,range)=>{
    calls.push(range)
    if(calls.length===1)throw Error('読み取りエラー')
    if(range[0]===20000)return []
    return [{startMs:range[0],endMs:range[1],rounds:[range[0]]}]
  })
  await assert.rejects(run(),{retryIndex:true})
  assert.deepEqual(calls,[[1000,10000],[20000,24000],[54500,60000]])
  const tail=lib.read(id).matches[1]
  assert.equal(tail.startMs,54500)
  await run()
  assert.deepEqual(calls.slice(3),[[1000,10000]])
  assert.deepEqual(lib.read(id).matches.slice(1),[first,tail])
  await run()
  assert.equal(calls.length,4)

  // No valid checkpoint, an import or a different file must not silently
  // be taken for a fully scanned recording.
  const fallback=[]
  const check=record=>finishIndex(lib,local,record,video,undefined,async (file,ms,cb,range)=>{fallback.push(range);return []})
  await check({...r,analysisScope:undefined})
  save({pending:[[9000,1500]],throughMs:60000})
  await check(r)
  save({pending:[],throughMs:60000})
  await check(r)
  assert.equal(fallback.length,2)
  fs.renameSync(video,video+'.old')
  fs.writeFileSync(video,'another fixture')
  await check(r)
  fs.writeFileSync(path.join(folder,'progress.json'),'{')
  await check(r)
  assert.deepEqual(fallback,[undefined,undefined,undefined,undefined])
})
