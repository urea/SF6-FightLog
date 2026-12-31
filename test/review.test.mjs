import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { review } from '../scripts/review.mjs'
import { saveReview } from '../scripts/save-review.mjs'
import { library } from '../lib/library.mjs'
import { normalize, sideHint } from '../web/fighters.js'

function fixture(t) {
  const tmp = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(tmp,'fightlog-相談-'))
  t.after(()=>{
    if (path.dirname(fs.realpathSync(root))===tmp && path.basename(root).startsWith('fightlog-相談-'))
      fs.rmSync(root,{recursive:true})
  })
  const lib = library(root)
  const r = lib.create('テスト','ready',new Date(2026,11,18,23,59,58).getTime())
  r.durationMs = 4000
  r.matches = ['JP','','JP','JP'].map((p2,i)=>({
    id:'m'+(i+1), startMs:i*1000, endMs:(i+1)*1000, rounds:[i*1000], p1:'本田', p2, side:1,
  }))
  lib.save(r)
  const file = path.join(lib.dir(r.id),r.file)
  return {lib, r, file, root, run:(...args)=>review(args,root)}
}

test('current follows paused time, never falls back to another match after editing', t=>{
  const {lib,r,file,run} = fixture(t)
  assert.throws(()=>run('current'),/選択/)
  fs.writeFileSync(file,'video placeholder')
  lib.current({id:r.id,timeMs:1500,paused:true})
  const snap = run('current')
  assert.equal(snap.match.matchId,'m2')
  assert.equal(snap.url,'http://127.0.0.1:4289/#view/'+r.id+'/1500')
  assert.equal(snap.warnings.length,0)
  r.matches[1].endMs=1500
  lib.save(r)
  assert.equal(run('current').match,null)
  assert.ok(run('current').warnings.length)
  lib.current({id:''})
  assert.throws(()=>run('current'),/選択/)
})

test('相談の検索は履歴と同じ区分・録画時刻・期間を使い、抜粋とURLを返す', t=>{
  const {r,lib,run,root}=fixture(t)
  r.matches[0].result='loss'
  r.notes=[
    {id:'a',timeMs:800,text:'【解説】迅雷からの攻め'},
    {id:'b',timeMs:700,text:'【試合全体】第1試合｜迅雷に注意'},
    {id:'c',timeMs:250,text:'【試合全体】録画全体｜迅雷を練習'},
    {id:'d',timeMs:350,text:'通常メモの迅雷は対象外'},
    {id:'e',timeMs:2400,text:'【解説】もう一度迅雷'}]
  lib.save(r)
  const page=run('search','--text','迅雷','--period','1','--limit','1')
  assert.equal(page.totalMatches,2)
  assert.equal(page.totalNotes,4)
  assert.equal(page.totalGeneral,1)
  assert.deepEqual(page.matches.map(v=>v.matchId),['m3'])
  assert.deepEqual(page.periods.map(p=>[p.total,p.discussed,p.mentioned]),[[2,1,1],[2,1,1]])
  assert.equal(run('search','--text','迅雷','--offset','1').matches[0].matchId,'m1')
  const specific=run('search','--text','迅雷','--result','loss','--player','本田','--character','JP')
  assert.equal(specific.totalGeneral,0)
  assert.equal(specific.totalNotes,2)
  assert.deepEqual(specific.matches[0].notes.map(n=>n.timeMs),[0,800])
  assert.match(specific.matches[0].notes[1].url,/\/800\/note\/a$/)
  assert.equal(fs.existsSync(path.join(root,'_local')),false)
  assert.throws(()=>run('search','--from','2026-01-01','--to','2025-11-01'),/日付/)
  assert.throws(()=>run('search','--min','1800','--max','1400'),/MR/)
  assert.throws(()=>run('search','--event','other'),/攻防/)
  assert.throws(()=>run('search','--who','self'),/攻防/)
  assert.throws(()=>run('search','--limit','51'),/50/)
})

test('条件検索は動画に合う保存版だけを参照し、未作成や古い解析を0回に含めない',t=>{
  const {r,file,run,root}=fixture(t)
  fs.writeFileSync(file,'sample')
  const q=()=>run('search','--event','burnout','--who','self','--period','7')
  assert.equal(q().untested,4)
  const {size,mtimeMs}=fs.statSync(file)
  const cache=path.join(root,'_local','analysis',r.id)
  fs.mkdirSync(cache,{recursive:true})
  const index=path.join(cache,'timeline.json')
  fs.writeFileSync(index,JSON.stringify({key:[2,size,mtimeMs].join('-'),points:[],events:[],
    markers:[{kind:'burnout',player:1,timeMs:1070},{kind:'burnout',player:2,timeMs:2020}],
    markerCoverage:[1200,2220,3120],markerKinds:['burnout']}))
  const selected=q()
  assert.equal(selected.untested,1)
  assert.equal(selected.totalMatches,1)
  assert.equal(selected.matches[0].matchId,'m2')
  assert.equal(selected.matches[0].candidates[0].timeMs,1070)
  assert.equal(selected.periods[0].events,1)
  const before=fs.statSync(index).mtimeMs
  fs.appendFileSync(file,'new')
  assert.equal(q().untested,4)
  assert.equal(q().totalMatches,0)
  assert.equal(fs.statSync(index).mtimeMs,before)
})

test('相談を保存した直後のURLも個別時刻・総評・録画全体を区別し、同じ相談は増やさない',async t=>{
  const {r,lib}=fixture(t)
  const send=async(url,opts)=>{
    const target=new URL(url)
    assert.equal(target.origin,'http://127.0.0.1:4291')
    if(target.pathname==='/api/init')return Response.json({token:'test',sandbox:true})
    if(target.pathname==='/api/detail')return Response.json(lib.read(r.id))
    assert.equal(target.pathname,'/api/action')
    return Response.json(lib.edit(JSON.parse(opts.body)))
  }
  const save=(whole,body)=>saveReview(r.id,'2400',body,true,whole,send)
  const first=await save(false,'距離に注目')
  assert.match(first,/\/2400\/note\/[\w-]+$/)
  assert.equal(await save(false,'距離に注目'),first)
  assert.match(await save(true,'第3試合｜総評'),/\/2000\/note\//)
  assert.match(await save(true,'録画全体｜練習'),/\/0\/note\//)
  assert.equal(lib.read(r.id).notes.length,3)
})

test('list uses match start date locally and returns all plausible ordinal hits',t=>{
  const {r,lib,run} = fixture(t)
  const args=['list','--character','ｊｐ','--nth','3']
  const results = run(...args)
  assert.deepEqual(results.matches.map(m=>m.matchId),['m3','m4'])
  assert.ok(results.warnings.length)
  assert.deepEqual(run('list','--date','2026-12-19').matches.map(m=>m.matchId),['m3','m4'])
  assert.throws(()=>run('list','--date','2026-02-29'),/日付/)
  r.matches[1].p2='JP'
  lib.save(r)
  assert.deepEqual(run(...args).matches.map(m=>m.matchId),['m3'])
  r.matches[2].side=2
  lib.save(r)
  assert.deepEqual(run('list','--character','E. Honda').matches.map(m=>m.matchId),['m3'])
  lib.create('整理中','indexing')
  assert.ok(run(...args).incomplete.length)
})

test('current warns on stale, playing and ambiguous sources, then reuses the fixed time after indexing', t=>{
  const {r,lib,file,root,run}=fixture(t)
  fs.writeFileSync(file,'video placeholder')
  lib.save({...r,status:'indexing',matches:[]})
  lib.current({id:r.id,timeMs:500,paused:true})
  assert.equal(run('current').match,null)
  r.matches[0].side=0
  r.matches[0].p2='E. HONDA'
  lib.save(r)
  const state = run('current')
  assert.equal(state.match.matchId,'m1')
  assert.equal(state.match.side,0)
  assert.equal(state.match.sideHint,undefined)
  assert.ok(state.warnings.some(s=>s.includes('自分側')))
  fs.writeFileSync(path.join(root,'current.json'),JSON.stringify({id:r.id,timeMs:500,paused:false,updatedAt:'2000-01-01T00:00:00Z'}))
  const warnings = run('current').warnings
  assert.ok(warnings.some(s=>s.includes('古い')))
  assert.ok(warnings.some(s=>s.includes('一時停止')))
})

test('opponent search accepts Japanese and English, never presumes a side from an unreadable name',t=>{
  const {r,lib,run}=fixture(t)
  assert.equal(normalize('ＧＯＵＫＩ'),normalize('豪鬼'))
  assert.equal(normalize('C. Viper'),normalize('Ｃ・ヴァイパー'))
  assert.equal(normalize('春麗'),normalize('Chun-Li'))
  assert.equal(sideHint({p1:'E. HONDA',p2:'本田'},'本田'),0)
  assert.equal(sideHint({p1:'本田',p2:'???'},'本田'),0)
  assert.equal(sideHint({p1:'リュウ',p2:'エドモンド本田'}),0)
  assert.equal(sideHint({p1:'リュウ',p2:'エドモンド本田'},'HONDA'),2)
  assert.equal(sideHint({p1:'リュウ',p2:'ケン',side:2},'RYU'),0)
  r.matches.forEach(m=>m.side=0)
  r.matches[0].p2='ケン'
  r.matches[1].p1='KEN'
  r.matches[1].p2='E. Honda'
  r.matches[2].p2='豪鬼'
  r.matches[3].p2='E. HONDA'
  lib.save(r)
  const jp=run('list','--character','ケン')
  assert.deepEqual(jp, {...run('list','--character','KEN'),character:'ケン'})
  assert.deepEqual(jp.matches.map(m=>[m.side,m.sideHint,m.hit]),[[0,undefined,'possible'],[0,undefined,'possible']])
  const usingKen=run('list','--character','ケン','--self','KEN')
  assert.deepEqual(usingKen.matches.map(m=>[m.side,m.sideHint,m.hit]),[[0,2,'possible'],[0,1,'possible']])
  const mirror=run('list','--character','本田')
  assert.deepEqual(mirror.matches.filter(m=>m.hit==='yes').map(m=>m.matchId),['m4'])
  assert.equal(mirror.matches.length,4)
  assert.ok(mirror.warnings.some(s=>s.includes('自分側')))
})

test('single ordinal candidate can still be uncertain after an OCR failure',t=>{
  const {r,lib,run}=fixture(t)
  r.matches[1].p2='J?'
  r.matches[3].p2='RYU'
  lib.save(r)
  const jp = run('list','--character','JP','--nth','3')
  assert.deepEqual(jp.matches.map(m=>m.matchId),['m3'])
  assert.deepEqual(jp.matches[0].possibleOrder,[2,3])
  assert.ok(jp.warnings.length)
})

test('録画に最終ラウンドしか含まれないときは相談時にも区別する',t=>{
  const {r,lib,file,run}=fixture(t)
  fs.writeFileSync(file,'video placeholder')
  Object.assign(r.matches[0],{side:2,rounds:[0],roundWinners:[1],firstRound:3,result:'loss'})
  lib.save(r)
  lib.current({id:r.id,timeMs:500,paused:true})
  assert.equal(run('current').match.firstRound,3)
  assert.equal(run('list').matches[0].firstRound,3)
  assert.deepEqual(run('current').match.rounds,[0])
})

test('current and list expose the same saved side, rank and per-round winners without changing them',t=>{
  const {r,lib,file,run}=fixture(t)
  fs.writeFileSync(file,'video placeholder')
  Object.assign(r.matches[0],{p1:'KEN',p2:'RYU',side:0,rounds:[0,500],roundWinners:[2,2],rank:'DIAMOND'})
  lib.save(r)
  lib.current({id:r.id,timeMs:500,paused:true})
  const current=run('current','--self','リュウ').match
  assert.equal(current.sideHint,2)
  assert.equal(current.side,0)
  assert.equal(current.rank,'DIAMOND')
  assert.deepEqual(current.roundWinners,[2,2])
  assert.equal(run('current').match.sideHint,undefined)
  const listed=run('list','--self','RYU').matches[0]
  assert.equal(listed.sideHint,2)
  assert.deepEqual(listed.roundWinners,current.roundWinners)
  assert.equal(listed.rank,current.rank)
  assert.throws(()=>run('current','--self','???'),/使用キャラ/)
  r.matches[0].side=1
  lib.save(r)
  assert.equal(run('current','--self','RYU').match.sideHint,undefined)
  assert.equal(run('current').match.side,1)
})

test('rejects wrong ID, excessive output, incorrect ranges and unfinalized videos',t=>{
  const {r,lib,file,run} = fixture(t)
  fs.writeFileSync(file,'video placeholder')
  assert.throws(()=>run('extract','../foo','0','300'),/録画ID/)
  assert.throws(()=>run('extract',r.id,'0','100','--count','37'),/36/)
  assert.throws(()=>run('extract',r.id,'2000','4100'),/録画範囲/)
  assert.throws(()=>run('extract',r.id,'900','1100','--match','m1'),/試合ID/)
  assert.throws(()=>run('extract',r.id,'0','100','--match','invalid'),/試合ID/)
  lib.save({...r,status:'recording'})
  assert.throws(()=>run('extract',r.id,'0','100'),/録画の停止/)
})

test('extract labels actual source timestamps, limits samples and supports precise crops',t=>{
  const {r,file,run}=fixture(t)
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',
    'testsrc2=size=160x90:rate=60:duration=4','-c:v','libx264',file],{windowsHide:true})
  const out = run('extract',r.id,'1218','1900','--match','m2','--count','6','--crop','4,3,112,16')
  assert.ok(fs.statSync(out.sheet).size)
  assert.equal(out.frames.length,6)
  assert.equal(out.frames[0].timeMs,1233)
  assert.ok(out.frames.every(f=>f.timeMs>=1218 && f.timeMs<1900))
  const jpg=path.join(path.dirname(out.sheet),out.frames[0].name)
  const dimensions=execFileSync('ffprobe',['-v','error','-show_entries','stream=width,height','-of','csv=p=0',jpg],
    {encoding:'utf8',windowsHide:true}).trim()
  assert.equal(dimensions,'112,16')
  const tiny = run('extract',r.id,'3950','4000')
  assert.deepEqual(tiny.frames.map(f=>f.timeMs),[3950,3967,3983])
  assert.throws(()=>run('extract',r.id,'0','200','--crop','100,0,120,20'),/切り抜き/)
})
