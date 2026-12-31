// Standalone PC build. A new runtime dependency must be reviewed and added here.
// There is deliberately no source/destination override on the CLI and no publish step.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'

const project=fileURLToPath(new URL('../',import.meta.url))
const revision='1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b'
const snapshot='reference/moves/snapshots/'+revision+'.json'
const checksum='63d413e06806b9d4aaab7930143052f08973fa8efd40838d2e75233424caf893'
const indexFile='reference/moves/current.txt'
import {version} from '../lib/version.mjs'
export {version}

// Each entry names a single file. Don't infer an allowlist from a directory,
// a local active snapshot pointer, or a user's installed configuration.
export const packageFiles=Object.freeze([
  'server.mjs','package.json','LICENSE','distribution/README.md','distribution/AGENTS.md','distribution/.gitignore',
  'distribution/start.cmd','distribution/Setup.cmd','distribution/Update.cmd','distribution/fightlog.mjs',
  'distribution/update.mjs','distribution/setup/Installer.cs','distribution/setup/node.ps1','distribution/setup/media.ps1',
  'distribution/setup/python.ps1','distribution/setup/install.ps1','distribution/setup/maintenance.ps1',
  'distribution/Uninstall.cmd','distribution/setup/integration.ps1','distribution/setup/uninstall.ps1',
  'distribution/update-source.json','distribution/maintenance.mjs','distribution/releases.mjs',
  'distribution/setup/auto-update.ps1','lib/personal.mjs',
  'Data.cmd','scripts/storage.mjs','lib/storage.mjs','lib/storage-ui.ps1',
  'lib/version.mjs','lib/maintenance.mjs','lib/recording-guard.mjs','lib/windows-obs.ps1',
  'lib/obs-quality.mjs','lib/retention.mjs','lib/retention-files.mjs',
  'lib/desktop.mjs','lib/recycle.mjs','lib/recycle.ps1',
  'lib/windows.mjs','lib/windows-login.ps1','lib/windows-tray.ps1',
  'web/index.html','web/app.js','web/style.css','web/mark.svg','web/combo.js','web/maintenance.js',
  'web/fighters.js','web/playlist.js','web/search.js','web/sharing.js','web/timeline.js',
  'lib/auto-start.mjs','lib/auto-stop.mjs','lib/capture-options.mjs','lib/compact.mjs',
  'lib/detect-hud.mjs','lib/detect-labels.mjs','lib/detect-names.mjs','lib/detect-ocr.ps1',
  'lib/detect-profile.mjs','lib/detect-result.mjs','lib/detect.mjs','lib/nameplates.mjs','lib/export-match.mjs',
  'lib/library.mjs','lib/match-edit.mjs','lib/moves.mjs','lib/nameplate-cache.mjs','lib/obs.mjs','lib/recorder.mjs',
  'lib/sharing.mjs','lib/thumbs.mjs','lib/timeline.mjs','lib/player-name.mjs',
  'lib/fragments.mjs','lib/live.mjs','lib/live-index.mjs',
  'scripts/doctor.mjs','scripts/correct.mjs','scripts/edit-match.mjs','scripts/export-match.mjs',
  'scripts/fight_hud.py','scripts/move_sample.py','scripts/moves-update.mjs','scripts/moves.mjs',
  'scripts/review.mjs','scripts/refresh-nameplates.mjs','scripts/save-cues.mjs','scripts/save-review.mjs','scripts/setup-obs.mjs',
  'scripts/timeline.py','scripts/refresh-profiles.mjs',
  'reference/moves/README.md','reference/moves/SF6-Sensei-NOTICE.txt',snapshot,
  'reference/export-match.md'
])

const check=(ok,message)=>{if(!ok)throw Error(message)}
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const utf8=new TextDecoder('utf-8',{fatal:true})

export function sourceFile(root,name){
  const parts=name.split('/')
  let dir=root
  for(const segment of parts.slice(0,-1)){
    dir=path.join(dir,segment)
    check(stat(dir)?.isDirectory(),'配布元のフォルダがないかリンクです　'+segment)
  }
  const file=path.join(root,name)
  const info=stat(file)
  check(info?.isFile()&&info.nlink===1&&info.size>0,'配布に必要な単独ファイルを確認してください　'+name)
  return file
}

export function inspect(name,bytes){
  const text=utf8.decode(bytes)
  check(!text.includes('\0'),'バイナリを含むファイル　'+name)
  if(name===snapshot){
    // Insensitive to a checkout's CRLF conversion, otherwise byte-for-byte.
    const value=createHash('sha256').update(text.replaceAll('\r\n','\n')).digest('hex')
    check(value===checksum,'配布用に確認した技データと一致しません')
    return text
  }
  const privateMarkers=[
    /[a-z]:[\\/]+(?:users|archive)[\\/]/i,
    /(?:\/Users\/|\/home\/)[\w.-]+\//,
    /\/buckler\/[^/\s]+\/profile\/\d+/i,
    /\b\d{14}_[0-9a-f]{8}-[0-9a-f]{3}\b/i,
    /(?:server_password|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\r\n]{6,}["']/i,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(?:reference[\\/]honda[\\/]|[\w.-]+-sf6\.github\.io)/i
  ]
  check(!privateMarkers.some(re=>re.test(text)),'個人用パス、録画ID、私用資料または固定の認証情報を確認してください　'+name)
  return text
}

export function collect(root){
  const files=new Map(),references=[]
  for(const name of packageFiles){
    const src=sourceFile(root,name)
    const relative=name.replace(/^distribution\//,'')
    check(!files.has(relative)&&!path.isAbsolute(relative)&&!relative.split('/').includes('..'),'配布先が重複または不正です　'+name)
    const bytes=fs.readFileSync(src)
    const text=inspect(name,bytes)
    if(/\.m?js$/.test(relative)){
      for(const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\bnew URL\(\s*)['"](\.\.?\/[^'"]+\.(?:m?js|py|ps1))['"]/g)){
        references.push([relative,path.posix.join(path.posix.dirname(relative),m[1])])
      }
    }
    // The installed guide moves up one directory, alongside reference/.
    files.set(relative,name==='distribution/README.md'?
      {bytes:Buffer.from(text.replaceAll('](../reference/','](reference/'))}:{src,bytes})
  }
  for(const [name,dep] of references)check(files.has(dep),'配布対象に未登録の依存ファイル　'+name+' → '+dep)
  files.set(indexFile,{bytes:Buffer.from(revision+'\n')})
  const hashes=Object.fromEntries([...files].map(([name,{bytes}])=>[name,createHash('sha256').update(bytes).digest('hex')]))
  files.set('release.json',{bytes:Buffer.from(JSON.stringify({format:1,version,files:hashes},null,2)+'\n')})
  return files
}

export function packageStandalone(base=project){
  const root=fs.realpathSync.native(base)
  const files=collect(root) // Complete preflight before creating anything.
  return writeTree(root,files,'FightLog-')
}

export function writeTree(root,files,prefix){
  check(['FightLog-','GitHub-'].includes(prefix),'作成先が不正です')
  for(const relative of files.keys())check(/^[^\\:]+$/.test(relative)&&relative.split('/').every(v=>v&&v!=='.'&&v!=='..'),'ファイル名が不正です')
  const work=path.join(root,'work')
  if(!stat(work))fs.mkdirSync(work)
  check(stat(work)?.isDirectory()&&fs.realpathSync.native(work)===work,'work はプロジェクト直下の実フォルダにしてください')
  const destination=fs.mkdtempSync(path.join(work,prefix))
  const created=[],dirs=new Set()
  let bytes=0
  try{
    for(const [relative,item] of files){
      const target=path.join(destination,relative)
      let folder=destination
      for(const segment of relative.split('/').slice(0,-1)){
        folder=path.join(folder,segment)
        if(!dirs.has(folder)){
          fs.mkdirSync(folder)
          dirs.add(folder)
        }
        check(stat(folder)?.isDirectory(),'作成先が変更されました')
      }
      if(item.src)fs.copyFileSync(item.src,target,fs.constants.COPYFILE_EXCL)
      else fs.writeFileSync(target,item.bytes,{flag:'wx'})
      created.push(target)
      check(stat(target)?.isFile()&&fs.readFileSync(target).equals(item.bytes),'コピー後の内容が異なります　'+relative)
      bytes+=item.bytes.length
    }
    return {folder:'work/'+path.basename(destination),version,files:files.size,bytes,revision}
  }catch(e){
    // Do not traverse or recursively delete anything that was not authored here.
    if(stat(destination)?.isDirectory()&&fs.realpathSync.native(destination)===destination){
      for(const file of created.reverse()){
        try{if(stat(file)?.isFile()&&fs.realpathSync.native(file)===file)fs.unlinkSync(file)}catch{}
      }
      for(const folder of [...dirs].reverse()){
        try{if(stat(folder)?.isDirectory()&&fs.realpathSync.native(folder)===folder)fs.rmdirSync(folder)}catch{}
      }
      try{fs.rmdirSync(destination)}catch{}
    }
    throw e
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv.length!==2)throw Error('node scripts/package.mjs を引数なしで実行してください')
    console.log(JSON.stringify(packageStandalone(),null,2))
  }catch(e){console.error(e.message);process.exitCode=1}
}
