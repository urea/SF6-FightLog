import test from 'node:test'
import assert from 'node:assert/strict'
import {recordingGuard} from '../lib/recording-guard.mjs'

const GiB=1024**3
function fixture(extra={}){
  const s={id:'one',busy:false,now:0,bytes:10*GiB,state:{ready:true,recording:true,elapsedMs:50},
    statusCalls:0,absent:false,events:[]}
  const guard=recordingGuard({
    current:()=>s.id,busy:()=>s.busy,free:()=>s.bytes,now:()=>s.now,
    status:async()=>{s.statusCalls++;return s.state},absent:async()=>s.absent,
    stop:async id=>{s.events.push('save:'+id);s.id=''},
    interrupted:async id=>{s.events.push('interrupted:'+id);s.id=''},
    alert:(title,body,code)=>s.events.push(code),recovered:()=>s.events.push('recovered'),...extra
  })
  s.tick=async()=>{s.now+=3000;await guard.check()}
  return Object.assign(s,guard)
}
test('ブラウザなしで録画の途中停止を検出。一時的な停止信号は保留',async()=>{
  const s=fixture()
  s.state.recording=false
  await s.tick()
  s.state.recording=true
  await s.tick()
  s.state.recording=false
  await s.tick()
  assert.deepEqual(s.events,[])
  await s.tick()
  await s.tick()
  assert.deepEqual(s.events,['obs_stopped','interrupted:one'])
  assert.match(s.message(),/保存できた範囲/)
})
test('通信異常とOBS終了を区別し、動作中の別出力は操作しない',async()=>{
  const s=fixture()
  s.state={offline:true}
  await s.tick()
  assert.deepEqual(s.events,[])
  await s.tick()
  await s.tick()
  assert.deepEqual(s.events,['obs_lost'])
  s.state={ready:true,recording:true,elapsedMs:5000}
  await s.tick()
  assert.equal(s.events.at(-1),'recovered')
  s.absent=true
  s.state={unowned:true}
  await s.tick()
  await s.tick()
  assert.equal(s.id,'one')
  s.state={offline:true}
  await s.tick()
  assert.equal(s.events.at(-1),'interrupted:one')
})
test('保存先の残量確認は2 GiB未満で開始拒否、5 GiB未満で警告、1 GiB以下で停止',async()=>{
  const s=fixture()
  s.bytes=NaN
  assert.throws(s.preflight,{code:'disk_preflight'})
  s.bytes=2*GiB-1
  assert.throws(s.preflight,/2 GB/)
  s.bytes=2*GiB
  s.preflight()
  await s.tick()
  await s.tick()
  s.bytes=GiB
  await s.tick()
  await s.tick()
  assert.deepEqual(s.events,['disk_warning','disk_stop','save:one'])
})
test('容量不足による停止失敗を通知し、間隔を空けて再確認',async()=>{
  let attempts=0
  const s=fixture({stop:async()=>{attempts++;throw Error()}})
  s.bytes=GiB
  await s.tick()
  await s.tick()
  assert.deepEqual(s.events,['disk_stop','disk_stop_failed'])
  assert.equal(attempts,1)
  s.now+=15000
  await s.tick()
  assert.equal(attempts,2)
})
test('録画時間の停滞と一時停止を検知し、再開時は警告解除',async()=>{
  const s=fixture()
  for(let i=0;i<6;i++)await s.tick()
  assert.deepEqual(s.events,['obs_stalled'])
  s.state.elapsedMs+=100
  await s.tick()
  assert.equal(s.message(),'')
  s.state.paused=true
  await s.tick()
  assert.deepEqual(s.events,['obs_stalled','recovered','obs_stalled'])
})
test('監視は単一実行で、手動停止や次の録画と競合しない',async()=>{
  const gate=Promise.withResolvers()
  let calls=0
  const s=fixture({status:async()=>{calls++;return gate.promise}})
  s.bytes=1
  const first=s.tick()
  await s.tick()
  s.id='two'
  gate.resolve(s.state)
  await first
  s.busy=true
  await s.tick()
  assert.equal(calls,1)
  assert.deepEqual(s.events,[])
})
