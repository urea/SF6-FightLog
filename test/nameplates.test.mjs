import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {matchNameplate} from '../lib/nameplates.mjs'
import {readNames} from '../lib/detect-names.mjs'
import {videoKey,withNameplates,writeProfiles} from '../lib/nameplate-cache.mjs'
import {refresh,inspectMatch} from '../scripts/refresh-nameplates.mjs'
import {fixture,startDemo,removeDemo} from '../support/demo.mjs'
import {playbackAt} from '../web/timeline.js'

// Synthetic strokes, independent of the detector's template generator.
function plate(label,right,dy=0){
  const w=112,gray=new Uint8Array(w*24).fill(55)
  const start=right?108-(label==='MAI'?29:21):6
  function box(x,y,width,height){
    for(let i=0;i<height;i++){
      const pos=(3+dy+y+i)*w+start+x
      gray.fill(234,pos,pos+width)
    }
  }
  if(label==='MAI'){
    box(0,0,3,16);box(7,0,3,16);box(2,2,6,6)
    box(13,0,3,16);box(19,0,3,16);box(13,0,9,3);box(13,7,9,3)
    box(26,0,3,16)
  }else if(label==='ED'){
    box(0,0,3,16);box(0,0,8,3);box(0,7,7,3);box(0,13,8,3)
    box(12,0,3,16);box(12,0,8,3);box(12,13,8,3);box(18,1,3,14)
  }
  return {fighter:{width:w,height:24,gray}}
}
const shots=()=>[0,-1,1].map(y=>[plate('ED',false,y),plate('MAI',true,y)])

test('左右の短い名札を複数フレームで判定し、手修正を維持する',async()=>{
  const samples=shots()
  assert.equal(matchNameplate(samples,0),'ED')
  assert.equal(matchNameplate(samples,1),'MAI')
  const a={rounds:[0]},b={rounds:[0],p1:'JP'}
  await readNames([a,b],new Map([[0,samples]]))
  assert.deepEqual([a.p1,a.p2,b.p1,b.p2],['ED','MAI','JP','MAI'])
})

test('一枚・白飛び・異なる名前の混在で決め打ちしない',()=>{
  const blank=plate('',true)
  blank.fighter.gray.fill(255)
  assert.equal(matchNameplate(shots().slice(0,1),1),'')
  assert.equal(matchNameplate([[blank,blank],[blank,blank]],1),'')
  assert.equal(matchNameplate([...shots(),[{},plate('ED',true)]],1),'')
  assert.equal(matchNameplate([[],[]],0),'')
})

test('古い区間の先頭に対戦画面がなければ区間内だけで再確認する',async()=>{
  const calls=[]
  async function sample(file,a,b){
    calls.push([a,b])
    return a===31000?shots():[]
  }
  const m={startMs:1000,endMs:42000,rounds:[1000]}
  assert.equal((await inspectMatch('',m,sample)).p2,'MAI')
  assert.deepEqual(calls,[[1000,42000],[31000,42000]])
  calls.length=0
  assert.equal((await inspectMatch('',{...m,endMs:12000},sample)).p2,'')
  assert.deepEqual(calls,[[1000,12000]])
})

test('履歴、詳細、スマホ表示で空欄だけを補い、数値ダメージを復元。元データや時間の異なる動画には書き込まない',async t=>{
  const data=await fixture({movie:false})
  const {lib,local}=data
  let demo
  t.after(async()=>{await demo?.stop();removeDemo(data.base)})
  const r=lib.read(data.records[0].id),dir=lib.dir(r.id)
  Object.assign(r.matches[0],{p2:'',opponent:'',mr:'',ocrFields:['rank']})
  lib.save(r)
  const raw=fs.readFileSync(path.join(dir,'record.json'))
  await refresh(r,dir,local,{sample:async()=>shots()})
  const video=videoKey(path.join(dir,'video.mp4'))
  assert.equal(writeProfiles(r,dir,local,video,[{id:'A',opponent:'対戦者',mr:'1540'}]),1)
  const out=withNameplates(r,dir,local)
  assert.equal(out.matches[0].p1,'本田')
  assert.equal(out.matches[0].p2,'MAI')
  assert.deepEqual(out.matches[0].ocrFields,['rank','opponent','mr'])
  assert.deepEqual(r.matches[0].ocrFields,['rank'])
  assert.deepEqual(out.matches[1],r.matches[1])
  assert.deepEqual(out.notes,r.notes)
  assert.equal(r.matches[0].p2,'')
  demo=await startDemo(data)
  const {origin}=demo,get=async p=>(await fetch(origin+p)).json()
  const detail=await get('/api/detail?id='+r.id)
  const timeline=await get('/api/timeline?id='+r.id)
  const row=(await get('/api/history')).find(x=>x.id===r.id).matches[0]
  assert.equal(row.p2,'MAI')
  assert.equal(row.mr,'1540')
  assert.equal(row.opponent,'対戦者')
  assert.equal(playbackAt(r,timeline,1500).players[0].damage,null)
  assert.ok(playbackAt(detail,timeline,1500).players[0].damage>0)
  const {token}=await get('/api/init')
  const lan=await (await fetch(origin+'/api/action',{method:'POST',headers:{Origin:origin,'X-FightLog':token,'Content-Type':'application/json'},
    body:JSON.stringify({action:'sharing',mode:'on',address:'127.0.0.1'})})).json()
  const mobile=await (await fetch(lan.origin+'/api/detail?id='+r.id)).json()
  assert.equal(mobile.matches[0].p2,'MAI')
  assert.equal(mobile.matches[0].opponent,'対戦者')
  assert.equal(mobile.matches[0].mr,'1540')
  const history=await (await fetch(lan.origin+'/api/history')).json()
  assert.equal(history.find(x=>x.id===r.id).matches[0].mr,'1540')
  assert.deepEqual(fs.readFileSync(path.join(dir,'record.json')),raw)
  const folder=path.join(local,'analysis',r.id)
  fs.writeFileSync(path.join(folder,'nameplates.json'),'{')
  assert.equal(withNameplates(r,dir,local).matches[0].mr,'1540')
  await refresh(r,dir,local,{sample:async()=>shots()})
  fs.writeFileSync(path.join(folder,'profiles.json'),'{')
  assert.equal(withNameplates(r,dir,local).matches[0].p2,'MAI')
  assert.equal(withNameplates(r,dir,local).matches[0].mr,'')
  r.matches[0].p2='アキ'
  assert.equal(withNameplates(r,dir,local).matches[0].p2,'アキ')
  r.matches[0].p2=''
  r.matches[0].startMs++
  assert.equal(withNameplates(r,dir,local).matches[0].p2,'')
  r.matches[0].startMs--
  fs.appendFileSync(path.join(dir,'video.mp4'),'changed')
  assert.equal(withNameplates(r,dir,local).matches[0].p2,'')
})

test('連戦でも各試合独立でMRと相手名の空欄だけを補い、既存値と元の録画・相談記録を保持する',async t=>{
  const data=await fixture({movie:false}),{lib,local}=data
  t.after(()=>removeDemo(data.base))
  const r=lib.read(data.records[0].id),dir=lib.dir(r.id),file=path.join(dir,'video.mp4')
  const video=videoKey(file)
  Object.assign(r.matches[0],{opponent:'',mr:'1580'})
  Object.assign(r.matches[1],{opponent:'Demo',mr:'',side:1,p1:'本田',p2:'ケン'})
  lib.save(r)
  const raw=structuredClone(r)
  const rows=[{id:'A',opponent:'Demo',mr:'1000'},{id:'B',opponent:'Other',mr:'1588'}]
  assert.equal(writeProfiles(r,dir,local,video,rows.slice(0,1)),1)
  const display=()=>withNameplates(r,dir,local).matches.map(m=>[m.opponent,m.mr])
  assert.deepEqual(display(),[['Demo','1580'],['Demo','']])
  assert.equal(writeProfiles(r,dir,local,video,rows.slice(1)),2)
  assert.deepEqual(display(),[['Demo','1580'],['Demo','1588']])
  assert.deepEqual(withNameplates(r,dir,local).matches.map(m=>m.ocrFields),[['opponent'],['mr']])
  assert.equal(videoKey(file),video)
  assert.deepEqual(r,raw)
  assert.deepEqual(lib.read(r.id),raw)
  for(const changes of [{status:'recording'},{status:'indexing'},{manual:true}]){
    const other={...r,...changes}
    assert.equal(writeProfiles(other,dir,local,video,rows),0)
    assert.equal(withNameplates(other,dir,local),other)
  }
  for(const changes of [{id:'C'},{startMs:501},{endMs:3300},{rounds:[500,2066]},
                        {side:0},{side:2},{p2:'春麗'},{rank:'DIAMOND'}]){
    const other=structuredClone(r)
    Object.assign(other.matches[0],changes)
    const result=withNameplates(other,dir,local)
    assert.equal(result.matches[0].opponent,'')
    assert.equal(result.matches[1].mr,'1588')
  }
  fs.appendFileSync(file,'changed')
  assert.deepEqual(display(),[['','1580'],['Demo','']])
  assert.throws(()=>writeProfiles(r,dir,local,video,rows),/変更/)
})

test('側未確定、ランクとの矛盾、不正な候補をプロフィールとして採用しない',async t=>{
  const data=await fixture({movie:false}),{lib,local}=data
  t.after(()=>removeDemo(data.base))
  const r=lib.read(data.records[0].id),dir=lib.dir(r.id)
  const video=videoKey(path.join(dir,'video.mp4'))
  Object.assign(r.matches[0],{opponent:'',mr:'',side:0})
  Object.assign(r.matches[1],{opponent:'',mr:'',rank:'DIAMOND'})
  const rows=[{id:'A',opponent:'Someone',mr:'1599'},{id:'B',opponent:'bad\nname',mr:'1480'}]
  assert.equal(writeProfiles(r,dir,local,video,rows),0)
  r.matches[1].rank='HIGH MASTER'
  assert.equal(writeProfiles(r,dir,local,video,[{id:'B',mr:'1500MR'}]),0)
  assert.equal(writeProfiles(r,dir,local,video,rows),1)
  const out=withNameplates(r,dir,local)
  assert.deepEqual(out.matches[0],r.matches[0])
  assert.equal(out.matches[1].mr,'1480')
  assert.equal(out.matches[1].opponent,'')
})
