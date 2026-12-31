import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {personalAssets} from '../lib/personal.mjs'
import {personalControls} from '../web/maintenance.js'

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-personal-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const dir=path.join(root,'personal')
  fs.mkdirSync(path.join(dir,'plugins'),{recursive:true})
  const write=(name,text)=>fs.writeFileSync(path.join(dir,name),text)
  const api=personalAssets(root)
  return {dir,write,api}
}

test('個人用ファイルは許可したJSのスナップショットとCSSに限定し、編集を検出する',t=>{
  const {api,write}=fixture(t)
  write('profile.md','private')
  write('plugins/配色.js','v1')
  write('style.css','')
  assert.equal(api.stylesheet().length,0)
  assert.equal(api.refresh(),null)
  write('custom.js',"import './plugins/配色.js'")
  const {revision}=api.refresh()
  const prefix='/personal/'+revision+'/'
  const plugin=prefix+'plugins/'+encodeURIComponent('配色')+'.js'
  assert.match(api.script(prefix+'custom.js').toString(),/配色/)
  assert.equal(api.script(plugin).toString(),'v1')
  for(const name of ['profile.md','style.css','plugins/../../profile.md','%2e%2e%2fprofile.md','%','plugins/nested.js'])
    assert.equal(api.script(prefix+name),null)
  write('plugins/配色.js','v2')
  assert.equal(api.script(plugin).toString(),'v1')
  const next=api.refresh()
  assert.notEqual(next.revision,revision)
  assert.equal(api.script(plugin),null)
  assert.equal(api.script(plugin.replace(revision,next.revision)).toString(),'v2')
  write('custom.js','third')
  assert.notEqual(api.refresh().revision,next.revision)
  write('custom.js',Buffer.alloc(256*1024+1))
  assert.ok(api.refresh().error)
  assert.equal(api.script(prefix+'custom.js'),null)
})

test('異常な個人用JSの有無が個人用CSSや本体を妨げない',t=>{
  const {api,write,dir}=fixture(t)
  write('style.css','ok')
  write('custom.js','')
  write('plugins/invalid name.js','')
  assert.ok(api.refresh().error)
  assert.equal(api.stylesheet().toString(),'ok')
  fs.unlinkSync(path.join(dir,'plugins/invalid name.js'))
  for(let n=0;n<33;n++)write('plugins/'+n+'.js','')
  assert.ok(api.refresh().error)
})

function ui(){
  const fields={},memory=new Map(),calls=[]
  const $=key=>fields[key]??={}
  const browser={localStorage:{
    getItem:key=>memory.get(key),setItem:(key,v)=>memory.set(key,v),removeItem:key=>memory.delete(key)
  }}
  const init={desktopPid:123,personal:{revision:'a'.repeat(64)}}
  const show=(safeMode=false,load=url=>calls.push(url))=>personalControls({
    $,put:(id,v)=>$(id).textContent=v,visible:(id,v)=>$(id).hidden=!v,notify:()=>{},init,safeMode
  },browser,load)
  return {init,fields,calls,show,memory}
}

test('PCの明示許可は同じJSにだけ適用し、LAN閲覧とセーフモードでは読み込まない',async()=>{
  const {init,fields,calls,show,memory}=ui()
  await show()
  const box=fields.personalScripts
  assert.equal(box.checked,false)
  box.checked=true
  box.onchange()
  assert.equal(calls.length,0)
  await show(true)
  init.mobile=true
  await show()
  init.mobile=false
  assert.equal(calls.length,0)
  await show()
  assert.deepEqual(calls,['/personal/'+init.personal.revision+'/custom.js'])
  init.personal.revision='b'.repeat(64)
  await show()
  assert.equal(box.checked,false)
  assert.equal(calls.length,1)
  box.checked=true
  box.onchange()
  await show(false,()=>{throw Error('syntax')})
  assert.equal(memory.size,0)
  assert.equal(box.checked,false)
})

test('PCとスマホの支援入口は共通ダイアログを開き、準備中の支援先には移動できない',()=>{
  const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8')
  const banners=html.match(/<button[^>]*class="supportBanner".*?<\/button>/g)
  assert.equal(banners?.length,2)
  for(const banner of banners){
    assert.match(banner,/type="button".*aria-controls="supportDialog".*開発を支援/)
    assert.doesNotMatch(banner,/disabled|準備中|href=|formaction|https?:/)
  }
  const dialog=html.match(/<dialog id="supportDialog"[\s\S]*?<\/dialog>/)[0]
  assert.match(dialog,/<form method="dialog"[\s\S]*?閉じる/)
  assert.doesNotMatch(dialog,/href=|action=|onclick|https?:/)
  const methods=dialog.match(/<button type="button".*?<\/button>/g)
  assert.deepEqual(methods.map(method=>method.match(/<span>([^<]+)<\/span>/)[1]),['OFUSE','note','GitHub Sponsors'])
  for(const method of methods)assert.match(method,/ disabled>.*準備中/)
})
