import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {library} from '../lib/library.mjs'
import {savedMarkers,timelineQueue} from '../lib/timeline.mjs'
import {groups} from '../web/timeline.js'
import {liveMeasurements,liveFolder,finishAnalysis} from '../lib/live.mjs'
import {identity} from '../lib/fragments.mjs'

const record={matches:[{startMs:1000,endMs:6000,id:'A',side:2,p1:'豪鬼',p2:'本田'}]}
const events=['小技①','小技②','頭突き'].map((move,i)=>({timeMs:1500+i*300,player:2,move,loss:4}))
test('体力は被弾者で換算し、同時の攻防は左右に区別する',()=>{
  const [row]=groups(record,{events:[events[0],{timeMs:1500,player:1,loss:4,move:'頭突き'}]},1000,2000)
  assert.equal(row.cells[0][0].loss,360)
  assert.equal(row.cells[1][0].loss,420)
  assert.equal(row.cells[1][0].move,'')
})
test('候補をまとめても開始位置と個別の時刻を保持する',()=>{
  const [row]=groups(record,{events},1000,6000)
  assert.equal(row.t,1500)
  assert.equal(row.end,2100)
  assert.equal(row.cells[0][0].loss,1080)
  assert.equal(groups(record,{events},1000,6000,false).length,3)
  assert.equal(groups(record,{events},1000,1800).length,1)
  assert.equal(groups(record,{events:[events[0],{...events[1],timeMs:2500}]},0,5000).length,2)
})
test('自分側不明は1P順、練習と対戦は分ける',()=>{
  const arr=groups(record,{events,context:{trainingUntilMs:1600}},0,6000)
  assert.equal(arr[0].cells[1][0].player,2)
  assert.equal(arr[1].cells[0][0].player,2)
})
test('解析は一度だけ実行し、再起動後も同じ動画なら再利用する。失敗は再試行可能',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-timeline-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lib=library(root)
  const r=lib.create('clip','ready')
  r.durationMs=5000
  const file=path.join(lib.dir(r.id),'video.mp4')
  fs.writeFileSync(file,'movie')
  let runs=0
  const drivePoints=[[0,6,6],[100,5.2,null],[200,0,4.1]]
  const run=async()=>{runs++;if(runs===2)throw Error('mock error');return {points:[],drivePoints,events}}
  const q=timelineQueue(lib,run)
  q.schedule(r);q.read(r)
  await q.idle()
  assert.deepEqual(q.read(r).events,events)
  assert.deepEqual(q.read(r,{passive:true}).drivePoints,drivePoints)
  assert.equal(q.summary(r).drivePoints,undefined)
  const restarted=timelineQueue(lib,run)
  assert.equal(restarted.read(r).status,'ready')
  assert.deepEqual(restarted.read(r,{passive:true}).drivePoints,drivePoints)
  assert.equal(runs,1)
  fs.appendFileSync(file,'changed')
  restarted.schedule(r)
  await restarted.idle()
  assert.equal(restarted.read(r).status,'error')
  restarted.schedule(r,true)
  await restarted.idle()
  assert.equal(restarted.read(r).status,'ready')
  assert.equal(runs,3)
})

test('既存のゲージ未保存のキャッシュを再解析せず、後から補った残量は読み直せる',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-drive-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lib=library(root),r=lib.create('clip','ready')
  r.durationMs=5000
  const file=path.join(lib.dir(r.id),'video.mp4')
  fs.writeFileSync(file,'movie')
  const {size,mtimeMs}=fs.statSync(file)
  const cache=path.join(root,'analysis'),folder=path.join(cache,r.id)
  fs.mkdirSync(folder,{recursive:true})
  const json=path.join(folder,'timeline.json')
  const old={key:[2,size,mtimeMs].join('-'),points:[[0,100,100]],events}
  fs.writeFileSync(json,JSON.stringify(old))
  let runs=0
  const queue=timelineQueue(lib,async()=>{runs++;return old},cache)
  assert.deepEqual(queue.read(r),{...old,status:'ready'})
  const drivePoints=[[0,null,6],[100,4,0]]
  fs.writeFileSync(json,JSON.stringify({...old,drivePoints}))
  assert.deepEqual(queue.read(r,{passive:true}),{...old,drivePoints,status:'ready'})
  await queue.idle()
  assert.equal(runs,0)
})

function scopedFixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-ranges-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const lib=library(root),r=lib.create('clip','ready')
  r.analysisScope='matches'
  r.durationMs=10000
  r.matches=[{id:'A',startMs:1000,endMs:2500},{id:'B',startMs:5500,endMs:8000}]
  const video=path.join(lib.dir(r.id),'video.mp4'),cache=path.join(root,'analysis')
  fs.writeFileSync(video,'movie')
  const calls=[]
  const run=async (source,range)=>{
    assert.equal(source,video)
    calls.push(range)
    const [a,b]=range
    return {points:[[0,100,100],[150,70,100],[b-a,0,100]],drivePoints:[[0,6,6],[100,5,null]],
      events:[{timeMs:100,loss:30,player:2}],markers:[{timeMs:50,kind:'punish'}],markerKinds:['punish'],markerCoverage:[100]}
  }
  return {r,video,file:path.join(cache,r.id,'timeline.json'),calls,run,queue:(builder=run)=>timelineQueue(lib,builder,cache)}
}

test('試合確定前は保留し、試合がなければ映像を解析せず空で完了する',async t=>{
  const {r,calls,queue}=scopedFixture(t)
  const q=queue()
  for(const status of ['recording','preparing','indexing']){
    const pending={...r,status}
    assert.equal(q.schedule(pending,true).status,'waiting')
    assert.equal(q.read(pending).status,'waiting')
    assert.equal(q.summary(pending).status,'waiting')
  }
  r.matches=[]
  q.schedule(r)
  await q.idle()
  assert.equal(q.read(r).status,'ready')
  assert.deepEqual(q.read(r).matchRanges,[])
  assert.deepEqual(q.read(r).points,[])
  assert.deepEqual(calls,[])
})

test('録画停止後は整理中も後の試合を表示し、未解析分の完了だけを順次反映する',async t=>{
  const {r,video,file,queue,run,calls}=scopedFixture(t)
  const local=path.dirname(path.dirname(file)),folder=liveFolder(local,r.id)
  fs.mkdirSync(folder,{recursive:true})
  r.matches.push({id:'C',startMs:8500,endMs:9900})
  r.preanalyzed=['B']
  const saved={source:identity(fs.statSync(video)),ranges:{B:[5500,8000]},
    points:[[1000,23,34],[5500,90,80],[8000,50,0]],drivePoints:[[5510,3,4]],
    events:[{timeMs:5600,loss:20,player:1}],markers:[{timeMs:5601,kind:'counter'}]}
  const save=value=>fs.writeFileSync(path.join(folder,'timeline.json'),JSON.stringify(value))
  const opts={partial:true,live:(record,movie)=>liveMeasurements(local,record,movie)}
  const q=queue()
  r.status='indexing'
  save({...saved,source:'another video'})
  assert.deepEqual(q.read(r,opts).availableRanges,[])
  save({...saved,ranges:{B:[5501,8000]}})
  assert.deepEqual(q.read(r,opts).availableRanges,[])
  save(saved)
  const first=q.read(r,{...opts,passive:true})
  assert.equal(first.status,'partial')
  assert.deepEqual(first.availableRanges,[[5500,8000]])
  assert.deepEqual(first.points,[[5500,90,80]])
  assert.deepEqual(first.drivePoints,[[5510,3,4]])
  assert.deepEqual(first.events,saved.events)
  assert.deepEqual(first.markers,saved.markers)
  assert.equal(q.read(r).status,'waiting')
  assert.equal(q.summary(r).status,'waiting')
  assert.deepEqual(calls,[])
  const blocked=Promise.withResolvers(),last=Promise.withResolvers(),started=Promise.withResolvers()
  r.status='ready'
  q.schedule(r,false,finishAnalysis(local,r,async(src,range)=>{
    if(range[0]===1000)await blocked.promise
    else{started.resolve();await last.promise}
    return run(src,range)
  }))
  const partial=q.read(r,{...opts,since:first.partialVersion})
  assert.deepEqual(partial.availableRanges,[[5500,8000]])
  assert.deepEqual(q.read(r,{...opts,since:partial.partialVersion}),{status:'unchanged'})
  blocked.resolve()
  await started.promise
  const next=q.read(r,{...opts,passive:true,since:partial.partialVersion})
  assert.deepEqual(next.availableRanges,[[1000,2500],[5500,8000]])
  assert.deepEqual(next.events.map(e=>e.timeMs),[1100,5600])
  assert.equal(q.summary(r).status,'building')
  assert.equal(savedMarkers(video,file,r).status,'waiting')
  last.resolve()
  await q.idle()
  const final=q.read(r,{...opts,since:next.partialVersion})
  assert.equal(final.status,'ready')
  assert.deepEqual(final.events.map(e=>e.timeMs),[1100,5600,8600])
  assert.deepEqual(calls,[[1000,2500],[8500,9900]])
})

test('確定試合だけを録画時刻で保存し、境界修正時は該当試合だけを測り直す',async t=>{
  const {r,video,file,calls,run,queue}=scopedFixture(t)
  const q=queue(()=>assert.fail('指定した解析処理を使う'))
  q.schedule(r,false,run)
  assert.equal(q.read(r).status,'building')
  await q.idle()
  const first=q.read(r)
  assert.deepEqual(calls,[[1000,2500],[5500,8000]])
  assert.deepEqual(first.matchRanges,calls)
  assert.deepEqual(first.points.map(p=>p[0]),[1000,1150,5500,5650])
  assert.deepEqual(first.drivePoints.map(p=>p[0]),[1000,1100,5500,5600])
  assert.deepEqual(first.events.map(e=>e.timeMs),[1100,5600])
  assert.deepEqual(first.markers.map(e=>e.timeMs),[1050,5550])
  assert.deepEqual(first.markerCoverage,[1100,5600])
  assert.deepEqual(savedMarkers(video,file,r),q.summary(r))
  const restarted=queue()
  r.matches[0].side=2
  assert.equal(restarted.read(r).status,'ready')
  r.matches[1].endMs=8500
  assert.equal(restarted.read(r,{passive:true}).status,'waiting')
  assert.equal(restarted.summary(r).status,'waiting')
  assert.equal(savedMarkers(video,file,r).status,'waiting')
  assert.equal(restarted.read(r).status,'building')
  await restarted.idle()
  assert.deepEqual(calls,[[1000,2500],[5500,8000],[5500,8500]])
  assert.deepEqual(restarted.read(r).matchRanges,[[1000,2500],[5500,8500]])
  r.matches.shift()
  restarted.schedule(r)
  await restarted.idle()
  assert.deepEqual(restarted.read(r).points.map(p=>p[0]),[5500,5650])
  assert.deepEqual(restarted.summary(r).markers.map(e=>e.timeMs),[5550])
  assert.equal(calls.length,3)
  restarted.schedule(r,true)
  await restarted.idle()
  assert.deepEqual(calls.slice(3),[[5500,8500]])
})

test('保存途中に停止しても完了済みの試合を再利用し、別動画の途中結果は破棄する',async t=>{
  for(const replaced of [false,true]){
    const {r,video,file,calls,run,queue}=scopedFixture(t)
    const q=queue((source,range)=>{
      if(range[0]===5500)throw Error('mock interruption')
      return run(source,range)
    })
    q.schedule(r)
    await q.idle()
    assert.equal(q.read(r).status,'error')
    const partial=q.read(r,{partial:true})
    assert.ok(partial.upgradeError)
    assert.deepEqual(partial.availableRanges,[[1000,2500]])
    assert.equal(savedMarkers(video,file,r).status,'waiting')
    assert.ok(fs.existsSync(file+'.parts'))
    fs.appendFileSync(file+'.parts','\n{"key":')
    if(replaced)fs.appendFileSync(video,'changed')
    const restarted=queue()
    restarted.schedule(r)
    await restarted.idle()
    assert.deepEqual(calls.slice(1),replaced?[[1000,2500],[5500,8000]]:[[5500,8000]])
    assert.deepEqual(restarted.read(r).events.map(e=>e.timeMs),[1100,5600])
    assert.equal(fs.existsSync(file+'.parts'),false)
  }
})

test('試合を追加して解析に失敗しても再試行では未完了の区間だけを解析する',async t=>{
  const {r,queue,calls,run}=scopedFixture(t)
  const q=queue()
  q.schedule(r)
  await q.idle()
  r.matches.unshift({id:'C',startMs:0,endMs:1000})
  r.matches.push({id:'D',startMs:8500,endMs:10000})
  q.schedule(r,false,(source,range)=>{
    if(range[0]===8500)throw Error('mock interruption')
    return run(source,range)
  })
  await q.idle()
  assert.equal(q.read(r).status,'error')
  assert.equal(q.summary(r).status,'error')
  q.schedule(r,true)
  await q.idle()
  assert.deepEqual(calls,[[1000,2500],[5500,8000],[0,1000],[8500,10000]])
  assert.deepEqual(q.read(r).events.map(e=>e.timeMs),[100,1100,5600,8600])
})

test('処理中に境界を修正した場合は古い解析で新しい結果を上書きしない',async t=>{
  const {r,queue,calls,run}=scopedFixture(t)
  const q=queue()
  let notify
  const started=new Promise(resolve=>{notify=resolve})
  q.schedule(r,false,async (source,range)=>{
    notify()
    return run(source,range)
  })
  await started
  r.matches[0].startMs=500
  q.schedule(r)
  await q.idle()
  assert.deepEqual(calls,[[1000,2500],[500,2500],[5500,8000]])
  assert.deepEqual(q.read(r).events.map(e=>e.timeMs),[600,5600])
})
