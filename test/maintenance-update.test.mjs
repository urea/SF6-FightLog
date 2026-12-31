import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {signRelease} from '../scripts/sign-release.mjs'

const project=fileURLToPath(new URL('../',import.meta.url))
const sha=data=>createHash('sha256').update(data).digest('hex')
const text=(dir,name)=>fs.readFileSync(path.join(dir,name),'utf8')
const write=(dir,name,data)=>{const f=path.join(dir,name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,data)}
const version='2027.01.03'
async function environment(t,offline=false,extra={}){
  fs.mkdirSync(path.join(project,'work'),{recursive:true})
  const work=fs.realpathSync.native(path.join(project,'work'))
  const dir=fs.mkdtempSync(path.join(work,'更新メニュー-'))
  const old=path.join(dir,'現在'),next=path.join(dir,'配布元')
  t.after(()=>{assert.equal(path.dirname(fs.realpathSync.native(dir)),work);fs.rmSync(dir,{recursive:true,maxRetries:3})})
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const pins=offline?{}:{repository:'test/fightlog',publicKey:publicKey.export({type:'spki',format:'pem'})}
  function make(dest,tag,changes={}){
    const files={}
    const entries={'server.mjs':'// '+tag,'update-source.json':JSON.stringify(pins)}
    for(const name of ['update.mjs','releases.mjs','maintenance.mjs','setup/auto-update.ps1','setup/integration.ps1','setup/uninstall.ps1','setup/maintenance.ps1']){
      entries[name]=fs.readFileSync(path.join(project,'distribution',name))
    }
    for(const [name,data] of Object.entries({...entries,...changes})){write(dest,name,data);files[name]=sha(data)}
    write(dest,'release.json',JSON.stringify({format:1,files,version:tag}))
  }
  make(old,'2027.01.01')
  make(next,version,extra)
  for(const name of ['personal/style.css','personal/profile.md','records/test/record.json','runtime/setup.version','exports/movie.mp4'])write(old,name,'keep')
  let now=100000000,calls=0
  const candidate={version,dir:next,dispose(){}}
  const options={clock:()=>now,fetcher:async()=>{calls++;return candidate},stager:async()=>candidate,log:()=>{}}
  const {maintenance}=await import(pathToFileURL(path.join(old,'maintenance.mjs')))
  const app=maintenance(old,options)
  return {old,next,app,privateKey,calls:()=>calls,advance:()=>now+=86400000,cli:(base,action)=>{
    const p=spawnSync(process.execPath,[path.join(base,'maintenance.mjs'),action],{cwd:old,encoding:'utf8',windowsHide:true})
    assert.equal(p.status,0,p.stderr)
    return p.stdout
  }}
}
test('same-version reinstall and undo work offline via independent copy even if executable scripts are broken',async t=>{
  const {old,app,cli,calls}=await environment(t,true)
  await app.execute('poll')
  assert.equal(calls(),0)
  await assert.rejects(app.execute('fetch'),/未設定/)
  const mirror=await app.execute('cache')
  assert.ok(!fs.existsSync(path.join(mirror,'records')))
  assert.ok(!fs.existsSync(path.join(mirror,'personal')))
  write(old,'server.mjs','edited')
  write(old,'maintenance.mjs','broken')
  write(old,'update.mjs','broken')
  assert.ok(JSON.parse(cli(mirror,'describe')).modified)
  cli(mirror,'official')
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
  cli(mirror,'restore-edits')
  assert.equal(text(old,'server.mjs'),'edited')
  assert.equal(text(old,'maintenance.mjs'),'broken')
  assert.equal(app.state().enabled,false)
  for(const name of ['records/test/record.json','exports/movie.mp4','personal/style.css'])assert.equal(text(old,name),'keep')
})
test('check once daily, defer replacement, never install after new edits',async t=>{
  const {old,app,calls,advance}=await environment(t)
  write(old,'server.mjs','local')
  await app.execute('poll')
  await app.execute('poll')
  assert.equal(calls(),1)
  assert.match(app.state().message,/保留/)
  assert.equal(app.state().ready,null)
  write(old,'server.mjs','// 2027.01.01')
  advance()
  await app.execute('poll')
  assert.equal(calls(),2)
  assert.equal(app.state().ready,version)
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
  write(old,'server.mjs','modified after download')
  await assert.rejects(app.execute('startup'),/保留/)
  assert.equal(text(old,'server.mjs'),'modified after download')
})
test('disable and enable, automatic install, compatible setup stamp and rollback',async t=>{
  const {old,app,calls}=await environment(t)
  await app.execute('disable')
  await app.execute('poll')
  assert.equal(calls(),0)
  await app.execute('fetch')
  await app.execute('startup')
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
  await app.execute('enable')
  await app.execute('startup')
  assert.equal(text(old,'server.mjs'),'// '+version)
  assert.equal(text(old,'runtime/setup.version'),sha(text(old,'release.json')).toUpperCase())
  assert.equal(text(old,'personal/profile.md'),'keep')
  await app.execute('restore')
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
  assert.equal(app.state().enabled,false)
})
test('running app, dependency changes and malformed JS never silently replace a working version',async t=>{
  for(const variant of ['busy','dependency','invalid']){
    const extra=variant==='invalid'?{'server.mjs':'export {???'}:variant==='dependency'?{'setup/python.ps1':'# changed'}:{}
    const {old,app}=await environment(t,false,extra)
    await app.execute('poll')
    if(variant==='busy')write(old,'runtime/server.pid',String(process.pid))
    if(variant!=='dependency')await assert.rejects(app.execute('startup'))
    else {await app.execute('startup');assert.equal(app.state().manual,true)}
    assert.equal(text(old,'server.mjs'),'// 2027.01.01')
    assert.equal(text(old,'runtime/setup.version'),'keep')
  }
})
test('Windows launcher installs a locally signed release offline and can roll back',{skip:process.platform!=='win32'},async t=>{
  const {old,next,app,privateKey}=await environment(t)
  const mirror=await app.execute('cache')
  const zip=path.join(old,'.fightlog-downloads',version+'.zip')
  function ps(script){
    const out=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script],
      {windowsHide:true,encoding:'utf8',env:{...process.env,PSModulePath:'',FL_OLD:old,FL_NEW:next,FL_FILE:zip,FL_NODE:process.execPath,FIGHTLOG_VERIFY_PORT:''}})
    assert.equal(out.status,0,out.stderr)
    return out.stdout
  }
  const result=ps(`
    if (Get-Process -Name StreetFighter6 -ErrorAction SilentlyContinue) { Write-Output 'busy'; exit 0 }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::Open($env:FL_FILE,'Create')
    try {
      Get-ChildItem -LiteralPath $env:FL_NEW -File -Recurse | ForEach-Object {
        $name=$_.FullName.Substring($env:FL_NEW.Length+1).Replace([char]92,[char]47)
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$_.FullName,$name)
      }
    } finally { $archive.Dispose() }
  `)
  if(result.trim()==='busy')return t.skip('SF6 running')
  const meta=signRelease(fs.readFileSync(zip),privateKey)
  write(old,'.fightlog-downloads/'+version+'.json',JSON.stringify(meta))
  await app.execute('poll')
  assert.ok(mirror)
  const log=ps(`
    . (Join-Path $env:FL_OLD 'setup/auto-update.ps1')
    Invoke-FightLogStagedUpdate $env:FL_OLD $env:FL_NODE
  `)
  assert.equal(text(old,'server.mjs'),'// '+version,log)
  assert.equal(app.state().ready,null)
  await app.execute('restore')
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
})
test('Windows scripts parse and boot guard fails safely for an absent cached update',{skip:process.platform!=='win32'},async t=>{
  const {old,app}=await environment(t)
  await app.execute('cache')
  await app.execute('poll')
  const ps=String.raw`
  $ErrorActionPreference='Stop'
  $root=$env:FL_TEST
  Get-ChildItem -LiteralPath "$root\setup" -Filter *.ps1 | ForEach-Object {
    $errors=$null
    [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$null,[ref]$errors)
    if ($errors) { throw $errors[0] }
  }
  . "$root\setup\auto-update.ps1"
  Invoke-FightLogStagedUpdate $root $env:FL_NODE
  `
  const out=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,env:{...process.env,PSModulePath:'',FL_TEST:old,FL_NODE:process.execPath}})
  assert.equal(out.status,0,out.stderr.toString())
  assert.equal(text(old,'server.mjs'),'// 2027.01.01')
})
