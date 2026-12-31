import test from 'node:test'
import assert from 'node:assert/strict'
import {createTimeline,timelineMatch,reviewMatch,currentReview,playbackAt,measurementPending} from '../web/timeline.js'

const a={id:'A',startMs:1000,endMs:5000,rounds:[1000,3000],side:2,p1:'KEN',p2:'E.HONDA'}
const b={id:'B',startMs:7000,endMs:9000,rounds:[7000],side:1,p1:'E.HONDA',p2:'JP'}
const c={id:'C',startMs:9000,endMs:11000,rounds:[9000],side:0}
const matches=[a,b,c]

test('相談記録の強調は場面や一言に合わせて移り、前の場面の一言が残っていてもシーク先を優先する',()=>{
  const whole={id:'w',matchId:'A',overview:true,timeMs:1000}
  const first={id:'1',matchId:'A',timeMs:1500}
  const second={id:'2',matchId:'A',timeMs:2200}
  const rows=[whole,first,second]
  const cue={noteId:'1',timeMs:1700}
  assert.equal(currentReview(rows,a,1000),undefined)
  assert.equal(currentReview(rows,a,1300,{noteId:'w',timeMs:1200}),whole)
  assert.equal(currentReview(rows,a,1500),first)
  assert.equal(currentReview(rows,a,2199,cue),first)
  assert.equal(currentReview(rows,a,2200,cue),second)
  assert.equal(currentReview(rows,a,2500,{noteId:'1',timeMs:2400}),first)
  assert.equal(currentReview(rows,a,3000),undefined)
  assert.equal(currentReview(rows,undefined,5000),undefined)
  assert.equal(currentReview(rows,b,7000),undefined)
})

test('一言や試合情報のない録画も場面の開始から4.5秒だけ強調する',()=>{
  const scene={id:'1',matchId:null,timeMs:500}
  assert.equal(currentReview([scene],undefined,499),undefined)
  assert.equal(currentReview([scene],undefined,500),scene)
  assert.equal(currentReview([scene],undefined,4999),scene)
  assert.equal(currentReview([scene],undefined,5000),undefined)
})

test('相談記録は該当する試合に絞り、同時刻の録画全体の総評や試合外の記録は分ける',()=>{
  const match=(timeMs,text)=>reviewMatch(matches,{timeMs,text})
  assert.equal(match(1000,'【試合全体】第1試合 ケン'),'A')
  assert.equal(match(1000,'【試合全体】7試合総評｜振り返り'),null)
  assert.equal(match(5000,'【解説】試合の合間'),null)
  assert.equal(match(8999,'【解説】頭突き'),'B')
  assert.equal(match(9000,'【解説】開幕'),'C')
})

test('試合の境界とラウンド位置で、録画時刻から1試合を選ぶ',()=>{
  assert.equal(timelineMatch(matches,1000),a)
  assert.equal(timelineMatch(matches,3000),a)
  assert.equal(timelineMatch(matches,7000),b)
  assert.equal(timelineMatch(matches,8999),b)
  assert.equal(timelineMatch(matches,9000),c)
})

test('未整理の録画だけ全体を使い、試合のない区間では最寄りの試合を選ぶ',()=>{
  assert.equal(timelineMatch([],1500),undefined)
  assert.equal(timelineMatch(matches,0),a)
  assert.equal(timelineMatch(matches,5000),a)
  assert.equal(timelineMatch(matches,6000),a)
  assert.equal(timelineMatch(matches,6001),b)
  assert.equal(timelineMatch(matches,12000),c)
})

const recording={id:'clip',durationMs:12000,matches,notes:[]}
const ready={status:'ready',events:[],points:[]}
const flush=()=>new Promise(resolve=>setImmediate(resolve))

test('終了後は未解析の試合だけ待ち、進捗が同じ間は表示を作り直さない',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const urls=[],views=[]
  const part={status:'partial',partialVersion:'v1',availableRanges:[[7000,9000]],events:[],points:[[7000,66,77]]}
  const responses=[ready,part,{status:'unchanged'},ready]
  const timeline=createTimeline({request:async url=>{urls.push(url);return responses.shift()},onReady:d=>views.push(d)})
  const r={...recording,analysisScope:'matches',status:'indexing'}
  timeline.set({...r,status:'recording',liveParts:[{id:'B',done:true}]})
  await flush()
  timeline.set(r)
  await flush()
  assert.equal(measurementPending(r,timeline.data,a),true)
  assert.equal(measurementPending(r,timeline.data,b),false)
  assert.equal(playbackAt(r,timeline.data,1100),null)
  assert.equal(playbackAt(r,timeline.data,7050).players[1].percent,77)
  t.mock.timers.tick(3000)
  await flush()
  assert.equal(views.length,2)
  assert.equal(urls[2],'/api/timeline?id=clip&partial=1&since=v1')
  t.mock.timers.tick(3000)
  await flush()
  assert.equal(measurementPending(r,timeline.data,a),false)
  assert.equal(views.length,3)
  t.mock.timers.tick(6000)
  assert.equal(urls.length,4)
})

test('試合単位の解析は試合の追加・時刻変更時に再取得し、名前の修正では再取得しない',async()=>{
  const record={...recording,analysisScope:'matches',status:'ready'}
  let calls=0
  const timeline=createTimeline({request:async()=>{calls++;return ready}})
  timeline.set(record)
  timeline.set({...record,matches:[{...a,opponent:'相手'},b,c]})
  assert.equal(calls,1)
  timeline.set({...record,matches:[{...a,endMs:4500},b,c]})
  timeline.set({...record,matches:[a,b]})
  timeline.set(record)
  await flush()
  assert.equal(calls,4)
  timeline.clear()
})

test('画面部品なしで解析データを取得し、相談が追加されたら一言コメントを読み直す',async()=>{
  const urls=[]
  const updated={...ready,context:{comments:[{noteId:'review',timeMs:1400,text:'頭突き'}]}}
  let loaded=0
  const timeline=createTimeline({
    request:async url=>{urls.push(url);return urls.length===1?ready:updated},
    onReady:()=>loaded++
  })
  timeline.set(recording)
  await flush()
  assert.deepEqual(timeline.data,ready)
  timeline.set({...recording,notes:[{id:'review',text:'【解説】頭突き'}]})
  await flush()
  assert.deepEqual(urls,['/api/timeline?id=clip','/api/timeline?id=clip'])
  assert.equal(loaded,2)
  assert.deepEqual(timeline.data,updated)
  timeline.clear()
  assert.equal(timeline.data,null)
})

test('録画の切り替えやクリア後に届いた古い応答は反映しない',async()=>{
  const old=Promise.withResolvers(),pending=Promise.withResolvers()
  const requests=[old.promise,Promise.resolve(ready),pending.promise]
  const calls=[]
  const timeline=createTimeline({
    request:()=>requests.shift(),onReady:()=>calls.push('ready'),onError:()=>calls.push('error')
  })
  timeline.set(recording)
  timeline.set({...recording,id:'next'})
  await flush()
  old.resolve({...ready,points:[[0,100,100]]})
  await flush()
  assert.deepEqual(timeline.data,ready)
  timeline.set(recording)
  timeline.clear()
  pending.resolve(ready)
  await flush()
  assert.equal(timeline.data,null)
  assert.deepEqual(calls,['ready'])
})

test('取得失敗時はデータを表示せずエラーを通知する',async()=>{
  const error=new Error('取得失敗')
  const calls=[]
  const timeline=createTimeline({
    request:async()=>{throw error},onError:err=>calls.push(err),onReady:()=>calls.push('ready')
  })
  timeline.set(recording)
  await flush()
  assert.deepEqual(calls,[error])
  assert.equal(timeline.data,null)
})
