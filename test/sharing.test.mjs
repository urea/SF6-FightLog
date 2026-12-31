import {test} from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {privateAddress,sameSubnet,candidates,sharing} from '../lib/sharing.mjs'
import {review} from '../scripts/review.mjs'
import {fixture,startDemo,removeDemo} from '../support/demo.mjs'

const host={address:'192.168.4.9',netmask:'255.255.255.0'}
test('共有先は自宅のプライベートIPv4かつ同じサブネットだけに絞る',()=>{
  for(const ip of ['10.0.0.5','192.168.1.12','172.16.1.1','172.31.255.254'])assert.ok(privateAddress(ip))
  for(const ip of ['127.0.0.1','0.0.0.0','172.32.1.1','::1','169.254.2.1','1.2.3.4','192.168.1.999'])assert.ok(!privateAddress(ip))
  assert.equal(sameSubnet(host,'192.168.4.100'),true)
  assert.equal(sameSubnet(host,'192.168.5.2'),false)
  assert.deepEqual(candidates({WiFi:[host],internal:[{...host,internal:true}],external:[{...host,address:'1.2.3.4'}]}),[{...host,name:'WiFi'}])
})
function send(url,token,action,data={},cookie=''){
  return fetch(url+'/api/action',{method:'POST',headers:{'Content-Type':'application/json',Origin:url,'X-FightLog':token,cookie},body:JSON.stringify({...data,action})})
}
test('PCの録画一覧は保存済み・録画中の動画本体の現在のバイト数を返す',async t=>{
  const data=await fixture({movie:false})
  const {origin,stop}=await startDemo(data)
  t.after(async()=>{await stop();removeDemo(data.base)})
  const {lib,records:[saved]}=data
  const bytes=async id=>(await (await fetch(origin+'/api/list')).json()).find(r=>r.id===id).videoBytes
  assert.equal(await bytes(saved.id),fs.statSync(path.join(lib.dir(saved.id),saved.file)).size)
  const {id}=lib.create('録画中','recording')
  const file=path.join(lib.dir(id),'FightLog_20261230.mp4')
  assert.equal(await bytes(id),null)
  fs.writeFileSync(file,'')
  assert.equal(await bytes(id),0)
  fs.appendFileSync(file,'video')
  assert.equal(await bytes(id),5)
  assert.equal('videoBytes' in lib.read(id),false)
})
test('共有URLから直接閲覧し、録画操作を許さず、共有停止で閲覧と相談位置を終了する',async t=>{
  const data=await fixture({movie:false})
  t.after(()=>removeDemo(data.base))
  const {origin,stop}=await startDemo(data)
  t.after(stop)
  const {token}=await (await fetch(origin+'/api/init')).json()
  const act=async(action,data={})=>{
    const r=await send(origin,token,action,data)
    const result=await r.json()
    assert.equal(r.status,200,JSON.stringify(result))
    return result
  }
  const sharing=(mode,data)=>act('sharing',{mode,...data})
  const {id}=data.records[0],pathId='?id='+id
  assert.equal((await sharing('status')).origin,'')
  assert.equal((await send(origin,token,'projectFolder')).status,403)
  assert.equal((await send(origin,token,'sharing',{mode:'on',address:'0.0.0.0'})).status,400)
  const remote=(await sharing('on',{address:'127.0.0.1'})).origin
  assert.notEqual(remote,origin)
  const home=await fetch(remote)
  assert.match(await home.text(),/id="history"/)
  const get=(p,extra={})=>fetch(remote+p,{headers:extra})
  assert.equal((await get('/pair')).status,403)
  assert.equal((await get('/pair.js')).status,403)
  for(const asset of ['/personal.css','/personal/profile.md','/personal/'+'0'.repeat(64)+'/custom.js','/maintenance.js']){
    assert.equal((await get(asset)).status,403)
  }
  assert.equal((await get('/api/history')).status,200)
  const mobileList=await get('/api/list')
  assert.equal(mobileList.status,200)
  const mobileRecord=(await mobileList.json())[0]
  assert.equal('videoBytes' in mobileRecord,false)
  assert.equal('canRecycle' in mobileRecord,false)
  assert.equal((await get('/api/detail'+pathId)).status,200)
  assert.equal((await get('/video'+pathId,{Range:'bytes=0-9'})).status,206)
  const first=await get('/api/init')
  const init=await first.json()
  const cookie=first.headers.get('set-cookie').split(';')[0]
  const status=await sharing('status')
  assert.equal(status.access,'lan')
  assert.equal(status.devices.length,1)
  assert.deepEqual(status.devices[0],{ip:'127.0.0.1',id:init.device})
  assert.equal((await (await get('/api/init',{cookie})).json()).device,init.device)
  assert.equal((await (await get('/api/init',{'X-FightLog':init.token})).json()).device,init.device)
  assert.equal((await send(origin,token,'sharing',{mode:'accept',device:init.device})).status,400)
  assert.ok(init.mobile)
  assert.equal('personal' in init,false)
  assert.notEqual(init.token,token)
  assert.equal((await get('/api/state')).status,403)
  assert.equal((await get('/api/init',{Origin:'http://another.invalid'})).status,403)
  const list=await (await get('/api/history')).json()
  assert.equal(list.length,2)
  assert.equal(list[0].analysis.markers.length,2)
  assert.equal(list[0].notes.length,5)
  assert.equal((await (await get('/api/timeline'+pathId)).json()).context.comments.length,1)
  const response=await get('/video'+pathId,{Range:'bytes=0-8'})
  assert.equal(response.status,206)
  assert.equal(await response.text(),'synthetic')
  for(const a of ['retry','settings','diagnose','edit','sharing','timeline','start','stop','export','launch','trim','projectFolder','recycle','retention','protect'])
    assert.equal((await send(remote,init.token,a,{id},cookie)).status,403,a)
  assert.equal((await send(remote,token,'current',{id},cookie)).status,403)
  const pc={id,owner:'PC1',paused:true,timeMs:1200}
  const phone={id,owner:'Phone1',paused:true,timeMs:5100}
  await act('current',pc)
  assert.equal((await send(remote,init.token,'current',phone,cookie)).status,200)
  assert.equal(review(['current'],data.base).match.matchId,'A')
  const pos=review(['current','--mobile'],data.base)
  assert.equal(pos.match.matchId,'B')
  assert.equal(pos.mobileUrl,remote+'/#view/'+id+'/5100')
  assert.equal(pos.device,init.device)
  assert.throws(()=>review(['current','--mobile','--device','bad'],data.base))
  assert.equal((await send(remote,init.token,'current',{id:'',owner:'other'},cookie)).status,200)
  assert.equal(review(['current','--mobile'],data.base).timeMs,5100)
  assert.equal((await send(remote,init.token,'current',{...phone,timeMs:10000},cookie)).status,400)
  // Only completed parts are exposed through the shared URL.
  const live=data.lib.create('録画中','recording'),query='?id='+live.id
  fs.writeFileSync(path.join(data.lib.dir(live.id),'video.mp4'),'unpublished')
  assert.equal((await get('/api/detail'+query)).status,403)
  const folder=path.join(data.local,'live',live.id)
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'A.mp4'),'completed')
  fs.writeFileSync(path.join(folder,'B.mp4'),'pending')
  data.lib.save({...live,liveParts:[{id:'A',offsetMs:0,done:false}],matches:[data.records[0].matches[0]],durationMs:3600})
  assert.equal((await get('/video'+query)).status,404)
  assert.equal((await get('/video'+query+'&part=B')).ok,false)
  const clip=await get('/video'+query+'&part=A',{Range:'bytes=0-3'})
  assert.equal(clip.status,206)
  assert.equal(await clip.text(),'comp')
  const row=(await (await get('/api/history')).json()).find(r=>r.id===live.id)
  assert.equal(row.matches.length,1)
  assert.equal((await send(remote,init.token,'current',{...phone,id:live.id,timeMs:1100,source:true},cookie)).status,200)
  assert.equal(review(['current','--mobile'],data.base).mobileUrl,remote+'/#source/'+live.id+'/1100')
  assert.equal((await sharing('off')).origin,'')
  assert.throws(()=>review(['current','--mobile'],data.base))
  assert.equal(review(['current'],data.base).timeMs,1200)
  await assert.rejects(fetch(remote+'/api/init'))
})
test('スマホ2台で位置を分離し、期限が切れても共有中のURLをそのまま開ける',async t=>{
  const data=await fixture({movie:false})
  let time=Date.now()
  const file=path.join(data.local,'mobile-current.json')
  const share=sharing({localTest:true,now:()=>time,file,lib:data.lib,
    interfaces:()=>[{address:'127.0.0.1',netmask:'255.0.0.0',name:'test'}],
    serve:(req,res,viewer)=>{
      if(req.url==='/api/init'){
        viewer.current({id:data.records[0].id,timeMs:1000,paused:true,owner:'a'})
        res.end(viewer.device)
      }else res.end('ok')
    }})
  t.after(()=>{share.disable();removeDemo(data.base)})
  const {origin}=await share.enable('127.0.0.1')
  const first=await fetch(origin+'/api/init')
  const cookie=first.headers.get('set-cookie').split(';')[0]
  const a=await first.text(),b=await (await fetch(origin+'/api/init')).text()
  assert.notEqual(a,b)
  assert.throws(()=>review(['current','--mobile'],data.base),/複数/)
  assert.equal(review(['current','--device',b],data.base).device,b)
  time+=8*3600000
  assert.equal(share.status().devices.length,0)
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).positions.length,0)
  assert.equal((await fetch(origin+'/video',{headers:{cookie}})).status,200)
  const refreshed=await fetch(origin+'/api/init',{headers:{cookie}})
  assert.equal(refreshed.status,200)
  assert.notEqual(await refreshed.text(),a)
  share.disable()
  const resumed=await share.enable('127.0.0.1',Number(new URL(origin).port))
  assert.equal(resumed.origin,origin)
  assert.deepEqual(resumed.devices,[])
})
test('旧画面で承認しても自動除去をオンにできず、従来の動画や情報は変わらない',async t=>{
  const data=await fixture({movie:false})
  const demo=await startDemo(data)
  t.after(async()=>{await demo.stop();removeDemo(data.base)})
  const request=async url=>(await fetch(demo.origin+url)).json()
  const {token,capture}=await request('/api/state')
  assert.equal(capture.settings.trim,undefined)
  const settings={autoStart:true,encoder:'qsv',trim:true}
  assert.equal((await send(demo.origin,token,'settings',{settings})).status,400)
  assert.equal((await send(demo.origin,token,'settings',{settings,confirmTrim:true})).status,400)
  delete settings.trim
  assert.equal((await send(demo.origin,token,'settings',{settings})).status,200)
  assert.deepEqual((await request('/api/state')).capture.settings,{...settings,quality:'standard'})
  assert.equal((await send(demo.origin,token,'start')).status,400)
  assert.deepEqual(data.lib.list().map(r=>r.notes),data.records.toReversed().map(r=>r.notes))
})
