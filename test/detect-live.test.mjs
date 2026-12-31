import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {liveDetector,roundTracker} from '../lib/detect.mjs'

test('a single missing HUD sample during a confirmed sliver comeback preserves KO evidence across windows',()=>{
  for(const side of [1,2]){
    const read=(gap,after)=>{
      let tracker=roundTracker()
      const hud=hp=>side===1?{left:0,right:hp}:{left:hp,right:0}
      tracker.observe(0,{left:.16,right:.2})
      for(const [i,hp] of [.19,.19,.16,.12,.08].entries())tracker.observe(500+i*500,hud(hp))
      for(let j=1;j<=gap;j++)tracker.observe(2500+500*j,null)
      const t=3000+500*gap
      tracker=roundTracker(tracker.checkpoint(t))
      tracker.observe(t,hud(after))
      tracker.observe(t+500,hud(.007))
      tracker.observe(t+1000,hud(0))
      tracker.observe(t+1500,hud(0))
      return tracker.finish()[0].winner
    }
    assert.equal(read(1,.007),side)
    assert.equal(read(2,.007),0)
    assert.equal(read(1,.18),0)
  }
})

function fixture(t){
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  mkdirSync(work,{recursive:true})
  const dir=mkdtempSync(join(work,'live-hud-'))
  t.after(()=>{
    if(dirname(realpathSync(dir))===realpathSync(work))rmSync(dir,{recursive:true,force:true})
  })
  return (name,duration,filters=[],offset=0)=>{
    const file=join(dir,name+'.mp4')
    const bars=[
      'drawbox=x=162:y=58:w=575:h=20:c=0xfce446:t=fill',
      'drawbox=x=863:y=58:w=576:h=20:c=0xfce446:t=fill',
      ...filters
    ]
    execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=black:size=1600x900:r=2:d='+duration,
      '-vf',bars.join(','),'-c:v','libx264','-threads','2','-preset','ultrafast',
      ...(offset?['-output_ts_offset',String(offset)]:['-movflags','frag_keyframe+empty_moov']),file],{windowsHide:true})
    return file
  }
}

test('completed matches only, nonzero PTS, retry after bad window and idempotent replay',async t=>{
  const make=fixture(t)
  const low="drawbox=x=863:y=58:w=576:h=20:c=0x2242c8:t=fill:enable='gte(t,3)'"
  const round=make('round',5,[low]),next=make('next',2,[],20)
  const live=liveDetector()
  assert.deepEqual((await live.push(round,10_000,15_000)).matches,[])
  assert.deepEqual(live.checkpoint(),{throughMs:10000,pending:[]})
  await assert.rejects(live.push(next,17_000,19_000),/欠落/)
  assert.deepEqual((await live.push(round,15_000,20_000)).matches,[])
  assert.deepEqual(live.checkpoint(),{throughMs:10000,pending:[]})
  await assert.rejects(live.push(next+'.missing',20_000,22_000))
  const first=await live.push(next,20_000,22_000)
  assert.deepEqual(first.matches.map(m=>m.rounds),[[10_000,15_000]])
  assert.equal(first.matches[0].endMs,20_000)
  assert.deepEqual(first.matches[0].roundWinners,[1,1])
  assert.deepEqual(live.checkpoint(),{throughMs:20000,pending:[]})
  assert.deepEqual(await live.push(next,20_000,22_000),first)
  assert.deepEqual((await live.push(next,22_000,24_000)).matches,first.matches)
  assert.deepEqual((await liveDetector().push(round,10_000,15_000)).matches,[])
})

test('the infinity timer never starts a round and the live detector returns only matches',async t=>{
  const make=fixture(t)
  const training=make('training',2,[
    'drawbox=x=770:y=56:w=60:h=30:c=0x00dfff:t=fill',
    'drawbox=x=777:y=65:w=15:h=13:c=black:t=fill',
    'drawbox=x=807:y=65:w=15:h=13:c=black:t=fill'
  ])
  const round=make('round',5,["drawbox=x=863:y=58:w=576:h=20:c=0x2242c8:t=fill:enable='gte(t,3)'"])
  const live=liveDetector()
  assert.deepEqual(await live.push(training,0,2000),{matches:[]})
  assert.deepEqual(await live.push(training,2000,4000),{matches:[]})
  assert.deepEqual(live.checkpoint(),{throughMs:4000,pending:[]})
  assert.deepEqual(await live.push(round,4000,9000),{matches:[]})
  assert.deepEqual(await live.push(round,9000,14000),{matches:[]})
  const result=await live.push(training,14000,16000)
  assert.deepEqual(result.matches.map(m=>m.rounds),[[4000,9000]])
  assert.equal(result.matches[0].endMs,14000+1500) // Standard post-KO playback margin.
  assert.deepEqual(live.checkpoint(),{throughMs:16000,pending:[]})

  // Missing the first game's outcome must not discard it when the next
  // completed match is published or when the live worker is restarted.
  const partial=liveDetector()
  await partial.push(round,0,5000)
  await partial.push(training,5000,7000)
  const checkpoint=partial.checkpoint()
  assert.deepEqual(checkpoint,{throughMs:7000,pending:[[0,6500]]})
  const boundary=liveDetector()
  await boundary.push(round,0,5000)
  await boundary.push(training,5000,6000)
  await boundary.push(round,6000,6500)
  assert.deepEqual(boundary.checkpoint(),{throughMs:6000,pending:[[0,6000]]})
  for(const tracker of [partial,liveDetector(checkpoint)]){
    await tracker.push(round,7000,12000)
    await tracker.push(round,12000,17000)
    const found=await tracker.push(training,17000,19000)
    assert.deepEqual(found.matches.map(m=>m.rounds),[[7000,12000]])
    assert.deepEqual(tracker.checkpoint(),{throughMs:19000,pending:[[0,6500]]})
  }
})
