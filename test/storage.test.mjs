import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {library} from '../lib/library.mjs'
import {assertStorage,recordsPath,storageIssues,repairRecord,transfer} from '../lib/storage.mjs'

function fixture(t){
  const temp=fs.realpathSync(os.tmpdir())
  const base=fs.mkdtempSync(path.join(temp,'fightlog-storage-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(base))===temp&&path.basename(base).startsWith('fightlog-storage-'))
      fs.rmSync(base,{recursive:true,force:true})
  })
  const root=path.join(base,'アプリ'),dest=path.join(base,'データ 保存')
  for(const d of [dest,...['runtime','personal','exports'].map(n=>path.join(root,n))])fs.mkdirSync(d,{recursive:true})
  const lib=library(recordsPath(root))
  const item=lib.create('録画','ready')
  const dir=lib.dir(item.id)
  const record=lib.save({...item,durationMs:1000,notes:[{id:'test',text:'相談',timeMs:300}]})
  fs.writeFileSync(path.join(dir,'video.mp4'),'mock')
  return {base,root,dest,lib,record,dir,id:item.id}
}
test('保存先の変更はコピーしてから。ドライブ未接続・別の媒体には書き込まない',t=>{
  const {root,dest,lib,id,record}=fixture(t)
  const out=transfer(root,'change',dest).path
  assert.equal(recordsPath(root),out)
  assert.deepEqual(library(out).read(id),record)
  assert.deepEqual(lib.read(id),record)
  const switched=library(out,()=>assertStorage(root,out))
  fs.renameSync(out,out+'-moved')
  assert.throws(()=>recordsPath(root),/再接続/)
  assert.throws(()=>switched.create('新規','recording'),/再接続/)
  assert.ok(!fs.existsSync(out))
  fs.mkdirSync(out)
  assert.throws(()=>recordsPath(root),/再接続/)
  assert.throws(()=>transfer(root,'connect',out))
  transfer(root,'connect',out+'-moved')
  assert.equal(recordsPath(root),out+'-moved')
  assert.throws(()=>switched.current({id:''}),/変更/)
})
test('復元は新しいフォルダへ。設定類を引き継ぎ、OBSの認証情報とキャッシュは含めない',t=>{
  const {base,root,dest,id,record}=fixture(t)
  for(const name of ['personal/profile.md','exports/game.mp4','runtime/capture.json','runtime/windows.json','runtime/secret'])
    fs.writeFileSync(path.join(root,name),'original')
  const saved=transfer(root,'backup',dest).path
  assert.equal(recordsPath(root),path.join(root,'records'))
  assert.deepEqual(fs.readdirSync(path.join(saved,'runtime')).sort(),['capture.json','windows.json'])
  assert.throws(()=>transfer(root,'connect',path.join(saved,'records')),/復元/)
  const other=path.join(base,'再導入')
  fs.mkdirSync(path.join(other,'runtime'),{recursive:true})
  fs.writeFileSync(path.join(other,'runtime/capture.json'),'custom')
  const result=transfer(other,'restore',saved,dest)
  assert.deepEqual(result.skipped,['runtime/capture.json'])
  assert.deepEqual(library(recordsPath(other)).read(id),record)
  assert.equal(fs.readFileSync(path.join(other,'runtime/capture.json'),'utf8'),'custom')
  for(const name of ['personal/profile.md','exports/game.mp4','runtime/windows.json'])
    assert.equal(fs.readFileSync(path.join(other,name),'utf8'),'original')
  assert.throws(()=>transfer(root,'change',root))
})
test('破損した録画情報の予備コピーから相談記録を復元する。欠損動画は修復対象外',async t=>{
  const {lib,id,dir,record}=fixture(t)
  fs.writeFileSync(path.join(dir,'record.json'),'{')
  assert.equal(lib.list().length,0)
  assert.equal(storageIssues(lib)[0].source,'backup')
  await assert.rejects(repairRecord(lib,id,async()=>({durationMs:3000})),/一致/)
  assert.equal((await repairRecord(lib,id,async()=>({durationMs:1000}))).source,'backup')
  assert.deepEqual(lib.read(id).notes,record.notes)
  const old=fs.readdirSync(dir).find(n=>n.startsWith('record.damaged-'))
  assert.equal(fs.readFileSync(path.join(dir,old),'utf8'),'{')
  assert.deepEqual(storageIssues(lib),[])
  fs.unlinkSync(path.join(dir,'video.mp4'))
  assert.equal(storageIssues(lib)[0].repairable,false)
  await assert.rejects(repairRecord(lib,id),/修復/)
})
test('予備コピーがなければ合成動画を読み取って再解析を準備し、元の動画は変更しない',async t=>{
  const {lib,id,dir}=fixture(t)
  for(const name of ['record.json','record.backup.json'])fs.unlinkSync(path.join(dir,name))
  const video=path.join(dir,'video.mp4')
  execFileSync('ffmpeg',['-nostdin','-loglevel','error','-y','-f','lavfi','-i','color=black:size=160x90:r=5:d=2','-c:v','libx264',video],{windowsHide:true})
  const original=fs.readFileSync(video)
  assert.equal(storageIssues(lib)[0].source,'video')
  assert.equal((await repairRecord(lib,id)).source,'video')
  assert.equal(lib.read(id).durationMs,2000)
  assert.equal(lib.read(id).status,'indexing')
  assert.deepEqual(fs.readFileSync(video),original)
})
test('配布用の転送は実行中・更新中は拒否し、終了後に日本語の保存先へ切り替える',t=>{
  const {root,dest,id}=fixture(t)
  for(const name of ['scripts/storage.mjs','lib/library.mjs','lib/storage.mjs','lib/detect-result.mjs','lib/desktop.mjs']){
    const file=path.join(root,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.copyFileSync(new URL('../'+name,import.meta.url),file)
  }
  fs.writeFileSync(path.join(root,'release.json'),'{}')
  const run=(...args)=>execFileSync(process.execPath,['scripts/storage.mjs',...args],{cwd:root,windowsHide:true,encoding:'utf8'}).trim()
  for(const name of ['runtime/server.pid','runtime/setup.pid','.fightlog-update.lock']){
    fs.writeFileSync(path.join(root,name),String(process.pid))
    assert.throws(()=>run('change',dest))
    assert.deepEqual(fs.readdirSync(dest),[])
    fs.unlinkSync(path.join(root,name))
  }
  const moved=run('change',dest)
  assert.equal(run('status'),moved)
  assert.equal(library(moved).read(id).id,id)
  assert.ok(!fs.existsSync(path.join(root,'runtime/server.pid')))
})
