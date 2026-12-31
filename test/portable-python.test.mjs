import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'

const root=fileURLToPath(new URL('../',import.meta.url))
const work=path.join(root,'work')
const windows=process.platform==='win32'
const installer=path.join(root,'distribution/setup/python.ps1')
const source=fs.readFileSync(installer,'utf8')
const packages=[...source.matchAll(/'(https:[^']+)'\s*=\s*'([A-F0-9]{64})'/g)]
  .map(([,url,hash])=>[path.basename(url),hash])
const fixture=process.env.FIGHTLOG_TEST_PYTHON_CACHE

function stage(t){
  fs.mkdirSync(work,{recursive:true})
  assert.equal(fs.realpathSync.native(work),work)
  const dir=fs.mkdtempSync(path.join(work,'日本語 Python-'))
  const inode=fs.lstatSync(dir).ino
  t.after(()=>{
    assert.equal(fs.realpathSync.native(dir),dir)
    assert.equal(fs.lstatSync(dir).ino,inode)
    assert.equal(path.dirname(dir),work)
    fs.rmSync(dir,{recursive:true,maxRetries:3})
  })
  const cache=path.join(dir,'tools/cache')
  const target=path.join(dir,'tools/python')
  fs.mkdirSync(cache,{recursive:true})
  fs.mkdirSync(path.join(dir,'setup'))
  fs.copyFileSync(installer,path.join(dir,'setup/python.ps1'))
  const launch=(exe,...args)=>execFileSync(exe,args,{cwd:dir,windowsHide:true,timeout:90000,stdio:'pipe',encoding:'utf8'})
  const install=()=>launch('powershell.exe','-NoProfile','-NonInteractive','-File','setup/python.ps1')
  return {dir,cache,target,install,launch}
}

test('portable Python rejects a directory posing as its archive before going online',{skip:!windows},t=>{
  assert.equal(packages.length,3)
  const {cache,target,install}=stage(t)
  const [zip]=packages[0]
  fs.mkdirSync(path.join(cache,zip))
  assert.throws(install,err=>err.status===1&&err.stderr.includes(zip))
  assert.equal(fs.existsSync(target),false)
})

// Opt in with a folder containing the three upstream archives. Verify all of
// them before invoking the installer so this test cannot trigger downloads.
test('portable Python repairs an incomplete installation and imports the FightLog modules in isolation',
  {skip:!windows||!fixture},t=>{
    const {dir,cache,target,install,launch}=stage(t)
    assert.equal(packages.length,3)
    for(const [name,hash] of packages){
      const dest=path.join(cache,name)
      fs.copyFileSync(path.join(fixture,name),dest)
      assert.equal(createHash('sha256').update(fs.readFileSync(dest)).digest('hex').toUpperCase(),hash)
    }
    fs.mkdirSync(path.join(dir,'scripts'))
    for(const file of ['timeline.py','fight_hud.py','move_sample.py']){
      fs.copyFileSync(path.join(root,'scripts',file),path.join(dir,'scripts',file))
    }
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target,'python.exe'),'partial')
    install()
    const previous=fs.readdirSync(path.join(dir,'tools')).find(name=>name.startsWith('python.previous-'))
    assert.equal(fs.readFileSync(path.join(dir,'tools',previous,'python.exe'),'utf8'),'partial')
    const python=path.join(target,'python.exe')
    const program='import sys,cv2,numpy,timeline,move_sample,fight_hud; assert sys.flags.isolated; print(move_sample.features(numpy.zeros((216,384,3),numpy.uint8)).shape)'
    assert.equal(launch(python,'-X','utf8','-c',program).trim(),'(108, 192, 3)')
    const ino=fs.statSync(python).ino
    install()
    assert.equal(fs.statSync(python).ino,ino)
  })
