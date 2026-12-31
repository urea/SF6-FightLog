import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fixture,removeDemo} from '../support/demo.mjs'
import {purgeRecording,isProtected,setProtected} from '../lib/retention-files.mjs'

async function sample(t){
  const data=await fixture({movie:false})
  t.after(()=>removeDemo(data.base))
  const {lib,local,records:[r,other]}=data
  const dir=lib.dir(r.id),cache=path.join(local,'analysis',r.id),live=path.join(local,'live',r.id)
  fs.mkdirSync(live,{recursive:true})
  fs.writeFileSync(path.join(live,'progress.json'),'{}')
  const run=(patch={})=>purgeRecording(lib,local,{...r,...patch})
  const intact=()=>{
    assert.deepEqual(lib.read(r.id).notes,r.notes)
    assert.equal(fs.readFileSync(path.join(dir,'video.mp4'),'utf8'),'synthetic-video-content-for-range-tests')
    assert.ok(fs.existsSync(path.join(live,'progress.json')))
    assert.ok(fs.existsSync(path.join(cache,'timeline.json')))
    assert.deepEqual(lib.read(other.id),other)
  }
  return {...data,r,other,dir,cache,live,run,intact}
}

test('保護は録画中も設定でき、整理後の履歴更新で消えない',async t=>{
  const {lib,r,run,intact}=await sample(t)
  assert.equal(isProtected(lib,r.id),false)
  lib.save({...r,status:'recording'})
  setProtected(lib,r.id,true)
  lib.save(r)
  assert.ok(isProtected(lib,r.id))
  await assert.rejects(run(),/保護/)
  intact()
  setProtected(lib,r.id,false)
  assert.equal(isProtected(lib,r.id),false)
})

test('保護解除後は録画・相談・抽出画像と同じIDの解析データだけを削除する',async t=>{
  const {lib,base,dir,cache,live,other,r,run}=await sample(t)
  const images=path.join(dir,'review','0-1000-vH2ny3')
  fs.mkdirSync(images,{recursive:true})
  for(const name of ['sheet.jpg','frames.json','ms-000000000001.jpg'])fs.writeFileSync(path.join(images,name),'frame')
  fs.writeFileSync(path.join(dir,'thumb-A.jpg'),'jpg')
  fs.writeFileSync(path.join(dir,'poster.jpg'),'jpg')
  const exported=path.join(base,'exports',r.id)
  fs.mkdirSync(exported,{recursive:true})
  fs.writeFileSync(path.join(exported,'video.mp4'),'export')
  setProtected(lib,r.id,true)
  setProtected(lib,r.id,false)
  const wait=run()
  assert.throws(()=>setProtected(lib,r.id,true))
  assert.equal(await wait,true)
  for(const p of [dir,cache,live]){
    assert.equal(fs.existsSync(p),false)
    assert.ok(!fs.readdirSync(path.dirname(p)).some(name=>name.startsWith('.purge-')))
  }
  assert.equal(fs.readFileSync(path.join(exported,'video.mp4'),'utf8'),'export')
  assert.deepEqual(lib.read(other.id),other)
})

test('録画・処理・エラー・古い情報・不正なID・不明な保護ファイルを拒否する',async t=>{
  const {lib,dir,r,run,intact}=await sample(t)
  for(const patch of [{id:'_local'},{id:'..'},{id:'not-a-recording'},{revision:32},{startedAt:'other'}])
    await assert.rejects(run(patch))
  for(const status of ['recording','preparing','uploading','indexing','error']){
    lib.save({...r,status})
    await assert.rejects(run())
  }
  lib.save(r)
  const marker=path.join(dir,'.fightlog-protected')
  fs.writeFileSync(marker,'unexpected')
  assert.throws(()=>setProtected(lib,r.id,false))
  await assert.rejects(run())
  intact()
  assert.equal(fs.readFileSync(marker,'utf8'),'unexpected')
})

test('利用者が追加したファイル・ハードリンク・ジャンクションがあれば全フォルダを戻す',async t=>{
  const {lib,dir,cache,live,other,run,intact}=await sample(t)
  for(const p of [dir,cache,live]){
    const file=path.join(p,'手書き.txt')
    fs.writeFileSync(file,'extra')
    await assert.rejects(run())
    intact()
    assert.equal(fs.readFileSync(file,'utf8'),'extra')
    fs.unlinkSync(file)
  }
  const link=path.join(dir,'poster.jpg')
  fs.linkSync(path.join(lib.dir(other.id),'video.mp4'),link)
  await assert.rejects(run())
  intact()
  fs.unlinkSync(link)
  const jump=path.join(dir,'review')
  fs.symlinkSync(lib.dir(other.id),jump,'junction')
  try{
    await assert.rejects(run())
    intact()
  }finally{fs.unlinkSync(jump)}
})

test('一部の退避失敗と動画のロックでは全フォルダを元に戻す',async t=>{
  const {dir,run,intact}=await sample(t)
  for(const method of ['renameSync','unlinkSync']){
    const original=fs[method]
    let failed=false
    const mock=t.mock.method(fs,method,(source,...args)=>{
      if(source===dir||path.basename(source)==='video.mp4'){
        failed=true
        throw Error('lock')
      }
      return original(source,...args)
    })
    try{await assert.rejects(run(),/lock/)}
    finally{mock.mock.restore()}
    assert.ok(failed)
    intact()
  }
})
