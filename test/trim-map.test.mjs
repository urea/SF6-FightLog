import test from 'node:test'
import assert from 'node:assert/strict'
import {mapFinalMs,mapSourceMs,remapContext,remapRecord,remapTimeline} from '../lib/compact.mjs'
const trim={ranges:[[5000,12000],[17000,22000]]}
test('timestamps in deleted ranges are unavailable, retained frames and end positions round-trip',()=>{
  assert.equal(mapSourceMs(null,123),123)
  assert.equal(mapFinalMs(undefined,123),123)
  for(const t of [0,4999,12000,16999,22001])assert.equal(mapSourceMs(trim,t),null)
  for(const [source,output] of [[5000,0],[11999,6999],[17000,7000],[19000,9000],[22000,12000]]){
    assert.equal(mapSourceMs(trim,source),output)
    assert.equal(mapFinalMs(trim,output),source)
  }
  assert.equal(mapFinalMs(trim,12001),null)
  const actual={...trim,outputStarts:[10,7015],durationMs:12035}
  assert.equal(mapSourceMs(actual,6000),1010)
  assert.equal(mapSourceMs(actual,18000),8015)
  assert.equal(mapFinalMs(actual,8015),18000)
  assert.equal(mapFinalMs(actual,12035),22000)
})

test('metadata is immutable and match ends are exclusive, notes retain their text and identifiers',()=>{
  const notes=[{id:'note',timeMs:17500,text:'8:45の場面'}]
  const record={durationMs:22000,matches:[{id:'m',startMs:6000,endMs:12000,rounds:[6000,9000]}],notes}
  const context={trainingUntilMs:4000,comments:[{noteId:'note',timeMs:17800}],
    combos:[{startMs:6000,endMs:12000,starter:'中足',player:2}]}
  const next=remapRecord(record,trim)
  assert.equal(next.durationMs,12000)
  assert.deepEqual(next.matches,[{id:'m',startMs:1000,endMs:7000,rounds:[1000,4000]}])
  assert.deepEqual(next.notes,[{id:'note',timeMs:7500,text:'8:45の場面'}])
  assert.equal(record.notes[0].timeMs,17500)
  assert.equal(record.matches[0].rounds[0],6000)
  assert.deepEqual(remapContext(context,trim),{trainingUntilMs:0,comments:[{noteId:'note',timeMs:7800}],
    combos:[{startMs:1000,endMs:7000,starter:'中足',player:2}]})
  assert.throws(()=>remapContext({combos:[{startMs:6000,endMs:18000}]},trim),/保護/)
  assert.throws(()=>remapContext({comments:[{timeMs:12000}]},trim),/保護/)
  assert.throws(()=>remapRecord({...record,notes:[{timeMs:16999}]},trim),/保護/)
  assert.throws(()=>remapRecord({...record,matches:[{...record.matches[0],endMs:17999}]},trim),/保護/)
})

test('cached events and coverage use the same map, without keeping removed training frames',()=>{
  const data={points:[[4900,100,90],[5000,100,90],[13500,100,100],[17800,10,0]],
    events:[{timeMs:5100,loss:10,player:1},{timeMs:15000,loss:5,player:2}],
    markers:[{timeMs:12000},{timeMs:17000,kind:'counter'}],markerCoverage:[100,5100,12000,17100],
    markerKinds:['counter']}
  assert.deepEqual(remapTimeline(data,trim),{points:[[0,100,90],[7800,10,0]],
    events:[{timeMs:100,loss:10,player:1}],markers:[{timeMs:7000,kind:'counter'}],
    markerCoverage:[100,7100],markerKinds:['counter']})
  assert.equal(data.points[1][0],5000)
})
