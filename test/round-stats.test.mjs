import test from 'node:test'
import assert from 'node:assert/strict'
import {roundStats} from '../web/combo.js'

const match={startMs:1000,endMs:12000,rounds:[1000,8000],p1:'ケン',p2:'本田'}
const record={matches:[match]}
const hit=(timeMs,player,loss,info={})=>({timeMs,player,loss,...info})
const marker=(timeMs,player,kind)=>({timeMs,player,kind})
const stats=(data,index=0)=>roundStats(record,data,match,index)

test('ラウンド内の攻撃を時刻順に集計し、最後のヒットまでの技名とダメージを残す',()=>{
  const data={
    points:[[950,100,100],[1300,92,100],[2300,80,100],[2500,78,100],[3200,78,93],[8400,100,92]],
    events:[hit(1300,2,8,{move:'小技①'}),hit(2100,2,0,{sa:1}),
      hit(2300,2,12,{move:'頭突き',joined:true}),hit(2500,2,2,{joined:false}),
      hit(3200,1,7),hit(8400,1,8,{joined:true})]
  }
  const original=structuredClone(data)
  const {points,combos,players,startMs,endMs}=stats(data)
  assert.equal(startMs,1000)
  assert.equal(endMs,8000)
  assert.deepEqual(points[0],[1000,100,100])
  assert.deepEqual(combos.map(c=>[c.player,c.startMs,c.endMs,c.loss,c.hits]),[
    [2,1300,2300,20,2],[2,2500,2500,2,1],[1,3200,3200,7,1]])
  assert.equal(combos[0].starter,'小技')
  assert.equal(combos[0].finisher,'頭突き')
  assert.deepEqual(players.map(s=>s.total),[7,22])
  assert.deepEqual(players.map(s=>s.hp),[null,null])
  assert.equal(stats(data,1).combos[0].loss,8)
  assert.deepEqual(data,original)
})

test('KO時のHPと遅れて出る表示を残し、ゲージのリセットを次のラウンドに分離する',()=>{
  const data={
    points:[[1000,100,100],[4200,100,0],[4500,100,null],[4600,100,0],[7900,100,100],[8200,96,100]],
    events:[hit(4200,1,100),hit(4600,2,5),hit(8200,2,4)],
    markers:[marker(900,2,'burnout'),marker(4100,2,'burnout'),marker(4267,1,'counter'),
      marker(7950,2,'throwEscape'),marker(8000,2,'punish')],
    markerCoverage:[2000,8300],markerKinds:['counter','burnout','punish','throwEscape']
  }
  const {points,players,combos}=stats(data)
  assert.deepEqual(points,[[1000,100,100],[4200,100,0]])
  assert.equal(combos.length,1)
  assert.deepEqual(players,[
    {hp:100,total:100,burnout:[],punish:[],counter:[4267],throwEscape:[]},
    {hp:0,total:0,burnout:[4100],punish:[],counter:[],throwEscape:[]}
  ])
  assert.deepEqual(stats(data,1).players[1].punish,[8000])
  assert.equal(stats(data,1).endMs,12000)
})

test('手動確認済みの区間と技名を維持し、トレモの時刻は含めない',()=>{
  const data={
    points:[[1100,90,100],[2100,85,100],[5200,75,100]],
    events:[hit(1100,2,10),hit(2100,2,5),hit(5200,2,10)],
    context:{trainingUntilMs:2000,combos:[{player:2,startMs:2000,endMs:5300,starter:'中足',finisher:'頭突き'}]}
  }
  const {combos,points}=stats(data)
  assert.equal(points.length,2)
  assert.deepEqual(combos,[{player:2,startMs:2100,endMs:5200,loss:15,hits:2,reviewed:true,
    starter:'中足',starterSource:'review',finisher:'頭突き',finisherSource:'review'}])
})

test('未検出と未判定を分け、欠落したラウンドやHPを補完しない',()=>{
  assert.equal(stats(null,2),null)
  assert.deepEqual(stats(null).combos,[])
  const data={points:[[1000,100,100]],events:[],markerKinds:['counter'],markerCoverage:[8200]}
  assert.equal(stats(data).players[0].total,null)
  assert.equal(stats(data).players[0].counter,null)
  assert.equal(stats(data,1).players[0].burnout,null)
  assert.deepEqual(stats(data,1).players[0].counter,[])
  const last=stats({...data,points:[[1000,100,100],[3100,0,12],[4100,null,6],[5100,null,0]]})
  assert.deepEqual(last.players.map(p=>p.hp),[null,0])
})

test('HPの読み直しでダメージが重複しても、満タンからKOまでの差分で集計する',()=>{
  const data={points:[[1000,100,100],[2000,0,70],[3000,5,65],[4500,0,65]],
    events:[hit(2000,2,100),hit(3000,1,5),hit(4500,2,5)]}
  const result=stats(data)
  assert.deepEqual(result.players.map(p=>p.hp),[0,65])
  assert.deepEqual(result.players.map(p=>p.total),[35,100])
  assert.equal(result.combos.at(-1).endMs,4500)
})
