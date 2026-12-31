import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import {retention} from '../lib/retention.mjs'
import {fixture,removeDemo,startDemo} from '../support/demo.mjs'
import {recordingUsage} from '../lib/maintenance.mjs'

const gb=1024**3
async function sample(t){
  const data=await fixture({movie:false})
  t.after(()=>removeDemo(data.base))
  const {lib,local,records:[first,second]}=data
  const last=lib.create('new','recording',Date.parse(second.startedAt)+10000)
  const sizes={[first.id]:20,[second.id]:25,[last.id]:54}
  const measure=async()=>lib.list().map(({id})=>({id,bytes:sizes[id]*gb}))
  const removed=[]
  const options={lib,local,measure,removed:id=>removed.push(id)}
  return {...data,first,second,last,sizes,options,removed}
}

test('100 GBの上限に近づいた時だけ、相談記録・分析ごと古い順に削除する',async t=>{
  const {lib,local,options,first,second,last,sizes,removed}=await sample(t)
  const q=retention(options)
  assert.equal((await q.status()).limitGB,100)
  assert.equal((await q.status()).enabled,true)
  assert.equal(lib.list().length,3)
  sizes[last.id]=53
  await q.enforce(last.id)
  assert.deepEqual(removed,[])
  sizes[last.id]=54
  await Promise.all([q.enforce(last.id),q.enforce(last.id)])
  assert.deepEqual(removed,[first.id])
  assert.equal(fs.existsSync(lib.dir(first.id)),false)
  assert.equal(fs.existsSync(path.join(local,'analysis',first.id)),false)
  assert.ok(lib.read(second.id).notes.length)
  assert.equal(lib.read(last.id).status,'recording')
})

test('保存と再起動で保護を保持。保護だけで上限を超えても録画は残す',async t=>{
  const {options,first,second,last,lib,removed}=await sample(t)
  const q=retention(options)
  q.protect(first.id,true)
  q.save({enabled:true,limitGB:19})
  assert.equal((await q.status()).protectedBytes,20*gb)
  assert.equal(lib.list().length,3)
  const after=retention(options)
  await after.enforce(last.id)
  assert.deepEqual(removed,[second.id])
  assert.match(after.warning(),/上限/)
  assert.ok(lib.read(first.id).notes.length)
  after.protect(first.id,false)
  await after.enforce(last.id)
  assert.deepEqual(removed,[second.id,first.id])
  assert.equal(lib.list().length,1)
})

test('無効時・不正設定・集計失敗時は削除せず、設定を初期値に巻き戻さない',async t=>{
  const {options,base,lib,last}=await sample(t)
  const q=retention(options)
  q.save({enabled:false,limitGB:1})
  for(const limitGB of [0,1.2,-1,100001,NaN,'1'])assert.throws(()=>q.save({enabled:true,limitGB}))
  assert.throws(()=>q.save({enabled:'false',limitGB:1}))
  await retention(options).enforce(last.id)
  fs.writeFileSync(path.join(base,'.fightlog-retention.json'),'bad')
  const after=retention(options)
  assert.match(after.warning(),/停止/)
  await after.enforce(last.id)
  after.save({enabled:true,limitGB:1})
  const bad=retention({...options,measure:async()=>[]})
  await bad.enforce(last.id)
  assert.match(bad.warning(),/見送り/)
  assert.equal(lib.list().length,3)
})

test('対象の処理中、集計中の保護・無効化、削除失敗を確認して中断する',async t=>{
  const {options,first,last,lib,removed}=await sample(t)
  await retention({...options,inUse:()=>true}).enforce(last.id)
  const error=retention({...options,purge:async()=>{throw Error('locked')}})
  await error.enforce(last.id)
  assert.match(error.warning(),/安全/)
  const q=retention(options)
  const before=q.enforce(last.id)
  q.protect(first.id,true)
  await before
  const next=q.enforce(last.id)
  q.save({enabled:false,limitGB:10})
  await next
  assert.deepEqual(removed,[])
  assert.equal(lib.list().length,3)
})

test('録画の増加分を反映し、先行解析の動画を二重に数えない',async t=>{
  const {lib,local,options,first,last,removed,sizes}=await sample(t)
  const folder=path.join(local,'live',last.id)
  fs.mkdirSync(folder,{recursive:true})
  fs.writeFileSync(path.join(folder,'temp.mp4'),Buffer.alloc(4096))
  const usage=async temporary=>(await recordingUsage(lib,local,{temporary})).find(r=>r.id===last.id).bytes
  assert.equal(await usage(true)-await usage(false),4096)
  let scans=0
  const q=retention({...options,measure:()=>{scans++;return options.measure()}})
  const tick=()=>q.enforce(last.id,()=>true,()=>sizes[last.id]*gb)
  sizes[last.id]=49
  await tick()
  sizes[last.id]=53
  await tick()
  assert.equal(scans,1)
  sizes[last.id]=54
  await tick()
  assert.deepEqual(removed,[first.id])
})

test('PCのAPIで保護中は手動削除も不可。録画設定初期化後も保護と容量設定を維持',async t=>{
  const data=await fixture({movie:false})
  const {origin,stop}=await startDemo(data)
  t.after(async()=>{await stop();removeDemo(data.base)})
  const {token}=await (await fetch(origin+'/api/init')).json()
  const act=async(action,params={})=>{
    const res=await fetch(origin+'/api/action',{method:'POST',headers:{origin,'X-FightLog':token,'Content-Type':'application/json'},
      body:JSON.stringify({action,...params})})
    const out=await res.json()
    if(!res.ok)throw Error(out.error)
    return out
  }
  const r=data.records[0]
  await act('retention',{settings:{enabled:false,limitGB:25}})
  const saved=await act('protect',{id:r.id,protected:true})
  assert.deepEqual(saved.protectedIds,[r.id])
  const list=await (await fetch(origin+'/api/list')).json()
  assert.equal(list.find(x=>x.id===r.id).canRecycle,false)
  await assert.rejects(act('recycle',r),/保護/)
  const capture=await act('settings',{settings:{encoder:'profile',autoStart:false,quality:'compact'}})
  assert.equal(capture.settings.quality,'compact')
  assert.equal((await act('resetSettings')).settings.quality,'standard')
  assert.deepEqual(await act('retention'),saved)
  assert.deepEqual((await act('protect',{id:r.id,protected:false})).protectedIds,[])
})
