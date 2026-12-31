import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {diagnosticReport,incidentLog,recordingUsage,openFolder} from '../lib/maintenance.mjs'
import {fixture,startDemo,removeDemo} from '../support/demo.mjs'

test('障害履歴は既知の事象だけを最大100件保持し、診断結果に自由入力を入れない',async t=>{
  const {base,local}=await fixture({movie:false})
  t.after(()=>removeDemo(base))
  let at=Date.now()
  const log=incidentLog(local,()=>at)
  const secret='PRIVATE-PLAYER-OR-PATH'
  log.add(secret)
  log.add('obs_lost')
  log.add('obs_lost')
  assert.equal(log.recent().length,1)
  for(let i=0;i<103;i++){at+=61000;log.add('disk_warning')}
  const next=incidentLog(local)
  assert.equal(next.recent().length,100)
  const report=diagnosticReport({checks:[{group:'基本',key:'ffmpeg',ok:true,message:secret}],
    targets:[{key:'nvenc',ok:false,reason:secret}]},next)
  assert.equal(JSON.stringify(report).includes(secret),false)
  assert.equal(report.events[0].code,'disk_warning')
  assert.ok(report.version)
  assert.throws(()=>openFolder('../',base,base))
})

test('録画の容量に付随ファイルと一時領域を含め、書き出しは除外する',async t=>{
  const {base,lib,local,records}=await fixture({movie:false})
  t.after(()=>removeDemo(base))
  const {id}=records[0]
  const before=await recordingUsage(lib,local)
  const live=path.join(local,'live',id)
  fs.mkdirSync(live,{recursive:true})
  fs.writeFileSync(path.join(live,'temp'),Buffer.alloc(230))
  fs.writeFileSync(path.join(lib.dir(id),'source.mp4'),Buffer.alloc(700))
  fs.mkdirSync(path.join(base,'exports'))
  fs.writeFileSync(path.join(base,'exports','clip'),Buffer.alloc(1000))
  const after=await recordingUsage(lib,local)
  assert.equal(after.find(r=>r.id===id).bytes-before.find(r=>r.id===id).bytes,930)
  assert.equal(after.length,records.length)
})

test('PCの管理操作で録画情報を復旧し、録画を保持して設定だけ初期化する',async t=>{
  const data=await fixture()
  const {base,lib,records}=data
  const r=records[0]
  const file=path.join(lib.dir(r.id),'record.json')
  fs.writeFileSync(file,'bad json')
  const {origin,stop}=await startDemo(data)
  t.after(async()=>{await stop();removeDemo(base)})
  const {token,version}=await (await fetch(origin+'/api/init')).json()
  const call=async(action,values={})=>{
    const res=await fetch(origin+'/api/action',{method:'POST',
      headers:{origin,'X-FightLog':token,'Content-Type':'application/json'},body:JSON.stringify({action,...values})})
    const body=await res.json()
    if(!res.ok)throw Error(body.error)
    return body
  }
  const info=await call('maintenance')
  assert.equal(info.version,version)
  assert.equal(info.issues[0].source,'backup')
  await assert.rejects(call('repair',{id:r.id,source:'video'}),/修復対象/)
  await call('repair',{id:r.id,source:'backup'})
  assert.deepEqual(lib.read(r.id).notes,r.notes)
  assert.deepEqual((await call('maintenance')).issues,[])
  assert.equal((await call('usage')).length,records.length)
  await call('settings',{settings:{autoStart:true,encoder:'nvenc'}})
  const result=await call('resetSettings')
  assert.deepEqual(result.settings,{autoStart:false,encoder:'profile',quality:'standard'})
  assert.equal(lib.list().length,records.length)
  await assert.rejects(call('openFolder',{kind:'records'}),/テスト環境/)
})
