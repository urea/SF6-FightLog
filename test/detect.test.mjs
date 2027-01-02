import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync, rmSync, realpathSync, statSync, utimesSync, existsSync, writeFileSync,
  readFileSync, readdirSync, renameSync, copyFileSync, appendFileSync
} from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { detect, readBars, roundTracker, groupRounds, trainingTimer } from '../lib/detect.mjs'
import { resultForSide } from '../lib/detect-result.mjs'
import { thumbnails, stampLiveThumbnail, ensurePoster } from '../lib/thumbs.mjs'
import { evaluateRecording } from './identity-eval.mjs'

function fixture(t) {
  const tmp = realpathSync(tmpdir())
  const dir = mkdtempSync(join(tmp,'fightlog-detect-'))
  t.after(()=>{
    if (dirname(realpathSync(dir))===tmp) rmSync(dir,{recursive:true,force:true})
  })
  return join(dir,'連戦.mp4')
}

test('winners are stored by screen side even if the player has no YOU tag',()=>{
  const rounds=[2,1,2].map((winner,i)=>({winner,start:i*30000,last:i*30000+28000,side:0}))
  const [match]=groupRounds(rounds,90000)
  assert.deepEqual(match.roundWinners,[2,1,2])
  assert.equal(match.result,'')
  assert.equal(resultForSide(1,match.roundWinners),'loss')
  assert.equal(resultForSide(2,match.roundWinners),'win')
  assert.equal(resultForSide(2,[2,0]),'')
  assert.equal(resultForSide(2,[2,1,0]),'')
  assert.equal(resultForSide(1,[1,0,1]),'win')
  assert.equal(resultForSide(1,[2,2,1]),'')
})

test('no index for blank or uniformly tinted video',()=>{
  for (const color of [[0,0,0],[34,66,200],[252,230,80]]) {
    assert.equal(readBars(Buffer.alloc(1600*96*3,Buffer.from(color))),null)
  }
})

test('offline evaluation never updates the saved record, video or consultation',async t=>{
  const dir=dirname(fixture(t)),id=basename(dir)
  const file=join(dir,'video.mp4'),data=join(dir,'record.json')
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=320x180:r=2:d=2',
    '-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const before=JSON.stringify({id,status:'ready',durationMs:2000,file:'video.mp4',manual:true,
    matches:[],notes:[{timeMs:100,text:'テスト相談'}]})
  writeFileSync(data,before)
  const video=readFileSync(file)
  const stats=await evaluateRecording(id,dirname(dir))
  assert.equal(stats.detected,0)
  assert.equal(stats.manuallyEdited,true)
  assert.deepEqual(readFileSync(file),video)
  assert.equal(readFileSync(data,'utf8'),before)
  assert.deepEqual(readdirSync(dir).sort(),['record.json','video.mp4'])
})

test('one noisy frame and a missing HUD during a super do not end the round',()=>{
  const t = roundTracker()
  const push = (ms,left,right)=>t.observe(ms,left==null?null:{left,right})
  push(0,1,1); push(500,1,1); push(1000,.65,.8)
  push(1500,1,1); push(2000,.55,.8)
  push(2500)
  push(15000,.12,.8); push(15500,0,.8)
  push(16000,1,1); push(16500,1,1); push(17000,.9,.75)
  const rounds = t.finish()
  assert.deepEqual(rounds.map(r=>r.start),[0,16000])
  assert.equal(rounds[0].winner,0,'a single zero does not prove KO')
})

test('an obscured bar during FIGHT does not split off a phantom first round',()=>{
  const tracker=roundTracker()
  for(const [i,left] of [1,1,.08,1,1,1,1,1,1,1,1,.7,.55,0,0].entries())
    tracker.observe(i*500,{left,right:1})
  const rounds=tracker.finish()
  assert.equal(rounds.length,1)
  assert.equal(rounds[0].start,0)
  assert.equal(rounds[0].winner,2)
})

test('遮蔽の外側に黄色が残った体力バーはゼロと読まず、読める行を探す',()=>{
  const frame=Buffer.alloc(1600*96*3)
  for(let y=55;y<94;y++)for(const x of [162,865]){
    for(let i=0;i<576;i++)frame.set([252,230,80],(y*1600+x+i)*3)
  }
  const cover=y=>frame.fill(0,(y*1600+675)*3,(y*1600+925)*3)
  cover(75)
  assert.deepEqual(readBars(frame,true),{left:1,right:1,dy:-2})
  for(let y=55;y<94;y++)cover(y)
  assert.equal(readBars(frame,true),null)
})

test('最終ラウンドの6.5秒後に両者の体力が一瞬だけ激減しても第4ラウンドを作らない',()=>{
  const t=roundTracker()
  for(const [start,winner] of [[0,1],[50000,2]]){
    t.observe(start,{left:1,right:1})
    t.observe(start+500,{left:1,right:1})
    for(let dt=1000;dt<47000;dt+=500)t.observe(start+dt,{left:.5,right:.6})
    for(const dt of [47000,47500])t.observe(start+dt,winner===1?{left:.4,right:0}:{left:0,right:.4})
  }
  for(let ms=100000;ms<106000;ms+=500)t.observe(ms,{left:1,right:1})
  t.observe(106000,null)
  t.observe(106500,{left:9/144,right:0})
  t.observe(107000,{left:1,right:1})
  t.observe(107500,{left:1,right:1})
  t.observe(108000,{left:.8,right:1})
  t.observe(109000,{left:.4,right:0})
  t.observe(109500,{left:.4,right:0})
  const matches=groupRounds(t.finish(),111000)
  assert.deepEqual(matches.map(m=>m.rounds),[[0,50000,100000]])
  assert.deepEqual(matches[0].roundWinners,[1,2,1])
})

test('a last sliver of health wins only with repeated KO evidence',()=>{
  for(const [n,winner] of [[1,0],[2,0],[3,2]]){
    const tracker=roundTracker()
    tracker.observe(0,{left:1,right:1})
    tracker.observe(500,{left:.3,right:2/144})
    for(let i=0;i<n;i++) tracker.observe(1000+500*i,{left:0,right:2/144})
    assert.equal(tracker.finish()[0].winner,winner)
  }
})

test('体力が画素未満になってからも反撃した側をKO扱いしない',()=>{
  for(const side of [1,2]){
    const check=(sequence)=>{
      const tracker=roundTracker()
      tracker.observe(0,{left:.16,right:.18})
      for(const [i,hp] of sequence.entries()){
        tracker.observe((i+1)*500, hp===null?null:side===1?{left:0,right:hp}:{left:hp,right:0})
      }
      return tracker.finish()[0].winner
    }
    const fight=[.19,.19,.19,.19,.19,.17,.17,.12,.08,.05,.007,.007]
    assert.equal(check([...fight,0,0]),side)
    assert.equal(check([...fight,0]),0)
    assert.equal(check([...fight,0,null,0]),0)
    assert.equal(check(fight),0)
    // A single jitter in the other bar is not evidence of continued play.
    assert.equal(check([.19,.19,.18,.19,.19,.18]),3-side)
    assert.equal(check([.18,.18,.18,.18,0,0]),3-side)
  }
})

test('空のゲージが並ぶ画面だけでは試合を作らない',()=>{
  const data=Buffer.alloc(1600*96*3)
  for(let y=57;y<82;y++)for(const [start,end] of [[161,737],[861,1441]])
    for(let x=start;x<end;x++)data.set([34,66,186],(y*1600+x)*3)
  assert.equal(readBars(data),null)
  assert.deepEqual(readBars(data,true),{left:0,right:0,dy:0})
  const tracker=roundTracker()
  for(let i=0;i<8;i++)tracker.observe(i*500,readBars(data,true),data)
  assert.deepEqual(tracker.finish(),[])
})

test('the infinity timer excludes training, even between ranked matches',()=>{
  const data=Buffer.alloc(1600*96*3)
  for(let y=58;y<83;y++)for(let x=773;x<827;x++){
    if (y>=67&&y<77&&(x>=780&&x<790||x>=810&&x<820)) continue
    const k=(y*1600+x)*3
    data[k+1]=180
    data[k+2]=220
  }
  assert.equal(trainingTimer(data),true)
  const tracker=roundTracker()
  const push=(i,image)=>tracker.observe(i*500,{left:.8,right:.7,dy:0},image)
  for(let i=0;i<5;i++)push(i)
  for(let i=5;i<15;i++)push(i,data)
  for(let i=15;i<21;i++)push(i)
  const rounds=tracker.finish()
  assert.deepEqual(rounds.map(r=>r.start),[0,7500])
  assert.equal(groupRounds(rounds,11000).length,2)
  const only=roundTracker()
  for(let i=0;i<12;i++)only.observe(i*500,{left:1,right:.3,dy:0},data)
  assert.deepEqual(only.finish(),[])
  assert.equal(trainingTimer(Buffer.alloc(1600*96*3,Buffer.from([0,200,255]))),false)
})

test('a last round at the start of a recording stays separate from a quick rematch',()=>{
  const rounds=[{start:0,last:50000,winner:1,side:1},
    {start:54500,last:92500,winner:1,side:1},
    {start:95000,last:145000,winner:2,side:1},
    {start:148000,last:199000,winner:1,side:1}]
  const games=groupRounds(rounds,200000)
  assert.deepEqual(games.map(m=>m.roundWinners),[[1],[1,2,1]])
  assert.deepEqual(games.map(m=>m.result),['','win'])
})

test('same players, quick rematch, 2-1 followed by 0-2',()=>{
  const rounds = [2,1,1,2,2].map((winner,i)=>({winner,start:i*30000,last:i*30000+28500,side:1}))
  const games = groupRounds(rounds,149000)
  assert.deepEqual(games.map(g=>g.rounds),[[0,30000,60000],[90000,120000]])
  assert.deepEqual(games.map(g=>g.result),['win','loss'])
  assert.equal(games[0].endMs,90000)
  assert.equal(games[1].endMs,149000)
})

test('FFmpeg → HUD → two matches with a partial last round',async t=>{
  const file = fixture(t)
  // 3 rounds at 2 fps. Both bars refill between rounds. P2 loses
  // the first two, then the recording stops while both bars are full.
  const bars = [
    "drawbox=x=162:y=58:w=575:h=20:c=0xfce446:t=fill:enable='gte(t,1)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0xfce446:t=fill:enable='gte(t,1)'",
    "drawbox=x=863:y=58:w=576:h=20:c=0x2242c8:t=fill:enable='between(t,4,5.9)+between(t,9,10.9)'"
  ]
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=1600x900:r=2:d=14',
    '-vf',bars.join(','),'-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const progress = []
  const matches = await detect(file,14000,v=>progress.push(v))
  assert.deepEqual(matches.map(m=>m.rounds),[[1000,6000],[11000]])
  assert.deepEqual(matches.map(m=>m.roundWinners),[[1,1],[0]])
  assert.equal(matches[0].result,'','no YOU tag, no attribution')
  assert.equal(matches[1].endMs,14000)
  assert.equal(progress.at(-1),100)
})

test('JP is recognized even when OCR omits the short label', {
  skip:!existsSync('C:/Windows/Fonts/arialbd.ttf')
}, async t=>{
  const file=fixture(t)
  const filters=[
    'drawbox=x=162:y=58:w=575:h=20:c=0xfce446:t=fill',
    'drawbox=x=863:y=58:w=576:h=20:c=0xfce446:t=fill',
    "drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text=JP:fontcolor=white:x=1540:y=25:fontsize=17",
  ]
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=1600x900:r=2:d=4',
    '-vf',filters.join(','),'-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const [game]=await detect(file,4000)
  assert.equal(game.p2,'JP')
  assert.equal(game.side,0)
})

test('representative thumbnails are reusable and update after a time edit', async t=>{
  const file=fixture(t)
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=320x180:r=2:d=8',
    '-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const m={id:'m-1',startMs:0,endMs:5000}
  const [jpg]=await thumbnails(file,[m])
  assert.equal(jpg,join(dirname(file),'thumb-m-1.jpg'))
  const width=execFileSync('ffprobe',['-v','error','-show_entries','stream=width','-of','csv=p=0',jpg],{windowsHide:true})
  assert.equal(width.toString().trim(),'384')
  utimesSync(jpg,1234,1234)
  await thumbnails(file,[m])
  assert.equal(statSync(jpg).mtimeMs,1234000)
  await thumbnails(file,[{...m,startMs:1200}])
  assert.notEqual(statSync(jpg).mtimeMs,1234000)
  await assert.rejects(thumbnails(file,[{...m,id:'../m-2'}]),/試合ID/)
})

async function liveImage(file,m) {
  const jpg=join(dirname(file),'thumb-'+m.id+'.jpg')
  const poster=join(dirname(file),'poster.jpg')
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=red:size=384x216',
    '-frames:v','1',jpg],{windowsHide:true})
  const raw=readFileSync(jpg)
  await stampLiveThumbnail(file,m)
  copyFileSync(jpg,poster)
  return {jpg,poster,raw,stamped:readFileSync(jpg)}
}

function jpegBody(path) {
  const saved=readFileSync(path)
  assert.equal(saved.readUInt16BE(2),0xfffe)
  return saved.subarray(4+saved.readUInt16BE(4))
}

test('live JPEGs survive recording growth and rename without decoding video again',async t=>{
  const source=fixture(t),file=join(dirname(source),'video.mp4')
  const m={id:'live-1',startMs:200,endMs:3800}
  // A decoder would fail on this sentinel. Reuse must need only the file stat.
  writeFileSync(source,'live')
  const {jpg,poster,raw}=await liveImage(source,m)
  appendFileSync(source,'-completed')
  renameSync(source,file)
  await ensurePoster(file,4000,[m])
  await thumbnails(file,[m])
  for(const path of [jpg,poster]){
    assert.deepEqual(jpegBody(path),raw.subarray(2))
    utimesSync(path,1234,1234)
  }
  await ensurePoster(file,4000,[m])
  await thumbnails(file,[m])
  for(const path of [jpg,poster])assert.equal(statSync(path).mtimeMs,1234000)
  await assert.rejects(stampLiveThumbnail(file,{...m,id:'../wrong'}),/試合ID/)
})

test('changed, damaged, unmarked, forced or mismatched live JPEGs are regenerated',async t=>{
  const file=fixture(t)
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=blue:size=320x180:r=2:d=4',
    '-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const m={id:'match1',startMs:0,endMs:3000}
  const {jpg,poster,raw,stamped}=await liveImage(file,m)
  await thumbnails(file,[m],{force:true})
  const regenerated=jpegBody(jpg)
  assert.notDeepEqual(regenerated,raw.subarray(2))
  const damaged=Buffer.from(stamped)
  damaged[damaged.length-5]^=255 // keep the JPEG markers
  for(const [img,match] of [[stamped,{...m,endMs:2000}],[damaged,m],[raw,m]]){
    writeFileSync(jpg,img)
    await thumbnails(file,[match])
    assert.deepEqual(jpegBody(jpg),regenerated)
  }
  writeFileSync(jpg,stamped)
  const old=join(dirname(file),'before.mp4')
  renameSync(file,old)
  copyFileSync(old,file)
  await ensurePoster(file,4000,[m])
  await thumbnails(file,[m])
  for(const path of [poster,jpg])assert.deepEqual(jpegBody(path),regenerated)
})
