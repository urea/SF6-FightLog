import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {library,probe,writeJSON} from '../lib/library.mjs'
import {remapRecord} from '../lib/compact.mjs'
import {finishAnalysis,liveFolder,liveSession,recoverLegacyTrim,finalRecord} from '../lib/live.mjs'
import {startDemo,removeDemo} from '../support/demo.mjs'

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
function setup(t){
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(work,{recursive:true})
  const root=fs.mkdtempSync(path.join(work,'live-final-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(root))===fs.realpathSync(work))fs.rmSync(root,{recursive:true,force:true})
  })
  const local=path.join(root,'runtime'),lib=library(path.join(root,'records'))
  const record=lib.create('合成動画','preparing'),id=record.id
  const dir=lib.dir(id),folder=liveFolder(local,id)
  fs.mkdirSync(folder,{recursive:true})
  const video=path.join(dir,'video.mp4'),context=path.join(dir,'timeline-context.json')
  const matches=[
    {id:'a',startMs:6000,endMs:8000,rounds:[6000,7000]},
    {id:'b',startMs:11800,endMs:14500,rounds:[11800,13000]}
  ]
  lib.save({...record,durationMs:14500,matches,revision:3,
    liveParts:[{id:'a',done:true,offsetMs:5000},{id:'b',done:false,offsetMs:11000}],
    notes:[{id:'note',timeMs:6500,text:'【解説】録画時刻 0:06.5'}]})
  writeJSON(context,{comments:[{noteId:'note',timeMs:7100,text:'記録'}],
    combos:[{player:2,startMs:6200,endMs:6700,finisher:'頭突き'}]})
  return {lib,local,id,video,context,folder,journal:path.join(folder,'commit.json'),
    recover:()=>recoverLegacyTrim(lib,local,id)}
}

test('旧版の置換後のみ記録を復旧し、元録画には一切手を加えない',t=>{
  const {lib,id,video,journal,recover}=setup(t)
  const record={...lib.read(id),revision:4}
  const write=()=>writeJSON(journal,{before:200,after:150,record})
  fs.writeFileSync(video,Buffer.alloc(200))
  write()
  assert.equal(recover(),false)
  assert.equal(lib.read(id).revision,3)
  write()
  fs.writeFileSync(video,Buffer.alloc(149))
  assert.throws(recover)
  fs.writeFileSync(video,Buffer.alloc(150))
  assert.equal(recover(),true)
  assert.equal(lib.read(id).revision,4)
  assert.equal(recover(),false)
  assert.equal(fs.statSync(video).size,150)
})

const trim={ranges:[[5000,20000]],removedMs:5000,savedBytes:50,durationMs:15000}
const next={durationMs:15000,audio:'aac'}
test('確定済みの解析だけを除去後の時刻で再利用し、未処理区間と最後の試合だけを解析する',async t=>{
  const {lib,local,id,video,folder}=setup(t)
  const record=finalRecord(remapRecord(lib.read(id),trim),next)
  const file=path.join(folder,'timeline.json')
  writeJSON(file,{
    points:[[800,100,100],[6000,100,100],[6700,100,90],[8000,100,100],[11800,10,0]],
    drivePoints:[[800,6,6],[6000,6,5.3],[7900,null,0],[8000,4,3],[11800,2,1]],
    events:[{timeMs:6700,loss:10,player:1},{timeMs:11800,loss:20,player:1}],
    markers:[{timeMs:6800,kind:'counter',player:1}],markerKinds:['counter'],markerCoverage:[6000,6800,8000]
  })
  const calls=[]
  const build=finishAnalysis(local,record,async (input,range)=>{
    assert.equal(input,video)
    calls.push(range)
    const [start,end]=range
    // The point at exactly the right boundary belongs to the next interval.
    return {points:[[0,90,90],[end-start,0,0]],events:[{timeMs:10,player:2,loss:5}],
      drivePoints:[[0,2,6],[end-start-100,0,null],[end-start,4,4]],
      markers:[{timeMs:20,kind:'burnout',player:2}],markerKinds:['burnout'],markerCoverage:[10]}
  })
  const data=await build(video)
  assert.deepEqual(calls,[[0,1000],[3000,15000]])
  assert.deepEqual(data.points,[[0,90,90],[1000,100,100],[1700,100,90],[3000,90,90]])
  assert.deepEqual(data.drivePoints,[[0,2,6],[900,0,null],[1000,6,5.3],[2900,null,0],[3000,2,6],[14900,0,null]])
  assert.deepEqual(data.events.map(e=>e.timeMs),[10,1700,3010])
  assert.deepEqual(data.markers.map(e=>e.timeMs),[20,1800,3020])
  assert.deepEqual(data.markerCoverage,[10,1000,1800,3010])
  assert.deepEqual(new Set(data.markerKinds),new Set(['counter','burnout']))
  assert.equal(read(file).events[0].timeMs,6700)
})

test('先行解析のキャッシュが壊れていても保存動画から全体を再計測する',async t=>{
  const {lib,local,id,video,folder}=setup(t)
  const record={...lib.read(id),preanalyzed:['a']}
  const file=path.join(folder,'timeline.json')
  for(const invalid of [{events:[]},{points:[null],events:[]},{points:[],events:[],markerCoverage:{}},
    {points:[],events:[],drivePoints:[[100,7,0]]},{points:[],events:[],drivePoints:[[100,0,null],[100,6,6]]}]){
    writeJSON(file,invalid)
    const build=finishAnalysis(local,record,async (input,range)=>{
      assert.equal(input,video)
      assert.equal(range,undefined)
      return 'full'
    })
    assert.equal(await build(video),'full')
  }
})

test('整理中に終了しても次回起動で先行解析と相談を保持し、最後の試合を追加する',async t=>{
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(work,{recursive:true})
  const base=fs.mkdtempSync(path.join(work,'demo-'))
  const lib=library(base),local=path.join(base,'_local')
  const {id}=lib.save({...lib.create('再開の検証','recording'),analysisScope:'matches'})
  const dir=lib.dir(id),source=path.join(dir,'FightLog_resume.mp4')
  let session,server
  t.after(async()=>{await server?.stop();await session?.stop();removeDemo(base)})

  // The live worker sees 0–16s. One match has ended at 13s and the
  // following round spans the live scan boundary. No HUD before 3s.
  const filters=[
    "drawbox=x=162:y=58:w=575:h=20:c=0xfce446:t=fill:enable='gte(t,3)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0xfce446:t=fill:enable='gte(t,3)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0x2242c8:t=fill:enable='gte(t,3)*gte(mod(t-3,5),3)'"
  ]
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=1600x900:r=2:d=18',
    '-vf',filters.join(','),'-c:v','libx264','-threads','2','-preset','ultrafast','-g','4',
    '-sc_threshold','0','-movflags','empty_moov+frag_keyframe',source],{windowsHide:true})
  const bytes=fs.readFileSync(source)
  // Distinctive readings the normal decoder cannot produce for this clip.
  session=liveSession({lib,local,id,analyze:async()=>({
    points:[[1500,73,91]],drivePoints:[[1500,2.7,4.6]],events:[{timeMs:1500,player:2,loss:27}],
    markers:[{timeMs:1500,player:2,kind:'punish'}],markerKinds:['punish'],markerCoverage:[1500]
  })})
  await session.tick()
  await session.idle()
  await session.stop()
  const live=lib.read(id)
  assert.equal(live.matches.length,1)
  assert.equal(live.liveParts[0].done,true)
  const timeMs=live.liveParts[0].offsetMs+1500
  const noted=lib.edit({id,revision:live.revision,note:{timeMs,text:'【解説】先行解析の試合'}})
  assert.ok(fs.existsSync(path.join(liveFolder(local,id),'progress.json')))
  lib.save(finalRecord(noted,await probe(source)))

  server=await startDemo({base})
  const until=Date.now()+45000
  let record,analysis
  do{
    await delay(100)
    record=lib.read(id)
    if(record.status==='error')break
    if(record.status==='ready'){
      const response=await fetch(server.origin+'/api/timeline?id='+id,{signal:AbortSignal.timeout(5000)})
      assert.equal(response.status,200)
      analysis=await response.json()
      if(['ready','error'].includes(analysis.status))break
    }
  }while(Date.now()<until)
  assert.equal(record.status,'ready',record.error)
  assert.equal(record.matches.length,2,record.warning)
  assert.deepEqual(record.matches[0],live.matches[0])
  assert.deepEqual(record.notes,noted.notes)
  assert.deepEqual(record.matches[1].rounds,[13000])
  assert.equal(analysis?.status,'ready',analysis?.error)
  assert.deepEqual(analysis.matchRanges,record.matches.map(m=>[m.startMs,m.endMs]))
  assert.deepEqual(analysis.points.filter(p=>p[0]<13000),[[timeMs,73,91]])
  assert.deepEqual(analysis.drivePoints.filter(p=>p[0]<13000),[[timeMs,2.7,4.6]])
  assert.deepEqual(analysis.events.filter(e=>e.timeMs<13000),[{timeMs,player:2,loss:27}])
  assert.ok(analysis.drivePoints.some(p=>p[0]>=13000&&p[0]<18000))
  assert.deepEqual(fs.readFileSync(path.join(dir,'video.mp4')),bytes)
  const {origin}=server
  const {token}=await (await fetch(origin+'/api/init')).json()
  const lan=await (await fetch(origin+'/api/action',{method:'POST',headers:{Origin:origin,'X-FightLog':token,'Content-Type':'application/json'},
    body:JSON.stringify({action:'sharing',mode:'on',address:'127.0.0.1'})})).json()
  for(const url of [origin,lan.origin]){
    const [row]=await (await fetch(url+'/api/history')).json()
    assert.equal(row.analysis.status,'ready')
    assert.deepEqual(row.analysis.markers[0],{timeMs,player:2,kind:'punish'})
  }
})
