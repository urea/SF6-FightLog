import test from 'node:test'
import assert from 'node:assert/strict'
import {comboAt,moveLabel} from '../web/combo.js'

const record={matches:[{startMs:1000,endMs:12000,rounds:[1000,8000],p1:'ケン',p2:'本田'}]}
const hit=(timeMs,player,loss,info={})=>({timeMs,player,loss,...info})
const data={
  points:[[900,100,100],[1200,96,100],[1600,92,100],[2400,80,100],[2800,74,100],[3100,74,93]],
  events:[hit(1200,2,4,{move:'小技①'}),hit(1600,2,4,{move:'小技②'}),
    hit(2400,2,12,{move:'頭突き',joined:true}),hit(2800,2,6,{joined:false}),
    hit(3100,1,7,{move:'中足',fighter:'KEN'}),hit(3300,1,0,{sa:1}),
    hit(4320,1,10,{saCandidate:1,joined:true})]
}

test('HITS表示で700msを超えてもつなぐ。新しいカウンターは分け、時刻を戻せる',()=>{
  assert.deepEqual(comboAt(record,data,2400,2),{startMs:1200,endMs:2400,player:2,
    loss:20,hits:3,starter:'小技',starterSource:'sample',finisher:'頭突き',finisherSource:'sample',reviewed:false})
  assert.equal(comboAt(record,data,2800,2).loss,6)
  assert.equal(comboAt(record,data,1300,2).finisher,'')
  assert.equal(comboAt(record,data,2100,2).loss,8)
  assert.equal(comboAt(record,data,7500,2),null)
})

test('SAゲージと技資料を照合した名前は候補のまま、本人の訂正と不明キャラを区別',()=>{
  const dictionary={KEN:{SA1:'龍尾烈脚'}}
  const inferred=comboAt(record,{...data,superNames:dictionary},4320,1)
  assert.equal(inferred.finisher,'SA1 龍尾烈脚')
  assert.equal(inferred.finisherSource,'meter')
  assert.deepEqual(moveLabel({saCandidate:1},'未確定',undefined,dictionary),['SA1','meter'])
  assert.deepEqual(moveLabel({saCandidate:1},'ケン','ユーザーの補足',dictionary),['ユーザーの補足','review'])
  assert.deepEqual(moveLabel({saCandidate:1},'ケン','',dictionary),['','review'])
})

test('技の見本を攻撃側のキャラで限定し、SA消費だけで技名やダメージを付けない',()=>{
  assert.deepEqual(moveLabel({move:'頭突き'},'ケン'),['',''])
  assert.deepEqual(moveLabel({move:'頭突き'},''),['',''])
  assert.deepEqual(moveLabel({move:'中足',fighter:'KEN'},'本田'),['',''])
  assert.deepEqual(moveLabel({move:'中足',fighter:'KEN'},'ケン'),['中足','sample'])
  assert.deepEqual(moveLabel({sa:1},'ケン'),['',''])
  assert.equal(comboAt(record,data,4200,1).loss,7)
  assert.equal(comboAt(record,data,4200,1).finisher,'')
  assert.deepEqual(comboAt(record,data,4320,1),{startMs:3100,endMs:4320,player:1,
    loss:17,hits:2,starter:'中足',starterSource:'sample',finisher:'SA1',finisherSource:'meter',reviewed:false})
})

test('既存の手動区間と片側だけの技名補正を維持。最後のヒット前に締めを出さない',()=>{
  const window={startMs:1200,endMs:2801,player:2,finisher:'百貫落とし'}
  const view=t=>comboAt(record,{...data,context:{combos:[window]}},t,2)
  assert.equal(view(2400).finisher,'')
  assert.equal(view(2400).loss,20)
  assert.deepEqual(view(2800),{startMs:1200,endMs:2800,player:2,
    loss:26,hits:4,starter:'小技',starterSource:'sample',finisher:'百貫落とし',finisherSource:'review',reviewed:true})
  window.starter=''
  assert.equal(view(2800).starter,'')
  assert.equal(view(2800).starterSource,'review')
  window.endMs=2800
  assert.equal(view(2800).reviewed,false)
  assert.equal(view(2800).loss,6)
})

test('ラウンド・相手の反撃・試合外・トレモを越えず、KO時は残HPを上限にする',()=>{
  const d={points:[[1000,10,90],[1200,5,90],[1500,5,80],[1600,0,80]],
    events:[hit(1200,2,5),hit(1500,1,10),hit(1600,2,10,{joined:true}),hit(7700,1,9),hit(8200,1,11,{joined:true})]}
  assert.equal(comboAt(record,d,1600,2).loss,5)
  assert.equal(comboAt(record,d,1600,2).hits,1)
  assert.equal(comboAt(record,d,8000,1),null)
  assert.equal(comboAt(record,d,8200,1).loss,11)
  assert.equal(comboAt(record,d,12000,1),null)
  assert.equal(comboAt(record,{...d,context:{trainingUntilMs:1600}},1500,1),null)
  assert.equal(comboAt(record,null,1500,1),null)
})

test('旧形式は従来の700ms。試合判定前の録画ではcontextのキャラを使う',()=>{
  const old={points:[],events:[hit(100,2,4),hit(800,2,6,{move:'頭突き'}),hit(1501,2,12)],
    context:{fighters:['ケン','本田']}}
  assert.equal(comboAt({},old,1300,2).loss,10)
  assert.equal(comboAt({},old,1300,2).finisher,'頭突き')
  assert.equal(comboAt({},old,1501,2).loss,12)
})
