// Only a published release, signed by the key pinned in the distribution,
// may become an update candidate. Nothing from a candidate is executed here.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash,createPublicKey,randomUUID,verify} from 'node:crypto'
import {spawnSync} from 'node:child_process'

const limit=16*1024*1024,metaLimit=4096
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const check=(condition,message)=>{if(!condition)throw Error(message)}
const parse=bytes=>JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const repository=/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/i
// YYYY.MM.DD, or YYYY.MM.DDnn for a same-day revision. Compare the day
// before the revision so that 03 follows 0201. Keep the signed tag verbatim.
function parts(version){
  const m=typeof version==='string'&&/^(\d{1,6})\.(\d{1,3})\.(\d{1,6})(?:-preview\.(\d{1,6}))?$/.exec(version)
  check(m,'配布版のバージョン表記が不正です。')
  const date=m[3],revised=date.length===4
  const day=revised?+date.slice(0,2):+date
  const revision=revised?+date.slice(2):0
  return [+m[1],+m[2],day,revision,m[4]===undefined?Infinity:+m[4]]
}
function newer(version,current){
  const a=parts(version),b=parts(current)
  const i=a.findIndex((v,n)=>v!==b[n])
  return i!==-1&&a[i]>b[i]
}
export function configured(pins){
  if(typeof pins?.repository!=='string'||!repository.test(pins.repository)||
    typeof pins.publicKey!=='string'||!pins.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'))return false
  try{return createPublicKey(pins.publicKey).asymmetricKeyType==='ed25519'}catch{return false}
}
function assertPins(pins){
  check(configured(pins),'公式の更新元と署名の確認用鍵が未設定です。')
}
export function signedBytes({repository,version,size,sha256}){
  return Buffer.from(JSON.stringify(['SF6-FightLog/FightLog.zip/v1',repository,version,size,sha256]))
}
function authenticate(meta,pins,version){
  check(meta?.format===1&&meta.repository===pins.repository&&meta.version===version&&
    Number.isSafeInteger(meta.size)&&meta.size>0&&meta.size<=limit&&/^[a-f0-9]{64}$/.test(meta.sha256)&&
    typeof meta.signature==='string'&&verify(null,signedBytes(meta),pins.publicKey,Buffer.from(meta.signature,'base64')),
  '更新用ファイルの署名または配布情報を確認できません。')
}

// Read the ZIP with Windows' bundled .NET library. No archive names are
// passed to a shell or to extraction APIs. Return bounded data to Node, which
// checks the exact manifest, paths and hashes before creating any files.
const readArchive=String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$zip = [IO.Compression.ZipArchive]::new([Console]::OpenStandardInput(),[IO.Compression.ZipArchiveMode]::Read)
try {
  if ($zip.Entries.Count -gt 1024) { throw 'Too many entries' }
  $total = 0L
  foreach ($e in $zip.Entries) {
    $total += $e.Length
    if ($e.FullName.Length -gt 240 -or $e.Length -lt 1 -or $total -gt 32MB) { throw 'Entry limit' }
    $s = $e.Open()
    try {
      $b = [byte[]]::new($e.Length)
      $pos = 0
      while ($pos -lt $b.Length) {
        $n = $s.Read($b,$pos,$b.Length-$pos)
        if (!$n) { throw 'Truncated entry' }
        $pos += $n
      }
      if ($s.ReadByte() -ne -1) { throw 'Invalid size' }
      $name = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($e.FullName))
      [Console]::WriteLine($name + ' ' + [Convert]::ToBase64String($b))
    } finally { $s.Dispose() }
  }
} finally { $zip.Dispose() }
`
function valid(name){
  if(name==='.gitignore')return true
  if(name.includes('/')&&!/^(web|lib|scripts|setup|reference\/moves)\//.test(name)&&name!=='reference/export-match.md')return false
  if(/^(records|runtime|exports|personal|tools|work)$/i.test(name))return false
  return name.split('/').every(p=>/^[\p{L}\p{Nd}_.() -]+$/u.test(p)&&!/^[. ]|[. ]$/.test(p)&&
    !/^(con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(p))
}
export function inspectZip(bytes){
  check(bytes.length<=limit,'更新用ZIPが大きすぎます。')
  const result=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',readArchive],
    {input:bytes,windowsHide:true,encoding:'utf8',maxBuffer:48*1024*1024,timeout:30000})
  check(result.status===0,'更新用ZIPを読み込めません。')
  const contents=new Map(),seen=new Set()
  for(const line of result.stdout.trimEnd().split(/\r?\n/)){
    const [raw,data]=line.split(' '),name=Buffer.from(raw,'base64').toString('utf8')
    const key=name.normalize().toUpperCase()
    check(valid(name)&&!seen.has(key),'配布対象外または重複したファイルです。')
    seen.add(key)
    contents.set(name,Buffer.from(data,'base64'))
  }
  check(contents.has('release.json')&&contents.has('update-source.json'),'配布情報が不足しています。')
  const {version,files,format}=parse(contents.get('release.json'))
  parts(version)
  const pins=parse(contents.get('update-source.json'))
  assertPins(pins)
  check(format===1&&files?.['server.mjs']&&files['update.mjs']&&!files['release.json']&&
    Object.keys(files).length+1===contents.size&&Object.entries(files).every(([name,digest])=>
      contents.has(name)&&hash(contents.get(name))===digest),'配布ファイルの一覧または内容が一致しません。')
  return {version,pins,contents}
}

function regular(file,max){
  const info=stat(file)
  check(info?.isFile()&&info.nlink===1&&info.size<=max,'更新用のファイルがないか、不正な形式です。')
  return fs.readFileSync(file)
}
function cache(root,version,create){
  parts(version)
  const dir=path.resolve(root,'.fightlog-downloads')
  if(!stat(dir)&&create)fs.mkdirSync(dir)
  check(stat(dir)?.isDirectory()&&!path.relative(dir,fs.realpathSync.native(dir)),'更新キャッシュを確認できません。')
  return {meta:path.join(dir,version+'.json'),zip:path.join(dir,version+'.zip')}
}
function replace(file,data){
  if(stat(file))check(stat(file).isFile()&&stat(file).nlink===1,'更新キャッシュのファイルが不正です。')
  const temp=file+'.'+randomUUID()
  fs.writeFileSync(temp,data,{flag:'wx',flush:true})
  try{fs.renameSync(temp,file)}finally{if(stat(temp))fs.unlinkSync(temp)}
}
function stage(paths,meta,bytes,pins){
  check(bytes.length===meta.size&&hash(bytes)===meta.sha256,'更新用ZIPの内容が署名と一致しません。')
  const {version,contents,pins:next}=inspectZip(bytes)
  check(version===meta.version&&next.repository===pins.repository&&next.publicKey.trim()===pins.publicKey.trim(),
    '更新先の版、配布元または署名の確認用鍵が一致しません。')
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'FightLog-update-'))
  const dispose=({cache=false}={})=>{
    fs.rmSync(dir,{recursive:true,force:true})
    if(cache)for(const file of Object.values(paths))if(stat(file)?.isFile())fs.unlinkSync(file)
  }
  try{
    for(const [name,data] of contents){
      const file=path.join(dir,name)
      fs.mkdirSync(path.dirname(file),{recursive:true})
      fs.writeFileSync(file,data,{flag:'wx'})
    }
    return {version,dir,dispose}
  }catch(e){dispose();throw e}
}
export async function stageRelease({root,pins,version,currentVersion}){
  assertPins(pins)
  if(currentVersion){
    if(!newer(version,currentVersion))return null
    check(!version.includes('-'),'自動更新は正式版のみです。')
  }
  const paths=cache(root,version,false)
  const meta=parse(regular(paths.meta,metaLimit))
  authenticate(meta,pins,version)
  return stage(paths,meta,regular(paths.zip,limit),pins)
}

const allowed=new Set(['github.com','api.github.com','release-assets.githubusercontent.com',
  'objects.githubusercontent.com','github-releases.githubusercontent.com'])
async function request(url,max,fetchImpl,signal){
  const timeout=AbortSignal.timeout(45000)
  const stop=signal?AbortSignal.any([signal,timeout]):timeout
  for(let hop=0;hop<4;hop++){
    const target=new URL(url)
    check(target.protocol==='https:'&&allowed.has(target.host)&&!target.username&&!target.password,'配布先が公式のGitHubではありません。')
    const r=await fetchImpl(target.href,{redirect:'manual',signal:stop,credentials:'omit',
      headers:{'User-Agent':'SF6-FightLog-Updater'}})
    if([301,302,303,307,308].includes(r.status)&&r.headers.has('location')){
      await r.body?.cancel()
      url=new URL(r.headers.get('location'),target).href
      continue
    }
    if(!r.ok||Number(r.headers.get('content-length'))>max||!r.body){
      await r.body?.cancel()
      throw Error('GitHubから更新用ファイルを取得できません。HTTP '+r.status)
    }
    const chunks=[]
    let size=0
    for await(const chunk of r.body){
      size+=chunk.length
      check(size<=max,'更新用ファイルが大きすぎます。')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  throw Error('配布先の転送回数が多すぎます。')
}
export async function fetchRelease({root,pins,version,currentVersion,fetchImpl=fetch,signal}){
  assertPins(pins)
  const get=(url,max)=>request(url,max,fetchImpl,signal)
  const exact=version!==undefined
  if(exact)parts(version)
  const endpoint=exact?'tags/v'+version:'latest'
  const info=parse(await get('https://api.github.com/repos/'+pins.repository+'/releases/'+endpoint,1024*1024))
  check(info?.draft===false&&typeof info.tag_name==='string'&&info.tag_name.startsWith('v'),'公開済みの版を確認できません。')
  const tag=info.tag_name.slice(1)
  parts(tag)
  if(exact)check(tag===version,'指定した版が見つかりません。')
  else{
    check(info.prerelease===false&&!tag.includes('-'),'正式版ではありません。')
    currentVersion??=parse(regular(path.join(root,'release.json'),1024*1024)).version
    if(!newer(tag,currentVersion))return null
  }
  const base='https://github.com/'+pins.repository+'/releases/download/v'+tag+'/FightLog.'
  const raw=await get(base+'update.json',metaLimit),meta=parse(raw)
  authenticate(meta,pins,tag)
  const bytes=await get(base+'zip',meta.size)
  const paths=cache(root,tag,true)
  const release=stage(paths,meta,bytes,pins)
  try{
    replace(paths.zip,bytes)
    replace(paths.meta,raw)
    return release
  }catch(e){release.dispose();throw e}
}
