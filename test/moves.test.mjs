import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdtemp,rm,writeFile,readdir,copyFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {loadMoves,chooseMoves,versions,coverage,roster,findMoves,superNames} from '../lib/moves.mjs'
import {buildCharacter,importData,saveSnapshot} from '../scripts/moves-update.mjs'

const initial='1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b'
const data=await loadMoves(initial)
const search=(name,q,options)=>findMoves(data,name,q,options)
const inputs=(name,q,options)=>search(name,q,options).moves.map(x=>x.input).sort()
const cli=(file,...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/'+file,import.meta.url)),...args],{encoding:'utf8',windowsHide:true})

test('SA候補は同じ消費レベルの和名が一意でダメージがある場合だけ添える',()=>{
  const names=superNames(data)
  assert.equal(names.EHONDA.SA3,'千秋楽')
  assert.equal(names.EHONDA.SA2,'スーパー鬼無双')
  assert.equal(names.KEN.SA3,'神龍烈破')
  assert.equal(names.RYU?.SA1,undefined)
  assert.equal(names.AKUMA?.SA3,undefined)
  assert.equal(names.JURI?.SA2,undefined)
  assert.equal(names.YASMINE?.SA2,undefined)
})

test('public snapshot covers all 32 known roster entries, keeps variants and missing fields',async()=>{
  const report=coverage(data)
  assert.equal(report.characters,32)
  assert.equal(report.rows,2442)
  assert.equal(report.uniqueCharacterInputs,2262)
  assert.equal(report.gameVersionKnown,0)
  assert.equal(report.missing.ja,359)
  assert.equal(report.missing.startup,32)
  assert.equal(report.missingSuperLevel,37)
  assert.equal(report.license,'CC BY-SA 4.0')
  assert.match(report.credit,/SuperCombo Wiki.*SF6 Sensei/)
  assert.match(report.upstream,new RegExp(initial))
  const entries=roster(data).characters
  assert.equal(new Set(entries.map(c=>c.name)).size,32)
  for(const c of entries){
    assert.notEqual(c.name,'不明')
    assert.ok(c.hp>0)
    assert.equal(search(c.name,'').id,c.id)
    assert.ok(search(c.id,'DI').matched>0)
  }
  assert.ok((await loadMoves()).characters.length>=32)
})

test('Honda neutral, rush, punish-counter, limited Modern guide and reach caveat',()=>{
  const low=search('Ｅ．本田','中足')
  assert.equal(low.name,'本田')
  assert.equal(low.matched,1)
  const m=low.moves[0]
  assert.equal(m.input,'2MK')
  assert.equal(m.startup,9)
  assert.equal(m.onHit,6)
  assert.equal(m.onBlock,-2)
  assert.equal(m.onPunishCounter,10)
  assert.equal(m.afterDriveRush.onHit,10)
  assert.equal(search('Honda','立ち中P').moves[0].startup,10)
  assert.match(low.warnings.join(''),/間合い/)
  assert.equal(m.modernGuide202507,'しゃがみ中攻撃')
  assert.deepEqual(inputs('本田','アシスト中'),['2MP'])
  assert.deepEqual(inputs('本田','ラッシュ大Ｐ'),['5HP'])
  assert.deepEqual(inputs('本田','DR強パンチ'),['5HP'])
  assert.deepEqual(inputs('本田','コパン'),['2LP','5LP'])
  assert.deepEqual(inputs('本田','ＯＤ頭突き'),['[4]6PP'])
  assert.deepEqual(inputs('本田','[4]6LP'),['[4]6LP'])
  assert.deepEqual(inputs('本田','強百貫'),['[2]8HK'])
  assert.deepEqual(inputs('本田','大砲'),['236KK~2P','236K~2P'])
  assert.equal(search('本田','大銀杏').matched,4)
  assert.deepEqual(inputs('本田','OD大銀杏'),['63214KK'])
  assert.equal(search('本田','236K').moves[0].active,null)
})

test('Jinrai strength, followups, timing caveat and SA2 are distinguishable',()=>{
  const jinrai=search('ケン','迅雷')
  assert.equal(jinrai.matched,13)
  assert.equal(jinrai.moves.some(m=>m.sa),false)
  assert.match(jinrai.warnings.join(''),/派生/)
  assert.deepEqual(inputs('KEN','中迅雷'),['236MK'])
  assert.deepEqual(inputs('KEN','迅雷下段'),['236KK~6LK','236K~6LK'])
  assert.deepEqual(inputs('KEN','OD迅雷下段'),['236KK~6LK'])
  assert.deepEqual(inputs('KEN','轟雷落とし'),['236KK~6MK','236K~6MK'])
  assert.equal(search('ケン','火砕脚').matched,3)
  assert.deepEqual(inputs('ケン','疾風迅雷脚'),['236236K'])
  assert.deepEqual(inputs('ケン','弱昇竜'),['623LP'])
  assert.deepEqual(inputs('ケン','ジャンプ強K'),['7HK or 9HK','8HK'])
})

test('variant-specific conditions and character spelling variants survive search',()=>{
  assert.equal(search('リュウ','236HP').matched,2)
  assert.deepEqual(search('リュウ','236HP').moves.map(m=>m.ja).sort(),['波動拳','電刃波動拳'])
  assert.equal(search('リュウ','SA2').matched,6)
  assert.equal(search('豪鬼','SA3').matched,1)
  assert.equal(search('豪鬼','CA').matched,2)
  assert.deepEqual(inputs('ザンギエフ','SA3'),['720+P'])
  assert.equal(search('ベガ','').id,'m_bison')
  assert.equal(search('Dee Jay','').id,'dee_jay')
  assert.equal(search('C.ヴァイパー','').id,'cviper')
  const options={category:'normal',startupMax:5,limit:1}
  const hit=search('本田','',options)
  assert.equal(hit.truncated,true)
  assert.ok(hit.moves[0].startup<=5)
  assert.equal(hit.moves.length,1)
  assert.equal(search('本田','存在しない技').matched,0)
  assert.throws(()=>search('未知','SA1'))
  assert.throws(()=>search('本田','',{limit:-1}))
  assert.throws(()=>search('本田','',{startupMax:0}))
})

test('offline CLI returns structured data, never updates on missing arguments',()=>{
  const result=cli('moves.mjs','本田','中足','--snapshot',initial.slice(0,9),'--recorded','2026-04-30')
  assert.equal(result.status,0,result.stderr)
  const parsed=JSON.parse(result.stdout)
  assert.equal(parsed.moves[0].input,'2MK')
  assert.match(parsed.warnings.join(''),/録画より後/)
  for(const args of [['--snapshot','../../'],['本田','--recorded','2026-02-29'],['本田','--limit','bad'],['--unknown']]){
    assert.equal(cli('moves.mjs',...args).status,1)
  }
  const update=cli('moves-update.mjs')
  assert.equal(update.status,1)
  assert.match(update.stderr,/明示更新/)
})

test('named snapshot selection, automatic recorded-day preference and atomic refusal on conflict',async t=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),'fightlog-moves-'))
  t.after(()=>rm(temp,{recursive:true,force:true}))
  const a={...data,characters:data.characters.filter(c=>c.id==='e_honda')}
  const b=structuredClone(a)
  b.revision='b'.repeat(40)
  b.characters[0].source.fetchedAt='2027-01-01T00:00:00Z'
  await saveSnapshot(temp,a)
  await saveSnapshot(temp,b)
  await saveSnapshot(temp,b)
  assert.equal((await versions(temp)).length,2)
  assert.equal((await loadMoves('',temp)).revision,b.revision)
  assert.equal((await chooseMoves({name:'本田',recorded:'2026-12-21'},temp)).revision,initial)
  assert.equal((await chooseMoves({name:'本田',snapshot:'bbbbbbb',recorded:'2026-12-21'},temp)).revision,b.revision)
  await assert.rejects(loadMoves('../unsafe',temp))
  await assert.rejects(saveSnapshot(temp,{...b,generatedAt:'changed'}),/同一/)
  await assert.rejects(saveSnapshot(temp,{...b,characters:[]}),/収録キャラ/)
  assert.equal((await loadMoves('',temp)).revision,b.revision)
})

test('portable updates leave the official files intact and deduplicate revisions across releases',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'fightlog-moves-release-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const bundled=path.join(root,'reference','moves')
  const personal=path.join(root,'personal','moves')
  const file=(dir,id)=>path.join(dir,'snapshots',id+'.json')
  const a={...data,characters:data.characters.filter(c=>c.id==='e_honda')}
  const b=structuredClone(a)
  b.revision='b'.repeat(40)
  b.characters[0].source.fetchedAt='2027-01-01T00:00:00Z'
  await saveSnapshot(bundled,a)
  const original=await readFile(file(bundled,initial))
  await writeFile(path.join(root,'release.json'),'{}')
  assert.equal((await loadMoves('',bundled)).revision,initial)
  await assert.rejects(saveSnapshot(bundled,{...b,characters:[]}),/収録キャラ/)
  await assert.rejects(saveSnapshot(bundled,{...a,generatedAt:'changed'}),/同一/)
  await assert.rejects(readdir(personal),{code:'ENOENT'})
  assert.equal((await saveSnapshot(bundled,b)).previous,initial)
  assert.equal((await loadMoves('',bundled)).revision,b.revision)
  assert.equal((await loadMoves(initial.slice(0,7),bundled)).revision,initial)
  assert.deepEqual(await readFile(file(bundled,initial)),original)
  assert.deepEqual(await readdir(path.join(bundled,'snapshots')),[initial+'.json'])
  assert.equal(await readFile(path.join(bundled,'current.txt'),'utf8'),initial+'\n')
  assert.equal(await readFile(path.join(personal,'current.txt'),'utf8'),b.revision+'\n')
  // Simulate replacing the bundled data on an app update.
  await copyFile(file(personal,b.revision),file(bundled,b.revision))
  await writeFile(path.join(bundled,'current.txt'),b.revision+'\n')
  await rm(file(bundled,initial))
  assert.equal((await chooseMoves({name:'本田',recorded:'2026-12-21'},bundled)).revision,initial)
  assert.equal((await loadMoves('bbbbbbb',bundled)).revision,b.revision)
  await saveSnapshot(bundled,a)
  const list=await versions(bundled)
  assert.equal(list.length,2)
  assert.deepEqual(list.filter(v=>v.active).map(v=>v.revision),[initial])
  assert.equal(await readFile(path.join(bundled,'current.txt'),'utf8'),b.revision+'\n')
})

test('updater stops before any data save when source, notice, commit or format is invalid',async()=>{
  await assert.rejects(importData('../test',()=>{assert.fail()}),/40桁/)
  await assert.rejects(importData(initial,async()=>''),/NOTICE/)
  const notice=await readFile(new URL('../reference/moves/SF6-Sensei-NOTICE.txt',import.meta.url),'utf8')
  await assert.rejects(importData(initial,async key=>key==='NOTICE'?notice:'throw Error("should not be evaluated")'),/収録キャラ/)
  const raw={id:'ken',hp:10000,moves:Array(10).fill({source:{url:'https://example.invalid/',fetchedAt:'wrong'}})}
  assert.throws(()=>buildCharacter(raw,'ken',{}),/出典/)
  raw.moves[0].source={url:'https://wiki.supercombo.gg/w/Street_Fighter_6/Ken/Frame_data',fetchedAt:'2026-08-19T00:00:00Z',license:'other'}
  assert.throws(()=>buildCharacter(raw,'ken',{levels:{}}),/ライセンス/)
})
