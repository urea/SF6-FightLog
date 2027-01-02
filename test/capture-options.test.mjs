import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {startWatcher} from '../lib/auto-start.mjs'
import vm from 'node:vm'
import {preferences,defaults,replaceEncoder,profileEncoder,encoderInProfile,setProfileEncoder,probeEncoder,captureOptions} from '../lib/capture-options.mjs'

test('対応HUDと設定手順は初回案内にだけ表示する',()=>{
  const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8')
  const first=html.match(/<section id="firstMatch"[^>]*>[\s\S]*?<\/section>/)?.[0]??''
  assert.equal(html.match(/まねもん/g)?.length,1)
  assert.match(first,/まねもん/)
  assert.match(first,/OPTION.*INTERFACE.*バトルHUD設定.*バトルHUDデザイン/)
})

test('初回案内は空のPCでだけ表示し、設定済み・OBS未準備のとき録画設定に誘導しない',()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  let focus='',imports=0
  const fields={settings:{},autoStart:{focus(){focus='autoStart'}},firstSettings:{},firstImport:{},importBtn:{click(){imports++}}}
  const shown={},state={obs:{available:true},capture:{settings:{autoStart:false}}}
  const env={state,mobile:false,listReady:false,entries:[],$:id=>fields[id],visible:(id,value)=>{shown[id]=value}}
  const draw=vm.runInNewContext(source.slice(source.indexOf('function paintFirstMatch('),source.indexOf('function paintState('))+'\npaintFirstMatch',env)
  draw();assert.equal(shown.firstMatch,false)
  env.listReady=true;draw()
  assert.equal(shown.firstMatch,true);assert.equal(shown.firstRecord,true);assert.equal(shown.recentHeading,false)
  fields.firstSettings.onclick()
  assert.ok(fields.settings.open);assert.equal(focus,'autoStart');assert.equal(state.capture.settings.autoStart,false)
  fields.firstImport.onclick();assert.equal(imports,1)
  state.capture.settings.autoStart=true;draw();assert.equal(shown.firstRecord,false)
  state.capture.settings.autoStart=false;state.obs.available=false;draw()
  assert.equal(shown.firstRecord,false);assert.equal(shown.firstMatch,true)
  state.live=true;draw();assert.equal(shown.firstMatch,false)
  state.live=false;env.mobile=true;draw();assert.equal(shown.firstMatch,false)
  env.mobile=false;env.entries=[{}];draw();assert.equal(shown.firstMatch,false);assert.equal(shown.recentHeading,true)
})

const makeFile=t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-settings-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return path.join(root,'config')
}
test('新規・破損時は自動録画も元動画からのトレモ除去もしない',t=>{
  const path=makeFile(t)
  const box=preferences(path)
  assert.deepEqual(box.read(),defaults)
  const wanted={autoStart:true,trim:true,encoder:'amd'}
  fs.writeFileSync(path,JSON.stringify(wanted))
  assert.deepEqual(preferences(path).read(),{autoStart:true,encoder:'amd',quality:'standard'})
  box.save(wanted)
  assert.deepEqual(preferences(path).read(),{autoStart:true,encoder:'amd',quality:'standard'})
  assert.throws(()=>box.save({...wanted,trim:'false'}))
  assert.throws(()=>captureOptions({other:true}))
  assert.throws(()=>captureOptions({encoder:'constructor'}))
  fs.writeFileSync(path,'{')
  assert.equal(preferences(path).read().trim,undefined)
  assert.match(preferences(path).warning(),/自動録画/)
})
test('同じゲームを開いたままサーバーを再起動しても自動録画を繰り返さない',async t=>{
  const file=makeFile(t)
  let session='120-200',runs=0
  const probe=async()=>!!session
  probe.session=()=>session
  const build=()=>startWatcher({file,enabled:()=>true,busy:()=>false,current:()=>'',
    launch:()=>assert.fail(),probe,status:()=>({ready:true,game:true}),start:()=>{runs++}})
  const original=build()
  await original.check()
  original.suppress()
  const restarted=build()
  await restarted.check()
  assert.equal(restarted.phase(),'manual')
  assert.equal(runs,1)
  session='120-321'
  await restarted.check();await restarted.check()
  assert.equal(runs,2)
})
test('専用OBS終了時に簡易出力だけ変更し、既存プロファイルを尊重する',async t=>{
  const file=makeFile(t)
  const text='[General]\r\nName=FightLog\r\n[Output]\r\nMode=Simple\r\n[SimpleOutput]\r\nRecEncoder=nvenc\r\n[AdvOut]\r\nRecEncoder=none\r\n'
  fs.writeFileSync(file,text)
  assert.equal(profileEncoder(text),'nvenc')
  assert.throws(()=>replaceEncoder(text.replace('FightLog','Other'),'amd'))
  assert.throws(()=>replaceEncoder(text.replace('Mode=Simple','Mode=Advanced'),'amd'))
  assert.throws(()=>replaceEncoder(text.replace('RecEncoder=nvenc','x=y'),'amd'))
  assert.throws(()=>replaceEncoder(text,'unsupported'))
  await assert.rejects(setProfileEncoder(file,'qsv',async()=>false),/終了/)
  assert.equal(fs.readFileSync(file,'utf8'),text)
  for(const k of ['qsv','amd','x264','nvenc']){
    await setProfileEncoder(file,k,()=>true)
    assert.equal(fs.readFileSync(file,'utf8'),text.replace('nvenc',k))
  }
  await setProfileEncoder(file,'profile',()=>assert.fail())
})
test('自動録画オフ中の手動録画も今回のSF6起動に対応付け、手動停止後の再起動では重ねて録画しない',async t=>{
  const file=makeFile(t)
  let realSession='50-100',cached='',enabled=true,count=0
  const probe=async()=>{cached=realSession;return !!cached}
  probe.session=()=>cached
  const make=()=>startWatcher({file,enabled:()=>enabled,current:()=>'',busy:()=>false,probe,
    status:()=>({ready:true,game:true}),start:()=>{count++}})
  const watcher=make()
  await watcher.check()
  assert.equal(count,1)
  watcher.ended()
  enabled=false;realSession='50-900'
  await watcher.started()
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).session,realSession)
  enabled=true
  await make().check()
  assert.equal(count,1)
  assert.equal(encoderInProfile(path.dirname(file)),'')
})
test('診断は合成映像出力の成否を返し、音声や録画データは使わない',async()=>{
  const results=[]
  for(const k of ['qsv','amd','x264','nvenc']){
    const a=await probeEncoder(k,async(cmd,args)=>{
      assert.equal(cmd,'ffmpeg')
      assert.ok(args.includes('lavfi'))
      results.push(args[args.indexOf('-c:v')+1])
      if(k==='qsv')throw Error('device')
    })
    assert.equal(a.ok,k!=='qsv')
  }
  assert.deepEqual(results,['h264_qsv','h264_amf','libx264','h264_nvenc'])
})
function fixture(){
  const s={enabled:true,busy:false,live:'',now:0,running:true,ready:false,game:false,calls:[],probes:0}
  const auto=startWatcher({enabled:()=>s.enabled,busy:()=>s.busy,current:()=>s.live,now:()=>s.now,
    probe:async()=>{s.probes++;return s.running},
    status:async()=>{if(s.wait)await s.wait;return {offline:!s.ready,ready:s.ready,game:s.game,unowned:s.unowned}},
    launch:async()=>{s.calls.push('launch');if(s.launchFail)throw Error('OBS 起動失敗');s.ready=true},
    start:async()=>{s.calls.push('start');if(s.onStart)s.onStart();if(s.fail)throw Error('timeout');s.live='1'}})
  return {s,auto}
}
test('SF6起動、自動OBS起動、ゲーム画面待ち、1回だけ録画、手動停止後は再開しない',async()=>{
  const {s,auto}=fixture()
  s.enabled=false
  assert.equal(auto.phase(),'off')
  await auto.check()
  assert.equal(s.probes,0)
  s.enabled=true
  assert.equal(auto.phase(),'waiting')
  await auto.check()
  assert.deepEqual(s.calls,['launch'])
  assert.equal(auto.phase(),'waiting')
  assert.match(auto.message(),/ゲーム画面を待って/)
  s.game=true
  let duringStart
  s.onStart=()=>{duringStart=auto.phase()}
  await Promise.all([auto.check(),auto.check()])
  assert.deepEqual(s.calls,['launch','start'])
  assert.equal(duringStart,'waiting')
  assert.equal(auto.phase(),'recording')
  s.live=''
  assert.equal(auto.phase(),'manual')
  await auto.check()
  s.running=false
  await auto.check()
  s.now=2000;s.running=true
  await auto.check()
  assert.equal(s.calls.length,2)
  s.running=false
  await auto.check()
  s.now=5100
  await auto.check()
  assert.equal(auto.phase(),'waiting')
  s.running=true
  await auto.check()
  assert.equal(s.calls.length,3)
})
test('OBSの起動失敗を次回ポーリングで待機表示に戻さず、復旧後は画面待ちに戻す',async()=>{
  const {s,auto}=fixture()
  s.launchFail=true
  await auto.check();await auto.check()
  assert.equal(auto.phase(),'failed')
  assert.match(auto.message(),/OBS 起動失敗/)
  assert.deepEqual(s.calls,['launch'])
  s.ready=true
  await auto.check()
  assert.equal(auto.phase(),'waiting')
  assert.match(auto.message(),/ゲーム画面を待って/)
})
test('開始結果不明や所有権不明のとき、二重開始しない',async()=>{
  for(const unowned of [false,true]){
    const {s,auto}=fixture()
    Object.assign(s,{game:true,ready:true,fail:true,unowned})
    await auto.check();await auto.check()
    assert.equal(s.calls.length,unowned?0:1)
    assert.equal(auto.phase(),unowned?'manual':'failed')
    if(!unowned)assert.match(auto.message(),/timeout/)
    await auto.started()
    assert.equal(auto.phase(),'manual')
    assert.equal(auto.message(),'')
  }
})
test('OBS準備中に手動操作が入ったときや設定が外れたときは開始しない',async()=>{
  for(const stop of [true,false]){
    const {s,auto}=fixture()
    let unlock
    s.wait=new Promise(r=>unlock=r)
    const run=auto.check()
    await Promise.resolve()
    if(stop)auto.suppress()
    else s.enabled=false
    unlock();await run
    assert.deepEqual(s.calls,[])
  }
})
