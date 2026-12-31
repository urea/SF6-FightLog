import test from 'node:test'
import assert from 'node:assert/strict'
import {reviewSummaries} from '../web/timeline.js'

const matches=[
  {id:'one',startMs:0,endMs:1000},
  {id:'two',startMs:1100,endMs:2000,p1:'KEN',p2:'E.HONDA'},
  {id:'three',startMs:2000,endMs:3000}
]
const note=(timeMs,text)=>({timeMs,text})

test('相談件数は詳細画面と共通の試合区間で数え、録画総評・通常メモ・試合外を除く',()=>{
  const notes=[
    note(0,'【試合全体】7試合総評｜全体の課題'),
    note(0,'【試合全体】連戦の総評｜ケンへの対応'),
    note(0,'【試合全体】録画全体のまとめ'),
    note(100,'自分用メモ'),
    note(1000,'【解説】区間外'),
    note(1100,'【試合全体】第2試合　ケン（ぬべすこ） 1−2 負け｜SA1が通った条件\r\n詳細な本文'),
    note(1200,'【解説】起き上がり'),note(1500,'【解説】迅雷'),note(1999,'【解説】ラッシュ'),
    note(2000,'【解説】総評なしの試合')
  ]
  assert.deepEqual(reviewSummaries(matches,notes),{
    one:{count:0,title:''},two:{count:4,title:'SA1が通った条件'},three:{count:1,title:''}
  })
})

test('最初の総評タイトルを採用し、見出し内の追加の区切りや練習名は残す',()=>{
  const notes=[
    note(0,'【試合全体】トレモ20分｜舞戦の復習（練習目標）'),
    note(1100,'【試合全体】ケン戦｜迅雷に弱で割り込む選択｜体力差あり\n本文'),
    note(1100,'【試合全体】練習メニュー'),
    note(2000,'【試合全体】ガイル戦 1勝2敗｜ソニックへの守り')
  ]
  assert.deepEqual(reviewSummaries(matches,notes),{
    one:{count:1,title:'トレモ20分｜舞戦の復習（練習目標）'},
    two:{count:2,title:'迅雷に弱で割り込む選択｜体力差あり'},
    three:{count:1,title:'ガイル戦 1勝2敗｜ソニックへの守り'}
  })
})

test('記録なしの試合は空のタイトルと件数ゼロを返す',()=>{
  assert.deepEqual(reviewSummaries(matches.slice(0,1)),{one:{count:0,title:''}})
  assert.deepEqual(reviewSummaries([],[note(0,'【解説】対象なし')]),{})
})
