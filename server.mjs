import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {library,range,prepare,probe} from './lib/library.mjs'
import {withNameplates} from './lib/nameplate-cache.mjs'
import {mapFinalMs,mapSourceMs} from './lib/compact.mjs'
import {liveSession,liveData,liveMeasurements,partFile,loadGuard,recoverLegacyTrim,finalRecord,finishIndex,finishAnalysis,cleanupLive} from './lib/live.mjs'
import {ensurePoster,thumbnails,thumbnailsBusy} from './lib/thumbs.mjs'
import {recycleRecording} from './lib/recycle.mjs'
import {retention} from './lib/retention.mjs'
import {isProtected} from './lib/retention-files.mjs'
import {sharing,canWatch} from './lib/sharing.mjs'
import {startWatcher} from './lib/auto-start.mjs'
import {preferences,probeEncoders,captureOptions,defaults} from './lib/capture-options.mjs'
import {windowsIntegration} from './lib/windows.mjs'
import {recordingGuard} from './lib/recording-guard.mjs'
import {version} from './lib/version.mjs'
import {incidentLog,diagnosticReport,openFolder,recordingUsage} from './lib/maintenance.mjs'
import {recordsPath,assertStorage,storageIssues,repairRecord} from './lib/storage.mjs'
import {exitWatcher} from './lib/auto-stop.mjs'
import {timelineQueue} from './lib/timeline.mjs'
import {loadMoves,superNames} from './lib/moves.mjs'
import {portable,claimServer,pcPort} from './lib/desktop.mjs'
import {personalAssets} from './lib/personal.mjs'
const exec=promisify(execFile),root=path.dirname(fileURLToPath(import.meta.url))
const sandbox=process.argv.includes('--test-library')
const arg=k=>process.argv.find(a=>a.startsWith('--'+k+'='))?.split('=')[1]
const fixture=sandbox?(arg('fixture')||'test-library'):''
if(sandbox&&!/^[\w-]{1,80}$/.test(fixture))throw Error('テスト用フォルダ名が不正です')
const desktop=portable&&!sandbox
const personal=desktop?personalAssets(root):null
if(desktop)claimServer()
const port=sandbox?Number(arg('port')??4291):pcPort
if(!Number.isInteger(port)||port<0||port>65535||(sandbox&&port===4289))throw Error('テスト用ポートが不正です')
let origin='http://127.0.0.1:'+port
const token=randomBytes(24).toString('hex')
// An in-place update can retain the previous phone URL on the first
// explicit share request. Starting the server alone never opens a LAN port.
let resumePort=Number(arg('resume-viewer-port'))
const base=sandbox?path.join(root,'work',fixture):recordsPath(root)
const lib=library(base,sandbox?undefined:()=>assertStorage(root,base))
const local=sandbox?path.join(lib.base,'_local'):path.join(root,'runtime')
const incidents=incidentLog(local)
const displayed=r=>withNameplates(r,lib.dir(r.id),local)
const settings=preferences(path.join(local,'capture.json'))
let diagnosing=null,auto,windows,guard,reporting,measuring,exporting=false
const testViewer=sandbox&&process.argv.includes('--allow-test-viewer')
const viewers=sharing({serve:handleRequest,lib,file:path.join(local,'mobile-current.json'),
  ...(sandbox?{localTest:true,interfaces:()=>testViewer?[{name:'PC内テスト',address:'127.0.0.1',netmask:'255.0.0.0'}]:[]}:{}),
})
async function localQr(url){
  const py="import cv2,sys; q=cv2.QRCodeEncoder_create().encode(sys.argv[1]); q=cv2.copyMakeBorder(q,4,4,4,4,cv2.BORDER_CONSTANT,value=255); sys.stdout.buffer.write(cv2.imencode('.png',q)[1].tobytes())"
  const {stdout}=await exec('python',['-c',py,url],{encoding:'buffer',windowsHide:true,timeout:7000})
  return 'data:image/png;base64,'+stdout.toString('base64')
}
function watchRecord(r){
  if(!canWatch(r))throw Error('視聴できる録画がありません')
  const {id,startedAt,label,durationMs,matches,status,revision,fps,hasAudio,liveParts,trim,manualTrim,analysisScope}=r
  return {id,startedAt,label,durationMs,matches,status,revision,fps,hasAudio,liveParts,trim,manualTrim,analysisScope,
    notes:r.notes.filter(n=>/^【(試合全体|解説)】/.test(n.text))}
}
const captureInfo=async()=>({
  windows:await windows?.read(),
  retentionWarning:quota.warning(),
  guard:guard?.message()||'',
  settings:settings.read(),warning:settings.warning(),notice:auto?.message()||'',phase:auto?.phase(),
  profile:sandbox?'':(await recorder()).configuredEncoder()
})
const progress=new Map()
const timelines=timelineQueue(lib,undefined,path.join(local,'analysis'))

let supers
async function readTimeline(id,passive,params){
  const r=lib.read(id)
  const data=r.liveParts?liveData(local,r,lib.dir(id)):timelines.read(r,{
    passive,partial:params.get('partial')==='1',since:params.get('since'),
    live:(record,video)=>liveMeasurements(local,record,video)
  })
  if(!data.events?.some(e=>e.saCandidate))return data
  supers??=loadMoves().then(superNames).catch(()=>({}))
  return {...data,superNames:await supers}
}
const media=id=>path.join(lib.dir(id),'video.mp4')
function videoBytes(r){
  try{
    let stat=fs.lstatSync(media(r.id),{throwIfNoEntry:false})
    // OBS writes a dated file until the recording is finalized.
    if(!stat&&(r.status==='recording'||r.status==='preparing')){
      const dir=lib.dir(r.id)
      const files=fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile()&&/^FightLog_.*\.mp4$/i.test(e.name))
      if(files.length===1)stat=fs.lstatSync(path.join(dir,files[0].name))
    }
    return stat?.isFile()?stat.size:null
  }catch{return null}
}
const rates=new Map()
async function frameRate(id){
  if(!rates.has(id))rates.set(id,exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=r_frame_rate','-of','csv=p=0',media(id)],{windowsHide:true}).then(({stdout})=>{
    const [a,b]=stdout.trim().split('/').map(Number)
    return a/b>0&&a/b<=240?a/b:60
  }).catch(()=>60))
  return rates.get(id)
}
const recorder=()=>import('./lib/recorder.mjs')
let pending=Promise.resolve(),live='',busy=false,recycling=''
const workers=new Map()
const watching=new Map()
// The video response can finish while the browser is still playing its buffer.
// A review tab refreshes its detail every 8 seconds, including while paused.
const recentReviews=new Map()
const checkLibrary=()=>{if(!sandbox)assertStorage(root,base)}
const quota=retention({lib,local,checkStorage:checkLibrary,
  inUse:id=>processing(id)||watching.has(id)||recentReviews.get(id)>Date.now()||live===id||recycling===id,
  removed:forgetRecording,report:()=>incidents.add('retention')})
function enforceLive(){
  const id=live
  if(!id||busy||exporting||sandbox)return
  return quota.enforce(id,()=>live===id&&!busy&&!exporting,
    ()=>videoBytes({id,status:'recording'}))
}
function forgetRecording(id){
  recentReviews.delete(id)
  rates.delete(id)
  timelines.forget(id)
  for(const clear of [lib.forgetCurrent,viewers.forget]){
    try{clear(id)}catch(e){console.warn('再生位置を解除できませんでした',issue(e))}
  }
}
function beginLive(id){
  if(workers.has(id))return
  try{
    const worker=liveSession({lib,local,id,canRun:loadGuard()})
    workers.set(id,worker)
    worker.start()
  }catch(e){incidents.add('analysis');console.warn('先行解析を保留します',issue(e))}
}
function scheduleFinal(r){
  timelines.schedule(r,false,finishAnalysis(local,r))
  timelines.idle().then(()=>{
    if(recycling!==r.id&&timelines.summary(r).status==='ready')cleanupLive(local,r.id,!r.retryIndex)
  }).catch(e=>console.warn('一時ファイル',issue(e)))
}
function updateThumbs(r){
  thumbnails(media(r.id),r.matches).catch(e=>console.warn(issue(e)))
}
const issue=e=>e.code==='ENOENT'?'ファイルまたはFFmpegが見つかりません':String(e.message).slice(0,400)
function failure(id,e){
  try{
    const r=lib.read(id)
    incidents.add(({uploading:'upload',preparing:'save',indexing:'indexing',recording:'recording'})[r.status]||'save')
    lib.save({...r,status:'error',error:issue(e)})
  }catch{incidents.add('offline')}
}
function enqueue(id,source,fromStop=false){
  const captured=fromStop
  const ready=(async()=>{
    const worker=workers.get(id)
    workers.delete(id)
    const stopping=worker?.stop().catch(()=>incidents.add('analysis'))
    const dest=media(id)
    if(fs.existsSync(dest))recoverLegacyTrim(lib,local,id)
    let probed
    if(worker||fromStop){
      // OBS has closed the file. A restart can now resume from existing(id)
      // even if a background worker is still finishing the last match.
      probed=await probe(source)
      lib.save({...lib.read(id),recordingSaved:true})
      if(fromStop&&windows){
        windows.saved(id,probed.durationMs,fs.statSync(source).size)
        fromStop=false
      }
      await stopping
    }
    const info=await prepare(source,dest,probed)
    const prev=lib.read(id)
    if(!prev.trim||prev.status!=='indexing')lib.save(finalRecord(prev,info))
    progress.set(id,0)
    if(prev.analysisScope!=='matches')scheduleFinal(lib.read(id))
  })()
  ready.then(()=>{
    pending=pending.then(async()=>{
      const dest=media(id),info=lib.read(id)
      await ensurePoster(dest,info.durationMs,info.matches).catch(e=>console.warn(issue(e)))
      let warning='',retryIndex=false
      try{
        await finishIndex(lib,local,info,dest,n=>progress.set(id,Math.max(0,Math.min(100,Math.round(n)))))
      }catch(e){
        incidents.add('indexing')
        retryIndex=!!e.retryIndex
        warning=retryIndex?issue(e):'自動整理できませんでした。チャットで試合の追加を依頼できます。'+issue(e)
      }finally{progress.delete(id)}
      if(info.analysisScope==='matches')await thumbnails(dest,lib.read(id).matches).catch(e=>console.warn(issue(e)))
      const current=lib.read(id)
      if(retryIndex)current.retryIndex=true
      else delete current.retryIndex
      if(!warning&&!current.matches.length)warning='試合区間を検出できませんでした。チャットで試合の追加を依頼できます。'
      const r=lib.save({...current,status:'ready',warning})
      if(r.analysisScope==='matches')scheduleFinal(r)
      else updateThumbs(r)
      if(captured&&!sandbox)void quota.enforce(id,()=>!live&&!busy&&!exporting)
    }).catch(e=>{console.error(e);failure(id,e)})
  }).catch(e=>{if(fromStop)windows?.saveFailure();console.error(e);failure(id,e)})
}
function existing(id){
  const folder=lib.dir(id)
  const files=fs.readdirSync(folder).filter(f=>/\.(mp4|mkv|mov|webm)$/i.test(f)&&!f.endsWith('.part.mp4')&&fs.statSync(path.join(folder,f)).size)
  if(files.includes('video.mp4'))return media(id)
  if(files.length!==1)throw Error('録画フォルダ内の動画を確認してください')
  return path.join(folder,files[0])
}
async function obsState(){
  try{
    const obs=await recorder()
    const state=await obs.status()
    if(state.unowned&&live&&!busy){
      const r=lib.read(live)
      if(await obs.recover(lib.dir(r.id),r.startedAt))return obs.status()
    }
    return state
  }
  catch(e){return {ready:false,game:false,message:issue(e)}}
}
function recoverFile(id,source){
  const r=lib.read(id)
  lib.save({...r,status:'preparing',analysisScope:'matches'})
  enqueue(id,source,true)
}
function interrupted(id){
  if(busy||!live||live!==id)return
  live=''
  windows?.stopped()
  try{recoverFile(id,existing(id))}
  catch(e){
    workers.get(id)?.stop().catch(()=>{})
    workers.delete(id)
    windows?.saveFailure()
    failure(id,e)
  }
}
function currentPosition(data){
  if(!data.id||!data.source)return data
  const r=lib.read(data.id)
  if(!Number.isSafeInteger(data.timeMs))throw Error('録画時刻が不正です')
  const timeMs=mapSourceMs(r.trim,data.timeMs)
  if(timeMs==null)throw Error('除去された区間です')
  return {...data,timeMs}
}
function withDates(r){
  if(!r.trim)return r
  return {...r,matches:r.matches.map(m=>({...m,sourceStartMs:mapFinalMs(r.trim,m.startMs)}))}
}
function historyAnalysis(r){
  if(!r.liveParts)return timelines.summary(r)
  const {markers,markerKinds,markerCoverage}=liveData(local,r,lib.dir(r.id))
  return {status:'ready',markers,markerKinds,markerCoverage}
}
function processing(id){
  return workers.has(id)||progress.has(id)||timelines.building(id)||thumbnailsBusy(media(id))
}
async function recycle(data){
  const {id}=data
  if(live||busy||exporting)throw Error('録画や書き出しが終了してからお試しください。')
  if(!id||processing(id))throw Error('録画の処理中は削除できません。')
  busy=true
  recycling=id
  try{
    if(!sandbox&&(await obsState()).recording)throw Error('録画中は削除できません。')
    if(isProtected(lib,id))throw Error('保護を解除してから削除してください。')
    await recycleRecording(lib,local,data)
    forgetRecording(id)
    return {id}
  }finally{recycling='';busy=false}
}
async function action(data){
  if(recycling&&data.id===recycling)throw Error('ごみ箱に移動中です。')
  if(data.action==='recycle')return recycle(data)
  if(data.action==='retention'){
    if(Object.hasOwn(data,'settings'))quota.save(data.settings)
    return quota.status()
  }
  if(data.action==='protect'){
    quota.protect(data.id,data.protected)
    return quota.status()
  }
  if(data.action==='maintenance'){
    let updateMessage=''
    if(desktop){
      try{
        const file=path.join(root,'runtime','updates.json')
        const entry=fs.lstatSync(file)
        if(entry.isFile()&&entry.size<16384){
          const {message}=JSON.parse(fs.readFileSync(file,'utf8'))
          if(typeof message==='string')updateMessage=message.slice(0,220)
        }
      }catch{/* optional, not present before the first check */}
    }
    return {version,desktop,updateMessage,location:lib.base,events:incidents.recent(),issues:storageIssues(lib)}
  }
  if(data.action==='usage'){
    measuring??=recordingUsage(lib,local).finally(()=>{measuring=null})
    return measuring
  }
  if(data.action==='openFolder'){
    if(sandbox)throw Error('テスト環境ではフォルダを開けません。')
    return openFolder(data.kind,root,lib.base)
  }
  if(data.action==='supportReport'){
    if(live||busy||diagnosing||sandbox)throw Error('録画を停止してから診断してください。')
    reporting??=import('./scripts/doctor.mjs').then(async({diagnose})=>{
      const result=await diagnose()
      return diagnosticReport(result,incidents)
    }).catch(e=>{incidents.add('diagnose');throw e}).finally(()=>{reporting=null})
    return reporting
  }
  if(data.action==='repair'){
    if(live||busy||exporting||!data.id||processing(data.id))throw Error('録画・保存・処理中は修復できません。')
    busy=true
    try{
      if(!storageIssues(lib).some(r=>r.id===data.id&&r.repairable&&r.source===data.source))throw Error('修復対象を確認してください。')
      const result=await repairRecord(lib,data.id)
      const r=lib.read(data.id)
      if(r.status==='indexing')enqueue(r.id,media(r.id))
      else if(r.status==='ready')scheduleFinal(r)
      return result
    }catch(e){incidents.add('repair');throw e}finally{busy=false}
  }
  if(data.action==='sharing'){
    if(data.mode==='qr'){
      const origin=viewers.status().origin
      return {qr:origin?await localQr(origin+'/').catch(()=>''):''}
    }
    if(data.mode==='on'){
      const port=Number.isInteger(resumePort)&&resumePort>=49152&&resumePort<=65535?resumePort:0
      resumePort=0
      return viewers.enable(data.address,port)
    }
    if(data.mode==='off')return viewers.disable()
    if(data.mode!=='status')throw Error('共有操作を確認してください')
    return viewers.status()
  }
  if(data.action==='trim')throw Error('この操作は廃止されました。画面を更新してください。')
  if(data.action==='export'){
    if(live||busy||exporting)throw Error('録画や書き出しが終了してからお試しください')
    exporting=true
    try{
      const {exportMatch}=await import('./lib/export-match.mjs')
      return await exportMatch(lib,data,sandbox?path.join(root,'work','exports-'+fixture):path.join(root,'exports'))
    }catch(e){incidents.add('export');throw e}finally{exporting=false}
  }
  if(data.action==='settings'||data.action==='resetSettings'){
    if(busy||live)throw Error('録画を停止してから設定を変更してください')
    if(data.settings?.trim)throw Error('録画設定を確認してください')
    const reset=data.action==='resetSettings'
    const next=reset?defaults:captureOptions(data.settings)
    const win=reset?(windows?{login:false,notifications:true}:undefined):data.windows
    busy=true
    try{
      if(win!==undefined){
        if(!windows)throw Error('Windows連携を利用できません')
        await windows.save(win)
      }
      settings.save(next)
    }catch(e){incidents.add('settings');throw e}finally{busy=false}
    return captureInfo()
  }
  if(data.action==='diagnose'){
    if(busy||live||reporting)throw Error('録画停止中に診断してください')
    if(!diagnosing)diagnosing=probeEncoders().finally(()=>{diagnosing=null})
    return diagnosing
  }
  if(data.action==='timeline'){
    const rec=lib.read(data.id)
    if(rec.liveParts)return {status:'waiting'}
    return timelines.schedule(rec,true)
  }
  if(data.action==='current'){lib.current(currentPosition(data));return {}}
  if(data.action==='edit'){
    const record=lib.read(data.id)
    if(record.status==='preparing'||record.liveParts&&(data.matches||data.note&&!record.matches.some(m=>m.startMs<=data.note.timeMs&&data.note.timeMs<m.endMs)))
      throw Error('確定した試合を選び、保存処理が完了してからやり直してください')
    const r=lib.edit(data)
    if(data.matches){
      updateThumbs(r)
      if(r.analysisScope==='matches'&&r.status==='ready')scheduleFinal(r)
    }
    return displayed(r)
  }
  if(busy)throw Error('処理中です')
  busy=true
  try{
    if(data.action==='retry'){
      const r=lib.read(data.id)
      if(!['ready','error'].includes(r.status)||live===r.id)throw Error('処理中です')
      const source=existing(r.id)
      lib.save({...r,status:'preparing',warning:'',error:''})
      enqueue(r.id,source)
      return {id:r.id}
    }
    if(sandbox)throw Error('テスト用ライブラリでは録画操作できません')
    const obs=await recorder()
    const options=settings.read()
    if(data.action==='launch'){await obs.launch(options.encoder,options.quality);return {}}
    if(data.action==='start'&&!live){
      const state=await obs.status()
      if(!state.ready||!state.game)throw Error(state.message)
      assertStorage(root,base)
      guard?.preflight()
      await obs.prepareRecording(options.encoder,options.quality)
      const r=lib.create('SF6 対戦録画','recording')
      try{
        await obs.start(lib.dir(r.id))
        const startedAt=new Date().toISOString()
        live=r.id
        await auto?.started()
        lib.save({...r,startedAt,analysisScope:'matches'})
        beginLive(r.id)
        windows?.started()
        setImmediate(enforceLive)
      }catch(e){failure(r.id,e);throw e}
      return {id:r.id}
    }
    if(data.action==='stop'&&live&&data.id===live){
      const id=live
      let file
      try{
        const state=await obs.status()
        if(state.unowned&&!await obs.recover(lib.dir(id),lib.read(id).startedAt))
          throw Error(state.message)
        file=await obs.stop()
      }catch(e){
        const state=await obsState()
        if(!state.ready||state.recording)throw e
        live=''
        windows?.stopped()
        windows?.saveFailure()
        workers.get(id)?.stop().catch(()=>{})
        workers.delete(id)
        failure(id,e)
        throw e
      }
      live=''
      windows?.stopped()
      try {
        if(!file||path.resolve(path.dirname(file)).toLowerCase()!==lib.dir(id).toLowerCase())throw Error('録画の出力先を確認してください')
        recoverFile(id,file)
      }catch(e){windows?.saveFailure();failure(id,e);throw e}
      return {id}
    }
    throw Error('録画状態を確認してください')
  }catch(e){
    if(data.action==='start'&&!live){
      const disk=e.code==='disk_preflight'
      incidents.add(disk?'disk_preflight':'start')
      windows?.startFailure(disk?e.message:undefined)
    }
    if(data.action==='stop')incidents.add('stop')
    if(data.action==='launch')incidents.add('obs_launch')
    throw e
  }finally{busy=false}
}
const mime={'/':'text/html; charset=utf-8','/app.js':'text/javascript; charset=utf-8','/style.css':'text/css; charset=utf-8','/mark.svg':'image/svg+xml'}
function stream(req,res,p,type,video=false){
  const size=fs.statSync(p).size
  const partial=video&&req.headers.range
  const bounds=range(partial,size)
  if(!bounds){res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return}
  const [start,end]=bounds
  if(video)res.setHeader('Accept-Ranges','bytes')
  if(partial)res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size)
  res.writeHead(partial?206:200,{'Content-Type':type,'Content-Length':end-start+1})
  if(req.method==='HEAD')return res.end()
  const f=fs.createReadStream(p,{start,end})
  f.on('error',()=>res.destroy());res.on('close',()=>f.destroy());f.pipe(res)
}
async function handleRequest(req,res,viewer=null){
  const expected=viewer?.origin??origin
  const allowed=viewer?viewer.token:token
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  res.setHeader('Referrer-Policy','no-referrer')
  function send(data,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data))}
  try{
    if('http://'+req.headers.host!==expected||(req.headers.origin&&req.headers.origin!==expected))return send({},403)
    const url=new URL(req.url,expected),p=url.pathname,id=url.searchParams.get('id')
    if(url.origin!==expected)return send({},403)
    const list=()=>viewer?lib.list().filter(canWatch).map(displayed).map(watchRecord):lib.list().map(displayed)
    if(recycling&&id===recycling)return send({error:'ごみ箱に移動中です。'},409)
    if(p==='/api/detail'&&!fs.existsSync(path.join(lib.dir(id),'record.json')))
      return send({error:'この録画は一覧にありません。'},404)
    if(viewer&&['/api/detail','/api/timeline','/video','/poster','/thumb'].includes(p)&&!canWatch(lib.read(id)))return send({},403)
    if(req.headers['sec-fetch-site']==='cross-site'&&p!=='/')return send({},403)
    if(req.method==='GET'||req.method==='HEAD'){
      if(['/fighters.js','/timeline.js','/combo.js','/search.js','/playlist.js','/sharing.js','/maintenance.js'].includes(p))return stream(req,res,path.join(root,'web',p.slice(1)),mime['/app.js'])
      if(p==='/api/timeline')return send(await readTimeline(id,!!viewer,url.searchParams))
      if(Object.hasOwn(mime,p))return stream(req,res,path.join(root,'web',p==='/'?'index.html':p),mime[p])
      if(p==='/api/init')return send(viewer?{mobile:true,device:viewer.device,token:allowed}:
        {token,sandbox,version,...(desktop?{desktopPid:process.pid,personal:personal.refresh()}:{})})
      if(desktop&&!viewer&&(p==='/personal.css'||p.startsWith('/personal/'))){
        const css=p==='/personal.css'
        const bytes=css?personal.stylesheet():personal.script(p)
        if(!bytes)return send({},404)
        res.writeHead(200,{'Content-Type':css?mime['/style.css']:mime['/app.js'],
          'Content-Length':bytes.length,'Cross-Origin-Resource-Policy':'same-origin'})
        return res.end(req.method==='HEAD'?undefined:bytes)
      }
      if(!viewer&&p==='/api/state'){
        const obs=sandbox?{message:'テスト用ライブラリ'}:await obsState()
        let free=null
        try{
          const {bavail,bsize}=fs.statfsSync(lib.base)
          free=Math.floor(bavail*bsize/1073741824)
        }catch{incidents.add('offline')}
        return send({token,obs,live,busy,capture:await captureInfo(),free})
      }
      if(p==='/api/history')return send(list().map(r=>({...withDates(r),progress:progress.get(r.id),
        notes:r.notes.filter(n=>/^【(解説|試合全体)】/.test(n.text)),analysis:historyAnalysis(r)})))
      if(p==='/api/list')return send(list().map(({notes,...r})=>{
        const item={...r,progress:progress.get(r.id)}
        if(viewer)return item
        const locked=isProtected(lib,r.id)
        return {...item,videoBytes:videoBytes(r),protected:locked,
          canRecycle:!locked&&['ready','error'].includes(r.status)&&!processing(r.id),
          reviewCount:notes.filter(n=>/^【(試合全体|解説)】/.test(n.text)).length}
      }))
      if(p==='/api/detail'){
        const r=displayed(lib.read(id))
        recentReviews.set(id,Date.now()+30000)
        if(r.durationMs&&!r.fps)r.fps=r.liveParts?60:await frameRate(id)
        return send({...(viewer?watchRecord(r):r),progress:progress.get(id)})
      }
      if(p==='/video'){
        const r=lib.read(id),part=url.searchParams.get('part')
        if(!r.durationMs||!!part!==!!r.liveParts)return send({},404)
        watching.set(id,(watching.get(id)||0)+1)
        res.once('close',()=>{
          const n=watching.get(id)-1
          if(n)watching.set(id,n)
          else watching.delete(id)
        })
        return stream(req,res,part?partFile(local,r,part):media(id),'video/mp4',true)
      }
      if(p==='/poster')return stream(req,res,path.join(lib.dir(id),'poster.jpg'),'image/jpeg')
      if(p==='/thumb'){
        const mid=url.searchParams.get('match')
        if(!mid||!/^[a-zA-Z0-9_-]{1,64}$/.test(mid))return send({},400)
        return stream(req,res,path.join(lib.dir(id),'thumb-'+mid+'.jpg'),'image/jpeg')
      }
    }else if(req.method==='POST'){
      if(req.headers.origin!==expected||req.headers['x-fightlog']!==allowed)return send({},403)
      if(!viewer&&p==='/import'){
        const label=path.basename(url.searchParams.get('name')||''),ext=path.extname(label).toLowerCase()
        if(!['.mp4','.mov','.mkv','.webm'].includes(ext))throw Error('MP4・MKV・MOV・WebMを選んでください')
        const date=Number(url.searchParams.get('date'))
        const r=lib.create(label,'uploading',date>0&&date<=Date.now()?date:Date.now())
        const source=path.join(lib.dir(r.id),'source'+ext)
        try{
          await pipeline(req,fs.createWriteStream(source,{flags:'wx'}))
          lib.save({...r,status:'preparing'})
          enqueue(r.id,source)
          return send({id:r.id})
        }catch(e){failure(r.id,e);throw e}
      }
      if(p==='/api/action'&&req.headers['content-type']==='application/json'){
        let body='';req.setEncoding('utf8')
        for await(const s of req){body+=s;if(body.length>(viewer?4096:1024*1024))return send({},413)}
        const data=JSON.parse(body)
        if(viewer)return data.action==='current'?send(viewer.current(currentPosition(data))):send({},403)
        if(data.action==='projectFolder')return desktop?send({folder:root}):send({},403)
        return send(await action(data))
      }
    }
    send({},404)
  }catch(e){if(!res.headersSent)send({error:viewer?'録画や再生位置を確認してください':issue(e)},400);else res.destroy()}
}
const server=http.createServer((req,res)=>handleRequest(req,res))
server.requestTimeout=0
server.on('error',e=>{console.error(e.code==='EADDRINUSE'?port+' 番はすでに使用中です。別のFightLogを確認してください。':e);process.exit(1)})
server.listen(port,'127.0.0.1',async()=>{
  origin='http://127.0.0.1:'+server.address().port
  if(!sandbox){
    auto=startWatcher({file:path.join(local,'game-session.json'),enabled:()=>settings.read().autoStart,current:()=>live,busy:()=>busy,
      status:obsState,launch:()=>action({action:'launch'}),start:()=>action({action:'start'})})
    const check=exitWatcher({
      current:()=>live,
      stop:async id=>{
        if(busy||live!==id)return
        await action({action:'stop',id})
        auto.ended()
        console.log('SF6終了により録画停止',id)
      }
    })
    const timer=setInterval(()=>check().catch(e=>console.warn('自動停止',issue(e))),500)
    timer.unref()
    server.once('close',()=>clearInterval(timer))
  }
  console.log('SF6-FightLog  '+origin+'/')
  if(desktop&&process.argv.includes('--open')){
    exec(path.join(process.env.SystemRoot,'explorer.exe'),[origin+'/'],{windowsHide:true}).catch(()=>{})
  }
  const mobileFile=path.join(local,'mobile-current.json')
  if(fs.existsSync(mobileFile))fs.writeFileSync(mobileFile,'{"positions":[]}')
  server.once('close',()=>viewers.disable())
  lib.current({id:''})
  for(let r of lib.list()){
    if(r.status==='ready'&&r.manualTrim&&fs.existsSync(media(r.id))){
      try{
        if(recoverLegacyTrim(lib,local,r.id))r=lib.read(r.id)
      }catch(e){failure(r.id,e);continue}
    }
    if(r.status==='ready'&&fs.existsSync(media(r.id))){
      if(r.retryIndex&&!r.manual)r=lib.save({...r,status:'indexing'})
      else scheduleFinal(r)
    }
    if(['indexing','preparing'].includes(r.status)){
      try{enqueue(r.id,existing(r.id))}catch(e){failure(r.id,e)}
    }
    if(r.status==='uploading')failure(r.id,Error('読み込みが中断されました'))
    if(r.status==='recording'){
      if(sandbox&&r.liveParts?.length)continue // Static playback fixture, no OBS in test mode.
      const owned=!sandbox&&!live&&await (await recorder()).recover(lib.dir(r.id),r.startedAt).catch(()=>false)
      if(owned){live=r.id;await auto.started();beginLive(r.id)}
      else failure(r.id,Error('録画が中断されました。OBSで停止を確認し、動画を再読み込みしてください'))
    }
  }
  if(auto){
    if(process.platform==='win32'&&port===4289){
      windows=windowsIntegration({local,origin,recording:!!live,async onExit(){
        if(live||busy||exporting||workers.size||progress.size||reporting||diagnosing||quota.busy())return false
        if(fs.existsSync(lib.base)&&lib.list().some(r=>['preparing','uploading','indexing'].includes(r.status)))return false
        busy=true
        try{await (await recorder()).closeDedicated()}
        catch(e){busy=false;incidents.add('obs_close');throw e}
        server.close()
        server.closeAllConnections()
        return true
      }})
    }
    guard=recordingGuard({folder:lib.base,current:()=>live,busy:()=>busy,status:obsState,
      absent:async()=> (await recorder()).dedicatedAbsent(),
      stop:id=>action({action:'stop',id}),interrupted,
      alert:(title,body,code)=>{incidents.add(code);windows?.alert(title,body)},
      recovered:()=>windows?.recovered()})
    const monitor=setInterval(()=>guard.check().catch(()=>incidents.add('watch')),3000)
    const retentionTimer=setInterval(enforceLive,10000)
    retentionTimer.unref()
    server.once('close',()=>clearInterval(retentionTimer))
    monitor.unref()
    server.once('close',()=>clearInterval(monitor))
    async function checkStart(){
      await auto.check()
      if(auto.phase()==='failed'){incidents.add('start');windows?.startFailure()}
      else if(auto.phase()==='waiting'||auto.phase()==='off')windows?.resetFailure()
    }
    const startup=setInterval(()=>checkStart().catch(e=>console.warn('自動録画',issue(e))),2000)
    startup.unref()
    server.once('close',()=>clearInterval(startup))
    await checkStart()
  }
})
