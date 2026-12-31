import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {review} from '../scripts/review.mjs'
import {saveReview} from '../scripts/save-review.mjs'
import {library} from '../lib/library.mjs'
import {remapRecord} from '../lib/compact.mjs'
import {partPosition,savedTime,resumeReview} from '../web/timeline.js'

function fixture(t){
  const base=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(base,{recursive:true})
  const root=fs.mkdtempSync(path.join(fs.realpathSync(base),'review-live-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(root))===fs.realpathSync(base)&&path.basename(root).startsWith('review-live-'))
      fs.rmSync(root,{recursive:true})
  })
  const lib=library(root),r=lib.create('試合','recording',new Date(2026,11,18,23,59,57).getTime())
  r.durationMs=7500
  r.matches=[{id:'m1',startMs:5000,endMs:7500,rounds:[5000],p1:'JP',p2:'E.HONDA',side:2,result:'win'}]
  r.liveParts=[{id:'m1',offsetMs:4000,done:true}]
  lib.save(r)
  const dir=path.join(root,'_local','live',r.id)
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,'m1.mp4')
  const point={id:r.id,source:true,paused:true,timeMs:5500,matchId:'m1',updatedAt:new Date().toISOString()}
  fs.writeFileSync(path.join(root,'current.json'),JSON.stringify(point))
  fs.writeFileSync(path.join(root,'_local','mobile-current.json'),JSON.stringify({
    positions:[{...point,device:'ab0123cd',expires:Date.now()+60000,origin:'http://127.0.0.1:4291'}]
  }))
  return {r,lib,file,dir,run:(...args)=>review(args,root)}
}

test('録画中の相談画像は部分動画から切り出し、元の通し時刻で保存する',t=>{
  const {r,run,file}=fixture(t)
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=256x144:rate=30:duration=4',
    '-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const result=run('extract',r.id,'5500','7000','--count','3')
  assert.equal(result.frames.length,3)
  assert.equal(result.matchId,'m1')
  assert.equal(result.frames[0].timeMs,5500)
  assert.ok(result.url.endsWith('#source/'+r.id+'/5500'))
  assert.throws(()=>run('extract',r.id,'4990','5500'),/1試合/)
  assert.throws(()=>run('extract',r.id,'6000','7700'),/1試合/)
  assert.throws(()=>run('extract',r.id,'6000','6500','--match','m2'),/試合ID/)
})
test('録画中の時刻リンクとスマホの相談位置はトレモ除去後も同じ試合・実時刻を指す',async t=>{
  const {r,lib,file,dir,run}=fixture(t)
  fs.writeFileSync(file,'preview')
  fs.writeFileSync(path.join(dir,'timeline.json'),JSON.stringify({markerKinds:['burnout'],markerCoverage:[5700],
    markers:[{kind:'burnout',timeMs:5800,player:2}]}))
  const send=async(url,options)=>{
    const route=new URL(url).pathname
    if(route==='/api/init')return Response.json({token:'test',sandbox:true})
    if(route==='/api/detail')return Response.json(lib.read(r.id))
    return Response.json(lib.edit(JSON.parse(options.body)))
  }
  const save=ms=>saveReview(r.id,ms,'攻防を再確認',true,false,send)
  await assert.rejects(save('3000'),/確定した試合/)
  const link=await save('5500')
  assert.ok(link.includes('#source/'+r.id+'/5500/note/'))
  assert.equal(run('search','--text','攻防').matches[0].notes[0].url.split('#')[1],link.split('#')[1])
  assert.equal(run('search','--event','burnout').matches[0].candidates[0].timeMs,5800)
  assert.ok(run('current','--mobile').mobileUrl.endsWith('#source/'+r.id+'/5500'))
  const at=run('list').matches[0].at
  const pending=lib.read(r.id)
  pending.liveParts[0].done=false
  pending.status='preparing'
  lib.save(pending)
  assert.equal(run('search','--event','burnout').untested,1)
  const trim={ranges:[[4000,7500]],durationMs:3500}
  const final=remapRecord(pending,trim)
  delete final.liveParts
  lib.save({...final,status:'ready',durationMs:3500,trim})
  fs.writeFileSync(path.join(lib.dir(r.id),'video.mp4'),'final')
  for(const args of [[],['--mobile']]){
    const p=run('current',...args)
    assert.equal(p.match.matchId,'m1')
    assert.equal(p.timeMs,1500)
    assert.ok(p.url.endsWith('#view/'+r.id+'/1500'))
  }
  assert.equal(run('list').matches[0].at,at)
  assert.equal(run('search','--text','攻防').matches[0].at,at)
  const savedLink=await saveReview(r.id,'5500','停止をまたいだ相談',true,false,send,true)
  assert.ok(savedLink.includes('#view/'+r.id+'/1500/note/'))
  assert.equal(lib.read(r.id).notes.at(-1).timeMs,1500)
})

test('振り返りの試合別再生位置と再開リンクはトレモ除去後に一度だけ変換する',()=>{
  const r={id:'r',status:'recording',durationMs:50000,
    liveParts:[{id:'a',offsetMs:0},{id:'b',offsetMs:30500}],
    matches:[{id:'a',startMs:1000,endMs:21000},{id:'b',startMs:32000,endMs:50000}]}
  assert.equal(partPosition(r,0).ms,1000)
  assert.equal(partPosition(r,24000).ms,20999)
  const p=partPosition(r,36000)
  assert.equal(p.m.id,'b')
  assert.equal(p.ms-p.offset,5500)
  const bookmark={id:'r',source:true,timeMs:36000}
  assert.deepEqual(resumeReview([r],bookmark),bookmark)
  const trim={ranges:[[0,22000],[30000,50000]],outputStarts:[0,22031],durationMs:42031}
  const final={...r,status:'ready',liveParts:undefined,durationMs:42031,trim}
  assert.deepEqual(resumeReview([final],bookmark),bookmark)
  assert.equal(savedTime(trim,bookmark.timeMs),28031)
  assert.equal(savedTime(trim,25000),null)
  assert.equal(savedTime(null,36000),36000)
})
