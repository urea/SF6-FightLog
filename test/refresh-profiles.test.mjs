import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {refreshProfiles} from '../scripts/refresh-profiles.mjs'
import {stableMrCrops} from '../lib/detect-names.mjs'
import {applyReadings} from '../lib/detect-profile.mjs'
import {withNameplates} from '../lib/nameplate-cache.mjs'

test('背景を消す2組のMR画像は左右の表示位置と独立したコマを使う',()=>{
  for(const right of [true,false]){
    const x=right?20:40
    const panels=Array.from({length:6},(_,n)=>{
      const gray=new Uint8Array(140*36)
      gray[5*140+x]=230+n
      gray[5*140+x+85]=215
      gray[5*140+x+1+n]=244
      return {width:140,height:36,gray}
    })
    const pair=stableMrCrops([panels],right)
    assert.deepEqual(pair.map(c=>[c.width,c.height,c.gray[0],c.gray[85]]),[[86,23,230,215],[86,23,231,215]])
    for(const crop of pair)assert.equal(crop.gray.filter(x=>x>0).length,2)
    assert.deepEqual(stableMrCrops([panels.slice(0,2)],right),[])
    assert.equal(stableMrCrops([panels.slice(0,3)],right).length,2)
    assert.deepEqual(stableMrCrops([[undefined],[]],right),[])
    assert.deepEqual(stableMrCrops([panels.slice(0,3),panels.slice(3)],right).map(v=>v.gray[0]),[230,233])
  }
})

const rows=(text,field='stableMr')=>[0,1].flatMap(frame=>[0,1,2].map(style=>({field,text,style,frame})))
function profile(readings,m={}){
  const game={side:1,...m}
  applyReadings(game,readings)
  return game
}

test('補助読取はMR単位・別グループと別補正の一致が必要。LPや先頭の桁落ちを採用しない',()=>{
  const ok=rows('１６５０ ＭＲ')
  assert.equal(profile(ok).mr,'1650')
  assert.equal(profile(ok,{side:0}).mr,undefined)
  assert.equal(profile(ok,{mr:'1655'}).mr,'1655')
  assert.equal(profile(ok,{rank:'DIAMOND'}).mr,undefined)
  assert.equal(profile([...ok,...rows('DIAMOND','rank')]).mr,undefined)
  for(const bad of [rows('1650 LP'),rows('1650'),rows('650 MR'),ok.slice(0,4),
     ok.map(r=>({...r,style:0})),ok.map(r=>({...r,frame:1})),
     ok.map(r=>r.frame?{...r,text:'1656 MR'}:r)])
    assert.equal(profile(bad).mr,undefined)
  assert.equal(profile(rows('985 MR','mr')).mr,'985')
  const newRound=rows('1660 MR').slice(0,3).map(r=>({...r,frame:2}))
  assert.equal(profile([...ok,...newRound,...rows('1650 MR','mr')]).mr,undefined)
  assert.equal(profile([...ok,...rows('1660 MR','mr')]).mr,undefined)
})

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-profile-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const local=path.join(dir,'runtime'),f=path.join(dir,'record.json')
  const matches=[1,2,3,4].map(index=>({
    id:'m'+index,startMs:index*10000,endMs:index*10000+9900,rounds:[index*10000],side:index===4?0:1,
    mr:index===2?'1540':'',opponent:index===3?'Player':'',rank:'MASTER'
  }))
  const r={id:'recording',status:'ready',matches,notes:[{timeMs:11300,text:'対戦メモ'}]}
  fs.writeFileSync(f,JSON.stringify(r))
  fs.writeFileSync(path.join(dir,'video.mp4'),'test data')
  const io={sample:async(file,start,end)=>{assert.equal(end-start,9900);return [start]},
    read:async(games,map)=>{
      assert.deepEqual(games.map(m=>map.get(m.rounds[0])[0]),[10000,20000,30000])
      games.forEach((m,i)=>{m.mr=String(1560+i);m.opponent='Player'+i})
    }}
  return {dir,local,f,r,io}
}

test('既存録画の補完は明示保存時だけ。確定欄・自分側不明・試合・相談を保持し再実行は空欄だけ',async t=>{
  const {r,dir,local,f,io}=fixture(t)
  const original=JSON.stringify(r)
  assert.deepEqual(await refreshProfiles(r,dir,local,io),{examined:3,opponent:2,mr:2,saved:false})
  assert.equal(fs.existsSync(local),false)
  await refreshProfiles(r,dir,local,{...io,save:true})
  assert.equal(JSON.stringify(r),original)
  assert.equal(fs.readFileSync(f,'utf8'),original)
  const viewed=withNameplates(r,dir,local)
  assert.deepEqual(viewed.matches.map(m=>[m.mr,m.opponent]),[
    ['1560','Player0'],['1540','Player1'],['1562','Player'],['','']])
  assert.equal((await refreshProfiles(r,dir,local,{...io,save:true})).examined,0)
  for(const change of [{manual:true},{status:'recording'}])
    await assert.rejects(refreshProfiles({...r,...change},dir,local,io),/整理済み/)
})

test('補完中の試合変更は書き込みを中止する',async t=>{
  const {r,dir,local,f,io}=fixture(t)
  fs.writeFileSync(f,JSON.stringify({...r,manual:true}))
  await assert.rejects(refreshProfiles(r,dir,local,{...io,save:true}),/試合情報/)
  assert.equal(fs.existsSync(local),false)
})
