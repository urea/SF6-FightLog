import test from 'node:test'
import assert from 'node:assert/strict'
import {playbackAt,removeKoFlicker} from '../web/timeline.js'

const game={id:'match',p1:'E.HONDA',p2:'KEN',side:1,startMs:1000,endMs:12000,rounds:[1000,8000]}
const r={matches:[game,{...game,startMs:13000,endMs:17000,rounds:[13000],p1:'JP',p2:'本田',side:2}],
  notes:[{id:'note',text:'【解説】起き攻め'}]}
const data={
  points:[[900,100,100],[1100,100,90],[1600,100,85],[1900,92,85],[2100,92,80],[2300,92,null],
    [3500,92,60],[4900,92,40],[7777,92,25],[8150,100,100],[13100,100,100],[13300,90,100]],
  events:[[1100,1,10],[1600,1,5],[1900,2,8],[2100,1,5],[3500,1,20],[4900,1,20],[7777,1,15],[13300,2,10]]
    .map(([timeMs,player,loss])=>({timeMs,player,loss})),
  context:{combos:[{startMs:2000,endMs:5000,player:1}],
    comments:[{timeMs:1300,text:'いいね',noteId:'note'},{timeMs:7800,text:'次！'},{timeMs:13500,text:'別の試合'}]}
}
const read=t=>playbackAt(r,data,t)
test('映像と同じ1P・2P順、相手の最大HPで換算し過去の時刻までしか加算しない',()=>{
  assert.equal(read(1000).players[0].hp,10500)
  assert.deepEqual(read(1900).players.map(p=>p.damage),[1500,840])
  assert.deepEqual(read(1900).players.map(p=>p.hp),[9660,8500])
  assert.equal(read(1400).players[0].damage,1000)
  assert.equal(read(13300).players[1].self,true)
  assert.equal(read(13300).players[1].damage,1000)
  assert.equal(read(13300).players[1].hp,10500)
})
test('長いSA区間は個別指定で集約し、手前の攻防を足さない',()=>{
  assert.equal(read(4900).players[0].damage,4500)
  assert.equal(read(3700).players[0].damage,2500)
  assert.equal(read(2100).players[0].damage,500)
  assert.equal(playbackAt(r,{...data,context:{}},4900).players[0].damage,2000)
  assert.equal(read(6500).players[1].damage,null)
})
test('試合の空白・ラウンド境界・読み取り不能時に古い数値を持ち越さない',()=>{
  assert.equal(read(12000),null)
  assert.equal(read(2400).players[1].hp,8000)
  assert.equal(read(3000).players[1].hp,null)
  assert.equal(read(8000).players[1].hp,null)
  assert.equal(read(8000).players[0].damage,null)
  assert.equal(read(8150).players[1].hp,10000)
  assert.equal(playbackAt(r,null,1000),null)
})
test('一言は元動画の時刻で再現でき、次の試合、次のラウンド、削除された解説を混ぜない',()=>{
  assert.equal(read(1299).active,null)
  assert.equal(read(1300).note.id,'note')
  assert.equal(read(5799).active.text,'いいね')
  assert.equal(read(5800).active,null)
  assert.equal(read(6000).previous.timeMs,1300)
  assert.equal(read(6000).next.timeMs,7800)
  assert.equal(read(8000).active,null)
  assert.equal(read(8000).next,undefined)
  assert.equal(read(13500).previous,undefined)
  assert.equal(playbackAt({...r,notes:[]},data,1400).active,null)
})
test('KO演出の一時的なHP再増加を消すが、実際の次ラウンドと元データを保つ',()=>{
  const clips={points:[[1000,11,57],[1200,0,57],[2400,39,null],[2700,0,57],[3000,100,100],[3700,0,100]],
    events:[1200,2700,3700].map(timeMs=>({timeMs,player:2,loss:11}))}
  const cleaned=removeKoFlicker(clips)
  assert.equal(cleaned.points[2][1],0)
  assert.equal(clips.points[2][1],39)
  assert.deepEqual(cleaned.events.map(e=>e.timeMs),[1200,3700])
  assert.equal(cleaned.points[4][1],100)
})

test('同じラウンド内で反撃して倒している側をHP 0と断定しない',()=>{
  const clip={points:[[1000,20,19],[1200,0,19],[2100,null,19],[3400,null,0],[8000,100,100],[8300,0,100]],
    events:[{timeMs:1200,player:2,loss:20},{timeMs:3400,player:1,loss:19},{timeMs:8300,player:2,loss:100}]}
  const view=t=>playbackAt(r,clip,t).players
  assert.equal(view(1200)[0].low,true)
  assert.equal(view(1200)[0].hp,null)
  assert.equal(view(3500)[0].low,true)
  assert.equal(view(3500)[1].hp,0)
  assert.equal(view(8300)[0].hp,0)
})
