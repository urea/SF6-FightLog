import {createPlaylist} from './playlist.js'
import {searchHistory,optionsFor,excerpt,eventNames,recordingSize} from './search.js'
import {opponentLabel,historyPlayerDetail,matchScore,recordStats,roundNumber,fighterLabel} from './fighters.js'
import * as combos from './combo.js'
import * as gauges from './timeline.js'
import {createTimeline,playbackAt,timelineMatch,reviewMatch,reviewSummaries,currentReview,resumeReview} from './timeline.js'
const $=id=>document.getElementById(id)
const video=$('movie'),owner=crypto.randomUUID?.()??Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')
const timeline=createTimeline({
  request,retry:id=>act('timeline',{id}),
  onReady(data,retry){
    const hints=[]
    if(data.upgradeError)hints.push(data.availableRanges?'一部の試合を解析できませんでした。':'解析の更新に失敗したため、保存済みのHPとダメージを表示しています。')
    if(data.contextError)hints.push('この録画の一言や補足データを読み込めませんでした。')
    put('analysisError',hints.join('　'))
    if(data.upgradeError&&!mobile)$('analysisError').append(button('再試行',retry))
    visible('analysisError',hints.length>0)
    renderClock()
  },
  onError(error,retry){
    put('analysisError','HPとダメージを読み込めません。'+error.message)
    if(!mobile)$('analysisError').append(button('再試行',()=>{
      visible('analysisError',false)
      return retry()
    }))
    visible('analysisError',true)
    renderClock()
  }
})
let mobile=false,disconnected=false,token, page='', state, detail, currentId='', selected='', loading=false, upload=false, seq=0
let entries=[], notifyTimer, timerBase, stateBusy=false, requestedTime=null
let previewOffset=0,previewMid='',pendingPlay=false
let lastFocus='', lastMatchId, lastSaved=Promise.resolve()
const visible=(id,v)=>$(id).hidden=!v
const put=(id,v)=>$(id).textContent=v
function el(tag,text,cls=''){
  const n=document.createElement(tag)
  n.className=cls;n.textContent=text
  return n
}
function button(label,action,cls){
  const b=el('button',label,cls)
  b.type='button';b.onclick=()=>attempt(action)
  return b
}
function notify(msg,delay=6500){
  if(disconnected)return
  clearTimeout(notifyTimer)
  put('feedback',msg);visible('feedback',true)
  if(delay)notifyTimer=setTimeout(()=>visible('feedback',false),delay)
}
function fail(e){notify(e.message||String(e),10000)}
async function attempt(run){try{await run()}catch(e){fail(e)}}
const manageConfirm=$('manageConfirm')
function confirmAction(title,text,label,run){
  put('manageTitle',title)
  put('manageText',text)
  put('manageOK',label)
  manageConfirm.returnValue=''
  manageConfirm.onclose=()=>{if(manageConfirm.returnValue==='ok')attempt(run)}
  manageConfirm.showModal()
}
function endViewing(){
  if(disconnected)return
  disconnected=true
  seq++
  clearTimeout(notifyTimer)
  window.onhashchange=null
  manualSelection()
  resetRound()
  timeline.clear()
  video.pause()
  video.removeAttribute('src');video.load()
  detail=null;entries=[];currentId=''
  const main=el('main','')
  main.append(el('h2','スマホ視聴を終了しました'),el('p','共有を再開した場合は、PCに表示された新しいURLを開いてください。'),
    button('再接続',()=>location.reload()))
  document.querySelector('header').hidden=true
  document.querySelector('main').hidden=true
  for(const id of ['all','recent','wholeList','reviewList','matchList','title','summary','cueDetail','cueText'])$(id).replaceChildren()
  reviewRows=[];foundQueue=[];readout=null
  document.body.append(main)
}
function watchConnection(){
  let failures=0,checking=false
  async function check(){
    if(disconnected||checking)return
    checking=true
    try{
      const r=await fetch('/api/init',{headers:{'X-FightLog':token},cache:'no-store',signal:AbortSignal.timeout(5000)})
      const session=r.ok&&await r.json()
      if(!session?.mobile||!session.token)endViewing()
      else{
        failures=0
        if(session.token!==token){
          token=session.token
          $('histTab').title='端末 '+session.device
          lastFocus=''
          remember()
        }
        if(!video.paused&&!document.hidden)remember()
      }
    }catch{
      if(++failures>=2)endViewing()
    }finally{checking=false}
  }
  setInterval(check,4500)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)check()})
  window.addEventListener('pageshow',e=>{if(e.persisted)check()})
}
async function request(url,options){
  const r=await fetch(url,options)
  const data=await r.json()
  if(mobile&&r.status===403){endViewing();throw Error('スマホ視聴を終了しました')}
  if(!r.ok)throw Object.assign(Error(data.error||'サーバーに接続できません。画面を更新してください'),{status:r.status})
  return data
}
function act(action,data={}){
  return request('/api/action',{method:'POST',headers:{'X-FightLog':token,'Content-Type':'application/json'},
    body:JSON.stringify({...data,action}),keepalive:action==='current'})
}
const pad=n=>String(n).padStart(2,'0')
function clock(ms,exact=false){
  const s=Math.max(0,Math.floor(ms/1000))
  return [pad(Math.floor(s/3600)),pad(Math.floor(s/60)%60),pad(s%60)].join(':')+(exact?'.'+String(ms%1000).padStart(3,'0'):'')
}
const date=iso=>new Date(iso).toLocaleString('ja-JP',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const result=m=>({win:'勝ち',loss:'負け',draw:'引き分け'}[m.result]||'')
const versus=m=>(m.p1||'1P')+'  vs  '+(m.p2||'2P')
const info=m=>[m.opponent,m.rank,m.mr&&m.mr+' MR',result(m)].filter(Boolean).join(' · ')
function time(){
  // While metadata loads, show the requested match and its notes immediately.
  const ms=video.readyState?previewOffset+Math.round(video.currentTime*1000):requestedTime
  const m=previewMatch()
  if(m)return Math.max(m.startMs,Math.min(ms??m.startMs,m.endMs-1))
  return Math.min(detail?.durationMs||0,Math.max(0,ms||0))
}
const at=(t,r=detail)=>r?.matches.find(m=>t>=m.startMs&&t<m.endMs)
const status=r=>({
  recording:'録画中',uploading:'読み込み中',
  preparing:r.recordingSaved?'保存済み · 再生準備中':'再生準備中',
  indexing:r.analysisScope==='matches'
    ?'保存済み'+(r.progress>0?' · 残りの区間を確認中 '+r.progress+'%':'')
    :'保存済み · 試合を整理中 '+(r.progress||0)+'%',
  ready:r.matches.length+' 試合',error:'要確認'
}[r.status])
const needsRefresh=r=>['preparing','indexing','uploading','recording'].includes(r.status)
const previewMatch=()=>previewMid&&detail?.matches.find(m=>m.id===previewMid)
// 通し録画で試合区間を通過しても、操作範囲は録画全体のまま。
const playbackMatch=()=>detail?.matches.find(m=>m.id===(previewMid||selected))
const sourceClock=r=>!!r.liveParts
const linkBase=r=>(sourceClock(r)?'#source/':'#view/')+r.id+'/'
const safeMode=new URLSearchParams(location.search).get('safe')==='1'
const jumpUrl=(id,ms,source=false)=>location.origin+'/'+(safeMode?'?safe=1':'')+(source?'#source/':'#view/')+id+'/'+ms
const tick=()=>!disconnected&&put('timer',timerBase?clock(Date.now()-timerBase):'00:00:00')

const codecs={nvenc:'NVIDIA NVENC',qsv:'Intel Quick Sync',amd:'AMD AMF',x264:'CPU x264'}
let dirty=false
function paintSettings(){
  if(disconnected)return
  if(!state?.capture)return
  const {settings:s,warning,profile,windows}=state.capture
  const initWindows=windows&&$('windowsOptions').hidden
  visible('windowsOptions',!!windows)
  visible('trayHelp',!!windows)
  if(windows&&(!dirty||initWindows)){
    $('loginStart').checked=windows.login
    $('recordNotifications').checked=windows.notifications
  }
  if(!dirty){
    $('autoStart').checked=s.autoStart
    $('encoder').value=s.encoder
    $('quality').value=s.quality||'standard'
  }
  put('settingSummary',[s.autoStart?'自動開始':'手動開始',
    {high:'高画質 1080p',compact:'容量優先 720p'}[s.quality]||'標準 1080p',
    codecs[s.encoder]||codecs[profile]||'OBS設定'].join(' · '))
  const hint=state.capture.guard||warning||windows?.warning||''
  put('captureNotice',hint)
  visible('captureNotice',!!hint)
  if(retention&&'retentionWarning' in state.capture)retentionMessage(state.capture.retentionWarning)
  $('applySettings').disabled=!dirty||!!state.live||state.busy
  const blocked=!!state.live||state.busy||!!$('diagnose').dataset.busy||!!$('systemCheck').dataset.busy
  $('diagnose').disabled=$('systemCheck').disabled=$('resetPrefs').disabled=blocked
  for(const btn of $('storageIssues').querySelectorAll('button'))btn.disabled=blocked
}
$('options').oninput=()=>{dirty=true;paintSettings()}
$('options').onsubmit=e=>{
  e.preventDefault()
  attempt(async()=>{
    const settings={autoStart:$('autoStart').checked,encoder:$('encoder').value,quality:$('quality').value}
    const payload={settings}
    if(state?.capture?.windows)payload.windows={
      login:$('loginStart').checked,notifications:$('recordNotifications').checked
    }
    const result=await act('settings',payload)
    dirty=false
    if(state){state={...state,capture:result};paintState()}
    notify('録画設定を保存しました。')
  })
}
$('diagnose').onclick=()=>attempt(async()=>{
  $('diagnose').dataset.busy='1'
  paintSettings()
  visible('codecResult',true)
  put('codecResult','テスト映像でH.264の出力を確認中…')
  try{
    const results=await act('diagnose')
    put('codecResult',results.map(r=>codecs[r.key]+' '+(r.ok?'○':r.reason)).join('　')+'　FFmpegでの診断結果です。専用OBSでの録画には実機確認が必要です。')
  }catch(e){put('codecResult',e.message)}
  finally{delete $('diagnose').dataset.busy;paintSettings()}
})
// A running recorder may still serve the previous /api/state until SF6 exits.
// Keep the recovery controls accessible without restarting it mid-recording.
function capturePhase({capture,obs,live}){
  if(live||!capture.settings.autoStart)return 'off'
  if(obs.unowned||obs.available===false||(!obs.ready&&obs.available&&!obs.offline))return 'failed'
  if(capture.phase)return capture.phase
  if(capture.notice?.includes('手動で再開'))return 'manual'
  if(/自動録画を開始できません|専用OBSを起動してください/.test(capture.notice))return 'failed'
  return 'waiting'
}
function paintFirstMatch(){
  const show=!mobile&&listReady&&!entries.length&&!state?.live
  visible('recentHeading',!!entries.length)
  visible('firstMatch',show)
  if(!show)return
  visible('firstRecord',state?.obs.available===true&&!state.obs.unowned&&!state.capture.settings.autoStart)
}
$('firstSettings').onclick=()=>{
  $('settings').open=true
  $('autoStart').focus()
}
$('firstImport').onclick=()=>$('importBtn').click()
function paintState(){
  if(!state)return
  paintSettings()
  paintFirstMatch()
  const {obs,live,free,capture}=state
  const available=obs.ready&&obs.game
  const phase=capturePhase(state),waiting=phase==='waiting'
  if(!live)timerBase=null
  else if(obs.recording)timerBase=Date.now()-obs.elapsedMs
  tick()
  const flag=(id,txt,cls='')=>{put(id,txt);$(id).className=cls}
  put('free',free==null?'録画先を確認してください':'空き容量  '+free.toLocaleString()+' GB')
  flag('obs',live?(obs.recording?'録画中':'接続確認中'):obs.ready?'OBS 接続済み':waiting?'OBS 起動待ち':'OBS 未接続','pill '+(live?'live':obs.ready?'good':''))
  let title=available?'録画できます':'録画待機中',message=obs.message
  if(live){
    title=obs.recording?'録画中':'録画状態を確認中'
    if(!obs.ready&&!obs.connected)message='OBSに再接続中です。停止を押すと録画元を再確認します。'
  }else if(waiting){
    title='自動録画待機中'
    message=capture.notice||(available?'SF6を検出しました。録画の準備中です。':'SF6を起動すると、ゲーム画面を確認して録画を開始します。')
  }else if(phase==='failed'){
    title='自動録画を開始できません'
    if(!obs.unowned&&capture.notice&&(capture.phase==='failed'||!capture.phase))
      message=capture.notice.replace(/^自動録画を開始できません。/,'')||obs.message
  }else if(phase==='manual'&&available){
    message='この起動中の自動録画は終了しました。手動で再開できます。'
  }
  flag('hero',title,live?'live':'')
  put('obsMsg',message)
  visible('capture',!waiting)
  if(!loading)put('capture',live?'■　録画を停止':!obs.ready?'専用OBSを起動':available?'●　録画開始':'SF6の起動待ち')
  $('capture').disabled=waiting||loading||!!recyclingId||state.busy||(!live&&(obs.unowned||!obs.available||(obs.ready&&!obs.game)))
  updateRecycleButtons()
}
async function refreshState(force=false){
  if(mobile||stateBusy&&!force)return
  const current=stateBusy=Symbol()
  const previous=state
  try{
    const s=await request('/api/state')
    if(current===stateBusy&&!loading&&previous===state){
      token=s.token
      if(state?.live&&!s.live)notify('録画が停止しました。履歴で保存状態を確認してください。')
      state=s;paintState()
    }
  }finally{if(current===stateBusy)stateBusy=false}
}
async function control(action){
  if(loading||!state)return
  loading=true
  paintState()
  put('capture',({launch:'OBS 起動中…',start:'録画準備中…',stop:'保存中…'})[action])
  try{
    const data=await act(action,{id:state.live})
    if(action==='stop')location.hash='view/'+data.id
    state=null
  }finally{
    loading=false
    await refreshState(true)
    paintState()
    if(page!=='review')await refreshList()
  }
}
$('capture').onclick=()=>attempt(()=>control(state.live?'stop':state.obs.ready?'start':'launch'))
$('obs').onclick=()=>{if(state?.live)location.hash='record'}

function poster(id,mid){
  const img=el('img','')
  img.alt='';img.loading='lazy'
  const source=mid?'/thumb?id='+id+'&match='+mid:'/poster?id='+id
  let attempts=0
  img.onerror=()=>{
    if(attempts<4){
      const delay=1000*3**attempts++
      setTimeout(()=>{if(img.isConnected)img.src=source},delay)
    }else if(mid&&img.src.includes('/thumb?'))img.src='/poster?id='+id
    else img.replaceWith(el('span','','thumb'))
  }
  img.src=source
  return img
}
const recycleDialog=$('recycleDialog')
let recycleTarget=null,recyclingId=''
let retention=null,retentionDirty=false,retentionBusy=false,retentionRead=null,lastRetention=0
const protectedRecord=r=>r.protected??retention?.protectedIds.includes(r.id)
function retentionMessage(message){
  put('retentionNotice',message||'')
  visible('retentionNotice',!!message)
}
function retentionControls(){
  const blocked=!retention||retentionBusy
  $('autoDelete').disabled=blocked
  $('limitGB').disabled=blocked||!$('autoDelete').checked
  $('saveRetention').disabled=blocked||!retentionDirty
  updateRecycleButtons()
}
function showRetention(info){
  retention=info
  if(!retentionDirty){
    $('autoDelete').checked=info.enabled
    $('limitGB').value=info.limitGB
  }
  put('retentionSummary',(info.enabled?'オン':'オフ')+' · 使用中 '+recordingSize(info.usedBytes)+(info.enabled?' / '+info.limitGB+' GB':''))
  put('protectedSize','うち保護中 '+recordingSize(info.protectedBytes))
  retentionMessage(info.warning)
  retentionControls()
}
async function refreshRetention(force=false){
  if(mobile||page!=='record'||retentionBusy||retentionRead)return
  if(!force&&(!$('settings').open||Date.now()-lastRetention<30000))return
  const read=retentionRead=Symbol()
  lastRetention=Date.now()
  try{
    const info=await act('retention')
    if(read===retentionRead)showRetention(info)
  }catch(e){
    if(read!==retentionRead)return
    retention=null
    put('retentionSummary','設定を確認できません')
    retentionMessage(e.message)
    retentionControls()
  }finally{if(read===retentionRead)retentionRead=null}
}
async function changeRetention(action,data){
  if(!retention||retentionBusy||page!=='record')return
  retentionRead=null
  retentionBusy=true
  retentionControls()
  try{
    const info=await act(action,data)
    if(action==='retention'){
      retentionDirty=false
      notify('自動削除の設定を保存しました。')
    }
    showRetention(info)
    if(action==='protect'&&page==='record'){
      const row=entries.find(r=>r.id===data.id)
      if(row)row.protected=info.protectedIds.includes(data.id)
      await refreshList(true)
    }
  }finally{
    retentionBusy=false
    retentionControls()
  }
}
$('settings').addEventListener('toggle',()=>{if($('settings').open)refreshRetention(true)})
$('retentionOptions').oninput=()=>{retentionDirty=true;retentionControls()}
$('retentionOptions').onsubmit=e=>{
  e.preventDefault()
  if(!retention||retentionBusy)return
  const enabled=$('autoDelete').checked,limitGB=enabled?$('limitGB').valueAsNumber:retention.limitGB
  const save=()=>changeRetention('retention',{settings:{enabled,limitGB}})
  if(enabled&&(!retention.enabled||limitGB<retention.limitGB)){
    confirmAction('上限 '+limitGB+' GB で自動削除しますか？',
      '現在の使用量は '+recordingSize(retention.usedBytes)+' です。録画開始時・録画中・保存後に上限に近づくと、保護していない古い録画から動画・解析結果・相談記録をまとめて削除します。ごみ箱からは復元できません。',
      '設定を保存',save)
  }else attempt(save)
}
function toggleProtection(r){
  if(!retention||retentionBusy||recyclingId)return
  const locked=protectedRecord(r)
  const save=()=>changeRetention('protect',{id:r.id,protected:!locked})
  if(locked&&retention.enabled){
    confirmAction(date(r.startedAt)+' の保護を解除しますか？',
      '上限に近づくと、この録画も動画・解析結果・相談記録を含めて自動削除の対象になります。ごみ箱には残りません。','保護を解除',save)
  }else return save()
}
let sizes=new Map(),measuring=false
const managedSize=r=>$('recordOrder').value==='size'?sizes.get(r.id):r.videoBytes
async function measureUsage(){
  if(measuring)return
  measuring=true
  put('usageTotal','集計中…')
  try{
    sizes=new Map((await act('usage')).map(({id,bytes})=>[id,bytes]))
  }finally{
    measuring=false
    if(page==='record')paintList()
  }
}
$('recordOrder').onchange=()=>attempt(async()=>{
  if($('recordOrder').value==='size')await measureUsage()
  else paintList()
})
function recycleBlock(r){
  if(recyclingId)return 'ごみ箱に移動中です'
  if(!retention||retentionBusy)return '保護状態を確認中です'
  if(protectedRecord(r))return '保護を解除すると削除できます'
  if(mobile||!state||loading||state.busy)return '処理中です'
  if(state.live||state.obs.recording||r.status==='recording')return '録画中は削除できません'
  if(r.canRecycle===undefined)return 'FightLogを再起動してください'
  if(!r.canRecycle)return '保存や解析が終わると削除できます'
  return ''
}
function updateRecycleButtons(){
  if(page!=='record'||mobile)return
  for(const b of $('recent').querySelectorAll('.protect')){
    const r=entries.find(v=>v.id===b.dataset.record)
    const locked=r&&protectedRecord(r)
    b.disabled=!retention||retentionBusy||!!recyclingId||!r
    b.title=locked?'録画の保護を解除':'この録画を削除から保護'
    b.setAttribute('aria-pressed',String(locked))
    b.textContent=locked==null?'—':locked?'保護中':'保護'
  }
  for(const b of $('recent').querySelectorAll('.recycle')){
    const r=entries.find(v=>v.id===b.dataset.record)
    const reason=r?recycleBlock(r):'録画の一覧を更新してください'
    b.disabled=!!reason
    b.title=reason||'この録画をごみ箱に移動'
    b.textContent=b.dataset.record===recyclingId?'移動中':'削除'
  }
  if(recycleTarget){
    const latest=entries.find(v=>v.id===recycleTarget.id)
    const changed=!latest||latest.revision!==recycleTarget.revision||latest.startedAt!==recycleTarget.startedAt
    const reason=changed?'録画の情報が変わりました。もう一度選択してください。':recycleBlock(latest)
    if(reason){recycleDialog.close();recycleTarget=null;notify(reason)}
  }
}
function askRecycle(r){
  if(page!=='record'||recycleBlock(r))return
  recycleTarget=r
  put('recycleName',date(r.startedAt)+'　'+r.label)
  put('recycleInfo',[clock(r.durationMs),recordingSize(managedSize(r)),r.matches.length+'試合','相談記録 '+r.reviewCount+'件'].join(' · '))
  recycleDialog.showModal()
}
recycleDialog.onclose=()=>{recycleTarget=null}
$('cancelRecycle').onclick=()=>recycleDialog.close()
$('confirmRecycle').onclick=()=>attempt(async()=>{
  const r=recycleTarget
  if(!r||page!=='record'||recycleBlock(r))return
  recycleTarget=null
  recycleDialog.close()
  recyclingId=r.id
  paintState()
  try{
    await act('recycle',{id:r.id,revision:r.revision,startedAt:r.startedAt})
    if(readBookmark()?.id===r.id){
      bookmark=null
      try{localStorage.removeItem(resumeKey)}catch{}
    }
    notify(date(r.startedAt)+' の録画をごみ箱に移動しました。')
  }finally{
    recyclingId=''
    await Promise.all([refreshState(true),refreshList()])
  }
})
function recordingRow(r,recent=false){
  const b=button('',()=>{
    if(recent){
      filters.reset()
      location.hash='#history/'+r.id
    }else if(r.liveParts?.length)location.hash=linkBase(r)+r.matches.at(-1).startMs
    else if(r.status==='recording')location.hash='record'
    else location.hash=linkBase(r)+'0'
  },'row')
  const a=el('div',''),meta=el('div','','meta')
  a.append(el('b',date(r.startedAt)),el('small',r.label))
  const info=el('small',r.durationMs?clock(r.durationMs):'')
  if(recent){
    b.title='この録画の対戦履歴を開く'
    const size=el('span',recordingSize(managedSize(r)),'videoSize')
    size.title=$('recordOrder').value==='size'?'録画・解析・相談記録などの合計':'録画ファイルの容量'
    if(r.durationMs)info.append(' · ')
    info.append(size)
  }
  meta.append(el('span',status(r)),info)
  b.append(r.durationMs?poster(r.id):el('span','','thumb'),a,meta,el('span','›','chevron'))
  if(recent&&!mobile){
    const item=el('div','','recentItem')
    const protect=button('保護',()=>toggleProtection(r),'protect')
    protect.dataset.record=r.id
    protect.setAttribute('aria-label',date(r.startedAt)+' の録画を保護')
    const remove=button('削除',()=>askRecycle(r),'recycle')
    remove.dataset.record=r.id
    remove.setAttribute('aria-label',date(r.startedAt)+' の録画を削除')
    item.append(b,protect,remove)
    return item
  }
  return b
}
function sessionHeading(r,shown){
  const head=el('summary','')
  const {wins,losses,draws,unknown,rate}=recordStats(r.matches)
  const label=el('span',date(r.startedAt),'sessionDate')
  label.append(el('span',r.liveParts||r.status==='indexing'||r.status==='preparing'?status(r):r.label,r.status==='recording'?'sessionLive':'sessionName'))
  head.append(label)
  if(shown!==r.matches.length)head.append(el('span',shown+'件該当','foundCount'))
  const stats=el('span','','sessionStats')
  stats.append(el('span',r.matches.length+'試合'),el('span',wins+'勝','win'),el('span',losses+'敗','loss'))
  if(draws)stats.append(el('span',draws+'分'))
  if(unknown)stats.append(el('span',unknown+'件未確定'))
  const percent=el('b','勝率 '+(rate==null?'—':rate+'%'))
  percent.title='録画全体の勝率（引き分け・未確定を除く）'
  stats.append(percent)
  head.append(stats)
  return head
}
const shortClock=ms=>clock(ms).replace(/^00:0?/,'')
function historyMatch(r,m,index){
  const b=button('',()=>{location.hash=linkBase(r)+m.startMs},'historyMatch')
  const player=el('span','','historyPlayer')
  player.append(el('b',opponentLabel(m)))
  const detail=historyPlayerDetail(m)
  if(detail)player.append(el('small',detail))
  player.title=[versus(m),info(m)].filter(Boolean).join('　')
  const score=el('b',matchScore(m)||'未確定','historyScore '+(m.result||'muted'))
  score.title=result(m)?'自分から見た結果。スコアは勝敗とラウンド数から推定。':'勝敗未確定'
  const start=el('span',shortClock(m.startMs),'historyStart mono')
  start.title=date(Date.parse(r.startedAt)+(m.sourceStartMs??m.startMs))+'　録画 '+clock(m.startMs)+' 〜 '+clock(m.endMs)
  const title=el('span','','historyHeading'),count=el('span','…','historyCount')
  b.append(el('span',index+1,'historyNumber mono'),poster(r.id,m.id),player,
    el('span',m.mr||'—','historyMR'),score,title,count,
    el('span',shortClock(m.endMs-m.startMs),'historyDuration mono'),start,el('span','›','chevron'))
  return {b,show(summary){
    const part=r.liveParts?.find(p=>p.id===m.id)
    title.textContent=summary?.title||(part?(part.done?'解析済み':'解析待ち'):'—')
    title.title=summary?.title||''
    title.classList.toggle('muted',!summary?.title)
    count.textContent=!summary?'取得失敗':summary.count?summary.count+'件':'未相談'
    count.classList.toggle('muted',!summary?.count)
  }}
}
function noteButtons(r,links,box){
  for(const link of links){
    const b=el('a','','noteHit')
    b.href=linkBase(r)+link.timeMs+'/note/'+encodeURIComponent(link.id)
    b.append(el('b',link.whole?'総評':shortClock(link.timeMs),'mono'),el('span',excerpt(link.text,$('filter').value)))
    b.title=link.text.slice(0,500)
    box.append(b)
  }
}
function hitDetails(r,{links,events,m}){
  const box=el('div','','historyHits')
  if($('filter').value.trim())noteButtons(r,links,box)
  if(events.length){
    const stamps=el('div','','eventHits')
    for(const e of events){
      const label=m.side?(m.side===e.player?'自分':'相手'):e.player+'P'
      const a=el('a',shortClock(e.timeMs)+' '+label)
      a.href=linkBase(r)+e.timeMs
      a.title=eventNames[e.kind]+'候補　'+clock(e.timeMs,true)
      stamps.append(a)
    }
    box.append(stamps)
  }
  return box
}
function historySession(r,found,open){
  const group=el('details','','session')
  group.dataset.record=r.id
  const headings=el('div','','historyColumns')
  for(const label of ['#','','対戦相手','相手MR','スコア','総評','相談記録','試合時間','録画位置','']){
    headings.append(el('span',label))
  }
  group.append(sessionHeading(r,found.length),headings)
  group.ontoggle=()=>{
    if(!group.open||!group.isConnected||loaded)return
    loaded=true
    const summaries=reviewSummaries(r.matches,r.notes)
    for(const item of found){
      const row=historyMatch(r,item.m,item.index)
      row.show(summaries[item.m.id])
      group.append(row.b)
      const hits=hitDetails(r,item)
      if(hits.childElementCount)group.append(hits)
    }
  }
  let loaded=false
  group.open=open
  return group
}
let foundQueue=[]
const filters=$('filters')
const fields=filters.elements
$('recentHeading').querySelector('a').addEventListener('click',e=>{
  if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey)filters.reset()
})
function choices(){
  const {fighters,ranks}=optionsFor(entries)
  const supported=entries.some(r=>r.analysis?.markerKinds?.includes('throwEscape')||r.analysis?.markers?.some(e=>e.kind==='throwEscape'))
  const escape=fields.namedItem('event').querySelector('option[value="throwEscape"]')
  escape.hidden=escape.disabled=!supported
  if(!supported&&escape.selected)fields.namedItem('event').value=''
  for(const name of ['self','enemy','rank']){
    const select=fields.namedItem(name),old=select.value
    select.length=1
    for(const label of name==='rank'?ranks:fighters)select.add(new Option(label,label))
    select.add(new Option('未確定','?'))
    if(old&&!Array.from(select.options).some(o=>o.value===old))select.add(new Option(old,old))
    select.value=old
  }
}
function compare(f,periods){
  const box=$('compared')
  box.replaceChildren()
  visible('compared',!!f.period)
  if(!f.period)return
  if(!periods.length){box.append(el('p','比較対象の試合がありません。'));return}
  for(const p of periods){
    const cells=[p.total+'試合',p.losses+'敗','勝敗未確定 '+p.undecided+'試合']
    if(f.text.trim())cells.push('語句に一致した相談 '+p.mentioned+' / '+p.discussed+'試合（未相談 '+(p.total-p.discussed)+'）')
    else cells.push('相談済み '+p.discussed+'試合')
    if(f.event)cells.push(eventNames[f.event]+'候補 '+p.events+'回・'+p.eventGames+' / '+(p.total-p.untested)+'試合（未判定 '+p.untested+'）')
    if(f.text.trim()||f.event)cells.push('検索一致 '+p.matched+'試合')
    const row=el('div','')
    row.append(el('b',p.label),el('span',cells.join('　')))
    box.append(row)
  }
  box.append(el('small','日付・対戦条件に合う最新の試合が基準です。相談の一致と映像の候補は別々に数え、録画全体の総評は除きます。','muted'))
}
function paintList(keepExpanded=false){
  const history=page==='history'
  const box=$(history?'all':'recent')
  const expanded=new Map()
  if(keepExpanded&&history){
    for(const group of box.querySelectorAll('details[data-record]'))expanded.set(group.dataset.record,group.open)
  }
  box.replaceChildren()
  if(!history){
    paintFirstMatch()
    const mode=$('recordOrder').value
    const rows=mode==='recent'?entries.slice(0,4):entries.slice()
    if(mode==='old')rows.reverse()
    if(mode==='size')rows.sort((a,b)=>(sizes.get(b.id)??-1)-(sizes.get(a.id)??-1))
    const sum=rows.reduce((n,r)=>n+(managedSize(r)??0),0)
    const unknown=rows.some(r=>managedSize(r)==null)
    put('usageTotal',mode==='recent'?'':mode==='size'&&measuring?'集計中…':
      rows.length+'件　'+(mode==='size'?'解析等を含む':'動画のみ')+' '+recordingSize(sum)+(unknown?'（未集計あり）':''))
    for(const r of rows)box.append(recordingRow(r,true))
    updateRecycleButtons()
    return
  }
  const f=Object.fromEntries(new FormData(filters))
  const {groups,general,queue,filtered,unknown,periods,totalNotes}=searchHistory(entries,f)
  fields.namedItem('who').hidden=!f.event
  const originals=new Set(entries.filter(sourceClock).map(r=>r.id))
  foundQueue=queue.map(item=>({...item,source:originals.has(item.id)}))
  const hints=[]
  if(f.from&&f.to&&f.from>f.to)hints.push('開始日を終了日以前にしてください。')
  if(f.min&&f.max&&+f.min>+f.max)hints.push('MRの下限を上限以下にしてください。')
  if(f.event)hints.push('映像からの推定です。'+(f.event==='burnout'?'枯渇した側':f.event==='throwEscape'?'投げを抜けた側':'攻撃を当てた側')+'で検索します。'+(unknown?' 未判定 '+unknown+'試合は除外。':''))
  if(entries.some(r=>r.analysis?.status==='building'))hints.push('映像を解析中です。')
  if(f.event&&entries.some(r=>r.analysis?.status==='error'))hints.push('解析できなかった録画があります。PCで該当の録画を開くと再試行できます。')
  put('filterNote',hints.join('　'));visible('filterNote',!!hints.length)
  $('playFound').disabled=!queue.length
  put('playFound','連続再生'+(queue.length?' '+queue.length+'試合':''))
  put('matchCount',groups.reduce((n,g)=>n+g.found.length,0)+'試合'+(f.text.trim()?' · 相談 '+totalNotes+'件':''))
  compare(f,periods)
  for(const {r,links} of general){
    const group=el('div','','historyHits standaloneHits')
    group.append(el('b',date(r.startedAt)+'　録画全体・試合外','muted'))
    noteButtons(r,links,group);box.append(group)
  }
  const selectedRecording=/^#history\/([\w-]+)$/.exec(location.hash)?.[1]
  const target=groups.find(({r})=>r.id===selectedRecording)?.r
  for(const {r,found} of groups){
    const open=expanded.get(r.id)??(filtered||(target?r===target:!box.children.length))
    const row=r.matches.length?historySession(r,found,open):recordingRow(r)
    box.append(row)
    if(r===target&&!filtered){
      row.classList.add('selectedRecording')
      if(!keepExpanded){
        const heading=row.querySelector('summary')??row
        heading.focus({preventScroll:true})
        if(heading.getBoundingClientRect().bottom>innerHeight-80)heading.scrollIntoView({block:'start'})
      }
    }
  }
  if(!box.children.length)box.append(el('div',filtered?'一致する対戦がありません。':mobile?'視聴できる録画はまだありません。':'録画はまだありません。保存済みの動画も読み込めます。','empty'))
}
filters.onsubmit=e=>e.preventDefault()
filters.oninput=()=>{if(page==='history')paintList()}
filters.onreset=()=>{
  if(page!=='history')return
  setTimeout(()=>{if(page==='history')paintList()},0)
}
let listRequest=0,listReady=false
async function refreshList(background=false){
  const target=page,stamp=seq,revision=++listRequest
  const data=await request(target==='history'?'/api/history':'/api/list')
  if(target!==page||seq!==stamp||revision!==listRequest||disconnected)return
  if(target==='record'){
    const changed=data.length!==entries.length||data.some((r,i)=>r.id!==entries[i]?.id||r.status!==entries[i]?.status||r.protected!==entries[i]?.protected)
    refreshRetention(!background||changed)
    if($('recordOrder').value==='size'&&(!background||changed))attempt(measureUsage)
  }
  if(background&&listReady&&JSON.stringify(data)===JSON.stringify(entries))return
  listReady=true
  entries=data
  if(page==='history')choices()
  if(page!=='review')paintList(background)
}
$('importBtn').onclick=()=>$('file').click()
$('file').onchange=()=>attempt(async()=>{
  const file=$('file').files[0]
  if(!file||upload)return
  $('file').value='';upload=true;$('importBtn').disabled=$('firstImport').disabled=true
  notify('PC内に動画を読み込んでいます…',0)
  try{
    const params=new URLSearchParams({name:file.name,date:file.lastModified})
    const data=await request('/import?'+params,{method:'POST',headers:{'X-FightLog':token},body:file})
    visible('feedback',false)
    location.hash='view/'+data.id
  }finally{upload=false;$('importBtn').disabled=$('firstImport').disabled=false}
})

// Leaving the player clears the live consultation target, but keeps a local bookmark.
const resumeKey='fightlog.lastReview'
let bookmark=null
function readBookmark(){
  try{return JSON.parse(localStorage.getItem(resumeKey))??bookmark}
  catch{return bookmark}
}
function saveBookmark(){
  if(!currentId||detail?.id!==currentId||!detail.durationMs||!video.readyState||video.error)return
  bookmark={id:currentId,timeMs:time(),source:sourceClock(detail),whole:!playbackMatch()}
  try{localStorage.setItem(resumeKey,JSON.stringify(bookmark))}catch{/* Keep it in this tab. */}
}
function remember(clear=false){
  if(disconnected)return
  if(!clear&&(!detail?.durationMs||!video.readyState||video.seeking||page!=='review'))return
  const data=clear?{id:'',owner}:{id:detail.id,timeMs:time(),paused:video.paused,owner,source:sourceClock(detail)}
  const key=JSON.stringify(data)
  if(lastFocus===key)return
  saveBookmark()
  lastFocus=key
  lastMatchId=clear?undefined:at(data.timeMs)?.id
  lastSaved=lastSaved.then(()=>act('current',data)).catch(()=>{lastFocus='';notify('相談位置を保存できません。サーバーを確認してください。')})
}
const playlist=createPlaylist()
let transfer=false,endTimer=0
function quitPlaylist(){
  playlist.clear()
  transfer=false
  clearTimeout(endTimer)
  visible('queueBar',false)
}
function manualSelection(m){
  clearSegment()
  quitPlaylist()
  selected=m?.id||''
}
function playTarget(){
  const m=playlist.resolve(detail)
  if(!m){
    manualSelection()
    video.pause()
    notify('試合の範囲が変更されました。対戦履歴で検索し直してください。')
    return
  }
  transfer=false;selected=m.id;requestedTime=null
  seek(m.startMs,true)
}
async function openQueued(first=false){
  const item=playlist.current()
  if(!item)return
  transfer=true
  clearTimeout(endTimer)
  video.pause()
  selected=''
  put('queueText','連続再生　'+playlist.number+' / '+playlist.length)
  visible('queueBar',true)
  history[first?'pushState':'replaceState'](null,'',jumpUrl(item.id,item.startMs,item.source))
  try{await route(true)}
  catch(e){if(playlist.current()===item)manualSelection();throw e}
}
$('playFound').onclick=()=>attempt(()=>{
  if(playlist.begin(foundQueue))return openQueued(true)
})
$('quitQueue').onclick=quitPlaylist
function seek(ms,play=false,segment=false){
  if(!detail?.durationMs)return
  if(!segment)clearSegment()
  const item=playlist.current()
  if(item&&!transfer&&(ms<item.startMs||ms>=item.endMs))manualSelection()
  const part=gauges.partPosition(detail,ms)
  if(part){
    ms=part.ms
    selected=part.m.id
    if(previewMid!==selected){
      previewMid=selected
      previewOffset=part.offset
      requestedTime=ms
      pendingPlay=play
      video.src='/video?id='+detail.id+'&part='+previewMid
      renderClock()
      return
    }
  }
  if(!video.readyState){requestedTime=ms;pendingPlay=play;return}
  if(!play)video.pause()
  video.currentTime=(Math.min(detail.durationMs,Math.max(0,ms))-previewOffset)/1000
  if(play)video.play().catch(e=>{
    if(e.name==='NotAllowedError')notify('再生ボタンを押すと、この試合から続けて再生します。')
    else if(e.name!=='AbortError')fail(e)
  })
  renderClock()
}

let readout=null
const digits=new Intl.NumberFormat('ja-JP')
function closeComment(){
  $('cueText').setAttribute('aria-expanded','false')
  $('cueText').title='一時停止して相談記録を開く'
  visible('cueDetail',false)
}
function showReadout(t,pending){
  if(pending||detail.liveParts&&!detail.liveParts.find(p=>p.id===previewMid)?.done){
    readout=null
    closeComment()
    visible('readout',false)
    return
  }
  const view=playbackAt(detail,timeline.data,t)
  if(!$('cueDetail').hidden&&(!video.paused||view?.active!==readout?.active))closeComment()
  readout=view
  visible('readout',!!timeline.data)
  if(!timeline.data)return
  const {players,side,active,note,previous,next,count}=view??{players:[{},{}]}
  players.forEach(({name,known,self,max,percent,hp,damage,low,combo},i)=>{
    const p=i+1
    put('name'+p,name||p+'P')
    visible('you'+p,self)
    put('hp'+p,low?'わずか':hp==null?(percent==null?'—':''):digits.format(hp))
    put('pct'+p,percent==null?'':Number(percent.toFixed(1))+'%')
    $('hp'+p).parentElement.title=low?'残り体力がわずかで数値を読み取れません':view?(known?'残りHPの推定値 ／ 最大 '+digits.format(max):'最大HPが不明のため、体力の割合だけ表示します'):''
    put('damageLabel'+p,side?(self?'与ダメージ':'被ダメージ'):p+'Pの攻撃')
    put('damage'+p,damage!=null?'≈'+digits.format(damage):combo?'≈'+Number(combo.loss.toFixed(1))+'%':'—')
    $('damage'+p).parentElement.title=view?'直近のコンボダメージ（体力差の推定値）'+(players[1-i].known?'':'・最大HP不明のため割合で表示'):''
  })
  // Keep the seek bar steady across intermissions and games without comments.
  visible('commentary',!!timeline.data.context?.comments?.length)
  $('cuePrev').disabled=!previous
  $('cueNext').disabled=!next
  const cue=$('cueText')
  cue.dataset.tone=active?.tone||''
  cue.disabled=!note
  cue.title=note?($('cueDetail').hidden?'一時停止して相談記録を開く':'相談記録を閉じる'):(active?.text||'')
  cue.textContent=!view?'試合外':active?.text||(next?'次の一言　'+clock(next.timeMs).replace(/^00:/,''):'一言コメント　'+count+'件')
}
for(const [id,key] of [['cuePrev','previous'],['cueNext','next']]){
  $(id).onclick=()=>{if(readout?.[key])seek(readout[key].timeMs)}
}
$('cueText').onclick=()=>{
  if(!readout?.note)return
  if(!$('cueDetail').hidden)return closeComment()
  video.pause()
  put('cueDetail',readout.note.text.replace(/^【(解説|試合全体)】/,''))
  $('cueText').setAttribute('aria-expanded','true')
  $('cueText').title='相談記録を閉じる'
  visible('cueDetail',true)
  $('cueDetail').scrollTop=0
}
const boardView=$('board'),paneButtons=boardView.querySelectorAll('.paneTabs button')
const reviewMenu=$('reviewMenu')
reviewMenu.ontoggle=()=>{
  if(reviewMenu.open&&detail)put('menuRecording',date(detail.startedAt)+'　'+status(detail))
}
document.addEventListener('click',e=>{
  if(!e.target.closest('#reviewMenu summary'))reviewMenu.open=false
})
reviewMenu.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    reviewMenu.open=false
    reviewMenu.querySelector('summary').focus()
  }
})
let paneChoice='',reviewRows=[],reviewMatchId,allReviews=false,highlighted
function setupCodexGuide(){
  visible('codexGuide',true)
  const copy=$('copyProject'),field=$('projectPath')
  copy.onclick=()=>attempt(async()=>{
    copy.disabled=true
    put('copyStatus','')
    field.hidden=true
    try{
      const {folder}=await act('projectFolder')
      try{
        await navigator.clipboard.writeText(folder)
        put('copyStatus','コピーしました。Codexのフォルダ選択画面に貼り付けてください。')
      }catch{
        field.value=folder
        field.hidden=false
        field.select()
        put('copyStatus','下の場所を Ctrl+C でコピーしてください。')
      }
    }finally{copy.disabled=false}
  })
}
function revealActive(panel,row){
  if(!row||!panel.clientHeight)return
  const bounds=panel.getBoundingClientRect(),rect=row.getBoundingClientRect()
  const inset=panel.id==='damagePane'?panel.querySelector('.comboHead')?.offsetHeight||0:0
  if(rect.top<bounds.top+inset||rect.bottom>bounds.bottom)
    panel.scrollTop+=rect.top-bounds.top-inset-4
}
function reviewPane(choice,hasNotes,wide){
  // The wide view includes the round table in the damage pane.
  if(wide&&choice==='stats')return 'damage'
  return choice||(hasNotes?'notes':'damage')
}
function displayPane(){
  const hasNotes=reviewRows.length>0&&$('reviewEmpty').hidden
  const pane=reviewPane(paneChoice,hasNotes,boardView.classList.contains('wide'))
  if(pane===boardView.dataset.pane)return
  boardView.dataset.pane=pane
  for(const b of paneButtons)b.setAttribute('aria-pressed',String(b.dataset.pane===pane))
  if(pane==='damage')revealActive($('damagePane'),$('comboRows').querySelector('.onHit'))
  if(pane==='notes'&&!allReviews)revealActive($('reviewContent'),highlighted)
}
for(const b of paneButtons)b.onclick=()=>{paneChoice=b.dataset.pane;displayPane()}

function highlightReview(t,m){
  const row=currentReview(reviewRows,m,t,readout?.active)?.row
  if(row===highlighted)return
  highlighted?.removeAttribute('aria-current')
  highlighted=row
  if(!row)return
  row.setAttribute('aria-current','time')
  // Keep the video in place. Leave the full recording list free for browsing.
  if(!allReviews&&!row.hidden)revealActive($('reviewContent'),row)
}
function showReviews(t,force=false){
  if(!reviewRows.length){
    if(force){
      visible('wholeReviews',false);visible('sceneReviews',false)
      visible('reviewEmpty',true);visible('reviewScope',false)
      put('reviewCount','0')
      displayPane()
    }
    return
  }
  const m=timelineMatch(detail.matches,t)
  if(!force&&reviewMatchId===m?.id)return
  if(!allReviews&&reviewMatchId!==m?.id)$('reviewContent').scrollTop=0
  reviewMatchId=m?.id
  const label='第'+(detail.matches.indexOf(m)+1)+'試合'
  const scoped=m&&!allReviews
  const shown=reviewRows.filter(item=>{
    item.row.hidden=!!scoped&&item.matchId!==m.id
    return !item.row.hidden
  })
  visible('wholeReviews',shown.some(item=>item.overview))
  visible('sceneReviews',shown.some(item=>!item.overview))
  visible('reviewEmpty',!shown.length)
  visible('reviewScope',!!m&&(detail.matches.length>1||reviewRows.some(item=>!item.matchId)))
  put('reviewScope',allReviews?label+'に戻る':'録画全体（'+reviewRows.length+'件）')
  put('reviewCount',shown.length)
  displayPane()
}
$('reviewScope').onclick=()=>{
  allReviews=!allReviews
  showReviews(time(),true)
  $('reviewContent').scrollTop=0
}
const matchStrip=$('matchList')
function stripArrows(){
  const max=matchStrip.scrollWidth-matchStrip.clientWidth
  $('scrollMatchesBack').disabled=matchStrip.scrollLeft<=1
  $('scrollMatchesNext').disabled=matchStrip.scrollLeft>=max-1
}
function fitStrip(){
  // Measure against the whole row so that the arrows can disappear again.
  const overflow=matchStrip.scrollWidth>matchStrip.parentElement.clientWidth+1
  visible('scrollMatchesBack',overflow)
  visible('scrollMatchesNext',overflow)
  const selectedButton=matchStrip.querySelector('.selected')
  if(selectedButton)revealMatch(selectedButton)
  stripArrows()
}
function revealMatch(b){
  const left=b.offsetLeft-matchStrip.scrollLeft
  if(left<0)matchStrip.scrollLeft=b.offsetLeft
  else if(left+b.offsetWidth>matchStrip.clientWidth)
    matchStrip.scrollLeft=b.offsetLeft+b.offsetWidth-matchStrip.clientWidth
}
for(const [id,step] of [['scrollMatchesBack',-1],['scrollMatchesNext',1]]){
  $(id).onclick=()=>matchStrip.scrollBy({left:step*matchStrip.clientWidth*.8,behavior:'smooth'})
}
matchStrip.onscroll=stripArrows
new ResizeObserver(fitStrip).observe(matchStrip.parentElement)
function setupDivider(){
  const board=$('board'),bar=$('divider')
  const key='fightlog.videoShare',initial=.58
  let share=initial,drag
  try{
    const saved=Number(localStorage.getItem(key))
    if(saved>0&&saved<1)share=saved
  }catch{/* Private browsing can disable storage. */}
  function layout(pixels){
    if(!bar.offsetWidth)return
    const total=board.clientWidth-bar.offsetWidth
    const min=Math.min(420,total-298),max=total-298
    const width=Math.round(Math.min(max,Math.max(min,pixels??total*share)))
    if(pixels!=null)share=width/total
    board.style.setProperty('--movie-width',width+'px')
    for(const [name,value] of Object.entries({min,max,now:width})){
      bar.setAttribute('aria-value'+name,Math.round(100*value/total))
    }
    bar.setAttribute('aria-valuetext','動画 '+width+'px、分析欄 '+(total-width)+'px')
  }
  function persist(){
    try{localStorage.setItem(key,String(share))}catch{/* Keep the width for this session. */}
  }
  function reset(){share=initial;layout();persist()}
  bar.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return
    e.preventDefault()
    drag={id:e.pointerId,x:e.clientX,width:$('player').offsetWidth}
    bar.setPointerCapture(e.pointerId)
    bar.classList.add('dragging')
  }
  bar.onpointermove=e=>{
    if(drag?.id===e.pointerId)layout(drag.width+e.clientX-drag.x)
  }
  bar.onlostpointercapture=e=>{
    if(drag?.id!==e.pointerId)return
    drag=null
    bar.classList.remove('dragging')
    persist()
  }
  bar.ondblclick=reset
  bar.onkeydown=e=>{
    const width=$('player').offsetWidth
    const next={ArrowLeft:width-16,ArrowRight:width+16,Home:0,End:board.clientWidth}[e.key]
    if(next==null&&e.key!=='Enter')return
    e.preventDefault()
    if(e.key==='Enter')reset()
    else{layout(next);persist()}
  }
  // Re-apply the preferred ratio when returning from the narrow layout.
  const observer=new ResizeObserver(()=>{
    const wide=!!bar.offsetWidth
    if(wide!==board.classList.contains('wide')){
      board.classList.toggle('wide',wide)
      $(wide?'player':'statsPane').append($('roundCharts'))
      displayPane()
    }
    layout()
  })
  observer.observe(board)
  observer.observe(bar)
}
setupDivider()
// A segment uses the main player. Ordinary seeks leave segment mode.
let segmentEnd=null,roundView=null
function clearSegment(){
  if(segmentEnd!=null)clearTimeout(endTimer)
  segmentEnd=null
  visible('segmentBar',false)
  $('segmentAgain').onclick=null
}
$('segmentClear').onclick=clearSegment
video.addEventListener('play',()=>{if(segmentEnd==null)clearSegment()})
function playPart(view,begin,end,label){
  if(view!==roundView||!video.readyState)return
  manualSelection(view.match)
  segmentEnd=Math.min(view.stats.endMs,end+1500)
  const start=Math.max(view.stats.startMs,begin-1800)
  put('segmentLabel',label+'　'+shortTime(start)+' – '+shortTime(segmentEnd))
  put('segmentClear','区間を解除')
  $('segmentAgain').onclick=()=>{
    if(roundView?.stats.startMs===view.stats.startMs)playPart(roundView,begin,end,label)
    else clearSegment()
  }
  visible('segmentBar',true)
  seek(start,true,true)
  revealScreen()
}
function revealScreen(){
  if(video.getBoundingClientRect().top<0)video.scrollIntoView({block:'start'})
}
const shortTime=t=>clock(t,true).replace(/^00:/,'').slice(0,-2)
const pct=n=>n==null?'—':Number(n.toFixed(1))+'%'
const sideClass=p=>'rSide'+p
function resetRound(){
  if(roundView){
    roundView=null
    for(const id of ['comboRows','roundCharts','roundTotals'])$(id).replaceChildren()
  }
  visible('roundAnalysis',false)
  visible('roundEmpty',true)
  put('comboCount','')
}
function renderRound(t,m,pending){
  const data=timeline.data
  const ri=m?.rounds?.findLastIndex(start=>start<=t)??-1
  if(!data||ri<0||t<data?.context?.trainingUntilMs||pending){
    if(roundView)resetRound()
    const msg=ri<0||t<data?.context?.trainingUntilMs?'ラウンド内で分析を表示します。':
      data?.upgradeError||!$('analysisError').hidden?'この試合の解析結果を表示できません。':
      pending?'この試合を解析中です。':'解析結果を読み込んでいます。'
    if($('roundEmpty').textContent!==msg)put('roundEmpty',msg)
    return
  }
  const key=[detail.id,detail.revision,m.id,m.p1,m.p2,ri].join('/')
  // Finishing another match must not reset the current list or interrupt a replay.
  const continuing=roundView?.data.partialVersion&&roundView.data.key===data.key
  if(roundView?.key!==key||roundView.data!==data&&!continuing){
    resetRound()
    const stats=combos.roundStats(detail,data,m,ri)
    if(!stats)return
    const names=['',...[1,2].map(p=>m['p'+p]||data.context?.fighters?.[p-1]||'')]
    const labels=names.map((name,p)=>!p?'':(m.side===p?'自分':m.side?'相手':p+'P')+
      (fighterLabel(name)==='不明'?'':'・'+fighterLabel(name)))
    const view=roundView={key,data,stats,labels,names,match:m,rows:[],cursors:[]}
    put('roundLabel','第'+(detail.matches.indexOf(m)+1)+'試合　R'+roundNumber(m,ri))
    put('roundSpan',shortTime(stats.startMs)+' – '+shortTime(stats.endMs))
    visible('roundAnalysis',true)
    visible('roundEmpty',false)
    $('damagePane').scrollTop=$('statsPane').scrollTop=0
    comboList(view)
    roundTable(view)
    drawGraphs(view)
  }
  const v=roundView
  for(const {row,hit} of v.rows){
    const active=t>=hit.startMs&&t<=hit.endMs+350
    if(active&&!row.classList.contains('onHit'))revealActive($('damagePane'),row)
    row.classList.toggle('onHit',active)
  }
  for(const mark of v.cursors)mark(t)
}
function comboList(view){
  const box=$('comboRows'),hits=view.stats.combos
  put('comboCount',hits.length)
  if(!hits.length){
    box.append(el('p','このラウンドのダメージを検出できませんでした。','roundHint'))
    return
  }
  const head=el('div','','comboLine comboHead')
  for(const text of ['時刻','攻撃側','推定ダメージ'])head.append(el('span',text))
  box.append(head)
  for(const hit of hits){
    const {player:p,startMs,endMs}=hit
    const row=button('',()=>playPart(view,startMs,endMs,view.labels[p]+'の攻撃'),'comboLine')
    const max=gauges.maxHP(view.names[3-p])
    const amount=max?'≈'+digits.format(Math.round(hit.loss*max/100)):pct(hit.loss)
    row.append(el('span','▶ '+shortTime(startMs),'mono'),el('span',view.labels[p],sideClass(p)),el('b',amount,'comboAmount'))
    row.title=shortTime(startMs)+' ～ '+shortTime(endMs)+' を本編で再生'
    view.rows.push({row,hit})
    box.append(row)
  }
}

function roundTable(view){
  const table=el('table','')
  const heading=table.insertRow()
  heading.append(el('th','ラウンド成績'))
  for(const p of [1,2])heading.append(el('th',view.labels[p],sideClass(p)))
  for(const [k,label] of [['hp','終了時HP'],['total','与ダメージ'],['burnout','バーンアウト'],['punish','パニカン'],['counter','カウンター'],['throwEscape','投げ抜け']]){
    const row=table.insertRow()
    row.append(el('th',label))
    for(const player of view.stats.players){
      const td=row.insertCell(),value=player[k]
      td.textContent=Array.isArray(value)?value.length+'回':pct(value)
      if(Array.isArray(value)&&value.length)td.title=value.map(shortTime).join('、')
    }
  }
  $('roundTotals').append(table)
}
function drawGraphs(view){
  const {startMs,endMs,points}=view.stats
  const drive=gauges.roundDrive(view.data,view.stats)
  const driveNote=drive===null?'未保存':drive.some(s=>s[1]!=null||s[2]!=null)?'推定 0 – 6本':'判定できません'
  const span=endMs-startMs
  const x=t=>Math.max(0,Math.min(400,400*(t-startMs)/span))
  const svgEl=(tag,attrs={})=>{
    const item=document.createElementNS('http://www.w3.org/2000/svg',tag)
    for(const [key,value] of Object.entries(attrs))item.setAttribute(key,value)
    return item
  }
  for(const [label,max] of [['残りHP',100],['ドライブゲージ',6]]){
    const graph=el('button','','roundGraph')
    graph.type='button'
    const title=el('span',label)
    const note=el('small',max===6?driveNote:'0 – 100%')
    title.append(note)
    const svg=svgEl('svg',{viewBox:'0 0 400 62',preserveAspectRatio:'none'})
    const lines=svgEl('g')
    const cursor=svgEl('line',{y1:0,y2:62,stroke:'#fff','stroke-dasharray':'3 2'})
    for(const y of [2,31,60])svg.append(svgEl('line',{x1:0,x2:400,y1:y,y2:y,stroke:'#383c46'}))
    svg.append(lines,cursor)
    const samples=max===100?points:drive??[]
    for(const p of [1,2]){
      let d='',last=-Infinity
      for(const s of samples){
        const t=s[0],n=s[p]
        if(!Number.isFinite(n)){
          if(max===6)last=-Infinity
          continue
        }
        const y=60-58*n/max
        // The saved drive trace is sampled at 10 Hz. Break each player's
        // line at unreadable samples and gaps without bridging to zero.
        const join=Number.isFinite(last)&&(max===100||t-last<=250)
        d+=(join?'H'+x(t)+'V':'M'+x(t)+' ')+y
        last=t
      }
      lines.append(svgEl('path',{d,stroke:p===1?'#ff977e':'#74c9ff',fill:'none','stroke-width':2}))
    }
    view.cursors.push(t=>{
      const pos=x(t)
      cursor.setAttribute('x1',pos);cursor.setAttribute('x2',pos)
    })
    graph.title='押した位置で本編を一時停止'
    graph.onclick=e=>{
      const rect=svg.getBoundingClientRect()
      const f=e.detail?Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width)):0
      seek(startMs+Math.floor((span-1)*f))
      revealScreen()
    }
    graph.append(title,svg)
    $('roundCharts').append(graph)
  }
}
function renderClock(){
  if(!detail)return
  const t=time(),m=at(t)
  const part=playbackMatch(),base=part?.startMs??0
  const duration=part?part.endMs-base:detail.durationMs||0
  // 試合の終端は次の試合に含まれ得るので、動画は終端の1ms手前で止める。
  const elapsed=part&&t>=part.endMs-1?duration:Math.max(0,t-base)
  const stamp=(ms,span=duration)=>span>=3600000?clock(ms):clock(ms).slice(3)
  $('scrub').max=duration||1
  $('scrub').value=elapsed
  $('scrub').setAttribute('aria-label',part?'試合の再生位置':'録画の再生位置')
  $('scrub').setAttribute('aria-valuetext',clock(elapsed,true))
  put('elapsed',stamp(elapsed)+' / '+stamp(duration))

  const pending=gauges.measurementPending(detail,timeline.data,m)
  showReadout(t,pending)
  showReviews(t)
  renderRound(t,m,pending)
  highlightReview(t,m)
  visible('export',!mobile&&!!m&&detail.status==='ready')
  $('prevMatch').disabled=playlist.length?playlist.number<=1:!adjacent(false)
  $('nextMatch').disabled=playlist.length?playlist.number>=playlist.length:!adjacent(true)
  put('position',(m?'試合 '+stamp(t-m.startMs,m.endMs-m.startMs)+'　':'')+'録画 '+stamp(t,detail.durationMs)+'.'+String(t%1000).padStart(3,'0'))
  const idx=m?detail.matches.indexOf(m):-1
  if($('rounds').dataset.active!==String(idx)){
    $('rounds').dataset.active=String(idx)
    $('rounds').replaceChildren()
    if(m){
      $('rounds').append(el('b','第'+(idx+1)+'試合'))
      m.rounds.forEach((ms,i)=>$('rounds').append(button('R'+roundNumber(m,i),()=>seek(ms))))
    }
  }
  const activeId=part?.id||''
  if(matchStrip.dataset.active!==activeId){
    matchStrip.dataset.active=activeId
    for(const b of matchStrip.children){
      const active=b.dataset.match===activeId
      b.classList.toggle('selected',active)
      if(active){
        b.setAttribute('aria-current','true')
        revealMatch(b)
      }else b.removeAttribute('aria-current')
    }
  }
  if(m){
    const ri=m.rounds.filter(v=>v<=t).length
    Array.from($('rounds').children).forEach((b,i)=>b.classList.toggle('selected',i>0&&i===ri))
  }
}
function renderDetail(){
  const r=detail
  const previousScroll=matchStrip.scrollLeft
  put('title',date(r.startedAt).replace(/^\d{4}\//,''))
  $('title').title=date(r.startedAt)+'　'+r.label
  const box=matchStrip
  box.replaceChildren()
  const full=button('通し録画',()=>{manualSelection();seek(0)})
  full.title='通し録画　'+clock(r.durationMs)
  full.dataset.match=''
  if(!r.liveParts)box.append(full)
  r.matches.forEach((m,i)=>{
    const b=button('',()=>{manualSelection(m);seek(m.startMs,true)})
    b.dataset.match=m.id
    const name=opponentLabel(m),score=matchScore(m)
    const caption=el('span','','matchCaption')
    caption.append(el('span',i+1,'matchNumber'),el('b',name))
    if(score)caption.append(el('small',score,m.result))
    b.append(caption)
    b.title=[versus(m),info(m),clock(m.startMs)+' 〜 '+clock(m.endMs)].filter(Boolean).join('　')
    b.setAttribute('aria-label',['第'+(i+1)+'試合',name,score,m.opponent,m.mr&&m.mr+' MR'].filter(Boolean).join(' '))
    box.append(b)
  })
  delete $('rounds').dataset.active
  delete matchStrip.dataset.active
  fitStrip()
  box.scrollLeft=previousScroll
  const reviews=$('reviewList'),whole=$('wholeList')
  reviewRows=[]
  whole.replaceChildren()
  reviews.replaceChildren()
  for(const note of [...r.notes].sort((a,b)=>a.timeMs-b.timeMs)){
    const overview=note.text.startsWith('【試合全体】')
    if(!overview&&!note.text.startsWith('【解説】'))continue
    const row=el('div','','reviewRow')
    const [title,...body]=note.text.slice(overview?'【試合全体】'.length:'【解説】'.length).split('\n')
    if(!overview){
      const jump=button(clock(note.timeMs).replace(/^00:/,''),()=>{
        manualSelection(at(note.timeMs));seek(note.timeMs)
        if(video.getBoundingClientRect().top<0)video.scrollIntoView({block:'start'})
      },'mono')
      jump.title='この場面に移動'
      row.append(jump)
    }
    row.append(el('b',title))
    if(!mobile&&r.status!=='preparing')row.append(button('削除',async()=>{
      if(confirm('この相談記録を削除しますか？'))await removeReview(note.id)
    },'delete'))
    if(body.length)row.append(el('div',body.join('\n'),'reviewBody'))
    const list=overview?whole:reviews
    list.append(row)
    reviewRows.push({row,title,overview,id:note.id,timeMs:note.timeMs,matchId:reviewMatch(r.matches,note)})
  }
  highlighted=null
  showReviews(time(),true)
  renderClock()
}

function updateDetail(r){
  const changed=!detail||r.revision!==detail.revision||r.status!==detail.status||
    r.matches?.some((m,i)=>m.p1!==detail.matches?.[i]?.p1||m.p2!==detail.matches?.[i]?.p2)
  if(detail?.liveParts&&!r.liveParts){
    requestedTime=time()
    pendingPlay=!video.paused
    resetRound();clearSegment()
    video.pause();video.removeAttribute('src');video.load()
    previewOffset=0;previewMid='';selected=at(requestedTime,r)?.id||''
  }
  detail=r
  put('summary',status(r))
  const liveHint=r.liveParts?.some(p=>!p.done)?'終了した試合のHPとダメージを順次解析します。':''
  const saved=r.status==='preparing'&&r.recordingSaved||r.status==='indexing'
  const resumeHint=!mobile&&saved?'録画は保存済みです。残りの処理は次回起動時に再開できます。':''
  const msg=[r.status==='recording'?liveHint:'',resumeHint,r.error,r.warning,r.hasAudio===false?'音声トラックがありません。':''].filter(Boolean)
  visible('processing',msg.length)
  put('processing',msg.join('　'))
  if(!mobile&&r.status==='error')$('processing').append(button('再試行',async()=>{
    await act('retry',{id:r.id})
    await refreshDetail()
  }))
  for(const id of ['copy','back','next','tail','rate','play','scrub'])$(id).disabled=!r.durationMs
  if(changed){
    timeline.set(r)
    if(r.durationMs&&!video.hasAttribute('src')){
      if(r.liveParts)seek(requestedTime??0,pendingPlay)
      else video.src='/video?id='+r.id
    }
    renderDetail()
    if(video.readyState&&at(time())?.id!==lastMatchId){lastFocus='';remember()}
  }
}
async function getDetail(id,n){
  try{return await request('/api/detail?id='+encodeURIComponent(id))}
  catch(e){
    if(n!==seq||e.status===409)return null
    if(e.status!==404)throw e
    // A recording may have been recycled in another tab or on the host PC.
    location.hash='#history'
    notify(e.message)
    return null
  }
}
async function refreshDetail(){
  const n=seq, id=currentId
  const r=await getDetail(id,n)
  if(r&&n===seq&&(!detail||detail.revision<=r.revision))updateDetail(r)
}
async function removeReview(noteId){
  const n=seq
  const r=await act('edit',{id:detail.id,revision:detail.revision,removeNote:noteId})
  if(n===seq)updateDetail({...r,progress:detail.progress})
}
function adjacent(next){
  const t=time(),m=at(t)
  return next?detail.matches.find(v=>v.startMs>t):detail.matches.findLast(v=>v.endMs<=(m?.startMs??t))
}
function go(next){
  if(playlist.length){
    if(!transfer&&playlist.step(next?1:-1))attempt(openQueued)
    return
  }
  const m=adjacent(next)
  if(m){selected=m.id;seek(m.startMs)}
}
$('prevMatch').onclick=()=>go(false)
$('nextMatch').onclick=()=>go(true)
$('rate').onchange=()=>video.playbackRate=Number($('rate').value)
function inPlayback(ms){
  const m=playbackMatch()
  return m?Math.max(m.startMs,Math.min(ms,m.endMs-1)):ms
}
$('back').onclick=()=>seek(inPlayback(time()-5000))
$('next').onclick=()=>seek(inPlayback(time()+5000))
$('tail').onclick=()=>{quitPlaylist();seek(inPlayback((playbackMatch()?.endMs??detail.durationMs)-30000))}
$('export').onclick=()=>attempt(async()=>{
  const m=at(time())
  if(!m||mobile||$('export').disabled)return
  const i=detail.matches.indexOf(m)+1
  if(!confirm('第'+i+'試合のMP4と相談記録をPCの exports フォルダに保存しますか？'))return
  $('export').disabled=true
  put('export','書き出し中…')
  try{
    const {folder}=await act('export',{id:detail.id,matchId:m.id,revision:detail.revision})
    notify('第'+i+'試合を保存しました。exports / '+folder,15000)
  }finally{
    $('export').disabled=false
    put('export','試合を書き出す')
  }
})
$('copy').onclick=()=>attempt(async()=>{
  video.pause()
  const url=jumpUrl(detail.id,time(),sourceClock(detail))
  try{await navigator.clipboard.writeText(url);notify('再生リンクをコピーしました。')}
  catch{
    if(disconnected)return
    notify('リンクを選択しました。お使いの端末でコピーしてください。',30000)
    const field=el('input','')
    field.type='text';field.value=url;field.readOnly=true;field.setAttribute('aria-label','再生位置のリンク')
    field.addEventListener('focus',()=>field.select())
    $('feedback').append(field)
    field.focus();field.select()
  }
})
function syncPlay(){
  if(disconnected)return
  const paused=video.paused
  put('play',paused?'▶':'Ⅱ')
  $('play').ariaLabel=$('play').title=paused?'再生':'一時停止'
}
$('play').onclick=video.onclick=()=>{
  if(!detail?.durationMs)return
  const m=playbackMatch()
  if(video.paused&&m&&time()>=m.endMs-1)seek(m.startMs,true)
  else if(video.paused)video.play().catch(fail)
  else video.pause()
}
for(const event of ['play','pause','ended','emptied'])video.addEventListener(event,syncPlay)
$('scrub').oninput=()=>{
  const base=playbackMatch()?.startMs??0
  seek(inPlayback(base+Number($('scrub').value)),!video.paused)
}
$('mute').onclick=()=>{
  if(!video.volume){video.volume=1;video.muted=false}
  else video.muted=!video.muted
}
$('volume').oninput=()=>{video.volume=Number($('volume').value);video.muted=false}
video.onvolumechange=()=>{
  $('volume').value=video.muted?0:video.volume
  put('mute',video.muted||!video.volume?'音を出す':'消音')
}
$('expand').onclick=()=>attempt(()=>document.fullscreenElement?document.exitFullscreen():$('screen').requestFullscreen())
document.addEventListener('fullscreenchange',()=>put('expand',document.fullscreenElement?'元に戻す':'全画面'))
document.addEventListener('keydown',e=>{
  if(page!=='review'||!detail?.durationMs||!video.readyState||e.defaultPrevented||
    e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing||
    e.target.isContentEditable||e.target.closest('input:not(#scrub):not(#volume),textarea,select,dialog'))return
  // Match and damage buttons retain focus after a click. Space should control
  // the video without activating the focused button again on keyup.
  if(e.code==='Space'||e.key===' '){
    if(e.target.closest('summary,#reviewMenu')||$('reviewMenu').open)return
    e.preventDefault()
    if(!e.repeat)$('play').click()
    return
  }
  if(e.target.id==='volume')return
  const arrow=e.key==='ArrowLeft'||e.key==='ArrowRight'
  if(!arrow&&(!video.paused||![',','.'].includes(e.key)))return
  e.preventDefault()
  const sign=e.key==='ArrowLeft'||e.key===','?-1:1
  const fps=detail.fps||60
  const ms=arrow?time()+sign*5000:(Math.floor(video.currentTime*fps+.0001)+sign+.5)*1000/fps+(detail.liveParts?previewOffset:0)
  seek(inPlayback(ms),arrow&&!video.paused)
})
video.onloadedmetadata=()=>{
  video.playbackRate=Number($('rate').value)
  if(transfer&&playlist.current()?.id===detail?.id)return playTarget()
  const target=requestedTime,play=pendingPlay
  requestedTime=null;pendingPlay=false
  if(target!=null)seek(target,play)
}
video.onerror=()=>{if(video.hasAttribute('src')){manualSelection();notify('動画を再生できません。ファイルと動画形式を確認してください。',0)}}
// A second click on the same chat link must trigger hashchange again.
function syncReplayLink(){
  if(transfer||!currentId||detail?.id!==currentId||!video.readyState||video.seeking)return
  const base=linkBase(detail).slice(0,-1)
  if(!['#view/','#source/'].some(prefix=>location.hash===prefix+currentId||location.hash.startsWith(prefix+currentId+'/')))return
  const next=video.paused?base+'/'+time():detail.liveParts?base+'/'+previewMatch().startMs:base
  if(location.hash!==next)history.replaceState(history.state,'',next)
}
for(const type of ['pause','play','loadeddata','seeked']){
  video.addEventListener(type,()=>{
    syncReplayLink()
    const m=playbackMatch()
    if(!transfer&&type==='seeked'&&m&&(time()<m.startMs||time()>=m.endMs))manualSelection()
    renderClock()
    remember()
  })
}
function checkBoundary(){
  clearTimeout(endTimer)
  const m=segmentEnd==null?playbackMatch():{endMs:segmentEnd}
  if(!m||transfer||video.seeking||(video.paused&&!video.ended))return
  const left=m.endMs-previewOffset-video.currentTime*1000
  if(left>1&&!video.ended){
    if(left<1500)endTimer=setTimeout(checkBoundary,Math.max(8,left/video.playbackRate))
    return
  }
  if(segmentEnd!=null){
    video.pause()
    video.currentTime=Math.max(0,segmentEnd-previewOffset-1)/1000
    segmentEnd=null
    put('segmentClear','閉じる')
    return
  }
  if(playlist.length){
    if(playlist.step(1)){attempt(openQueued);return}
    quitPlaylist()
    notify('連続再生が終了しました。')
  }
  video.pause()
  video.currentTime=Math.max(0,m.endMs-previewOffset-1)/1000
}
for(const type of ['ended','play','pause','ratechange','seeked'])video.addEventListener(type,checkBoundary)
video.ontimeupdate=()=>{
  checkBoundary()
  renderClock()
}

const tabs={record:$('recTab'),history:$('histTab'),review:$('reviewTab')}
// Repeating a fragment link scrolls to the section without a hashchange.
for(const [key,tab] of Object.entries(tabs)){
  tab.onclick=e=>{
    if(page!==key||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return
    e.preventDefault()
    if(key==='review'&&!currentId)attempt(route)
  }
}
async function route(queued=false){
  if(recycleDialog.open)recycleDialog.close()
  if(manageConfirm.open)manageConfirm.close('cancel')
  clearSegment()
  resetRound()
  if(!queued)quitPlaylist()
  const n=++seq
  let resumeWhole=false
  if(location.hash==='#review'){
    const list=await request('/api/list')
    if(n!==seq||location.hash!=='#review')return
    const saved=readBookmark(),resume=resumeReview(list,saved)
    resumeWhole=saved?.whole&&resume?.id===saved.id
    if(resume)history.replaceState(history.state,'',jumpUrl(resume.id,resume.timeMs,resume.source))
  }
  const [,id,ms,noteId]=/^#(?:view|source)\/([\w-]+)(?:\/(\d+)(?:\/note\/([\w-]+))?)?$/.exec(location.hash)||[]
  const source=location.hash.startsWith('#source/')
  const target=id||location.hash==='#review'?'review':/^#history(?:\/[\w-]+)?$/.test(location.hash)||mobile?'history':'record'
  if(currentId&&currentId!==id){
    video.pause();remember(true)
    timeline.clear()
    reviewRows=[];highlighted=null;allReviews=false;paneChoice=''
    $('reviewContent').scrollTop=0
    readout=null;closeComment();visible('readout',false)
    detail=null;video.removeAttribute('src');video.load()
    previewOffset=0;previewMid='';pendingPlay=false
    $('matchList').replaceChildren()
    fitStrip()
    visible('processing',false)
    visible('analysisError',false)
    put('title','');put('summary','')
  }
  selected=''
  currentId=id||''
  page=target
  document.body.classList.toggle('watching',!!id)
  reviewMenu.open=false
  for(const [key,tab] of Object.entries(tabs)){
    visible(key,key===page&&(key!=='review'||!!id))
    if(key===page)tab.setAttribute('aria-current','page')
    else tab.removeAttribute('aria-current')
  }
  visible('noReview',page==='review'&&!id)
  window.scrollTo(0,0)
  if(id){
    const r=await getDetail(id,n)
    if(!r||n!==seq)return
    let targetMs=source?gauges.savedTime(r.trim,Number(ms)||0):Number(ms)||0
    if(targetMs==null){
      notify('この位置は現在の動画に含まれていません。')
      targetMs=r.matches[0]?.startMs??0
    }
    requestedTime=targetMs
    pendingPlay=false
    if(ms!=null&&!resumeWhole&&!queued)selected=at(targetMs,r)?.id||''
    updateDetail(r)
    if(!queued){
      if(video.readyState)requestedTime=null
      seek(targetMs)
    }
    if(n===seq&&queued&&transfer){
      if(!playlist.resolve(detail)||video.readyState)playTarget()
    }
    if(n===seq&&noteId){
      const hit=reviewRows.find(v=>v.id===noteId)
      if(hit){
        allReviews=!hit.matchId
        paneChoice='notes'
        showReviews(targetMs,true)
        requestAnimationFrame(()=>{
          if(n!==seq)return
          const panel=$('reviewContent')
          panel.scrollTop+=hit.row.getBoundingClientRect().top-panel.getBoundingClientRect().top-6
          hit.row.classList.add('spotlight')
          setTimeout(()=>hit.row.classList.remove('spotlight'),4000)
        })
      }
    }
  }else if(page!=='review')await refreshList()
}
window.addEventListener('pagehide',()=>{if(currentId)remember(true)})
window.addEventListener('pageshow',e=>{if(e.persisted)remember()})
setInterval(tick,500)
attempt(async()=>{
  const init=await request('/api/init')
  token=init.token
  if(init.desktopPid&&!init.mobile){
    setupCodexGuide()
    if(!safeMode){
      const link=document.createElement('link')
      link.rel='stylesheet'
      link.href='/personal.css'
      document.head.append(link)
    }
  }
  mobile=!!init.mobile
  if(mobile){
    watchConnection()
    document.body.classList.add('viewer')
    for(const id of ['record','recTab','obs','importBtn','settings','sharing','export'])visible(id,false)
    document.querySelector('.brand').href='#history'
    document.querySelector('.brand small').textContent='閲覧'
    $('histTab').title='端末 '+init.device
    if(!location.hash||location.hash==='#record')history.replaceState(null,'','#history')
  }else{
    visible('retention',true)
    import('./sharing.js').then(({sharingControls})=>sharingControls({act,attempt,el,$,put,visible})).catch(fail)
    import('./maintenance.js').then(({maintenanceControls})=>maintenanceControls({
      act,attempt,el,button,$,put,visible,notify,paintSettings,refreshList,init,confirmAction,
      reset:capture=>{dirty=false;state={...state,capture};paintState()}
    })).catch(fail)
  }
  if(init.sandbox)document.title='テスト用 '+document.title
  window.onhashchange=()=>attempt(route)
  if(!mobile)attempt(refreshState)
  await attempt(route)
  if(init.desktopPid&&!mobile&&init.personal){
    import('./maintenance.js').then(({personalControls})=>personalControls({$,put,visible,notify,init,safeMode})).catch(fail)
  }
  let polling=false,lastCheck=0,lastList=0
  setInterval(async()=>{
    if(disconnected||polling)return
    polling=true
    try{
      if(currentId&&(!detail||needsRefresh(detail)||Date.now()-lastCheck>8000)){
        await refreshDetail()
        lastCheck=Date.now()
      }
      if(page!=='review'&&(entries.some(r=>needsRefresh(r)||r.analysis?.status==='building')||Date.now()-lastList>6000)){
        await refreshList(true)
        lastList=Date.now()
      }
      if(!mobile&&(page==='record'||state?.live||state?.capture?.settings.autoStart||!state))await refreshState()
    }catch(e){fail(e)}
    finally{polling=false}
  },2400)
})
