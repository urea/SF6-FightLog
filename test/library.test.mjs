import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {library,normalize,range} from '../lib/library.mjs'
import {review} from '../scripts/review.mjs'
import {saveMatchEdit} from '../scripts/edit-match.mjs'
import {editMatches} from '../lib/match-edit.mjs'

function fixture(t){
  const tmp=fs.realpathSync(os.tmpdir())
  const base=fs.mkdtempSync(path.join(tmp,'fightlog-history-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(base))===tmp&&path.basename(base).startsWith('fightlog-history-'))
      fs.rmSync(base,{recursive:true})
  })
  const lib=library(base)
  const r=lib.create('本田','indexing')
  r.durationMs=10000
  lib.save(r)
  fs.writeFileSync(path.join(lib.dir(r.id),r.file),'mp4')
  return {lib,base,id:r.id}
}
test('チャットの試合修正はプレビュー時に書き込まず、保存時は録画と相談記録を保持する',async t=>{
  const {lib,id}=fixture(t)
  const original=lib.save({...lib.read(id),status:'ready',notes:[{id:'n',timeMs:600,text:'【解説】場面'}]})
  const send=async(url,opts)=>{
    const {pathname,origin}=new URL(url)
    if(pathname==='/api/init')return Response.json({sandbox:false,token:'test'})
    if(pathname==='/api/detail')return Response.json(lib.read(id))
    assert.equal(pathname,'/api/action')
    assert.equal(opts.method,'POST')
    assert.equal(opts.headers.origin,origin)
    assert.equal(opts.headers['X-FightLog'],'test')
    const body=JSON.parse(opts.body)
    assert.equal(body.action,'edit')
    return Response.json(lib.edit(body))
  }
  const add={type:'add',changes:{startMs:0,endMs:9000,side:2,p2:'本田',result:'win'}}
  const preview=await saveMatchEdit(id,add,{send,preview:true})
  assert.equal(preview.saved,false)
  assert.equal(preview.matches.length,1)
  assert.deepEqual(lib.read(id),original)
  const created=await saveMatchEdit(id,add,{send})
  const matchId=created.matches[0].id
  const change={type:'update',matchId,changes:{side:1,opponent:'相手',mr:'1460'}}
  const updated=await saveMatchEdit(id,change,{send})
  assert.equal(updated.saved,true)
  assert.equal(updated.matches[0].result,'loss')
  assert.equal((await saveMatchEdit(id,change,{send})).saved,false)
  assert.equal(lib.read(id).revision,2)
  assert.deepEqual(lib.read(id).notes,original.notes)
  assert.equal(fs.readFileSync(path.join(lib.dir(id),original.file),'utf8'),'mp4')
})
test('seek ranges support open and suffix requests and reject malformed requests',()=>{
  assert.deepEqual(range('bytes=20-',100),[20,99])
  assert.deepEqual(range('bytes=-40',100),[60,99])
  assert.deepEqual(range('bytes=0-100',100),[0,99])
  for(const bad of ['bytes=-0','bytes=100-','bytes=50-40','bytes=','bytes=0-3,9-12'])assert.equal(range(bad,100),null)
})

test('手修正した側と勝敗は再読込後も相談・一覧で一致し、元のラウンド判定を併記する',t=>{
  const {lib,id,base}=fixture(t)
  const game={id:'a',startMs:0,endMs:9000,p1:'KEN',p2:'RYU',side:1,
    rounds:[0,3000,6000],roundWinners:[2,1,2],opponent:'OCR',mr:'1580',rank:'MASTER',
    ocrFields:['opponent','mr','rank']}
  const original=lib.edit({id,revision:0,matches:[game],note:{timeMs:1500,text:'相談記録'}})
  const update=(record,changes)=>lib.edit({id,revision:record.revision,matches:
    editMatches(record,{type:'update',matchId:'a',changes})})
  assert.equal(original.matches[0].result,'loss')
  const corrected=update(original,{side:2,opponent:'修正済',rank:'DIAMOND'})
  assert.equal(corrected.matches[0].result,'win')
  const fixed=update(corrected,{result:'loss'})
  lib.save({...fixed,status:'ready'})
  lib.current({id,timeMs:1500,paused:true})
  const current=review(['current'],base).match
  const list=review(['list','--character','ケン'],base).matches
  assert.equal(list.length,1)
  for(const m of [current,list[0]]){
    assert.equal(m.result,'loss')
    assert.equal(m.resultEdited,true)
    assert.equal(m.side,2)
    assert.equal(m.opponent,'修正済')
    assert.equal(m.rank,'DIAMOND')
    assert.equal(m.mr,'')
    assert.equal(m.ocrFields,undefined)
    assert.deepEqual(m.roundWinners,[2,1,2])
  }
  assert.deepEqual(library(base).read(id).notes,original.notes)
})
test('boundaries are half open and overlapping edits do not overwrite the library',t=>{
  const {lib,id}=fixture(t)
  const matches=[{startMs:4000,endMs:9900,rounds:[6000,6000,9900]},{startMs:0,endMs:4000}]
  const r=lib.edit({id,revision:0,matches})
  assert.deepEqual(r.matches.map(m=>m.rounds),[[0],[4000,6000]])
  assert.throws(()=>lib.edit({id,revision:1,matches:[...matches,{startMs:3900,endMs:4200}]}))
  assert.throws(()=>normalize([r.matches[0],{...r.matches[1],id:r.matches[0].id}],10000))
  assert.deepEqual(lib.read(id),r)
  lib.current({id,timeMs:4000,paused:true})
  assert.equal(review(['current'],lib.base).match.matchId,r.matches[1].id)
})
test('notes keep source times across edits, restarted library and stale tabs',t=>{
  const {lib,id,base}=fixture(t)
  lib.edit({id,revision:0,note:{timeMs:6500,text:'解説'}})
  assert.throws(()=>lib.edit({id,revision:0,matches:[]}))
  lib.edit({id,revision:1,matches:[{startMs:5000,endMs:9000}]})
  const after=library(base).read(id)
  assert.equal(after.manual,true)
  assert.equal(after.notes[0].timeMs,6500)
  assert.equal(after.notes[0].text,'解説')
  assert.throws(()=>lib.dir('../outside'))
})
test('closing an older player does not deselect the active paused scene',t=>{
  const {lib,base,id}=fixture(t)
  lib.current({id,timeMs:3100,paused:true,owner:'a'})
  lib.current({id,timeMs:6200,paused:true,owner:'b'})
  lib.current({id:'',owner:'a'})
  assert.equal(review(['current'],base).timeMs,6200)
  lib.current({id:'',owner:'b'})
  assert.throws(()=>review(['current'],base),/選択/)
})
