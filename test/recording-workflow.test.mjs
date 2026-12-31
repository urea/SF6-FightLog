import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {probe} from '../lib/library.mjs'
import {timelineQueue} from '../lib/timeline.mjs'
import {fixture,startDemo,removeDemo} from '../support/demo.mjs'

function sample(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-対戦 #1-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const video=path.join(dir,'video.mp4')
  execFileSync('ffmpeg',['-nostdin','-hide_banner','-v','error',
    '-f','lavfi','-i','testsrc2=size=320x180:rate=30:duration=14',
    '-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=14',
    '-c:v','libx264','-preset','ultrafast','-g','30','-keyint_min','30','-sc_threshold','0',
    '-c:a','aac','-movflags','+faststart',video],{windowsHide:true})
  return video
}
test('解析の更新に失敗したら以前のHPを使える。別の動画になったら数値を引き継がない',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-fallback-'))
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}))
  const video=path.join(folder,'video.mp4')
  fs.writeFileSync(video,'synthetic')
  const {size,mtimeMs}=fs.statSync(video)
  const record={id:'one',durationMs:12000}
  const key=[1,size,mtimeMs].join('-')
  fs.writeFileSync(path.join(folder,'timeline.json'),JSON.stringify({key,points:[[1000,73,96]],events:[]}))
  fs.writeFileSync(path.join(folder,'timeline-context.json'),'{')
  const q=timelineQueue({dir:()=>folder},async()=>{throw Error('test error')},path.join(folder,'local'))
  q.schedule(record)
  await q.idle()
  const previous=q.read(record,{passive:true})
  assert.equal(previous.status,'ready')
  assert.deepEqual(previous.points,[[1000,73,96]])
  assert.ok(previous.contextError&&previous.upgradeError&&!previous.upgrading)
  assert.equal(q.summary(record).status,'error')
  fs.appendFileSync(video,'movie2')
  q.schedule(record)
  await q.idle()
  assert.equal(q.read(record).status,'error')
  assert.equal(q.read(record).points,undefined)
})
test('PC内の合成動画取込は自動除去設定を拒否し、元の長さと全バイトを保持して履歴と新キャッシュを生成する',async t=>{
  const input=sample(t),data=await fixture({movie:false}),server=await startDemo(data)
  t.after(async()=>{await server.stop();removeDemo(data.base)})
  const request=(p,options={})=>fetch(server.origin+p,{...options,signal:AbortSignal.timeout(12000)})
  const get=async p=>{const r=await request(p);assert.equal(r.status,200);return r.json()}
  const {token}=await get('/api/init')
  const headers={origin:server.origin,'X-FightLog':token}
  const set=await request('/api/action',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({action:'settings',settings:{autoStart:true,trim:true,encoder:'profile'},confirmTrim:true})})
  assert.equal(set.status,400)
  const bytes=fs.readFileSync(input)
  const res=await request('/import?name=demo.mp4',{method:'POST',headers,body:bytes})
  assert.equal(res.status,200)
  const {id}=await res.json()
  let r,analysis
  const until=Date.now()+45000
  do{
    await delay(175)
    r=await get('/api/detail?id='+id)
    if(r.durationMs)analysis=await get('/api/timeline?id='+id)
  }while(Date.now()<until&&!['error'].includes(r.status)&&(r.status!=='ready'||analysis?.status==='building'))
  assert.equal(r.status,'ready',r.error)
  assert.equal(analysis.status,'ready')
  assert.equal(r.durationMs,(await probe(input)).durationMs)
  assert.ok(!r.autoTrim&&!r.trim&&!r.training)
  const old=await request('/api/action',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({action:'trim',id,revision:r.revision,confirmTrim:true})})
  assert.equal(old.status,400)
  assert.equal(fs.existsSync(path.join(data.local,'analysis',id,'training.json')),false)
  assert.deepEqual(fs.readFileSync(input),bytes)
  const folder=data.lib.dir(id)
  assert.deepEqual(fs.readFileSync(path.join(folder,'video.mp4')),bytes)
  assert.ok(!fs.existsSync(path.join(folder,'timeline.json')))
  assert.ok(fs.existsSync(path.join(data.local,'analysis',id,'timeline.json')))
  assert.ok((await get('/api/history')).some(item=>item.id===id&&item.analysis.status==='ready'))
})
test('従来のHPと相談用補足を残したまま、新キャッシュを作る。閲覧だけでは作成しない',async t=>{
  const src=sample(t),folder=path.dirname(src),{size,mtimeMs}=fs.statSync(src)
  const r={id:'test',durationMs:14000}
  const old=JSON.stringify({key:[1,size,mtimeMs].join('-'),points:[[0,80,88]],events:[]})
  fs.writeFileSync(path.join(folder,'timeline.json'),old)
  fs.writeFileSync(path.join(folder,'timeline-context.json'),'{"fighters":["本田","ケン"]}')
  let runs=0
  const queue=timelineQueue({dir:()=>folder},async()=>{
    runs++
    return {points:[[0,77,88]],events:[],markers:[{kind:'punish',timeMs:400,player:2}],markerKinds:['punish'],markerCoverage:[400]}
  },path.join(folder,'cache'))
  assert.equal(queue.read(r,{passive:true}).status,'waiting')
  assert.equal(runs,0)
  queue.schedule(r)
  assert.equal(queue.read(r).upgrading,true)
  assert.deepEqual(queue.read(r).points,[[0,80,88]])
  await queue.idle()
  assert.deepEqual(queue.read(r,{passive:true}).points,[[0,77,88]])
  assert.equal(queue.summary(r).markers[0].kind,'punish')
  assert.deepEqual(queue.read(r).context.fighters,['本田','ケン'])
  assert.equal(runs,1)
  assert.equal(fs.readFileSync(path.join(folder,'timeline.json'),'utf8'),old)
})
