import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {configured,fetchRelease,stageRelease,inspectZip} from '../distribution/releases.mjs'
import {signRelease} from '../scripts/sign-release.mjs'

// Ephemeral, in-memory test key. All HTTP responses below are local fixtures.
const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const pins={repository:'example/FightLog',publicKey:publicKey.export({type:'spki',format:'pem'})}
const version='2027.01.02',currentVersion='2026.12.31-preview.6'
const info={tag_name:'v'+version,draft:false,prerelease:false}
const windows={skip:process.platform!=='win32'}
function root(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-release-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  fs.writeFileSync(path.join(dir,'release.json'),JSON.stringify({version:currentVersion}))
  return dir
}
function archive(extra={},tag=version){
  const data={'server.mjs':'server','update.mjs':'updater','update-source.json':JSON.stringify(pins),
    'web/日本語.css':'body{}','.gitignore':'records/',...extra}
  const files=Object.fromEntries(Object.entries(data).map(([n,v])=>[n,createHash('sha256').update(v).digest('hex')]))
  data['release.json']??=JSON.stringify({format:1,version:tag,files})
  const ps=String.raw`
  $ErrorActionPreference='Stop'
  Add-Type -AssemblyName System.IO.Compression
  $items=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TEST_FILES)) | ConvertFrom-Json
  $m=[IO.MemoryStream]::new()
  $z=[IO.Compression.ZipArchive]::new($m,[IO.Compression.ZipArchiveMode]::Create,$true)
  foreach($item in $items) {
    $s=$z.CreateEntry($item[0]).Open()
    $b=[Text.Encoding]::UTF8.GetBytes($item[1])
    $s.Write($b,0,$b.Length)
    $s.Dispose()
  }
  $z.Dispose()
  $m.WriteTo([Console]::OpenStandardOutput())
  $m.Dispose()
  `
  const result=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,
      env:{...process.env,TEST_FILES:Buffer.from(JSON.stringify(Object.entries(data))).toString('base64')}})
  assert.equal(result.status,0,result.stderr?.toString())
  return result.stdout
}
const request=(zip,meta,calls,release=info)=>async(url,opts)=>{
  assert.equal(opts.redirect,'manual')
  calls.push(url)
  if(url.startsWith('https://api.github.com/'))return Response.json(release)
  if(url.endsWith('FightLog.update.json'))return Response.json(meta)
  if(url.endsWith('FightLog.zip'))return Response.redirect('https://release-assets.githubusercontent.com/fixture')
  if(url==='https://release-assets.githubusercontent.com/fixture')return new Response(zip)
  assert.fail(url)
}
test('disabled pins, invalid tags and untrusted redirects do not contact another host',async t=>{
  const options={root:root(t),pins,fetchImpl:()=>assert.fail('unexpected network')}
  assert.equal(configured({}),false)
  assert.equal(configured(pins),true)
  await assert.rejects(fetchRelease({...options,pins:{...pins,repository:'a/../b'}}),/未設定/)
  await assert.rejects(fetchRelease({...options,version:'../../outside'}),/バージョン/)
  let calls=0
  await assert.rejects(fetchRelease({...options,fetchImpl:()=>{
    calls++;return Response.redirect('https://example.org/releases')
  }}),/公式/)
  assert.equal(calls,1)
})
test('latest updates reject previews, drafts, oversized replies and skip stale releases',async t=>{
  const options={root:root(t),pins}
  for(const changes of [{draft:true},{prerelease:true},{tag_name:'v2028.01.02-preview.1'}]){
    await assert.rejects(fetchRelease({...options,fetchImpl:async()=>Response.json({...info,...changes})}))
  }
  for(const currentVersion of [version,'2027.01.10','2028.01.01-preview.1']){
    assert.equal(await fetchRelease({...options,currentVersion,fetchImpl:async()=>Response.json(info)}),null)
  }
  await assert.rejects(fetchRelease({...options,fetchImpl:async()=>new Response(Buffer.alloc(1024*1024+1))}),/大きすぎ/)
  await assert.rejects(fetchRelease({...options,fetchImpl:async()=>new Response('',{status:404})}),/404/)
})
test('同日改訂版のあとも翌日の正式版を取得でき、前日の改訂版には戻らない',windows,async t=>{
  const folder=root(t),patch='2027.01.0201',tomorrow='2027.01.03'
  const zip=archive({},tomorrow),meta=signRelease(zip,privateKey)
  const next=await fetchRelease({root:folder,pins,currentVersion:patch,
    fetchImpl:request(zip,meta,[],{...info,tag_name:'v'+tomorrow})})
  assert.equal(next?.version,tomorrow)
  next.dispose()
  const cached=await stageRelease({root:folder,pins,version:tomorrow,currentVersion:patch})
  assert.equal(cached?.version,tomorrow)
  cached.dispose({cache:true})
  for(const currentVersion of [patch,'2027.01.0202',tomorrow,'2027.01.10']){
    const calls=[]
    const result=await fetchRelease({root:folder,pins,currentVersion,
      fetchImpl:request(zip,meta,calls,{...info,tag_name:'v'+patch})})
    assert.equal(result,null)
    assert.equal(calls.length,1)
  }
})
test('publisher signed ZIP verifies end to end, including deferred offline apply and stale cache',windows,async t=>{
  const folder=root(t),zip=archive(),meta=signRelease(zip,privateKey),calls=[]
  const result=await fetchRelease({root:folder,pins,fetchImpl:request(zip,meta,calls)})
  t.after(()=>result.dispose())
  assert.equal(result.version,version)
  assert.equal(calls[0],'https://api.github.com/repos/example/FightLog/releases/latest')
  assert.equal(calls[1],'https://github.com/example/FightLog/releases/download/v'+version+'/FightLog.update.json')
  assert.equal(fs.readFileSync(path.join(result.dir,'web/日本語.css'),'utf8'),'body{}')
  assert.equal(fs.existsSync(path.join(folder,'server.mjs')),false)
  result.dispose()
  assert.equal(fs.existsSync(result.dir),false)
  assert.equal(await stageRelease({root:folder,pins,version,currentVersion:version}),null)
  const cached=await stageRelease({root:folder,pins,version,currentVersion})
  t.after(()=>cached.dispose())
  assert.equal(fs.readFileSync(path.join(cached.dir,'server.mjs'),'utf8'),'server')
  fs.writeFileSync(path.join(folder,'.fightlog-downloads',version+'.zip'),'tampered')
  await assert.rejects(stageRelease({root:folder,pins,version}),/一致/)
  cached.dispose({cache:true})
  assert.deepEqual(fs.readdirSync(path.join(folder,'.fightlog-downloads')),[])
})
test('exact version repair also supports a preview tag and will not silently substitute another version',windows,async t=>{
  const folder=root(t),zip=archive({},currentVersion),meta=signRelease(zip,privateKey),calls=[]
  const options={root:folder,pins,version:currentVersion}
  await assert.rejects(fetchRelease({...options,fetchImpl:request(zip,meta,[])}),/指定/)
  const r=await fetchRelease({...options,fetchImpl:request(zip,meta,calls,
    {...info,tag_name:'v'+currentVersion,prerelease:true})})
  t.after(()=>r.dispose())
  assert.ok(calls[0].endsWith('/releases/tags/v'+currentVersion))
  assert.equal(r.version,currentVersion)
  await assert.rejects(stageRelease({...options,currentVersion:'2025.12.31'}),/正式版/)
})
test('tampering, key mismatch and a release from another repository fail closed',windows,async t=>{
  const folder=root(t),zip=archive(),meta=signRelease(zip,privateKey)
  const other=generateKeyPairSync('ed25519')
  const check=(bytes,desc,p=pins)=>fetchRelease({root:folder,pins:p,fetchImpl:request(bytes,desc,[])})
  for(const bad of [{...meta,repository:'other/FightLog'},{...meta,version:currentVersion},{...meta,signature:''}]){
    await assert.rejects(check(zip,bad),/署名/)
  }
  await assert.rejects(check(zip,meta,{...pins,publicKey:other.publicKey.export({type:'spki',format:'pem'})}),/署名/)
  await assert.rejects(check(Buffer.alloc(zip.length),meta),/一致/)
  assert.throws(()=>signRelease(zip,other.privateKey),/一致/)
})
test('archives with unsafe names, extra files, or untrusted configuration cannot be signed',windows,()=>{
  for(const entry of ['../outside','web/../file','web/CON.txt','web/custom:ads','personal/style.css','SERVER.mjs']){
    assert.throws(()=>inspectZip(archive({[entry]:'ignore'})),/重複/)
  }
  assert.throws(()=>inspectZip(archive({'release.json':JSON.stringify({format:1,version,files:{}})})),/一覧/)
  assert.throws(()=>inspectZip(archive({'update-source.json':'{}'})),/未設定/)
})
