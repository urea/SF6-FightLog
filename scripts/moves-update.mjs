import {readFile, mkdir, writeFile, rename, unlink} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {moveStorage} from '../lib/moves.mjs'

const home=fileURLToPath(new URL('../reference/moves/',import.meta.url))
const repo='RyoSogawa/sf6-sensei', src='packages/data/src/'
const expectedNotice=path.join(home,'SF6-Sensei-NOTICE.txt')
const revisionPattern=/^[a-f0-9]{40}$/
const sourcePattern=/^https:\/\/wiki\.supercombo\.gg\/w\/Street_Fighter_6\/[^/?#]+\/Frame_data$/
const validDate=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT/.test(s)&&Number.isFinite(Date.parse(s))
const fail=problem=>{throw Error('技データの更新中止　'+problem)}
const cleanNotice=s=>s.trim().replaceAll('\r\n','\n')

// Pull only the documented, public data files. No credentials, executable imports
// or arbitrary URLs. Even the generated file index is treated only as text.
async function getText(url){
  const r=await fetch(url,{signal:AbortSignal.timeout(25000),redirect:'error',headers:{'User-Agent':'FightLog-frame-data-importer'}})
  if(!r.ok)fail('HTTP '+r.status+' '+url)
  const chunks=[]
  let size=0
  for await (const chunk of r.body) {
    size+=chunk.length
    if(size>2_000_000)fail('想定ファイルサイズ超過')
    chunks.push(chunk)
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
}

function label(v){
  if(typeof v!=='string'||!v.trim()||v.length>600||/[\x00-\x1F\x7F]/u.test(v))fail('空欄または不正なテキスト')
  return v.trim()
}
function metric(v){
  if(v===null||Number.isFinite(v))return v
  fail('数値の形式が変わっています')
}
function advantage(v){
  return v===null?null:{onHit:metric(v.onHit),onBlock:metric(v.onBlock)}
}
// An air SA can use the same motion as a different ground SA. Never drop j.
const saKey=s=>s.replace(/[\s~].*/,'').replace(/[[\]{}+]/g,'').replace(/[LMH]([PK])$/,'$1').toUpperCase()

function japaneseNames(tsv){
  const lookup=new Map()
  for(const row of tsv.trim().split(/\r?\n/)){
    const [id,input,ja]=row.split('\t')
    const k=label(id)+'\t'+label(input)
    if(!lookup.has(k))lookup.set(k,new Set())
    if(ja!=='-')lookup.get(k).add(label(ja))
  }
  return lookup
}

function japaneseName(lookup,translations,id,input,en){
  const candidates=lookup.get(id+'\t'+input)
  if(!candidates?.size)return null
  if(candidates.size===1)return [...candidates][0]
  // e.g. normal and Denjin-charged Ryu moves share the same input.
  const key=en.replace(/\s*(?:Lv\.\d+|\(.*)$/i,'').trim()
  const translated=translations[id]?.[en]??translations[id]?.[key]
  return candidates.has(translated)?translated:null
}

export function buildCharacter(c,id,aux){
  if(c?.id!==id||!Array.isArray(c.moves)||c.moves.length<10||c.moves.length>1000)fail('収録件数・キャラIDを確認してください '+id)
  if(!Number.isInteger(c.hp)||c.hp<=0)fail('HP不明 '+id)
  const source=c.moves[0]?.source
  if(!sourcePattern.test(source?.url)||!validDate(source?.fetchedAt))fail('出典不明 '+id)
  const levels=aux.levels[id]??{}
  const moves=c.moves.map(m=>{
    const ref=m.source
    if(m.characterId!==id||ref?.url!==source.url||ref.license!=='CC-BY-SA'||!validDate(ref.fetchedAt)||
       source.fetchedAt.slice(0,10)!==ref.fetchedAt.slice(0,10)||
       (ref.gameVersion??null)!==(source.gameVersion??null))fail('出典、調整版またはライセンスが混在 '+id)
    const input=label(m.input.numpad),en=label(m.name.en)
    const ja=japaneseName(aux.names,aux.translations,id,input,en)
    const aliases=[...new Set([...(aux.aliases.all?.[input]?.aliases??[]),...(aux.aliases[id]?.[input]?.aliases??[])].map(label))]
    const sa=m.category==='super_art' ? Object.entries(levels).find(([k,v])=>/^sa[123]$/.test(k)&&saKey(v)===saKey(input))?.[0] : null
    return {input,en,ja,category:label(m.category),...(aliases.length?{aliases}:{}),...(sa?{sa:sa.toUpperCase()}:{}),
      ...(ref.fetchedAt!==source.fetchedAt?{fetchedAt:ref.fetchedAt}:{}),...(/\(CA\)$/i.test(en)?{ca:true}:{}),
      startup:metric(m.startup),active:m.active&&m.active!=='-'?label(m.active):null,recovery:metric(m.recovery),
      totalFrames:metric(m.totalFrames),attackRange:metric(m.attackRange),
      onHit:metric(m.onHit),onBlock:metric(m.onBlock),onPunishCounter:metric(m.onPunishCounter),
      damage:metric(m.damage),...(m.damageText?{damageText:label(m.damageText)}:{}),
      ...(m.dmgScaling?{dmgScaling:label(m.dmgScaling)}:{}),
      cancel:m.cancel.map(label),invuln:m.invuln?label(m.invuln):null,
      ...(m.afterDriveRush?{afterDriveRush:advantage(m.afterDriveRush)}:{}),
      ...(m.driveRushCancel?{driveRushCancel:advantage(m.driveRushCancel)}:{})}
  })
  return {id,name:label(c.name.en),hp:c.hp,source:{url:source.url,fetchedAt:source.fetchedAt,
    gameVersion:source.gameVersion?label(source.gameVersion):null},moves}
}

export async function importData(revision,read){
  if(!revisionPattern.test(revision))fail('GitHubのコミットを40桁で指定してください')
  const notice=await read('NOTICE')
  if(cleanNotice(notice)!==cleanNotice(await readFile(expectedNotice,'utf8')))fail('配布元NOTICEに変更あり。条件を確認してください')
  const index=await read(src+'generated/index.ts')
  const generatedAt=index.match(/^export const generatedAt = '([^']+)'/m)?.[1]
  const ids=[...index.matchAll(/^import c_([a-z][a-z0-9_]*) from '\.\/\1\.json';?\s*$/gm)].map(m=>m[1])
  if(!validDate(generatedAt)||ids.length<32||ids.length>128||ids.length!==new Set(ids).size||
      ids.length!==index.split('\n').filter(line=>/^import /.test(line)).length)fail('収録キャラ一覧が不完全です')
  const [names,aliases,levels,translations]=await Promise.all(['ja-names.tsv','alias-overrides.json','sa-levels.json','translations.json'].map(file=>read(src+file)))
  const aux={names:japaneseNames(names),aliases:JSON.parse(aliases),levels:JSON.parse(levels),translations:JSON.parse(translations)}
  const characters=[]
  // Keep concurrency low and retain upstream character order.
  for(let i=0;i<ids.length;i+=3){
    const part=await Promise.all(ids.slice(i,i+3).map(async id=>{
      const raw=JSON.parse(await read(src+'generated/'+id+'.json'))
      return buildCharacter(raw,id,aux)
    }))
    characters.push(...part)
  }
  return {schema:1,revision,generatedAt,
    credit:'SuperCombo Wiki contributors / SF6 Sensei contributors / FightLog',
    upstream:'https://github.com/'+repo+'/tree/'+revision+'/packages/data',
    license:'CC BY-SA 4.0',licenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',
    changes:'SF6 Sensei normalized the wiki and added Japanese names. FightLog selects fields, joins names and aliases by input, labels SA variants and groups attribution by character. See README.md and SF6-Sensei-NOTICE.txt.',
    characters}
}

async function atomic(file,text){
  const tmp=file+'.'+randomUUID()+'.tmp'
  await writeFile(tmp,text,{flag:'wx'})
  try{await rename(tmp,file)}finally{await unlink(tmp).catch(()=>{})}
}

export async function saveSnapshot(dir,data){
  const revision=data.revision
  if(!revisionPattern.test(revision))fail('版の形式が不正です')
  const {files,writeDir,active:previous}=await moveStorage(dir)
  const target=path.join(writeDir,'snapshots',revision+'.json')
  const active=path.join(writeDir,'current.txt')
  let previousText
  if(previous){
    if(!revisionPattern.test(previous)||!files.has(previous))fail('参照中の版が不明です')
    previousText=await readFile(files.get(previous),'utf8')
    const old=JSON.parse(previousText)
    for(const c of old.characters)if(!data.characters.some(n=>n.id===c.id))fail('収録キャラが減少 '+c.id)
  }
  // Make local diffs and line-oriented searches useful for large data.
  const contents=JSON.stringify(data).replaceAll('{"id":','\n{"id":').replaceAll('{"input":','\n{"input":')+'\n'
  if(files.has(revision)&&(await readFile(files.get(revision),'utf8')).replaceAll('\r\n','\n').trim()!==contents.trim()){
    fail('同一の版に異なる内容があります。既存の版を保護しました')
  }
  await mkdir(path.dirname(target),{recursive:true})
  // Keep the old bundled revision searchable even if a future release removes it.
  if(previous&&previous!==revision&&writeDir!==dir&&path.dirname(files.get(previous))!==path.dirname(target)){
    await atomic(path.join(writeDir,'snapshots',previous+'.json'),previousText)
  }
  if(files.get(revision)!==target)await atomic(target,contents)
  if(previous!==revision||files.get(revision)!==target)await atomic(active,revision+'\n')
  return {revision,previous:previous??null,characters:data.characters.length,rows:data.characters.reduce((n,c)=>n+c.moves.length,0)}
}

async function update(args){
  if(args[0]!=='--update'||(args.length!==1&&(args.length!==3||args[1]!=='--commit'||!revisionPattern.test(args[2])))){
    throw Error('明示更新のみ　node scripts/moves-update.mjs --update [--commit <40桁のSHA>]')
  }
  const revision=args[2]??JSON.parse(await getText('https://api.github.com/repos/'+repo+'/commits/main')).sha
  const data=await importData(revision,p=>getText('https://raw.githubusercontent.com/'+repo+'/'+revision+'/'+p))
  console.log(JSON.stringify(await saveSnapshot(home,data)))
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  update(process.argv.slice(2)).catch(e=>{console.error(e.message,e.cause?.code??'');process.exitCode=1})
}
