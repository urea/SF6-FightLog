import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fixture,removeDemo,startDemo} from '../support/demo.mjs'
import {recycleRecording} from '../lib/recycle.mjs'

// Never use the system Recycle Bin in automated tests.
async function sample(t){
  const data=await fixture({movie:false})
  t.after(()=>removeDemo(data.base))
  const {base,lib,local,records:[r,other]}=data
  const record=lib.dir(r.id),cache=path.join(local,'analysis',r.id),live=path.join(local,'live',r.id)
  fs.mkdirSync(live,{recursive:true})
  fs.writeFileSync(path.join(live,'progress.json'),'{}')
  const bin=path.join(base,'fake-bin')
  fs.mkdirSync(bin)
  const run=(move,request=r)=>recycleRecording(lib,local,request,move)
  return {...data,r,other,record,cache,live,bin,run}
}

test('1録画の動画・相談・解析・残った一時データだけを移す',async t=>{
  const {lib,base,r,other,record,cache,live,bin,run}=await sample(t)
  const exported=path.join(base,'exports',r.id)
  fs.mkdirSync(exported,{recursive:true})
  fs.writeFileSync(path.join(exported,'clip.mp4'),'export')
  lib.current({id:other.id,timeMs:1500,paused:true})
  await run(async folders=>{
    assert.deepEqual(folders,[record,cache,live])
    folders.forEach((dir,i)=>fs.renameSync(dir,path.join(bin,String(i))))
  })
  lib.forgetCurrent(r.id)
  assert.equal(JSON.parse(fs.readFileSync(path.join(base,'current.json'))).id,other.id)
  assert.equal(fs.existsSync(path.join(bin,'0','video.mp4')),true)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(bin,'0','record.json'))).notes,r.notes)
  assert.equal(fs.existsSync(path.join(bin,'1','timeline.json')),true)
  assert.equal(fs.existsSync(path.join(bin,'2','progress.json')),true)
  assert.equal(fs.readFileSync(path.join(exported,'clip.mp4'),'utf8'),'export')
  assert.deepEqual(lib.list().map(v=>v.id),[other.id])
  assert.equal(fs.readdirSync(base).some(s=>s.startsWith('.recycle-')),false)
})

test('ごみ箱が使えない場合と一部だけ移動した場合に元の場所を復元する',async t=>{
  const {lib,r,bin,cache,record,run}=await sample(t)
  const movie=fs.readFileSync(path.join(record,'video.mp4'))
  for(const fail of [
    ()=>{throw Error('no bin')},
    ([dir])=>fs.renameSync(dir,path.join(bin,'partial')),
    ([dir])=>{fs.unlinkSync(path.join(dir,'video.mp4'));throw Error('interrupted')}
  ]){
    await assert.rejects(run(fail),/元の場所/)
    assert.deepEqual(lib.read(r.id).notes,r.notes)
    assert.deepEqual(fs.readFileSync(path.join(record,'video.mp4')),movie)
    assert.ok(fs.existsSync(path.join(cache,'timeline.json')))
  }
})

test('古い確認画面・録画中・処理中・パス指定とフォルダのリンクは拒否する',async t=>{
  const {lib,r,other,record,run}=await sample(t)
  let calls=0
  const move=()=>{calls++}
  for(const patch of [{revision:r.revision+1},{startedAt:'wrong'},{id:'../elsewhere'},{id:''}]){
    await assert.rejects(run(move,{...r,...patch}))
  }
  for(const status of ['recording','uploading','preparing','indexing']){
    lib.save({...r,status})
    await assert.rejects(run(move),/削除できません/)
  }
  lib.save(r)
  const link=path.join(record,'shortcut')
  fs.symlinkSync(lib.dir(other.id),link,'junction')
  try{await assert.rejects(run(move),/準備ができません/)}
  finally{fs.unlinkSync(link)}
  assert.equal(calls,0)
  assert.ok(lib.read(other.id))
})

test('PC APIで録画中のボタンを無効化し、古い版のリクエストも拒否する',async t=>{
  const data=await fixture({movie:false})
  const [first,second]=data.records
  data.lib.save({...first,status:'recording',liveParts:[{id:'a'}]})
  const {origin,stop}=await startDemo(data)
  t.after(async()=>{await stop();removeDemo(data.base)})
  const {token}=await (await fetch(origin+'/api/init')).json()
  const list=await (await fetch(origin+'/api/list')).json()
  assert.equal(list.find(v=>v.id===first.id).canRecycle,false)
  assert.equal(list.find(v=>v.id===second.id).canRecycle,true)
  const send=({id,revision,startedAt})=>fetch(origin+'/api/action',{method:'POST',
    headers:{origin,'X-FightLog':token,'Content-Type':'application/json'},
    body:JSON.stringify({action:'recycle',id,revision,startedAt})})
  assert.equal((await send(first)).status,400)
  assert.equal((await send({...second,revision:-1})).status,400)
  assert.equal(data.lib.list().length,2)
})
