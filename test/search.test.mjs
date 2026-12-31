import {test} from 'node:test'
import assert from 'node:assert/strict'
import {searchHistory,excerpt,optionsFor,recordingSize} from '../web/search.js'
import {playbackAt,maxHP} from '../web/timeline.js'
import {createPlaylist} from '../web/playlist.js'
test('最近の録画は容量不明、0バイト、MB、GBを区別する',()=>{
  for(const value of [null,undefined,-1,NaN])assert.equal(recordingSize(value),'—')
  assert.equal(recordingSize(0),'0 B')
  assert.equal(recordingSize(1024),'1 KB')
  assert.equal(recordingSize(1536*1024),'1.5 MB')
  assert.equal(recordingSize(3.25*1024**3),'3.25 GB')
})
const matches=[
  {id:'a',side:2,p1:'Ken',p2:'E.Honda',result:'loss',rounds:[100,400,600],startMs:100,endMs:880,mr:'1,590',rank:'MASTER',opponent:'Beta'},
  {id:'b',side:1,p1:'ケン',p2:'本田',result:'win',rounds:[880,1200],startMs:880,endMs:1600,mr:'1800'},
  {id:'c',side:0,p1:'本田',p2:'ケン',result:'',rounds:[2000],startMs:2000,endMs:2900},
  {id:'d',side:2,p1:'本田',p2:'本田',result:'win',rounds:[3000],startMs:3000,endMs:3400}
]
const actual={id:'now',status:'ready',durationMs:3500,startedAt:'2026-12-19T14:00:00',label:'対戦',matches,
  notes:[{text:'【解説】迅雷に注意',id:'n1',timeMs:650},{text:'【試合全体】第1試合｜中足の距離\n迅雷への対策',id:'n2',timeMs:200},
    {text:'【試合全体】録画全体｜迅雷が課題',id:'n3',timeMs:100},{text:'【解説】インパクトを返した',id:'n4',timeMs:880}],
  analysis:{status:'ready',markerKinds:['burnout','punish'],markers:[{kind:'punish',player:2,timeMs:101},{kind:'burnout',player:1,timeMs:880},{kind:'burnout',player:2,timeMs:2550}]}}
const older={...actual,id:'past',startedAt:'2026-12-11T19:00:00',analysis:{status:'building'},notes:[]}
const find=f=>searchHistory([actual,older],f)
test('対戦履歴は各録画の中も最新順。試合番号と再生順は元のまま',()=>{
  const r=find({})
  assert.deepEqual(r.groups.map(g=>g.r.id),['now','past'])
  for(const g of r.groups)assert.deepEqual(g.found.map(row=>[row.index+1,row.m.id]),[[4,'d'],[3,'c'],[2,'b'],[1,'a']])
  assert.deepEqual(matches.map(m=>m.id),['a','b','c','d'])
  const wins=find({result:'win'})
  assert.deepEqual(wins.groups[0].found.map(row=>row.index+1),[4,2])
  assert.deepEqual(wins.queue.map(v=>[v.id,v.mid]),[['past','b'],['past','d'],['now','b'],['now','d']])
  const live=searchHistory([{...actual,status:'recording'}],{})
  assert.deepEqual(live.groups[0].found.map(row=>row.index+1),[4,3,2,1])
  assert.equal(live.queue.length,0)
})
test('使用側と対戦相手を分け、左右逆転・不明・ミラーを区別する',()=>{
  const search=find({self:'本田',enemy:'ケン',result:'loss'})
  assert.deepEqual(search.queue.map(v=>[v.id,v.mid]),[['past','a'],['now','a']])
  assert.deepEqual(find({self:'ケン',enemy:'本田'}).queue.map(v=>v.mid),['b','b'])
  assert.deepEqual(find({self:'本田',enemy:'本田'}).queue.map(v=>v.mid),['d','d'])
  assert.equal(find({self:'?',result:'?'}).queue.length,2)
  assert.deepEqual(optionsFor([actual]).ranks,['MASTER'])
})
test('日付をスコアとして扱わず、相手名・ランク・MRの上下限が重なる場合だけ抽出',()=>{
  assert.equal(find({text:'1-2'}).queue.length,2)
  assert.equal(find({text:'2-1'}).queue.length,0)
  assert.equal(find({text:'ｂｅｔａ　ケン',min:'1590',max:'1590',rank:'MASTER',from:'2026-12-19'}).queue.length,1)
  assert.equal(find({min:'1600'}).queue.length,2)
  assert.equal(find({max:'1400'}).queue.length,0)
})
test('総評は試合開始、指摘は該当時刻、録画全体の総評は別枠から開く',()=>{
  const r=find({text:'迅雷'})
  assert.equal(r.totalNotes,3)
  assert.deepEqual(r.groups[0].found[0].links.map(n=>n.timeMs),[100,650])
  assert.deepEqual(r.general[0].links.map(n=>n.timeMs),[0])
  assert.equal(find({text:'ケン 迅雷',result:'loss'}).totalNotes,2)
  assert.equal(find({text:'インパクト'}).queue[0].mid,'b')
  assert.ok(excerpt('x'.repeat(400)+'迅雷の対策','迅雷').includes('迅雷'))
})
test('期間比較の分母から未相談を区別し、同一試合に複数指摘があっても1試合として数える',()=>{
  const [now,past]=find({text:'迅雷',period:'7'}).periods
  assert.deepEqual([now.total,now.discussed,now.scenes,now.mentioned,now.losses,now.undecided],[4,2,2,1,1,1])
  assert.deepEqual([past.total,past.discussed,past.matched],[4,0,0])
})
test('攻防は時刻と側で判定し、未対応・解析中・側不明を異なる結果として扱う',()=>{
  let r=find({event:'burnout',who:'self',period:1})
  assert.deepEqual(r.queue.map(v=>v.mid),['b'])
  assert.equal(r.unknown,5)
  assert.equal(r.periods[0].untested,1)
  assert.equal(find({event:'burnout'}).queue.length,2)
  assert.equal(find({event:'punish',who:'self',text:'迅雷'}).queue.length,1)
  assert.equal(find({event:'throwEscape'}).unknown,8)
})
test('連続再生では過去から開始し、区間が訂正されたらそのまま再生しない',()=>{
  const p=createPlaylist()
  assert.equal(p.begin(find({result:'loss'}).queue).id,'past')
  assert.equal(p.resolve(actual),undefined)
  assert.equal(p.resolve(older).id,'a')
  assert.equal(p.step(1).id,'now')
  assert.equal(p.resolve({...actual,matches:[{...matches[0],endMs:700}]}),undefined)
  assert.equal(p.step(1),undefined)
  assert.equal(p.number,2)
  assert.equal(p.step(-1).id,'past')
  p.clear()
  assert.equal(p.length,0)
})
test('キャラ不明で自分側だけ分かる場合はHPと与ダメージを割合で示す',()=>{
  const record={matches:[{...matches[0],p2:'判読不能'}]}
  const data={points:[[100,100,100],[300,100,89]],events:[{timeMs:300,player:1,loss:11}]}
  const view=playbackAt(record,data,350)
  assert.equal(view.players[1].max,null)
  assert.equal(view.players[1].hp,null)
  assert.equal(view.players[1].percent,89)
  assert.equal(view.players[0].damage,null)
  assert.equal(view.players[0].combo.loss,11)
  assert.equal(maxHP('不明'),null)
})
