import test from 'node:test'
import assert from 'node:assert/strict'
import {resumeReview} from '../web/timeline.js'

const latest={id:'new',status:'ready',durationMs:90000,matches:[{startMs:8000}]}
const older={id:'old',status:'ready',durationMs:60000,matches:[{startMs:2000}]}
const indexing={id:'indexing',status:'indexing',durationMs:32000,matches:[]}
const entries=[latest,older]

test('最新の録画より前回の再生位置を優先し、短縮された動画は末尾で止める',()=>{
  for(const timeMs of [0,57998,60000,71000]){
    assert.deepEqual(resumeReview(entries,{id:'old',timeMs}),{id:'old',timeMs:Math.min(60000,timeMs)})
  }
})

test('保存位置が無効なときや録画が消えたときは最新の再生可能な録画の第1試合を選ぶ',()=>{
  const invalid=[-1,0.5,'12',Number.MAX_SAFE_INTEGER+1,null].map(timeMs=>({id:'old',timeMs}))
  const busy={id:'busy',status:'preparing',durationMs:8000}
  for(const saved of [undefined,null,{},...invalid,{id:'deleted',timeMs:0},{id:'busy',timeMs:55}]){
    assert.deepEqual(resumeReview([busy,...entries],saved),{id:'new',timeMs:8000})
  }
})

test('試合を整理中の録画も途中から開け、試合がなければ録画の先頭に戻る',()=>{
  assert.deepEqual(resumeReview([latest,indexing],{id:'indexing',timeMs:127}),{id:'indexing',timeMs:127})
  assert.deepEqual(resumeReview([indexing,older],null),{id:'indexing',timeMs:0})
})

test('再生できる録画がなければ復帰先を返さない',()=>{
  const unavailable=['recording','uploading','preparing','error'].map(status=>({...latest,status}))
  const invalid=[0,-1,'30',2.5,Number.MAX_SAFE_INTEGER+1].map(durationMs=>({...latest,durationMs}))
  assert.equal(resumeReview([],null),null)
  assert.equal(resumeReview([...unavailable,...invalid],{id:'new',timeMs:1}),null)
})
