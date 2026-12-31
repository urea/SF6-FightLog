import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {reviewMatch} from '../web/timeline.js'
import {fighterLabel,matchScore,roundNumber} from '../web/fighters.js'

const run=promisify(execFile)
const safeInput=['-protocol_whitelist','file','-format_whitelist','mov,matroska,webm']
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false})
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join('-')
const rowId=(v,max)=>typeof v==='string'&&v.length<=max&&/^[\w-]+$/.test(v)
const check=(ok,error)=>{if(!ok)throw Error(error)}
const digits=(n,width=2)=>String(n).padStart(width,'0')
const clock=ms=>[digits(Math.floor(ms/60000)),digits(Math.floor(ms/1000)%60)].join(':')+'.'+digits(ms%1000,3)
const seconds=ms=>(ms/1000).toFixed(3)
const relativeTo=(root,child)=>path.relative(root,child)
function beneath(root,child){
  const rel=relativeTo(root,child)
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)
}

function localRoot(folder){
  check(typeof folder==='string'&&folder.length>0&&!/^[\\/]{2}|[\x00-\x1f]/.test(folder),'PC内の出力先を指定してください')
  const full=path.resolve(folder)
  check(!/^[\\/]{2}/.test(full),'ネットワーク上のフォルダは使用できません')
  return full
}

// Reject junctions and symlinks, including ancestors of a not-yet-created folder.
function directory(folder,create=false){
  const {root}=path.parse(folder)
  let pointer=root
  for(const part of folder.slice(root.length).split(path.sep).filter(Boolean)){
    pointer=path.join(pointer,part)
    if(create&&!stat(pointer))fs.mkdirSync(pointer)
    check(stat(pointer)?.isDirectory(),'録画または出力先のフォルダを確認してください。リンクは使用できません')
  }
  return fs.realpathSync.native(folder)
}

// Never turn a stored note or OCR string into active Markdown or remote content.
const plain=text=>text.replace(/\r\n?/g,'\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g,' ')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replace(/([\\[\]_*#~!|`])/g,'\\$1').trim()
const quoted=text=>plain(text).split('\n').map(s=>'> '+s).join('  \n')

function explanation(r,m,comments){
  const inRange=t=>Number.isSafeInteger(t)&&m.startMs<=t&&t<m.endMs
  const rows=(r.notes??[]).filter(n=>inRange(n.timeMs)&&typeof n.text==='string'&&
    /^【(試合全体|解説)】/.test(n.text)&&reviewMatch(r.matches,n)===m.id).sort((a,b)=>a.timeMs-b.timeMs)
  const ids=new Set(rows.map(n=>n.id).filter(Boolean))
  const summaries=rows.filter(n=>n.text.startsWith('【試合全体】'))
  const scenes=rows.filter(n=>n.text.startsWith('【解説】'))
  const cues=comments.filter(c=>inRange(c.timeMs)&&typeof c.text==='string'&&c.text.trim()&&
    (!Object.hasOwn(c,'noteId')||ids.has(c.noteId))).sort((a,b)=>a.timeMs-b.timeMs)
  const result=matchScore(m)
  const title=fighterLabel(m.p1)+' vs '+fighterLabel(m.p2)
  const lines=['# '+title+(result?'　'+result:''),'','[試合の動画](match.mp4)','',
    '見出しの時刻は試合冒頭からの分・秒です。本文中の時刻は原文のとおりです。','']
  if(Array.isArray(m.rounds)&&m.rounds.length){
    if(m.firstRound===3)lines.push('最終ラウンドだけが録画されています。','')
    if(m.firstRound===2)lines.push('第2ラウンドからの録画です。','')
    lines.push(m.rounds.filter(inRange).map((t,i)=>roundNumber(m,i)+'R　'+clock(t-m.startMs)).join('　｜　'),'')
  }
  if(summaries.length){
    lines.push('## 試合全体','')
    for(const n of summaries)lines.push(quoted(n.text.slice('【試合全体】'.length)),'')
  }
  if(scenes.length){
    lines.push('## 場面別の解説','')
    for(const n of scenes)lines.push('### '+clock(n.timeMs-m.startMs),'',quoted(n.text.slice('【解説】'.length)),'')
  }
  if(cues.length){
    lines.push('## 一言コメント','')
    for(const cue of cues)lines.push('- '+clock(cue.timeMs-m.startMs)+'　'+plain(cue.text).replaceAll('\n',' '))
    lines.push('')
  }
  if(!rows.length&&!cues.length)lines.push('この試合には保存された解説がありません。','')
  return {markdown:lines.join('\n'),counts:{summaries:summaries.length,scenes:scenes.length,comments:cues.length}}
}

function inspect(lib,{id,matchId,revision}){
  check(rowId(id,80)&&rowId(matchId,64),'録画IDと試合IDを確認してください')
  check(Number.isSafeInteger(revision)&&revision>=0,'録画の版を確認してください')
  const base=directory(localRoot(lib.base))
  const dir=directory(localRoot(lib.dir(id)))
  check(path.relative(base,dir)===id,'録画フォルダを確認してください')
  const video=path.join(dir,'video.mp4')
  const record=path.join(dir,'record.json'),context=path.join(dir,'timeline-context.json')
  const media=stat(video),hints=stat(context)
  check(media?.isFile()&&media.size>0&&stat(record)?.isFile()&&(!hints||hints.isFile()),'録画ファイルまたは解説ファイルを確認してください')
  const r=lib.read(id)
  check(r.id===id&&r.file==='video.mp4'&&r.status==='ready'&&Number.isSafeInteger(r.durationMs)&&r.durationMs>0,
    '試合の整理が終わった録画を選択してください')
  check(revision===r.revision,'履歴が更新されました。開き直してください')
  const ids=new Set()
  let last=0
  check(Array.isArray(r.matches),'試合一覧を確認してください')
  for(const item of r.matches){
    check(rowId(item.id,64)&&!ids.has(item.id)&&Number.isSafeInteger(item.startMs)&&Number.isSafeInteger(item.endMs)&&
      item.startMs>=last&&item.endMs>item.startMs&&item.endMs<=r.durationMs,'試合の重複または区間を確認してください')
    ids.add(item.id)
    last=item.endMs
  }
  const match=r.matches.find(item=>item.id===matchId)
  check(match,'選択した試合が見つかりません')
  const comments=hints?JSON.parse(fs.readFileSync(context,'utf8')).comments??[]:[]
  check(Array.isArray(comments),'一言コメントの形式を確認してください')
  const {markdown,counts}=explanation(r,match,comments)
  const signature=[stamp(media),stamp(stat(record)),hints?stamp(hints):'',match.startMs,match.endMs].join('|')
  return {base,video,match,markdown,counts,signature}
}

async function invoke(program,args){
  try{
    return await run(program,args,{windowsHide:true,timeout:program==='ffprobe'?60000:3600000,maxBuffer:1024*1024})
  }catch(e){
    const error=e.code==='ENOENT'?program+' が見つかりません':e.killed?'書き出しが制限時間を超えました':
      '動画の書き出しに失敗しました。FFmpeg、元動画と出力先の空き容量を確認してください'
    throw Error(error,{cause:e})
  }
}

async function verifyClip(target,duration){
  const {stdout}=await invoke('ffprobe',['-v','error',...safeInput,'-of','json','-show_entries',
    'format=duration:stream=codec_type,codec_name,nb_frames,avg_frame_rate,duration,start_time',target])
  const probe=JSON.parse(stdout)
  const video=probe.streams.find(s=>s.codec_type==='video')
  const audio=probe.streams.find(s=>s.codec_type==='audio')
  check(video?.codec_name==='h264'&&Number(video.nb_frames)>0&&(!audio||audio.codec_name==='aac'),'指定区間に書き出せる映像がありません')
  const [num,den]=video.avg_frame_rate.split('/').map(Number)
  const frameMs=den>0&&num>0?1000*den/num:40
  const durationMs=Math.round(Number(probe.format.duration)*1000)
  const videoEnd=(Number(video.start_time??0)+Number(video.duration))*1000
  check(durationMs>0&&Math.abs(durationMs-duration)<=Math.max(50,frameMs*2)&&
    Math.abs(videoEnd-duration)<=Math.max(50,frameMs*2),'映像の長さと選択した試合区間が一致しません')
  return {durationMs,frames:Number(video.nb_frames),hasAudio:!!audio}
}

async function encode(source,target,startMs,endMs){
  // Seek only as an optimization. Absolute PTS after -start_at_zero is the
  // browser timeline. Trim decoded frames at microsecond resolution, so even a
  // boundary inside a long GOP cannot pull an adjacent game into the output.
  const seek=Math.max(0,Math.floor(startMs/1000)-2)
  const video='settb=AVTB,trim=start_pts='+startMs*1000+':end_pts='+endMs*1000+
    ',setpts=PTS-'+startMs*1000+',pad=ceil(iw/2)*2:ceil(ih/2)*2'
  const audio='atrim=start='+seconds(startMs)+':end='+seconds(endMs)+',asetpts=PTS-'+startMs+'/1000/TB'
  await invoke('ffmpeg',['-nostdin','-v','error','-n','-copyts','-start_at_zero','-filter_threads','2',
    ...safeInput,'-ss',String(seek),'-threads','3','-i',source,'-map','0:V:0','-map','0:a:0?',
    '-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1','-sn','-dn','-vf',video,'-af',audio,
    '-c:v','libx264','-threads:v','4','-crf','18','-preset','veryfast','-pix_fmt','yuv420p',
    '-fps_mode:v','passthrough','-enc_time_base:v','1:1000000','-c:a','aac','-b:a','192k','-movflags','+faststart',target])
  return verifyClip(target,endMs-startMs)
}

export async function exportMatch(lib,request,outputDir){
  const before=inspect(lib,request)
  const out=localRoot(outputDir)
  check(!beneath(before.base,out),'録画ライブラリの外に出力先を指定してください')
  const destination=directory(out,true)
  check(!beneath(before.base,destination),'録画ライブラリの外に出力先を指定してください')
  const folder='FightLog-'+randomUUID().slice(0,13)
  const final=path.join(destination,folder)
  const stage=fs.mkdtempSync(path.join(destination,'.fightlog-'))
  const identity=stat(stage)
  const sameStage=()=>{
    const current=stat(stage)
    return current?.isDirectory()&&identity.dev===current.dev&&identity.ino===current.ino
  }
  const video=path.join(stage,'match.mp4'),notes=path.join(stage,'notes.md')
  const {startMs,endMs}=before.match
  try{
    const media=await encode(before.video,video,startMs,endMs)
    const now=inspect(lib,request)
    check(before.signature===now.signature&&before.markdown===now.markdown&&before.video===now.video,
      '書き出し中に録画または解説が更新されました。開き直してください')
    check(directory(out)===destination&&sameStage()&&stat(video)?.isFile()&&!stat(final),'出力先が変更されました')
    fs.writeFileSync(notes,before.markdown,{flag:'wx'})
    fs.renameSync(stage,final)
    return {folder,video:'match.mp4',notes:'notes.md',...media,counts:before.counts}
  }catch(error){
    // Only discard the two files in this operation's own staging directory.
    if(sameStage()){
      for(const file of [video,notes]){
        try{if(stat(file)?.isFile())fs.unlinkSync(file)}catch{}
      }
      try{fs.rmdirSync(stage)}catch{}
    }
    throw error
  }
}
