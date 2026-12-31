import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const app=fileURLToPath(new URL('../',import.meta.url))
const code=fs.readFileSync(path.join(app,'distribution','update.mjs'),'utf8')
const read=(root,name)=>fs.readFileSync(path.join(root,name),'utf8')
const has=(root,name)=>fs.existsSync(path.join(root,name))
function write(root,name,body){
  const file=path.join(root,name)
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,body)
}
function release(root,version,contents){
  const files={}
  for(const [name,body] of Object.entries(contents)){
    write(root,name,body)
    files[name]=createHash('sha256').update(body).digest('hex')
  }
  write(root,'release.json',JSON.stringify({format:1,version,files}))
}
function fixture(t){
  fs.mkdirSync(path.join(app,'work'),{recursive:true})
  const work=fs.realpathSync(path.join(app,'work'))
  const base=fs.mkdtempSync(path.join(work,'portable-test-'))
  const identity=fs.lstatSync(base)
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(base)),work)
    assert.equal(fs.lstatSync(base).ino,identity.ino)
    fs.rmSync(base,{recursive:true,maxRetries:3})
  })
  const here=path.join(base,'使用中 ①'),next=path.join(base,'別の場所 (新版)')
  release(here,'1.0',{'server.mjs':'v1','web/app.js':'original','lib/old.mjs':'old','update.mjs':code})
  release(next,'1.1',{'server.mjs':'v2','web/app.js':'new','setup/初回.cmd':'start','update.mjs':code+'\n// release 2\n'})
  function invoke(args,expected=0,options=[]){
    const r=spawnSync(process.execPath,[...options,path.join(here,'update.mjs'),...args],
      {cwd:base,encoding:'utf8',windowsHide:true,timeout:10000})
    assert.ifError(r.error)
    assert.equal(r.status,expected,r.stdout+'\n'+r.stderr)
    return r.stdout+r.stderr
  }
  return {base,here,next,invoke}
}

test('preview, update and restore all managed content without copying user files',t=>{
  const {here,next,invoke}=fixture(t)
  const privateFiles=['records/id/movie.mp4','runtime/obs/token','personal/攻略.md','tools/node.exe',
    'exports/解説.md','work/debug.log','.git/config','web/extra.js','reference/moves/local.json']
  for(const n of privateFiles){write(here,n,'private');write(next,n,'never copy')}
  const before=read(here,'release.json')
  assert.match(invoke(['status']),/復元履歴なし/)
  assert.match(invoke(['check',next]),/追加　setup\/初回.cmd/)
  assert.equal(read(here,'release.json'),before)
  assert.ok(!has(here,'.fightlog-backups'))
  invoke(['apply',next])
  assert.equal(read(here,'release.json'),read(next,'release.json'))
  assert.equal(read(here,'update.mjs'),read(next,'update.mjs'))
  assert.equal(read(here,'web/app.js'),'new')
  assert.equal(read(here,'setup/初回.cmd'),'start')
  assert.ok(!has(here,'lib/old.mjs'))
  for(const n of privateFiles)assert.equal(read(here,n),'private')
  assert.match(invoke(['apply',next]),/変更はありません/)
  assert.match(invoke(['status']),/復元可能な版　1.0/)
  invoke(['restore'])
  assert.equal(read(here,'release.json'),before)
  assert.equal(read(here,'update.mjs'),code)
  assert.ok(!has(here,'setup/初回.cmd'))
  assert.equal(read(here,'lib/old.mjs'),'old')
  for(const n of privateFiles)assert.equal(read(here,n),'private')
  invoke(['check'])
})

test('edited, missing or conflicting files and running processes prevent writes',t=>{
  const {here,next,invoke}=fixture(t)
  const apply=()=>invoke(['apply',next],1)
  write(here,'web/app.js','custom')
  assert.match(apply(),/変更　web\/app\.js/)
  assert.match(invoke(['check'],1),/web\/app\.js/)
  assert.equal(read(here,'web/app.js'),'custom')
  write(here,'web/app.js','original')
  fs.unlinkSync(path.join(here,'lib/old.mjs'))
  assert.match(apply(),/不足　lib\/old.mjs/)
  write(here,'lib/old.mjs','old')
  write(here,'setup/初回.cmd','my file')
  assert.match(apply(),/既存ファイル/)
  assert.equal(read(here,'setup/初回.cmd'),'my file')
  fs.unlinkSync(path.join(here,'setup/初回.cmd'))
  write(here,'runtime/server.pid',String(process.pid))
  assert.match(apply(),/起動中/)
  fs.unlinkSync(path.join(here,'runtime/server.pid'))
  write(here,'runtime/setup.pid',String(process.pid))
  assert.match(apply(),/セットアップ/)
  fs.unlinkSync(path.join(here,'runtime/setup.pid'))
  write(here,'.fightlog-update.lock',String(process.pid))
  assert.match(apply(),/更新処理が実行中/)
  fs.unlinkSync(path.join(here,'.fightlog-update.lock'))
  write(next,'web/app.js','broken')
  assert.match(apply(),/切替先 変更　web\/app\.js/)
  assert.equal(read(here,'server.mjs'),'v1')
  assert.ok(!has(here,'.fightlog-backups'))
  assert.ok(!has(here,'.fightlog-update.lock'))
})

test('manifest entries stay in allowed paths, including Windows-specific aliases',t=>{
  const {here,next,invoke}=fixture(t)
  const original=read(next,'release.json')
  for(const key of ['runtime/token','records/id/video.mp4','reference/private/info','lib/../personal/top',
    'web/./bad','web/x:y','web/.git/log','web/App.js','web/nul.txt','web/file.','release.json',
    'lib/..\\escape','/absolute','C:/absolute','web//personal','lib/COM1','web/short~1']){
    const m=JSON.parse(original)
    m.files[key]=m.files['web/app.js']
    write(next,'release.json',JSON.stringify(m))
    assert.match(invoke(['apply',next],1),/配布対象外/,key)
  }
  write(next,'release.json',original)
  assert.equal(read(here,'server.mjs'),'v1')
  assert.match(invoke(['apply',here],1),/別の場所/)
})

test('a hard link cannot masquerade as a standalone file',t=>{
  const {base,next,invoke}=fixture(t)
  try{fs.linkSync(path.join(next,'web','app.js'),path.join(base,'alias'))}catch(e){
    if(e.code==='EPERM')return t.skip('This environment prohibits creating hard links')
    throw e
  }
  assert.match(invoke(['apply',next],1),/単独ファイル/)
})

test('a directory junction may not redirect an added file',t=>{
  const {base,here,next,invoke}=fixture(t)
  const outside=path.join(base,'outside')
  fs.mkdirSync(outside)
  try{fs.symlinkSync(outside,path.join(here,'setup'),'junction')}catch(e){
    if(e.code==='EPERM')return t.skip('This environment prohibits creating directory junctions')
    throw e
  }
  assert.match(invoke(['apply',next],1),/リンク/)
  assert.deepEqual(fs.readdirSync(outside),[])
  assert.equal(read(here,'server.mjs'),'v1')
})

test('restore refuses new customizations and tampered backups',t=>{
  const {here,next,invoke}=fixture(t)
  invoke(['apply',next])
  write(here,'web/app.js','customized')
  assert.match(invoke(['restore'],1),/変更　web\/app\.js/)
  assert.equal(read(here,'web/app.js'),'customized')
  write(here,'web/app.js','new')
  const id=JSON.parse(read(here,'.fightlog-previous.json')).id
  write(here,'.fightlog-backups/'+id+'/before/lib/old.mjs','broken')
  assert.match(invoke(['restore'],1),/変更　lib\/old\.mjs/)
  assert.equal(read(here,'server.mjs'),'v2')
})

test('an IO error after the first replacement rolls the installation back automatically',t=>{
  const {base,here,next,invoke}=fixture(t)
  write(base,'fixture.mjs',[
    "import fs from 'node:fs'",
    'const rename=fs.renameSync',
    "fs.renameSync=(from,to)=>{if(to.endsWith('app.js'))throw Error('test interruption');rename(from,to)}"
  ].join('\n'))
  assert.match(invoke(['apply',next],1,['--import','./fixture.mjs']),/中断前の版/)
  assert.ok(!has(here,'.fightlog-pending.json'))
  assert.equal(read(here,'server.mjs'),'v1')
  invoke(['check'])
})

test('restore recovers a killed updater and refuses unrelated edits during recovery',t=>{
  const {base,here,next,invoke}=fixture(t)
  write(base,'fixture.mjs',[
    "import fs from 'node:fs'",
    'const rename=fs.renameSync',
    "fs.renameSync=(from,to)=>{if(to.endsWith('release.json'))process.exit(17);rename(from,to)}"
  ].join('\n'))
  invoke(['apply',next],17,['--import','./fixture.mjs'])
  assert.equal(read(here,'server.mjs'),'v2')
  assert.match(invoke(['apply',next],1),/中断/)
  write(here,'web/app.js','my edit')
  assert.match(invoke(['restore'],1),/衝突/)
  assert.equal(read(here,'web/app.js'),'my edit')
  assert.equal(read(here,'server.mjs'),'v2')
  write(here,'web/app.js','new')
  invoke(['restore'])
  assert.equal(read(here,'server.mjs'),'v1')
  assert.ok(!has(here,'.fightlog-pending.json'))
  invoke(['check'])
})

test('restore clears an orphaned lock without reverting an earlier successful update',t=>{
  const {base,here,next,invoke}=fixture(t)
  write(base,'fixture.mjs',[
    "import fs from 'node:fs'",
    'const rename=fs.renameSync',
    "fs.renameSync=(from,to)=>{if(to.endsWith('.fightlog-pending.json'))process.exit(17);rename(from,to)}"
  ].join('\n'))
  for(const [action,server] of [[['apply',next],'v1'],[['restore'],'v2']]){
    invoke(action,17,['--import','./fixture.mjs'])
    assert.ok(has(here,'.fightlog-update.lock'))
    assert.ok(!has(here,'.fightlog-pending.json'))
    assert.match(invoke(['status']),/ロック/)
    assert.match(invoke(['restore']),/ロックを解除/)
    assert.ok(!has(here,'.fightlog-update.lock'))
    assert.equal(read(here,'server.mjs'),server)
    if(server==='v1')invoke(['apply',next])
  }
  invoke(['restore'])
  assert.equal(read(here,'server.mjs'),'v1')
})

test('independent offline repair restores the same release even if target updater is broken',t=>{
  const {base,here,next}=fixture(t)
  const mirror=path.join(here,'.fightlog-downloads','local-1')
  release(mirror,'1.0',{'server.mjs':'v1','web/app.js':'original','lib/old.mjs':'old','update.mjs':code})
  function independent(args,expected=0){
    const result=spawnSync(process.execPath,[path.join(mirror,'update.mjs'),'--root',here,...args],
      {cwd:base,encoding:'utf8',windowsHide:true,timeout:10000})
    assert.equal(result.status,expected,result.stdout+result.stderr)
    return result.stdout+result.stderr
  }
  const personal=['records/id/movie.mp4','runtime/data.json','personal/profile.md','personal/custom.js',
    'personal/plugins/one.js','exports/mine.mp4','web/local.js']
  for(const name of personal)write(here,name,'mine')
  independent(['verify'])
  write(here,'update.mjs','throw Error("must not run")')
  write(here,'web/app.js','custom')
  fs.unlinkSync(path.join(here,'server.mjs'))
  assert.match(independent(['verify'],1),/不足　server.mjs/)
  for(const name of ['runtime/setup.pid','runtime/server.pid','.fightlog-update.lock']){
    write(here,name,String(process.pid))
    independent(['reinstall',mirror],1)
    assert.equal(read(here,'web/app.js'),'custom')
    fs.unlinkSync(path.join(here,name))
  }
  assert.match(independent(['reinstall',mirror]),/退避　web\/app.js/)
  independent(['verify'])
  assert.equal(read(here,'server.mjs'),'v1')
  assert.equal(read(here,'web/app.js'),'original')
  independent(['apply',next])
  independent(['restore-edits'])
  assert.equal(read(here,'web/app.js'),'custom')
  assert.equal(read(here,'update.mjs'),'throw Error("must not run")')
  assert.equal(has(here,'server.mjs'),false)
  assert.equal(read(here,'release.json'),read(mirror,'release.json'))
  for(const name of personal)assert.equal(read(here,name),'mine')
})

test('reinstall archives incoming name collisions and never overwrites newer edits on restore',t=>{
  const {here,next,invoke}=fixture(t)
  write(here,'setup/初回.cmd','private')
  write(here,'web/app.js','custom')
  write(next,'server.mjs','incomplete')
  assert.match(invoke(['reinstall',next],1),/再インストール元/)
  assert.equal(read(here,'web/app.js'),'custom')
  write(next,'server.mjs','v2')
  invoke(['reinstall',next])
  assert.equal(read(here,'setup/初回.cmd'),'start')
  write(here,'server.mjs','third')
  invoke(['restore-edits'],1)
  assert.equal(read(here,'server.mjs'),'third')
  write(here,'server.mjs','v2')
  invoke(['restore-edits'])
  assert.equal(read(here,'setup/初回.cmd'),'private')
  assert.equal(read(here,'web/app.js'),'custom')
  assert.equal(read(here,'server.mjs'),'v1')
})

test('personal reset only handles customizations, independently of app repairs',t=>{
  const {here,next,invoke}=fixture(t)
  const extras=['records/id/movie.mp4','personal/攻略.md','personal/moves/current.txt',
    'runtime/windows.json','exports/mine.mp4','personal/plugins-archive/old.js']
  const custom=['personal/style.css','personal/profile.md','personal/custom.js','personal/plugins/追加/表示.js']
  for(const name of [...extras,...custom])write(here,name,'mine')
  write(here,'web/app.js','edited')
  invoke(['reinstall',next])
  invoke(['reset-personal'])
  assert.equal(has(here,'personal/custom.js'),false)
  assert.equal(has(here,'personal/plugins/追加/表示.js'),false)
  const bootstrap=read(app,'distribution/fightlog.mjs')
  for(const name of ['personal/style.css','personal/profile.md']){
    assert.ok(bootstrap.includes(read(here,name).replaceAll('\n','\\n')))
  }
  invoke(['reset-personal'])
  for(const name of extras)assert.equal(read(here,name),'mine')
  write(here,'personal/custom.js','later')
  assert.match(invoke(['restore-personal'],1),/変更/)
  assert.equal(read(here,'personal/custom.js'),'later')
  fs.unlinkSync(path.join(here,'personal/custom.js'))
  invoke(['restore-personal'])
  invoke(['restore-edits'])
  assert.equal(read(here,'web/app.js'),'edited')
  for(const name of [...extras,...custom])assert.equal(read(here,name),'mine')
})

test('restore after a hard interruption reverts both custom code and personal resets',t=>{
  const {base,here,next,invoke}=fixture(t)
  write(base,'fixture.mjs',[
    "import fs from 'node:fs'",
    'const rename=fs.renameSync',
    "fs.renameSync=(from,to)=>{rename(from,to);if(to.endsWith('app.js')||to.endsWith('profile.md'))process.exit(17)}"
  ].join('\n'))
  for(const args of [['reinstall',next],['reset-personal']]){
    write(here,'web/app.js','mine')
    write(here,'personal/profile.md','custom')
    write(here,'personal/plugins/dev/file.js','mine')
    invoke(args,17,['--import','./fixture.mjs'])
    assert.ok(has(here,'.fightlog-pending.json'))
    invoke(['verify'],1)
    invoke(['restore'])
    assert.equal(read(here,'web/app.js'),'mine')
    assert.equal(read(here,'personal/profile.md'),'custom')
    assert.equal(read(here,'personal/plugins/dev/file.js'),'mine')
    assert.ok(!has(here,'.fightlog-pending.json'))
    assert.ok(!has(here,'.fightlog-update.lock'))
  }
})

test('modified backups cannot replace official or personal files',t=>{
  const {here,next,invoke}=fixture(t)
  write(here,'web/app.js','custom')
  write(here,'personal/profile.md','custom')
  invoke(['reinstall',next])
  invoke(['reset-personal'])
  assert.match(invoke(['status']),/改造版の退避先/)
  const folder=kind=>'.fightlog-backups/'+JSON.parse(read(here,'.fightlog-'+kind+'.json')).id
  write(here,folder('edits')+'/before/web/app.js','wrong')
  write(here,folder('personal')+'/before.json','{}')
  assert.match(invoke(['restore-edits'],1),/改造版 変更/)
  assert.match(invoke(['restore-personal'],1),/退避したファイル一覧/)
  assert.equal(read(here,'web/app.js'),'new')
  assert.match(read(here,'personal/profile.md'),/自分用の相談メモ/)
  assert.ok(!has(here,'.fightlog-pending.json'))
})
