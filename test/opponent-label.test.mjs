import test from 'node:test'
import assert from 'node:assert/strict'
import {opponentLabel,historyPlayerDetail} from '../web/fighters.js'

test('履歴の補足欄だけ通常のMASTERを省き、名前・他のランクと元の値を保つ',()=>{
  const m={opponent:'Player',rank:'MASTER',mr:'1500'}
  assert.equal(historyPlayerDetail(m),'Player')
  assert.equal(historyPlayerDetail({rank:'MASTER'}),'')
  assert.equal(historyPlayerDetail({}),'')
  assert.equal(historyPlayerDetail({...m,rank:'HIGH MASTER'}),'Player · HIGH MASTER')
  assert.equal(historyPlayerDetail({rank:'DIAMOND'}),'DIAMOND')
  assert.equal(m.rank,'MASTER')
})

test('試合ボタンは保存済みの自分側を優先し、相手キャラだけを表示する',()=>{
  const m = {p1:'KEN',p2:'E.HONDA',side:2,opponent:'プレイヤー名',mr:1500,result:'win'}
  assert.equal(opponentLabel(m),'ケン')
  assert.equal(opponentLabel({...m,side:1}),'本田')
  assert.equal(opponentLabel({side:1,p2:'ジェイピー'}),'JP')
  assert.equal(opponentLabel({side:2,p1:'Chun-Li'}),'春麗')
  assert.equal(opponentLabel({side:2,p1:'Dee_Jay'}),'ディージェイ')
})

test('未判定ならどのキャラでも対戦カードを表示し、同キャラなら重複させない',()=>{
  assert.equal(opponentLabel({p1:'本田',p2:'SAGAT',side:0}),'本田 vs サガット')
  assert.equal(opponentLabel({p1:'JP',p2:'E. HONDA'}),'JP vs 本田')
  assert.equal(opponentLabel({p1:'本田',p2:'HONDA'}),'本田')
  assert.equal(opponentLabel({p1:'キャミー',p2:'RYU'}),'キャミィ vs リュウ')
  assert.equal(opponentLabel({p1:'E.HONDA',p2:'???'}),'本田 vs 不明')
  assert.equal(opponentLabel({side:1,p2:'OCR_MISS'}),'不明')
  assert.equal(opponentLabel({}),'不明')
})
