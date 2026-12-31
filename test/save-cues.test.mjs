import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {saveCues} from '../scripts/save-cues.mjs'

const comment={timeMs:20,text:'おしい！',tone:'neutral',noteId:'review'}
const combo={startMs:0,endMs:100,player:1}
function fixture(t){
  const tmp=fs.realpathSync(os.tmpdir())
  const base=fs.mkdtempSync(path.join(tmp,'fightlog-cues-'))
  t.after(()=>{
    if(path.dirname(fs.realpathSync(base))===tmp&&path.basename(base).startsWith('fightlog-cues-'))
      fs.rmSync(base,{recursive:true})
  })
  const root=path.join(base,'records'),dir=path.join(root,'clip')
  fs.mkdirSync(dir,{recursive:true})
  const record=path.join(dir,'record.json'),file=path.join(dir,'timeline-context.json')
  const source=JSON.stringify({id:'clip',file:'video.mp4',durationMs:300,
    notes:[{id:'review',text:'【解説】ケン戦'},{id:'memo',text:'メモ'}],
    matches:[{startMs:0,endMs:200,rounds:[0,100]}]})
  fs.writeFileSync(record,source)
  return {base,root,file,record,source,save:patch=>saveCues('clip',patch,root),read:()=>JSON.parse(fs.readFileSync(file,'utf8'))}
}

test('CLI merges by original timestamp, preserves context and keeps record.json intact',t=>{
  const {base,file,record,source,save,read}=fixture(t)
  const script=path.join(base,'scripts','save-cues.mjs')
  fs.mkdirSync(path.dirname(script))
  fs.copyFileSync(new URL('../scripts/save-cues.mjs',import.meta.url),script)
  fs.mkdirSync(path.join(base,'lib'))
  for(const name of ['storage.mjs','library.mjs','detect-result.mjs'])
    fs.copyFileSync(new URL('../lib/'+name,import.meta.url),path.join(base,'lib',name))
  const context={fighters:['KEN','本田'],trainingUntilMs:0}
  fs.writeFileSync(file,JSON.stringify(context))
  const patch={comments:[{timeMs:80,text:'ナイス！',tone:'good'},comment],combos:[combo]}
  const result=execFileSync(process.execPath,[script,'clip'],{input:'\uFEFF'+JSON.stringify(patch),encoding:'utf8'})
  assert.deepEqual(JSON.parse(result),{id:'clip',comments:2,combos:1})
  const updated={...comment,text:'足元注意！',tone:'watch'}
  save({comments:[updated]})
  const combos=[{...combo,endMs:90},{startMs:100,endMs:200,player:2}]
  save({combos})
  save({combos})
  assert.deepEqual(read(),{...context,comments:[updated,patch.comments[0]],combos})
  assert.equal(fs.readFileSync(record,'utf8'),source)
})

test('rejects invalid notes, malformed patches, overlaps and round crossings atomically',t=>{
  const {save,file}=fixture(t)
  save({combos:[combo]})
  const original=fs.readFileSync(file,'utf8')
  const invalid=[{},null,[],{comments:[]},{comments:null},{comments:[comment,comment]},
    {comments:[comment],extra:true},
    ...[{timeMs:-1},{timeMs:300},{timeMs:0.5},{text:' '},{text:'a\nb'},{text:'a'.repeat(81)},
      {tone:'unknown'},{noteId:'memo'},{noteId:'missing'}].map(v=>({comments:[{...comment,...v}]})),
    ...[{endMs:101},{endMs:0},{player:0},{endMs:301},{startMs:210,endMs:250},{startMs:40,player:2}]
      .map(v=>({comments:[comment],combos:[{...combo,...v}]}))]
  for(const patch of invalid)assert.throws(()=>save(patch))
  assert.equal(fs.readFileSync(file,'utf8'),original)
  assert.ok(!fs.existsSync(file+'.new'))
})

test('試合を分割した後でも新しい一言は保存でき、追加区間の境界はチェックする',t=>{
  const {save,record,source,read}=fixture(t)
  save({combos:[combo]})
  const clip=JSON.parse(source)
  clip.matches[0].rounds=[0,60,100]
  fs.writeFileSync(record,JSON.stringify(clip))
  save({comments:[comment]})
  assert.deepEqual(read(),{comments:[comment],combos:[combo]})
  assert.throws(()=>save({combos:[combo]}),/同一ラウンド/)
})

test('始動または締めの片方だけを更新し、空文字でその候補だけを隠す',t=>{
  const {save,read}=fixture(t)
  save({combos:[{...combo,starter:'中足'}]})
  save({combos:[{...combo,finisher:'SA1'}]})
  assert.deepEqual(read().combos,[{...combo,starter:'中足',finisher:'SA1'}])
  save({combos:[{...combo,starter:''}]})
  for(const finisher of [null,' ','x'.repeat(41),1,'a\nb',' a']) {
    assert.throws(()=>save({combos:[{...combo,finisher}]}))
  }
  assert.deepEqual(read().combos,[{...combo,starter:'',finisher:'SA1'}])
})

test('rejects path traversal, conflicting writers and broken existing files',t=>{
  const {save,root,file}=fixture(t)
  const patch={comments:[comment]}
  for(const id of ['../clip','..','C:\\tmp','a/b','clip.'])assert.throws(()=>saveCues(id,patch,root))
  fs.writeFileSync(file+'.new','other')
  assert.throws(()=>save(patch))
  assert.equal(fs.readFileSync(file+'.new','utf8'),'other')
  fs.unlinkSync(file+'.new')
  for(const broken of ['{','[]','null','{"comments":{}}','{"combos":[{}]}']){
    fs.writeFileSync(file,broken)
    assert.throws(()=>save(patch))
    assert.equal(fs.readFileSync(file,'utf8'),broken)
  }
})
