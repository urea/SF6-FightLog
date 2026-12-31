// Optional release check. Use only on a fresh staged package under work/.
// The server runs inside that copy, using a free private test port, with a synthetic clip.
// No OBS or SF6 process is launched. No real library, Codex or network service is used.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import net from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {collect} from '../scripts/package.mjs'

const root=fs.realpathSync.native(fileURLToPath(new URL('../',import.meta.url)))
const name=process.argv[2]
if(process.argv.length!==3||!/^FightLog-[a-zA-Z0-9]{6}(?:-検証 用)?$/.test(name))throw Error('生成直後の検証用パッケージを指定してください')
const dir=path.join(root,'work',name)
assert.equal(fs.realpathSync.native(dir),dir)
for(const file of ['records','exports','work','runtime/capture.json','runtime/game-session.json','runtime/mobile-current.json']){
  assert.ok(!fs.lstatSync(path.join(dir,file),{throwIfNoEntry:false}),'未使用の検証用パッケージが必要です')
}
for(const [file,{bytes}] of collect(root)){
  const target=path.join(dir,file)
  assert.equal(fs.realpathSync.native(target),target)
  assert.ok(bytes.equals(fs.readFileSync(target)),'配布元から更新されています '+file)
}
const installed=fs.existsSync(path.join(dir,'runtime/setup.version'))
const node=installed?path.join(dir,'tools/node/node.exe'):process.execPath
const media=installed?path.join(dir,'tools/ffmpeg/bin/ffmpeg.exe'):'ffmpeg'
const probe=net.createServer()
probe.listen(0,'127.0.0.1')
await once(probe,'listening')
const port=probe.address().port
await new Promise(resolve=>probe.close(resolve))
assert.ok(port>=49152&&port<=65535,'Windows の検証用ポートが範囲外です')
const env={...process.env,FIGHTLOG_VERIFY_PORT:String(port)}
if(installed){
  for(const k of Object.keys(env))if(/^(PATH|PYTHONHOME|PYTHONPATH|NODE_OPTIONS|NODE_PATH)$/i.test(k))delete env[k]
  env.PATH=path.join(process.env.SystemRoot,'System32')+';'+process.env.SystemRoot
}
const options={cwd:dir,env,encoding:'utf8',windowsHide:true,timeout:30000}
const run=(script,...args)=>execFileSync(node,installed?['fightlog.mjs',script,...args]:['scripts/'+script+'.mjs',...args],options).trim()
const origin='http://127.0.0.1:'+port
const proc=spawn(node,installed?['fightlog.mjs','start']:['server.mjs'],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']})
const closed=once(proc,'exit')
let errors=''
proc.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-500)})
async function request(url,opts,raw=false){
  if(proc.exitCode!=null||proc.signalCode)throw Error('専用サーバーが終了しています')
  const result=await fetch(origin+url,{...opts,redirect:'error',signal:AbortSignal.timeout(12000)})
  assert.ok(result.ok,url+' '+result.status)
  return raw?result:result.json()
}
try{
  const ready=await Promise.race([
    new Promise(resolve=>{let output='';proc.stdout.on('data',buf=>{output+=buf;if(output.includes(origin+'/'))resolve(output)})}),
    closed.then(()=>{throw Error('テスト用サーバーを起動できません '+errors)}),
    delay(9000,null,{ref:false}).then(()=>{throw Error('テスト用サーバーの起動待ち時間を超えました')})
  ])
  assert.ok(ready.includes(origin+'/'))
  const {sandbox,token,desktopPid}=await request('/api/init')
  assert.equal(desktopPid,proc.pid)
  assert.equal(sandbox,false)
  assert.ok(token)
  if(installed){
    assert.ok(JSON.parse(run('status')).running)
    assert.ok((await (await request('/personal.css',undefined,true)).text()).includes('comboLine'))
    assert.equal((await fetch(origin+'/personal/profile.md')).status,404)
  }
  const headers={origin,'X-FightLog':token}
  const project={method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({action:'projectFolder'})}
  assert.equal((await fetch(origin+'/api/action',{...project,headers:{origin,'Content-Type':'application/json'}})).status,403)
  assert.deepEqual(await request('/api/action',project),{folder:dir})
  assert.deepEqual(await request('/api/list'),[])
  const clip=execFileSync(media,['-nostdin','-v','error','-f','lavfi','-i','testsrc2=duration=8:size=640x360:rate=30',
    '-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000:d=8',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {cwd:dir,windowsHide:true,timeout:30000,maxBuffer:4*1024*1024})
  const {id}=await request('/import?name=sample.mp4',{method:'POST',headers,body:clip})
  const folder=path.join(dir,'records',id)
  assert.equal(fs.realpathSync.native(folder),folder)
  const read=()=>request('/api/detail?id='+id)
  const deadline=Date.now()+40000
  let r,a
  do{
    await delay(150)
    r=await read()
    if(r.durationMs)a=await request('/api/timeline?id='+id)
  }while(Date.now()<deadline&&r.status!=='error'&&(r.status!=='ready'||a?.status==='building'))
  assert.equal(r.status,'ready')
  assert.equal(a.status,'ready')
  assert.equal(r.matches.length,0)
  assert.equal(r.hasAudio,true)
  const args=[id,'add','--start','0:01','--end','0:07','--p1','本田','--p2','ケン','--side','1',
    '--rounds','0:01,0:03,0:05','--winners','2,1,2']
  const preview=run('correct',...args)
  assert.match(preview,/1-2負/)
  assert.equal((await read()).matches.length,0)
  assert.match(run('correct',...args,'--save'),/保存しました/)
  r=await read()
  const m=r.matches[0]
  assert.equal(m.result,'loss')
  const action=data=>request('/api/action',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({id,...data})})
  await action({action:'current',owner:'standalone',timeMs:2150,paused:true})
  const spot=JSON.parse(run('review','current'))
  assert.equal(new URL(spot.url).origin,origin)
  assert.equal(spot.match.matchId,m.id)
  assert.equal(spot.timeMs,2150)
  const frames=JSON.parse(run('review','extract',id,'1300','2700','--match',m.id,'--count','3'))
  assert.equal(frames.frames.length,3)
  assert.equal(JSON.parse(run('moves','ケン','迅雷')).matched,13)
  const overview=run('save-review',id,'1300','--whole','第1試合｜合成素材の確認')
  assert.ok(overview.includes('/1000/note/'))
  const scene=run('save-review',id,'2150','迅雷の例')
  assert.ok(scene.includes('/2150/note/'))
  assert.equal(run('save-review',id,'2150','迅雷の例'),scene)
  const hits=JSON.parse(run('review','search','--player','本田','--character','ケン','--text','迅雷','--result','loss'))
  assert.equal(hits.totalMatches,1)
  assert.equal(hits.matches[0].notes[0].url,scene)
  const current=await read()
  assert.equal(current.notes.length,2)
  const exported=JSON.parse(run('export-match',id,m.id,String(current.revision)))
  const location=path.join(dir,'exports',exported.folder)
  assert.match(fs.readFileSync(path.join(location,'notes.md'),'utf8'),/00:01\.150/)
  assert.ok(fs.statSync(path.join(location,'match.mp4')).size>0)
  const range=await request('/video?id='+id,{headers:{Range:'bytes=20-99'}},true)
  assert.equal(range.status,206)
  assert.ok(Buffer.from(await range.arrayBuffer()).equals(clip.subarray(20,100)))
  assert.ok(fs.readFileSync(path.join(folder,'video.mp4')).equals(clip))
  console.log(JSON.stringify({installed,port,import:true,analysis:a.status,correction:m.result,notes:current.notes.length,
    search:hits.totalMatches,frameExtraction:frames.frames.length,export:true,byteIdentical:true}))
} finally{
  if(proc.exitCode==null&&proc.signalCode==null)proc.kill()
  await closed
}
