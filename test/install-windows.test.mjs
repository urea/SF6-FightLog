import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'

const windows=process.platform==='win32'
const scripts=fileURLToPath(new URL('../distribution/setup/',import.meta.url))
function fixture(t){
  const work=path.resolve(scripts,'../../work')
  fs.mkdirSync(work,{recursive:true})
  const dir=fs.mkdtempSync(path.join(work,'FightLog 再導入-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  const folder=path.join(dir,'app')
  const run=(file,args)=>execFileSync(file,args,{cwd:dir,windowsHide:true,encoding:'utf8',timeout:30000,stdio:'pipe'})
  const ps=text=>run('powershell.exe',['-NoLogo','-NonInteractive','-NoProfile','-ExecutionPolicy','RemoteSigned','-Command',"$ErrorActionPreference='Stop';"+text])
  const app=(file,bytes)=>{const full=path.join(folder,file);fs.mkdirSync(path.dirname(full),{recursive:true});fs.writeFileSync(full,bytes)}
  const files={}
  for(const name of ['start.cmd','Setup.cmd','Update.cmd','Uninstall.cmd','server.mjs','setup/uninstall.ps1','setup/integration.ps1','web/app.js','.gitignore','reference/moves/current.txt']){
    const bytes=name.endsWith('.ps1')?fs.readFileSync(path.join(scripts,path.basename(name))):'fixture'
    app(name,bytes)
    files[name]=createHash('sha256').update(bytes).digest('hex')
  }
  const release=()=>app('release.json',JSON.stringify({format:1,version:'test',files}))
  release()
  // Dot sourcing only loads pure validation and staging functions. Never
  // register shortcuts, show a dialog, delete data, or call the Recycle Bin.
  const isolated=text=>ps(". '.\\app\\setup\\uninstall.ps1'; $r=(Resolve-Path -LiteralPath '.\\app').Path; "+text)
  const read=file=>fs.readFileSync(path.join(folder,file),'utf8')
  return {dir,folder,app,run,ps,isolated,files,release,read}
}

test('取り外し時の停止確認は終了直前のプロセスのパスを再取得せず、専用のプロセスは検出する',{skip:!windows},t=>{
  const {isolated}=fixture(t)
  // Simulate a process exiting between two reads of Path in this test shell only.
  isolated(`function Get-FixtureProcess {
      $proc = [pscustomobject]@{Reads=0; File=$script:exePath}
      Add-Member -InputObject $proc -MemberType ScriptProperty -Name Path -Value {
        $this.Reads += 1
        if ($this.Reads -eq 1) { $this.File }
      }
      return $proc
    }
    Set-Alias -Scope Local -Name Get-Process -Value Get-FixtureProcess
    $script:exePath = "$r-other\\node.exe"
    Confirm-FightLogStopped $r
    $script:exePath = "$r\\tools\\node.exe"
    try { Confirm-FightLogStopped $r }
    catch {
      if ($_.Exception.Message -like '*専用OBS*') { exit 0 }
      throw
    }
    throw 'An active FightLog process was missed'`)
})

test('Windows版の取り外しは実行中・不正な配布一覧を拒否し、保存先と個人ファイルを残す',{skip:!windows},t=>{
  const {app,isolated,files,release,read}=fixture(t)
  for(const name of ['runtime/storage.json','records/fake/record.json','personal/profile.md','exports/video.mp4','unrelated.txt'])app(name,'keep')
  app('runtime/server.pid',String(process.pid))
  app('web/app.js','edited')
  assert.throws(()=>isolated('Confirm-FightLogStopped $r'))
  files['../outside']=files['server.mjs']
  release()
  assert.throws(()=>isolated('Get-FightLogFiles $r'))
  delete files['../outside']
  release()
  app('runtime/server.pid','2147483647')
  app('tools/node/node.exe','node')
  isolated(`Confirm-FightLogStopped $r
    $files=@(Get-FightLogFiles $r)
    if ((Measure-FightLogFolder "$r\\tools") -ne 4) {throw 'size'}
    Move-FightLogFiles $r "$r\\removed" "$r\\edits" $files @('tools\\node')`)
  for(const name of ['runtime/storage.json','records/fake/record.json','personal/profile.md','exports/video.mp4','unrelated.txt'])assert.equal(read(name),'keep')
  assert.equal(read('edits/web/app.js'),'edited')
  assert.equal(read('removed/tools/node/node.exe'),'node')
  assert.equal(read('removed/server.mjs'),'fixture')
  assert.equal(read('.fightlog-preserved'),'SF6-FightLog data v1')
})

test('Windows版の再導入は退避済みの場所だけに展開し、既存ファイルとの衝突時に元に戻す',{skip:!windows},t=>{
  const {dir,folder,ps,app,run,read}=fixture(t)
  const zip=path.join(dir,'fixture.zip'),exe=path.join(dir,'Setup.exe')
  ps("Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $pwd 'app'),(Join-Path $pwd 'fixture.zip'))")
  run(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/target:winexe','/platform:x64','/codepage:65001','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.IO.Compression.dll','/resource:'+zip+',FightLog.zip','/out:'+exe,path.join(scripts,'Installer.cs')])
  fs.renameSync(folder,path.join(dir,'original'))
  app('records/fake/record.json','keep')
  const reinstall=()=>run(exe,['--reinstall',folder])
  assert.throws(reinstall)
  app('.fightlog-preserved','SF6-FightLog data v1')
  assert.throws(()=>run(exe,['--extract',folder]))
  app('web/app.js','custom')
  assert.throws(reinstall)
  assert.equal(read('web/app.js'),'custom')
  assert.equal(read('records/fake/record.json'),'keep')
  assert.ok(!fs.existsSync(path.join(folder,'server.mjs')))
  fs.renameSync(path.join(folder,'web/app.js'),path.join(folder,'custom.js'))
  reinstall()
  assert.equal(read('server.mjs'),'fixture')
  assert.equal(read('records/fake/record.json'),'keep')
  assert.equal(read('custom.js'),'custom')
  assert.ok(!fs.existsSync(path.join(folder,'.fightlog-preserved')))
})
