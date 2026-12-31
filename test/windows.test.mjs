import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {windowsIntegration} from '../lib/windows.mjs'

const origin='http://127.0.0.1:4289'
function fixture(t){
  const local=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-tray-'))
  t.after(()=>fs.rmSync(local,{recursive:true,force:true}))
  let registered=false
  const events=[],modes=[]
  const create=(extra={})=>windowsIntegration({origin,local,recording:false,
    connect:({recording,warning})=>{warning('');events.push({type:'init',recording});return e=>events.push(e)},
    login:async mode=>{
      modes.push(mode)
      if(mode!=='Check')registered=mode==='Enable'
      return registered
    },...extra})
  return {create,events,modes,file:path.join(local,'windows.json')}
}
test('開始通知は録画画面、保存完了通知は今回の録画の対戦履歴にリンクする',async t=>{
  const {create,events,modes}=fixture(t),app=create()
  assert.deepEqual(await app.read(),{login:false,notifications:true,warning:''})
  app.started()
  app.stopped()
  app.saved('test_1-abc',3096000,3200000000)
  assert.deepEqual(events.map(e=>e.type),['init','state','notify','state','state','notify'])
  assert.equal(events[1].recording,true)
  assert.equal(events[2].url,origin+'/#record')
  assert.equal(events[3].recording,false)
  assert.deepEqual(events.filter(e=>e.type==='state').map(e=>e.phase),['recording','saving','waiting'])
  assert.equal(events[5].url,origin+'/#history/test_1-abc')
  assert.match(events[5].body,/51分36秒.*3\.20 GB/)
  assert.deepEqual(modes,['Check'])
})
test('旧版のブラウザ自動表示設定は無視し、再保存時に取り除く',async t=>{
  const {create,events,file}=fixture(t)
  fs.writeFileSync(file,JSON.stringify({notifications:true,openOnStart:true}))
  const app=create()
  const prefs=await app.read()
  assert.deepEqual(prefs,{login:false,notifications:true,warning:''})
  app.started()
  assert.deepEqual(events.map(e=>e.type),['init','state','notify'])
  await app.save({...prefs,openOnStart:true})
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{notifications:true})
})
test('録画中の復旧時は開始を再通知せず、通知オフなら次の録画でも通知しない',async t=>{
  const {create,events,modes}=fixture(t)
  const prefs={login:true,notifications:false}
  await create().save(prefs)
  const app=create({recording:true})
  assert.deepEqual(await app.read(),{...prefs,warning:''})
  assert.equal(events.at(-1).recording,true)
  assert.deepEqual(events.map(e=>e.type),['init','init'])
  app.stopped()
  app.started()
  app.stopped()
  app.saved('test_1-abc',1000,50000)
  assert.deepEqual(events.map(e=>e.type),['init','init','state','state','state','state'])
  await app.save({...prefs,login:false})
  assert.deepEqual(modes,['Check','Enable','Check','Disable'])
})
test('失敗の繰り返しで通知を連発せず、保存失敗を成功扱いしない',t=>{
  const {create,events}=fixture(t),app=create()
  app.startFailure()
  app.startFailure()
  app.resetFailure()
  app.startFailure()
  app.saveFailure()
  const notices=events.filter(e=>e.type==='notify')
  assert.equal(notices.length,3)
  for(const e of notices){
    assert.equal(e.url,origin+'/#record')
    assert.match(e.title,/確認できません/)
  }
})
test('録画中の異常はアイコンで知らせ、復旧後は録画中に戻る。途中停止は正常終了と区別',t=>{
  const {create,events}=fixture(t),app=create({recording:true})
  app.alert('接続確認','専用OBSを確認')
  assert.equal(events.at(-2).phase,'failed')
  assert.equal(events.at(-2).recording,true)
  app.recovered()
  assert.equal(events.at(-1).phase,'recording')
  app.alert('録画停止','停止しました')
  app.stopped()
  assert.equal(events.at(-1).saving,true)
  app.saved('a',6000,100)
  assert.match(events.at(-1).title,/停止まで/)
  assert.equal(events.at(-1).url,origin+'/#history/a')
  app.started()
  assert.equal(events.at(-2).phase,'recording')
})
test('不正な値やスタートアップ登録失敗では設定を上書きしない',async t=>{
  const {create,modes}=fixture(t)
  const app=create({login:async mode=>{if(mode==='Check')return false;throw Error('denied')}})
  const before=await app.read()
  await assert.rejects(app.save({...before,notifications:'true'}),/通知設定/)
  await assert.rejects(app.save({...before,login:true,notifications:false}),/スタートアップ/)
  assert.deepEqual(await app.read(),before)
  assert.equal((await create().read()).notifications,true)
  assert.deepEqual(modes,['Check'])
})

test('ログイン時の不足ファイル・起動失敗・起動済み判定を隔離環境で確認',{skip:process.platform!=='win32'},async t=>{
  const work=fileURLToPath(new URL('../work/',import.meta.url))
  fs.mkdirSync(work,{recursive:true})
  const dir=fs.mkdtempSync(path.join(work,'login test 日本語-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const api=http.createServer((req,res)=>{
    res.end(JSON.stringify({sandbox:false,desktopPid:1234,token:'a'.repeat(48)}))
  })
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve))
  t.after(()=>api.close())
  // Test the startup branch without launching a process, writing to the
  // registry, showing a notification or connecting to a real FightLog.
  const template=fs.readFileSync(new URL('../lib/windows-login.ps1',import.meta.url),'utf8')
  const demo=template.slice(0,template.indexOf('# The only startup item'))
    .replace(/function Show-StartFailure[\s\S]*?function Test-FightLogServer/, `function Show-StartFailure { 'warned' }
function Start-Process { 'hidden' | Write-Host; return @{HasExited=$true} }
function Test-FightLogServer`)
    .replace('127.0.0.1:4289','127.0.0.1:'+api.address().port)
  assert.ok(demo.includes("'warned'")&&!demo.includes('CurrentUser')&&!demo.includes('127.0.0.1:4289/'))
  function write(name,value=''){
    const target=path.join(dir,name)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    fs.writeFileSync(target,value)
    return target
  }
  const script=write('lib/windows-login.ps1',demo)
  write('release.json','{}')
  write('runtime/setup.version',createHash('sha256').update('{}').digest('hex'))
  write('runtime/server.pid','5678')
  const node=write('tools/node/node.exe')
  const run=()=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script,'-Mode','Run','-NodePath',node],
    {windowsHide:true,timeout:12000,encoding:'utf8'})
  await assert.rejects(run,e=>e.code===1&&e.stdout.includes('warned')&&!e.stdout.includes('hidden'))
  for(const file of ['tools/ffmpeg/bin/ffmpeg.exe','tools/ffmpeg/bin/ffprobe.exe','tools/python/python.exe','fightlog.mjs','server.mjs'])write(file)
  await assert.rejects(run,e=>e.code===1&&e.stdout.includes('warned')&&e.stdout.includes('hidden'))
  write('runtime/server.pid','1234')
  assert.equal((await run()).stdout.trim(),'hidden')
})
