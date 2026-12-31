import test from 'node:test'
import assert from 'node:assert/strict'
import {matchScore,recordStats} from '../web/fighters.js'

test('録画の勝率は自分の勝敗が判明した試合から算出し、未確定と引き分けは区別する',()=>{
  const stats=(...values)=>recordStats(values.map(result=>({result})))
  assert.deepEqual(stats('win','loss','loss','loss','win','loss','loss'),
    {wins:2,losses:5,draws:0,unknown:0,rate:29})
  assert.deepEqual(stats('win','loss','draw','',undefined),
    {wins:1,losses:1,draws:1,unknown:2,rate:50})
  assert.equal(stats('draw','').rate,null)
  assert.equal(stats('loss').rate,0)
  assert.equal(stats('win').rate,100)
})

test('どちらの側でも自分の獲得ラウンド数を左に表示する',()=>{
  for (const side of [1,2]) {
    const rounds = [54500,95000,151000]
    assert.equal(matchScore({side,result:'loss',rounds}),'1-2負')
    assert.equal(matchScore({side,result:'win',rounds}),'2-1勝')
    assert.equal(matchScore({side,result:'loss',rounds:[0,45000]}),'0-2負')
    assert.equal(matchScore({side,result:'win',rounds:[0,45000]}),'2-0勝')
  }
})

test('ラウンド数が標準外なら勝敗だけを表示する',()=>{
  for (const rounds of [undefined,[],[0],[0,30000,60000,90000]]) {
    assert.equal(matchScore({result:'loss',rounds}),'負')
    assert.equal(matchScore({result:'win',rounds}),'勝')
  }
})

test('引き分けや勝敗不明の場合はスコアを推定しない',()=>{
  const rounds = [1000,36000,82000]
  assert.equal(matchScore({result:'draw',rounds}),'引分')
  assert.equal(matchScore({result:'',rounds}),'')
  assert.equal(matchScore({rounds}),'')
})
