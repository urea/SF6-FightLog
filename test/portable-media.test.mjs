import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'

const windows=process.platform==='win32'
const root=fileURLToPath(new URL('../',import.meta.url))
const script=path.join(root,'distribution/setup/media.ps1')
const work=path.join(root,'work')
const source=fs.readFileSync(script,'utf8')
const archive=source.match(/\$build = '([^']+)'/)[1]+'.zip'
const checksum=source.match(/\$archiveHash = '([A-F0-9]{64})'/)[1]
const fixture=process.env.FIGHTLOG_TEST_MEDIA_ZIP

function stage(t){
  fs.mkdirSync(work,{recursive:true})
  assert.equal(fs.realpathSync.native(work),work)
  const dir=fs.mkdtempSync(path.join(work,'media test 日本語-'))
  t.after(()=>{
    assert.equal(fs.realpathSync.native(dir),dir)
    assert.equal(path.dirname(dir),work)
    fs.rmSync(dir,{recursive:true,maxRetries:3})
  })
  fs.mkdirSync(path.join(dir,'setup'))
  fs.copyFileSync(script,path.join(dir,'setup/media.ps1'))
  fs.mkdirSync(path.join(dir,'tools/cache'),{recursive:true})
  const invoke=(exe,...args)=>execFileSync(exe,args,{cwd:dir,encoding:'utf8',windowsHide:true,timeout:45000,stdio:'pipe'})
  const install=()=>invoke('powershell.exe','-NoProfile','-NonInteractive','-File','setup/media.ps1')
  return {dir,install,invoke,cache:path.join(dir,'tools/cache',archive)}
}

test('portable FFmpeg rejects a directory in place of its ZIP before any network access',{skip:!windows},t=>{
  const {dir,install,cache}=stage(t)
  fs.mkdirSync(cache)
  assert.throws(install,err=>err.status===1&&err.stderr.includes(archive))
  assert.equal(fs.existsSync(path.join(dir,'tools/ffmpeg')),false)
})

// Point to a previously downloaded, verified upstream ZIP to exercise the full
// installer without a network request. Never fall back to a system FFmpeg.
test('portable FFmpeg repairs partial installs and supports FightLog output',{skip:!windows||!fixture},t=>{
  const {dir,install,invoke,cache}=stage(t)
  fs.copyFileSync(fixture,cache)
  assert.equal(createHash('sha256').update(fs.readFileSync(cache)).digest('hex').toUpperCase(),checksum)
  const bin=path.join(dir,'tools/ffmpeg/bin')
  const encoder=path.join(bin,'ffmpeg.exe')
  fs.mkdirSync(bin,{recursive:true})
  fs.writeFileSync(encoder,'incomplete')
  install()
  const old=fs.readdirSync(path.join(dir,'tools')).find(name=>name.startsWith('ffmpeg.previous-'))
  assert.equal(fs.readFileSync(path.join(dir,'tools',old,'bin/ffmpeg.exe'),'utf8'),'incomplete')
  const first=fs.statSync(encoder).birthtimeMs
  install()
  assert.equal(fs.statSync(encoder).birthtimeMs,first)
  invoke(encoder,'-nostdin','-v','error','-f','lavfi','-i','color=s=320x180:r=60:d=0.2',
    '-f','lavfi','-i','anullsrc=d=0.2','-vf','drawtext=fontfile=\'C\\:/Windows/Fonts/consola.ttf\':text=FightLog',
    '-c:v','libx264','-c:a','aac','sample.mp4')
  const codecs=JSON.parse(invoke(path.join(bin,'ffprobe.exe'),'-v','error','-show_entries','stream=codec_name','-of','json','sample.mp4'))
  assert.deepEqual(codecs.streams.map(s=>s.codec_name),['h264','aac'])
})
