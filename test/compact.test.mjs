import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as gauges from '../web/timeline.js'

test('録画設定を一度開くと4項目が並び、録画ごとの操作は履歴ボタンの外で同じ枠に収まる',()=>{
  const read=file=>fs.readFileSync(new URL('../web/'+file,import.meta.url),'utf8')
  const html=read('index.html')
  const settings=html.slice(html.indexOf('<details id="settings"'),html.indexOf('<details id="incidents"'))
  assert.doesNotMatch(settings,/<\/details>/)
  assert.equal(settings.match(/<details\b/g).length,1)
  for(const id of ['options','retention','sharing','maintenance'])assert.ok(settings.includes('id="'+id+'"'))
  for(const js of ['app.js','sharing.js','maintenance.js']){
    assert.match(read(js),/addEventListener\('toggle'/)
  }
  assert.match(read('app.js'),/item\.append\(b,protect,remove\)/)
  assert.match(read('style.css'),/\.recentItem\{[^}]*border:1px solid/)
})

test('3画面でヘッダの配置を揃え、録画情報・操作は試合一覧の右側に置く',()=>{
  const read=file=>fs.readFileSync(new URL('../web/'+file,import.meta.url),'utf8')
  const html=read('index.html'),css=read('style.css'),source=read('app.js')
  const header=html.slice(html.indexOf('<header>'),html.indexOf('</header>'))
  for(const id of ['recTab','histTab','reviewTab','obs','importBtn']){
    assert.ok(header.includes('id="'+id+'"'))
    assert.equal(html.split('id="'+id+'"').length,2)
  }
  const official=header.match(/<a [^>]*href="https:\/\/sf6-fightlog\.satoli\.chatgpt\.site\/"[^>]*>公式HP/)
  assert.ok(official,'共通ヘッダから公式HPのトップを開ける')
  assert.match(official[0],/target="_blank"/)
  assert.match(official[0],/rel="noopener noreferrer"/)
  assert.match(css,/\.official\{[^}]*font-weight:700[^}]*color:white/)
  assert.doesNotMatch(css,/\.watching\s*>?\s*header\s*\{[^}]*display:\s*none/)
  assert.doesNotMatch(css,/\.watching main\s*\{[^}]*height:\s*100dvh/)
  assert.doesNotMatch(css,/\.watching\b[^{}]*\s(?:\.bar|\.brand|nav|#obs|#importBtn)\b/)
  assert.match(css,/html\{scrollbar-gutter:stable both-edges\}/)
  assert.doesNotMatch(css,/\.bar\b[^{}]*\{[^}]*max-width:/)
  assert.match(css,/\.bar\{[^}]*height:var\(--bar-height\);padding-inline:18px/)
  assert.match(css,/\bmain\{max-width:1490px/)
  const railEnd=html.indexOf('</div>',html.indexOf('id="scrollMatchesNext"'))
  const player=html.indexOf('id="player"')
  assert.ok(railEnd>0&&player>railEnd)
  for(const id of ['title','summary','reviewMenu']){
    assert.ok(html.slice(railEnd,player).includes('id="'+id+'"'))
    assert.equal(html.split('id="'+id+'"').length,2)
  }
  assert.match(css,/\.watching main\s*\{[^}]*max-width:1720px/)
  assert.match(source,/\$\('screen'\)\.requestFullscreen\(\)/)
  assert.match(css,/\.viewer #recTab[^{]*\{display:none/)
  assert.doesNotMatch(html,/class="(?:backHistory|goRecord)"/)
})

test('補足文・履歴・振り返りの文字は白く太く保ち、無効な操作も文字を薄くしない',()=>{
  const css=fs.readFileSync(new URL('../web/style.css',import.meta.url),'utf8')
  assert.match(css,/--text:#fff\b/)
  assert.match(css,/body\{[^}]*color:var\(--text\);font:[67]00 /)
  const rules=[...css.replace(/\/\*[^]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  for(const selector of ['.muted','.historyColumns','.reviewBody','.comboHead','input::placeholder','button:disabled']){
    const styles=rules.filter(([,s])=>s.trim().split(',').includes(selector)).map(([,,body])=>body).join(';')
    assert.match(styles,/color:var\(--text\)/,selector)
    assert.doesNotMatch(styles,/font-weight:\s*[1-5]00\b|\bopacity:\s*0?\.\d/,selector)
  }
})

test('表示中のタブを押しても見出しに飛ばず、別画面と修飾キー付きの移動は妨げない',()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const links={recTab:{},histTab:{},reviewTab:{}}
  let retried=0
  const context={$:id=>links[id],page:'history',currentId:'',route:()=>retried++,attempt:fn=>fn()}
  vm.runInNewContext(source.slice(source.indexOf('const tabs={record:'),source.indexOf('async function route(')),context)
  const click=(id,props={})=>{
    let prevented=false
    links[id].onclick({...props,preventDefault(){prevented=true}})
    return prevented
  }
  assert.equal(click('histTab'),true)
  assert.equal(click('histTab'),true)
  for(const key of ['ctrlKey','metaKey','shiftKey','altKey'])assert.equal(click('histTab',{[key]:true}),false)
  assert.equal(click('recTab'),false)
  context.page='record'
  assert.equal(click('recTab'),true)
  assert.equal(click('histTab'),false)
  context.page='review'
  context.currentId='playing'
  assert.equal(click('reviewTab'),true)
  assert.equal(retried,0)
  context.currentId=''
  assert.equal(click('reviewTab'),true)
  assert.equal(retried,1)
})

test('狭い画面では操作メニューを開くたびに現在の録画日時と状態を取得する',()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const start=source.indexOf("const reviewMenu=$('reviewMenu')")
  const menu={open:false},text={}
  const context={$:()=>menu,detail:null,put:(id,value)=>text[id]=value,date:v=>v,status:r=>r.state}
  vm.runInNewContext(source.slice(start,source.indexOf("document.addEventListener('click'",start)),context)
  menu.open=true;menu.ontoggle()
  assert.equal(text.menuRecording,undefined)
  context.detail={startedAt:'12/29 16:07',state:'録画中'}
  menu.ontoggle()
  assert.equal(text.menuRecording,'12/29 16:07　録画中')
  context.detail={startedAt:'12/29 07:21',state:'29 試合'}
  menu.ontoggle()
  assert.equal(text.menuRecording,'12/29 07:21　29 試合')
})

test('試合内のシークを録画時刻に変換し、通し録画では同じ場面でも全体を使う',()=>{
  const src=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const block=(start,end)=>src.slice(src.indexOf(start),src.indexOf(end,src.indexOf(start)))
  const m={id:'m',startMs:1173233,endMs:1250650,rounds:[1173233]}
  const scrub={setAttribute(k,v){this[k]=v}},values={}
  const inputs={scrub,back:{},next:{},tail:{},rounds:{dataset:{active:'0'},children:[]}}
  let t=1173572
  const noop=()=>{}
  const context={gauges,timeline:{data:null},detail:{durationMs:1484000,matches:[m]},previewMid:'',selected:m.id,
    video:{paused:true},time:()=>t,seek:ms=>{t=ms},$:id=>inputs[id]??{},
    put:(id,v)=>values[id]=v,showReadout:noop,showReviews:noop,renderRound:noop,
    highlightReview:noop,visible:noop,mobile:false,adjacent:noop,playlist:{length:0},
    matchStrip:{children:[],dataset:{}},quitPlaylist:noop}
  vm.runInNewContext([
    block('const pad=', 'const date='),block('const at=', 'const status='),
    block('const playbackMatch=', 'const sourceClock='),
    block('function renderClock()', 'function renderDetail()'),
    block('function inPlayback(', "$('export').onclick="),
    block("$('scrub').oninput=", "$('mute').onclick=")
  ].join('\n'),context)
  context.renderClock()
  assert.equal(values.elapsed,'00:00 / 01:17')
  assert.equal(scrub.max,77417)
  assert.equal(scrub.value,339)
  assert.equal(scrub['aria-valuetext'],'00:00:00.339')
  inputs.back.onclick()
  assert.equal(t,m.startMs)
  scrub.value='10000';scrub.oninput()
  assert.equal(t,1183233)
  context.renderClock()
  assert.equal(values.elapsed,'00:10 / 01:17')
  assert.match(values.position,/録画 19:43\.233/)
  scrub.value=scrub.max;scrub.oninput()
  inputs.next.onclick()
  assert.equal(t,m.endMs-1)
  context.renderClock()
  assert.equal(values.elapsed,'01:17 / 01:17')
  assert.equal(scrub.value,scrub.max)
  context.selected=''
  context.renderClock()
  assert.equal(values.elapsed,'20:50 / 24:44')
  assert.equal(scrub.value,t)
  assert.equal(scrub.max,1484000)
  scrub.value='10000';scrub.oninput()
  assert.equal(t,10000)
  context.previewMid=m.id
  inputs.back.onclick()
  assert.equal(t,m.startMs)
  context.detail.durationMs=7200000
  m.startMs+=3600000;m.endMs+=3600000;t=m.startMs+5000
  context.renderClock()
  assert.equal(values.elapsed,'00:05 / 01:17')
  assert.match(values.position,/録画 01:19:38\.233/)
})

test('player arrows preserve playback, frame stepping only while paused, editing ignored',()=>{
  const src=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const video={currentTime:5,readyState:4,paused:false}
  let handler,edit=false,play=false
  const context={video,detail:{durationMs:30000,fps:60},page:'review',$:()=>({open:false}),inPlayback:ms=>ms,
    time:()=>video.currentTime*1000,seek:(ms,p)=>{video.currentTime=ms/1000;play=p},
    document:{addEventListener:(_,cb)=>handler=cb}}
  vm.runInNewContext(src.slice(src.indexOf("document.addEventListener('keydown'"),src.indexOf('video.onloadedmetadata=')),context)
  const key=key=>handler({key,target:{closest:()=>edit},preventDefault(){}})
  key('ArrowRight');assert.equal(video.currentTime,10);assert.equal(play,true)
  key('.');assert.equal(video.currentTime,10)
  video.paused=true;key('ArrowLeft');assert.equal(video.currentTime,5);assert.equal(play,false)
  key('.');assert.equal(Math.floor(video.currentTime*60),301)
  key(',');assert.equal(Math.floor(video.currentTime*60),300)
  edit=true;key('ArrowRight');assert.equal(Math.floor(video.currentTime*60),300)
})

test('振り返りのSpaceはボタンの再実行とスクロールを抑止し、長押しでは一度だけ切り替える',()=>{
  const src=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const video={readyState:4,paused:false},menu={open:false}
  let handler,toggles=0
  const context={video,page:'review',detail:{durationMs:30000},
    $:id=>id==='reviewMenu'?menu:{click(){video.paused=!video.paused;toggles++}},
    document:{addEventListener:(_,cb)=>handler=cb}}
  vm.runInNewContext(src.slice(src.indexOf("document.addEventListener('keydown'"),src.indexOf('video.onloadedmetadata=')),context)
  const space=(props={})=>{
    let blocked=false
    handler({key:' ',code:'Space',target:{tagName:'BUTTON',closest:()=>null},preventDefault(){blocked=true},...props})
    return blocked
  }
  assert.ok(space());assert.ok(video.paused)
  assert.ok(space({repeat:true}));assert.equal(toggles,1)
  assert.ok(space());assert.equal(video.paused,false)
  for(const props of [{ctrlKey:true},{isComposing:true},{target:{closest:()=>true}},{target:{isContentEditable:true}}])
    assert.equal(space(props),false)
  menu.open=true;assert.equal(space(),false)
  menu.open=false;context.page='history';assert.equal(space(),false)
  assert.equal(toggles,2)
})

test('旧版の除去警告を表示せず、保存状態と通常の警告だけを表示する',()=>{
  const src=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8')
  assert.doesNotMatch(html+src,/トレモ除去|trimProgress|trainingControl|act\('trim'|trimJob/)
  const values={}
  const context={mobile:false,detail:null,put:(id,text)=>values[id]=text,visible:()=>{},
    status:r=>r.status,$:()=>({}),timeline:{set(){}},video:{hasAttribute:()=>true},renderDetail(){}}
  vm.runInNewContext(src.slice(src.indexOf('function updateDetail('),src.indexOf('async function refreshDetail(')),context)
  const old={status:'ready',trimWarning:'旧版の除去エラー',training:{status:'running'},manualTrim:true}
  context.updateDetail(old)
  assert.equal(values.processing,'')
  context.updateDetail({...old,warning:'試合区間を確認してください'})
  assert.equal(values.processing,'試合区間を確認してください')
  context.updateDetail({status:'indexing'})
  assert.match(values.processing,/録画は保存済み/)
})
