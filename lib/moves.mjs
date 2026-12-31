import {lstat,readFile,readdir} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {fighterLabel,normalize} from '../web/fighters.js'

const home=fileURLToPath(new URL('../reference/moves/',import.meta.url))
const revision=/^[0-9a-f]{40}$/
const fighter=s=>normalize(String(s).replaceAll('_',''))
const label=c=>fighterLabel(fighter(c.id))==='不明'?c.name:fighterLabel(fighter(c.id))
const matchCharacter=(data,name)=>data.characters.find(c=>[fighter(c.id),fighter(c.name)].includes(fighter(name)))
const syntax=s=>String(s??'').normalize('NFKC').toUpperCase().replace(/[\s.・‐-]/g,'').replaceAll('龍','竜')
const command=s=>syntax(s).replace(/[[\]+]/g,'')
const optional=e=>{if(e.code!=='ENOENT')throw e}

// Packaged data stays read-only. An explicit update pins a personal revision.
export async function moveStorage(dir=home){
  const root=path.resolve(dir,'../..')
  const sources=[dir]
  if(path.relative(root,dir)===path.join('reference','moves')&&
     (await lstat(path.join(root,'release.json')).catch(optional))?.isFile()){
    const personal=path.join(root,'personal','moves')
    for(const folder of [path.dirname(personal),personal,path.join(personal,'snapshots')]){
      const info=await lstat(folder).catch(optional)
      if(info&&!info.isDirectory())throw Error('技データの保存先はリンクでないフォルダにしてください')
    }
    sources.push(personal)
  }
  const files=new Map()
  let active
  for(const source of sources){
    const folder=path.join(source,'snapshots')
    for(const file of await readdir(folder,{withFileTypes:true}).catch(optional)??[]){
      if(file.isFile()&&/^[a-f0-9]{40}\.json$/.test(file.name))files.set(file.name.slice(0,40),path.join(folder,file.name))
    }
    const pointer=await readFile(path.join(source,'current.txt'),'utf8').catch(optional)
    if(pointer!==undefined)active=pointer.trim()
  }
  return {files,active,writeDir:sources.at(-1)}
}

// Only the explicit updater contacts GitHub. Searches have no network fallback.
export async function loadMoves(snapshot='',dir=home){
  return readVersion(snapshot,await moveStorage(dir))
}
async function readVersion(snapshot,{active,files}){
  const ref=snapshot||active
  if(!/^[a-f0-9]{7,40}$/.test(ref)||(!snapshot&&!revision.test(ref)))throw Error('保存版は7〜40桁のコミットIDで指定してください')
  const matches=[...files.keys()].filter(x=>x.startsWith(ref))
  if(matches.length!==1)throw Error('保存版を一意に特定できません。--versions を確認してください')
  const data=JSON.parse(await readFile(files.get(matches[0]),'utf8'))
  if(data.schema!==1||data.revision!==matches[0]||data.license!=='CC BY-SA 4.0'||
    !Array.isArray(data.characters)||!data.characters.length||!data.characters.every(c=>c.source?.fetchedAt&&Array.isArray(c.moves)&&c.moves.length)){
    throw Error('保存版の形式または識別子に誤りがあります')
  }
  return data
}

export async function versions(dir=home){
  const store=await moveStorage(dir)
  const result=[]
  for(const id of store.files.keys()){
    const d=await readVersion(id,store)
    result.push({revision:id,active:id===store.active,generatedAt:d.generatedAt,characters:d.characters.length})
  }
  return result.sort((a,b)=>b.generatedAt.localeCompare(a.generatedAt))
}

export async function chooseMoves({snapshot='',recorded='',name=''}={},dir=home){
  if(recorded&&(!/^\d{4}-\d{2}-\d{2}$/.test(recorded)||!Number.isFinite(Date.parse(recorded))||
     new Date(recorded).toISOString().slice(0,10)!==recorded))throw Error('録画日は YYYY-MM-DD で指定してください')
  if(!recorded||snapshot)return loadMoves(snapshot,dir)
  const store=await moveStorage(dir)
  const current=await readVersion('',store)
  let latest=null
  for(const ref of store.files.keys()){
    const data=ref===current.revision?current:await readVersion(ref,store)
    const date=matchCharacter(data,name)?.source.fetchedAt
    if(!date||date.slice(0,10)>recorded)continue
    if(!latest||date>latest.date||date===latest.date&&data.generatedAt>latest.data.generatedAt)latest={data,date}
  }
  // Keep an explicit warning in findMoves if only a later source exists.
  return latest?.data??current
}

function attribution(data){
  const {revision,generatedAt,credit,license,licenseUrl,upstream,changes}=data
  return {revision,generatedAt,credit,license,licenseUrl,upstream,changes}
}

export function roster(data){
  return {...attribution(data),characters:data.characters.map(c=>({
    id:c.id,name:label(c),hp:c.hp,rows:c.moves.length,ja:c.moves.filter(m=>m.ja).length,source:c.source
  }))}
}

// Resolve an already estimated SA level. Do not infer a level from damage,
// or choose between forms that cost the same amount of meter.
export function superNames(data){
  const labels={}
  for(const c of data.characters){
    const supers=c.moves.filter(m=>m.category==='super_art')
    if(!supers.length||supers.some(m=>!['SA1','SA2','SA3'].includes(m.sa)))continue
    const levels={}
    for(const level of ['SA1','SA2','SA3']){
      const rows=supers.filter(m=>m.sa===level)
      if(!rows.length||rows.some(m=>!(m.damage>0)||!m.ja||m.ja!==rows[0].ja))continue
      levels[level]=rows[0].ja
    }
    if(Object.keys(levels).length)labels[fighter(c.id)]=levels
  }
  return labels
}

export function coverage(data){
  const moves=data.characters.flatMap(c=>c.moves)
  const dates={},categories={}
  for(const c of data.characters){
    const day=c.source.fetchedAt.slice(0,10)
    dates[day]=(dates[day]??0)+c.moves.length
    for(const m of c.moves)categories[m.category]=(categories[m.category]??0)+1
  }
  return {...attribution(data),characters:data.characters.length,rows:moves.length,
    uniqueCharacterInputs:data.characters.reduce((n,c)=>n+new Set(c.moves.map(m=>m.input)).size,0),
    categories,rowsBySourceDate:dates,gameVersionKnown:data.characters.filter(c=>c.source.gameVersion).length,
    missing:Object.fromEntries(['ja','startup','active','recovery','onHit','onBlock','onPunishCounter','damage'].map(k=>[k,moves.filter(m=>m[k]===null).length])),
    missingSuperLevel:moves.filter(m=>m.category==='super_art'&&!m.sa).length,
    caveat:'派生・同一入力の別条件を含む行数。操作タイプ別の対応表と全調整版の履歴は未収録。nullには該当なしも含む。'}
}

// Search synonyms only. Do not rewrite the source data or infer controls from a
// classic command. See reference/moves/README.md for consulted guides and dates.
const terms={
  e_honda:{
    '236K':['相撲ステップ','相撲ステ'], '236KK':['相撲ステップ','相撲ステ'],
    '236K~2P':['大砲'], '236KK~2P':['大砲'],
    '236K~P':['鉄砲'], '236KK~P':['鉄砲'], '236K~P~P':['鉄砲追撃'], '236KK~P~P':['鉄砲追撃'],
    '22P':['猫だまし','猫騙し'], '22K':['肩屋入り','肩屋'], '3HK':['力足']
  },
  ken:{
    '236K~6LK':['風鎌蹴り','迅雷下段','迅雷弱派生'], '236KK~6LK':['風鎌蹴り','迅雷下段','迅雷弱派生'],
    '236K~6MK':['轟雷落とし','迅雷中段','迅雷中派生'], '236KK~6MK':['轟雷落とし','迅雷中段','迅雷中派生'],
    '236K~6HK':['閃火脚','迅雷強派生'], '236KK~6HK':['閃火脚','迅雷強派生'],
    '236KK~6LK~6K':['火砕脚','迅雷再派生'], '236KK~6MK~6K':['火砕脚','迅雷再派生'], '236KK~6HK~6K':['火砕脚','迅雷再派生']
  }
}
const modernHonda={'2MK':'しゃがみ中攻撃','5MP':'立ち中攻撃','5HP':'立ち強攻撃','2MP':'アシスト中攻撃'}
const modernHint=(c,m)=>c.id==='e_honda'?modernHonda[m.input]:undefined
function decorate(c,m){
  const extra=terms[c.id]?.[m.input]
  const hint=modernHint(c,m)
  return {...m,...(extra?{searchTerms:extra}:{}),...(hint?{modernGuide202507:hint}:{})}
}

function normals(s){
  if(/^(?:コパン?|小パン|小P)$/.test(s))return ['2LP','5LP']
  if(/^(?:コア|小足|弱足)$/.test(s))return ['2LK']
  if(s==='中足')return ['2MK']
  if(/^(?:大足|強足|足払い)$/.test(s))return ['2HK']
  const name=s.replace(/^(?:立ち?|立ツ)/,'5').replace(/^(?:屈み?|しゃがみ?|シャガミ|下)/,'2')
    .replace(/^(?:ジャンプ|飛び|J)/,'J').replace(/パンチ?$/,'P').replace(/キック$/,'K')
    .replace(/[小弱]/,'L').replace(/中/,'M').replace(/[大強]/,'H')
  return /^([1-9J])?[LMH][PK]$/.test(name)?[name.length===2?'5'+name:name]:null
}
function findByTerm(c,q){
  const all=c.moves
  if(!q)return all
  if(q==='CA')return all.filter(m=>m.ca)
  if(/^SA[123]$/.test(q))return all.filter(m=>m.sa===q&&!m.ca)
  if(q==='SA')return all.filter(m=>m.category==='super_art')
  const normal=normals(q)
  if(normal)return all.filter(m=>{
    if(normal.includes(command(m.input)))return true
    // Some jump normals have separate vertical and diagonal entries.
    return normal[0].startsWith('J')&&m.input.split(/ or /i).some(i=>command(i).replace(/^[789]/,'J')===normal[0])
  })
  const exact=all.filter(m=>command(m.input)===command(q))
  if(exact.length)return exact
  const modern=all.filter(m=>modernHint(c,m)&&[modernHint(c,m),modernHint(c,m).replace('攻撃','')].includes(q))
  if(modern.length)return modern
  // Strength applies to the opening command, not to a derived kick or punch.
  const strength=q.match(/^(OD|弱|中|強|小|大)(?=.)/)?.[1]
  const tag={OD:'(?:PP|KK)',弱:'L[PK]',小:'L[PK]',中:'M[PK]',強:'H[PK]',大:'H[PK]'}[strength]
  const spec=tag?new RegExp('[0-9]'+tag+'$'):null
  const term=tag?q.slice(strength.length):q
  const pool=tag?all.filter(m=>m.category==='special'&&spec.test(command(m.input.split('~')[0]))):all
  // Only the special and its branches, not Ken's SA2 with a similar name.
  if(c.id==='ken'&&/^迅雷脚?(?:派生)?$/.test(term))return pool.filter(m=>/^236(?:[LMH]?K|KK)(?:~|$)/.test(m.input)&&(!term.endsWith('派生')||m.input.includes('~')))
  function candidates(rows,key){
    const names=m=>[m.ja,m.en,...m.aliases??[],...terms[c.id]?.[m.input]??[]].filter(Boolean).map(syntax)
    const same=rows.filter(m=>names(m).includes(key))
    return same.length?same:rows.filter(m=>names(m).some(s=>s.includes(key)))
  }
  // 大銀杏 and 大砲 are complete names, not a heavy-button prefix.
  const full=candidates(all,q)
  return full.length?full:candidates(pool,term)
}

export function findMoves(data,name,query='',opts={}){
  const c=matchCharacter(data,name)
  if(!c)throw Error('収録キャラを特定できません。--list でキャラ名を確認してください')
  const {category,limit=25,startupMax,recorded}=opts
  if(!Number.isInteger(limit)||limit<1||limit>1000)throw Error('--limit は1〜1000の整数です')
  if(startupMax!==undefined&&(!Number.isInteger(startupMax)||startupMax<1||startupMax>999))throw Error('--startup-max は1〜999の整数です')
  if(category&&!['normal','special','drive','throw','super_art','taunt'].includes(category))throw Error('技カテゴリを確認してください')
  const text=syntax(query)
  if(query.trim()&&!text)throw Error('技名を確認してください')
  const q=text.replace(/^(?:ドライブラッシュ|ラッシュ|DR)(?=(?:[小弱中大強立屈下しゃコ]|[1-9LMH]))/,'')
  let rows=findByTerm(c,q)
  if(category)rows=rows.filter(m=>m.category===category)
  if(startupMax!==undefined)rows=rows.filter(m=>m.startup>0&&m.startup<=startupMax).sort((a,b)=>a.startup-b.startup)
  const warnings=[]
  if(!c.source.gameVersion)warnings.push('対応パッチ不明。取得日は調整日を示さない。')
  if(recorded&&c.source.fetchedAt.slice(0,10)>recorded)warnings.push('録画より後の取得値。録画当時の数値を要確認。')
  warnings.push('操作別の可否・簡易入力補正は未確認。判定には間合い・持続・相手の状態も必要。')
  if(text!==q)warnings.push('ラッシュ後は afterDriveRush を参照。欠損時に通常値で代用しない。')
  const moves=rows.slice(0,limit).map(m=>decorate(c,m))
  if(moves.some(m=>m.modernGuide202507))warnings.push('modernGuide202507 は2025年7月の攻略資料での本田の呼称。現行版の動作は未検証。')
  if(moves.some(m=>m.damageText))warnings.push('damage が多段技の一部だけの場合あり。damageText を併読。')
  if(moves.some(m=>m.input.includes('~')))warnings.push('派生は始動・強度・遅らせで間が変化。単発の硬直差から割り込みを断定しない。')
  return {...attribution(data),id:c.id,name:label(c),hp:c.hp,source:c.source,recorded:recorded??null,
    query,matched:rows.length,truncated:rows.length>limit,warnings,moves}
}
