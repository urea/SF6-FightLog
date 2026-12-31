// On-demand, offline access for Codex. No player control, polling or AI requests.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mobileSpot } from '../lib/sharing.mjs'
import { withNameplates } from '../lib/nameplate-cache.mjs'
import { savedMarkers } from '../lib/timeline.mjs'
import { mapSourceMs, mapFinalMs } from '../lib/compact.mjs'
import { searchHistory, excerpt, eventNames } from '../web/search.js'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { sideHint, normalize, recognized } from '../web/fighters.js'
import {pcOrigin} from '../lib/desktop.mjs'
import {recordsPath} from '../lib/storage.mjs'

const script = fileURLToPath(import.meta.url)
const home = fileURLToPath(new URL('../', import.meta.url))
const help = `node scripts/review.mjs current [--self リュウ] [--mobile [--device 端末ID]]
node scripts/review.mjs list [--date YYYY-MM-DD] [--character JP] [--nth 3] [--self リュウ]
node scripts/review.mjs search [--text 迅雷] [--player 本田] [--character ケン] [--result loss] [--event burnout] [--who self] [--period 7] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--limit 12] [--offset 0]
node scripts/review.mjs extract <録画ID> <開始ms> <終了ms> [--match 試合ID] [--count 12] [--crop x,y,w,h]
日時はPCの現地時刻、区間は元動画の先頭からのミリ秒（終了位置は含まない）。
--character は相手キャラ（リュウ、RYU、JP等）。--nth は古い順。認識不明がある場合は候補を確認する。
--self は使用キャラから未確定の自分側の候補を示す。保存値や検索結果は変わらない。
search は履歴と同じ条件で検索する。--player は自分側の絞り込み。--result は win / loss / draw / ?。
--event は burnout / punish / counter / throwEscape。--who は self / enemy。--period は 1（最新日とそれ以前） / 7 / 30。
--rank / --min / --max は相手ランク・MR下限・上限。集計は全件、試合と録画全体の相談の表示は各最大50件で新しい順。
--count は最大36枚。--crop は元画像の左上を原点とするピクセル値。
出力先は対象録画内の review/。sheet.jpg は左上から時刻順の一覧。個別JPEGの名前は元動画の時刻（ms）。`

function check(ok, message) {
  if (!ok) throw new Error(message)
}
function int(value, min = 0) {
  check(/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= min,
    `${min}以上の整数を指定してください（${value}）`)
  return Number(value)
}
function localDay(ms) {
  const d = new Date(ms)
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-')
}
function localRoot(root){
  return path.resolve(root)===recordsPath(home)?path.join(home,'runtime'):path.join(root,'_local')
}
function live(r){
  return ['recording','preparing'].includes(r.status)&&Array.isArray(r.liveParts)&&r.liveParts.length>0
}
function liveFolder(root,r){
  return child(child(localRoot(root),'live',true),r.id,true)
}
function jump(r, ms, origin=pcOrigin) {
  return origin+(live(r)||r.manualTrim&&!r.trim?'/#source/':'/#view/')+encodeURIComponent(r.id)+'/'+ms
}
function wallClock(r,ms){
  return Date.parse(r.startedAt)+(mapFinalMs(r.trim,ms)??ms)
}
function child(root, name, dir = false) {
  check(typeof name === 'string' && name && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name), 'ファイル名または録画IDが不正です')
  const file = path.join(root, name)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  check(dir ? stat?.isDirectory() : stat?.isFile(), `見つかりません: ${name}`)
  return file
}
function read(root, name) {
  return JSON.parse(fs.readFileSync(child(root, name), 'utf8'))
}
function record(root, id) {
  check(/^[a-zA-Z0-9_-]{1,80}$/.test(id), '録画IDが不正です')
  const dir = child(root, id, true)
  const r = read(dir, 'record.json')
  check(r.id === id && r.file === 'video.mp4' && Number.isFinite(Date.parse(r.startedAt)), '録画ID、ファイル名または日時の不一致')
  const matches=(withNameplates(r,dir,localRoot(root)).matches??[]).filter(m=>!live(r)||r.liveParts.some(part=>part.id===m.id))
  return { ...r, dir, matches }
}
// Recording previews start on a keyframe before the match. Only the FFmpeg
// input seek uses that local clock. JPEG labels and notes keep source times.
function preview(root,r,startMs,endMs){
  const m=r.matches.find(m=>m.startMs<=startMs&&startMs<m.endMs&&endMs<=m.endMs)
  const part=m&&r.liveParts.find(part=>part.id===m.id)
  check(part&&/^[\w-]{1,80}$/.test(part.id)&&Number.isSafeInteger(part.offsetMs)&&
    part.offsetMs>=0&&part.offsetMs<=m.startMs,'録画中の参照は確定した1試合の範囲内にしてください')
  return {file:child(liveFolder(root,r),part.id+'.mp4'),offsetMs:part.offsetMs,matchId:m.id}
}
function video(r) {
  check(['ready','indexing','error'].includes(r.status) && Number.isFinite(r.durationMs) && r.durationMs > 0,
    '録画の停止と動画ファイルの確定を待ってください')
  return child(r.dir, r.file)
}
function summary(m, self) {
  const { id: matchId, startMs, endMs, rounds, roundWinners, p1, p2, side, result, opponent, mr, rank, ocrFields } = m
  return { matchId, startMs, endMs, rounds, roundWinners, firstRound:m.firstRound, p1, p2, side, sideHint:sideHint(m,self)||undefined,
    result, resultEdited:m.manualResult!==undefined||undefined, opponent, mr, rank, ocrFields }
}

function current(root, self, mobile, device) {
  if(!mobile)check(fs.existsSync(path.join(root, 'current.json')), '現在選択された録画はありません')
  const point=mobile?mobileSpot(path.join(localRoot(root),'mobile-current.json'),device):read(root, 'current.json')
  const { id, matchId, paused, updatedAt } = point
  check(id, '現在選択された録画はありません')
  const r = record(root, id)
  const timeMs=point.source&&!live(r)?mapSourceMs(r.trim,point.timeMs):point.timeMs
  if(live(r))preview(root,r,timeMs,timeMs)
  else video(r)
  check(Number.isInteger(timeMs) && timeMs >= 0 && timeMs <= r.durationMs, '再生位置が録画範囲外です')
  const warnings = []
  const ageSeconds = Math.floor((Date.now() - Date.parse(updatedAt)) / 1000)
  if (!paused) warnings.push('一時停止されていません。再生位置は更新時の値です')
  if (!Number.isFinite(ageSeconds) || ageSeconds < 0 || ageSeconds > 300)
    warnings.push('古い選択の可能性があります。更新日時と対象を確認してください')
  const m = matchId ? r.matches.find(m => m.id === matchId)
    : r.matches.find(m => m.startMs <= timeMs && timeMs < m.endMs)
  const valid = m && m.startMs <= timeMs && timeMs < m.endMs
  if (matchId && !valid) warnings.push('選択中の試合と現在の区間が一致しません。録画と時刻を確認してください')
  if (valid && !m.side) warnings.push(sideHint(m,self)
    ? '自分側は未確定です。sideHint は指定した使用キャラからの候補です。映像を確認してください'
    : '自分側が未確定です。必要な場合のみ1Pか2Pか確認してください')
  return { id, startedAt: r.startedAt, durationMs: r.durationMs, timeMs, paused, updatedAt, ageSeconds,
    match: valid ? summary(m,self) : null, url: jump(r,timeMs), warnings,
    ...(mobile?{device:point.device,mobileUrl:jump(r,timeMs,point.origin)}:{}) }
}

// Keep a possible opponent even if OCR returned a broken, non-empty name.
function characterHit(m, target) {
  if (!target) return 'yes'
  const side = m.side
  const names = (side === 1 ? [m.p2] : side === 2 ? [m.p1] : [m.p1, m.p2]).map(normalize)
  if (names.every(s => s === target)) return 'yes'
  if (names.some(s => !recognized(s) || s === target)) return 'possible'
  return 'no'
}
function list(root, { date, character, nth, self }) {
  if (date != null) check(/^\d{4}-\d\d-\d\d$/.test(date) &&
    localDay(new Date(date+'T12:00:00').getTime()) === date, '日付は YYYY-MM-DD で指定してください')
  const target = normalize(character)
  if (character != null) check(target, 'キャラ名を指定してください')
  const order = nth == null ? null : int(nth, 1)
  const rows = [], incomplete = []
  if (!fs.existsSync(root)) return {date, character, order, incomplete, warnings:['録画がありません'], matches:[]}
  for (const entry of fs.readdirSync(root, {withFileTypes:true})) {
    if (!entry.isDirectory() || !fs.existsSync(path.join(root,entry.name,'record.json'))) continue
    let r
    try { r = record(root, entry.name) }
    catch { incomplete.push({ id:entry.name, status:'読取失敗' }); continue }
    const start = Date.parse(r.startedAt)
    if (date && (localDay(start) > date || (r.durationMs > 0 && localDay(wallClock(r,r.durationMs)) < date))) continue
    if (r.status !== 'ready' || !r.matches.length || r.warning)
      incomplete.push({ id:r.id, status:r.status, startedAt:r.startedAt, durationMs:r.durationMs,
        warning:r.warning || undefined, url:r.durationMs ? jump(r,live(r)?r.matches[0]?.startMs??0:0) : undefined })
    if (['recording','preparing'].includes(r.status)&&!live(r)) continue
    for (const m of r.matches) {
      const ms = wallClock(r,m.startMs)
      if (date && localDay(ms) !== date) continue
      const hit = characterHit(m, target)
      if (hit !== 'no') rows.push({ id:r.id, at:new Date(ms).toISOString(), hit,
        ...summary(m,self), url:jump(r,m.startMs) })
    }
  }
  rows.sort((a,b)=>a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  // A missing name before the Nth match may mean there were fewer than N
  // matching games. Even a single remaining row then requires confirmation.
  let definite = 0
  const matches = rows.filter((row, index) => {
    const earliest = definite + 1
    if (row.hit === 'yes') definite++
    if (order && earliest < index + 1) row.possibleOrder = [earliest, index+1]
    return !order || incomplete.length || (earliest <= order && index + 1 >= order)
  })
  const warnings = []
  if (incomplete.length) warnings.push('整理中または区間未確認の録画があります。試合順を確定できません')
  if (matches.some(m => m.hit === 'possible' || m.possibleOrder))
    warnings.push('キャラまたは自分側が不明な候補があります。対戦順や画像を確認してください')
  if (matches.some(m => !m.side && !m.sideHint))
    warnings.push('自分側が未確定の試合があります。YOU表示等で確認してください')
  if (matches.some(m => m.sideHint))
    warnings.push('自分側は未確定です。sideHint は指定した使用キャラからの候補です。映像を確認してください')
  if (order && !matches.length) warnings.push('指定順の試合が見つかりません')
  return { date, character, order, incomplete, warnings, matches }
}

function search(root, values) {
  const {text='',player,character,result,event,who,period,from,to,rank,min,max}=values
  for(const d of [from,to])if(d!=null)check(/^\d{4}-\d\d-\d\d$/.test(d)&&
    localDay(new Date(d+'T12:00:00').getTime())===d,'日付は YYYY-MM-DD で指定してください')
  if(from&&to)check(from<=to,'日付の順序を確認してください')
  for(const name of [player,character])if(name!=null)check(name==='?'||recognized(name),'キャラ名を確認してください')
  if(result!=null)check(['win','loss','draw','?'].includes(result),'勝敗を確認してください')
  if(event!=null)check(Object.hasOwn(eventNames,event),'攻防の種類を確認してください')
  if(who!=null)check(event&&['self','enemy'].includes(who),'攻防の種類と自分・相手を指定してください')
  if(period!=null)check(['1','7','30'].includes(period),'期間は1、7、30のいずれかです')
  if(min!=null||max!=null)check(int(min??'0')<=int(max??'9999')&&Number(max??9999)<=9999,'相手MRを確認してください')
  const limit=int(values.limit??'12',1),offset=int(values.offset??'0')
  check(limit<=50,'表示件数は50件以内にしてください')
  const records=[],incomplete=[]
  const local=localRoot(root)
  for(const entry of fs.existsSync(root)?fs.readdirSync(root,{withFileTypes:true}):[]){
    if(!entry.isDirectory()||!fs.existsSync(path.join(root,entry.name,'record.json')))continue
    let r
    try{r=record(root,entry.name)}catch{incomplete.push({id:entry.name,status:'読取失敗'});continue}
    if(r.status!=='ready'||r.warning)incomplete.push({id:r.id,status:r.status})
    if(!live(r)&&!['ready','indexing'].includes(r.status))continue
    if(r.trim)r.matches=r.matches.map(m=>({...m,sourceStartMs:mapFinalMs(r.trim,m.startMs)}))
    if(event){
      try{
        if(live(r)){
          const t=read(liveFolder(root,r),'timeline.json')
          const done=r.matches.filter(m=>r.liveParts.some(p=>p.id===m.id&&p.done))
          const inDone=ms=>done.some(m=>m.startMs<=ms&&ms<m.endMs)
          r.analysis={status:'ready',markerKinds:t.markerKinds,markers:(t.markers??[]).filter(e=>inDone(e.timeMs)),
            markerCoverage:(t.markerCoverage??done.map(m=>m.startMs)).filter(inDone)}
        }else{
          const dir=child(child(local,'analysis',true),r.id,true)
          r.analysis=savedMarkers(video(r),path.join(dir,'timeline.json'),r)
        }
      }catch{r.analysis={status:'waiting'}}
    }
    records.push(r)
  }
  records.sort((a,b)=>b.startedAt.localeCompare(a.startedAt))
  const filters={text,self:player,enemy:character,result,event,who,period,from,to,rank,min,max}
  const found=searchHistory(records,filters)
  const notes=(r,links)=>links.map(n=>({timeMs:n.timeMs,whole:n.whole,text:excerpt(n.text,text),
    url:jump(r,n.timeMs)+'/note/'+encodeURIComponent(n.id)}))
  const hitRows=found.groups.flatMap(({r,found})=>found.map(row=>({r,row,at:wallClock(r,row.m.startMs)})))
  hitRows.sort((a,b)=>b.at-a.at)
  const matches=hitRows.slice(offset,offset+limit).map(({r,row,at})=>{
    const {m,events,links}=row
    return {id:r.id,number:row.index+1,matchId:m.id,at:new Date(at).toISOString(),startMs:m.startMs,
      endMs:m.endMs,p1:m.p1,p2:m.p2,side:m.side,result:m.result,url:jump(r,m.startMs),
      ...(text.trim()?{notes:notes(r,links)}:{}),
      ...(event?{candidates:events.map(e=>({player:e.player,timeMs:e.timeMs,url:jump(r,e.timeMs)}))}:{})}
  })
  const general=found.general.flatMap(({r,links})=>notes(r,links).map(n=>({id:r.id,...n})))
  return {filters,totalMatches:hitRows.length,totalNotes:found.totalNotes,totalGeneral:general.length,
    untested:found.unknown,periods:found.periods,limit,offset,incomplete,matches,
    general:general.slice(offset,offset+limit)}
}

function run(tool, args, cwd) {
  try {
    return execFileSync(tool, ['-hide_banner','-loglevel','error','-protocol_whitelist','file',...args],
      { cwd, encoding:'utf8', windowsHide:true, timeout:180000, stdio:['ignore','pipe','pipe'] })
  } catch (e) {
    throw new Error(`${tool} で動画を処理できません: ${String(e.stderr || e.message).slice(-500)}`)
  }
}
function extract(root, [id, from, to], opts) {
  const r = record(root,id)
  const startMs = int(from), endMs = int(to), count = int(opts.count ?? '12',1)
  const {file,offsetMs,matchId}=live(r)?preview(root,r,startMs,endMs):{file:video(r),offsetMs:0}
  check(count <= 36, '1回の抽出は36枚までです')
  check(endMs > startMs && endMs <= r.durationMs, '抽出区間が録画範囲外です')
  if (opts.match != null) {
    const m = r.matches.find(m => m.id === opts.match)
    check(m && startMs >= m.startMs && endMs <= m.endMs, '試合IDまたは抽出区間が一致しません')
  }
  const stream = JSON.parse(run('ffprobe',['-select_streams','v:0','-show_entries','stream=width,height','-of','json',file])).streams[0]
  check(stream, '映像が見つかりません')
  let {width, height} = stream
  let crop = ''
  if (opts.crop != null) {
    const box = opts.crop.split(',').map(x=>int(x))
    const [x,y,w,h] = box
    check(box.length === 4 && w >= 2 && h >= 2 && x+w <= width && y+h <= height, '切り抜きが元画像の範囲外です')
    width=w; height=h
    crop = `,crop=${w}:${h}:${x}:${y}:exact=1`
  }
  const parent = path.join(r.dir,'review')
  if (!fs.existsSync(parent)) fs.mkdirSync(parent)
  const dir = fs.mkdtempSync(path.join(child(r.dir,'review',true), `${startMs}-${endMs}-`))
  const span = endMs - startMs
  const cols = Math.min(5,Math.ceil(Math.sqrt(count)))
  const rows = Math.ceil(count/cols)
  // Preserve timestamps rather than synthesizing evenly spaced frames with fps.
  const select = `select='gte(pts,0)*lt(pts,${span})*lt(selected_n,${count})*gte(pts*${count},selected_n*${span})'`
  const thumb = Math.min(440, Math.max(160, Math.round(280*width/height)))
  const font = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/consola.ttf':" : ''
  const label = `drawtext=${font}text='%{pts\\:hms}':fontcolor=white:x=6:y=h-22:fontsize=16`
  const graph = `[0:v:0]settb=1/1000,${select},setpts=PTS+${startMs}${crop},split=2[jpg][a];`+
    `[a]scale=${thumb}:280:force_original_aspect_ratio=decrease,pad=max(iw\\,160):ih+26:0:0:black,${label},tile=${cols}x${rows}[sheet]`
  run('ffmpeg',['-n','-nostdin','-ss',String((startMs-offsetMs)/1000),'-t',String(span/1000),'-i',file,
    '-filter_complex',graph,'-map','[sheet]','-fps_mode','passthrough','-frames:v','1','-q:v','2','-update','1','sheet.jpg',
    '-map','[jpg]','-fps_mode','passthrough','-q:v','2','-enc_time_base','1:1000','-frame_pts','1','ms-%012d.jpg'],dir)
  const frames = fs.readdirSync(dir).filter(s=>/^ms-\d+\.jpg$/.test(s)).sort()
    .map(name => ({ timeMs:Number(name.slice(3,-4)), name }))
  check(frames.length && frames.length <= count && frames.every(f=>f.timeMs >= startMs && f.timeMs < endMs),
    '指定区間の画像を取得できません。時刻や動画の長さを確認してください')
  const sheet = child(dir,'sheet.jpg')
  const result = { id, matchId:opts.match??matchId, startMs, endMs, url:jump(r,startMs),
    sourceSize:stream, crop:opts.crop, sheet, frames }
  fs.writeFileSync(path.join(dir,'frames.json'),JSON.stringify(result,null,2))
  return result
}

export function review([command,...args], root = recordsPath(home)) {
  const options = command === 'search' ? ['text','player','character','result','event','who','period','from','to','rank','min','max','limit','offset'] :
    command === 'list' ? ['date','character','nth','self'] : command === 'extract' ? ['match','count','crop'] :
    command === 'current' ? ['self','mobile','device'] : []
  const {positionals,values} = parseArgs({args,allowPositionals:true,
    options:Object.fromEntries(options.map(key=>[key,{type:key==='mobile'?'boolean':'string'}]))})
  if (values.self != null) check(recognized(values.self), '使用キャラを確認してください')
  if (command === 'current' && !positionals.length) return current(root,values.self,values.mobile||!!values.device,values.device)
  if (command === 'list' && !positionals.length) return list(root,values)
  if (command === 'search' && !positionals.length) return search(root,values)
  if (command === 'extract' && positionals.length === 3) return extract(root,positionals,values)
  throw new Error(help)
}
if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  try {
    if (!process.argv[2] || ['--help','help','-h'].includes(process.argv[2])) console.log(help)
    else console.log(JSON.stringify(review(process.argv.slice(2))))
  } catch (err) { console.error(err.message); process.exitCode = 1 }
}
