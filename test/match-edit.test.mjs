import test from 'node:test'
import assert from 'node:assert/strict'
import {normalize} from '../lib/library.mjs'
import {editMatches} from '../lib/match-edit.mjs'

const record={durationMs:12000,matches:normalize([
  {id:'a',startMs:1000,endMs:5000,rounds:[2000,4000],side:1,result:'win',p1:'本田',p2:'JP'},
  {id:'b',startMs:6000,endMs:9500,rounds:[7000],side:2,result:'loss'}
],12000),notes:[{timeMs:6200,text:'相談記録'}]}
const update=changes=>editMatches(record,{type:'update',matchId:'a',changes})[0]

test('自分側の変更で勝敗は反転し、明示した勝敗があれば優先する',()=>{
  const before=structuredClone(record)
  assert.equal(update({side:2}).result,'loss')
  assert.equal(update({side:2,result:'win'}).result,'win')
  assert.equal(update({side:0}).result,'')
  assert.deepEqual(update({startMs:500,opponent:'A',mr:1450}),
    {...record.matches[0],startMs:500,rounds:[500,2000,4000],opponent:'A',mr:'1450'})
  assert.deepEqual(record,before)
})

test('空き区間に追加してから削除しても他の試合と元の記録を変えない',()=>{
  const before=structuredClone(record)
  const matches=editMatches(record,{type:'add',changes:{startMs:5000,endMs:6000}})
  assert.deepEqual(matches[1].rounds,[5000])
  assert.ok(matches[1].id)
  assert.deepEqual(editMatches({...record,matches},{type:'remove',matchId:matches[1].id}),record.matches)
  assert.deepEqual(record,before)
})

test('分割・結合はラウンド開始位置を保ち勝敗を未確定にする',()=>{
  const matches=editMatches(record,{type:'split',matchId:'a',timeMs:3000})
  const [first,second]=matches
  assert.equal(first.id,'a')
  assert.notEqual(first.id,second.id)
  assert.deepEqual(first.rounds,[1000,2000])
  assert.deepEqual(second.rounds,[3000,4000])
  assert.equal(first.result,'')
  assert.equal(second.result,'')
  const [merged]=editMatches(record,{type:'merge',matchId:'a',nextId:'b'})
  assert.deepEqual(merged,{...record.matches[0],endMs:9500,rounds:[1000,2000,4000,6000,7000],result:''})
})

test('誤ったID・未知の操作や項目・範囲外・重複は拒否する',()=>{
  for(const op of [
    {type:'remove',matchId:'missing'},{type:'merge',matchId:'a',nextId:'a'},
    {type:'merge',matchId:'b'},{type:'unknown',matchId:'a'},
    {type:'split',matchId:'a',timeMs:1000},{type:'split',matchId:'a',timeMs:5000},
    {type:'add',changes:{startMs:4000,endMs:5500}}
  ])assert.throws(()=>editMatches(record,op))
  for(const changes of [{id:'c'},{notes:[]},{side:3},{result:'x'},{rounds:[5000]},{endMs:6001}]){
    assert.throws(()=>update(changes))
  }
})
