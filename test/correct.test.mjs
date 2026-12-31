import test from 'node:test'
import assert from 'node:assert/strict'
import {correct,operation,timestamp} from '../scripts/correct.mjs'
import {loadMoves} from '../lib/moves.mjs'
import {maxHP} from '../web/timeline.js'
import {searchHistory} from '../web/search.js'

test('保存版の全キャラについて名前と最大体力を照合する',async()=>{
  const {characters}=await loadMoves()
  assert.ok(characters.length>=32)
  for(const c of characters)assert.equal(maxHP(c.name),c.hp,c.name)
})
test('試合区間の訂正は元動画時間。ミリ秒、時分秒、小数が使える',()=>{
  assert.equal(timestamp('1:10.25'),70250)
  assert.equal(timestamp('335'),335)
  assert.equal(timestamp('1:10:00.008'),4200008)
  assert.throws(()=>timestamp('0:60'))
  assert.throws(()=>timestamp('1:6.8'))
  assert.throws(()=>timestamp('-1'))
  const matches=[{id:'x'},{id:'y'}]
  assert.deepEqual(operation(matches,'1',{merge:true}),{type:'merge',matchId:'x',nextId:'y'})
  assert.deepEqual(operation(matches,'1',{split:'30:40'}),{type:'split',matchId:'x',timeMs:1840000})
  assert.throws(()=>operation(matches,'0',{side:'1'}))
  assert.throws(()=>operation(matches,'1',{merge:true,remove:true}))
  assert.throws(()=>operation(matches,'1',{merge:true,rank:'MASTER'}))
})
test('Codexなしの確認・保存を分離し、確認中の別の更新を上書きしない',async()=>{
  const record={id:'demo',status:'ready',durationMs:10000,revision:2,matches:[
    {id:'x',startMs:100,endMs:9900,rounds:[100,5000],p1:'本田',p2:'ケン',side:1,result:'win',opponent:'',mr:''}]}
  let writes=0,reads=0,stale=false
  const send=async(url,options={})=>{
    if(url.endsWith('/api/init'))return Response.json({token:'demo',sandbox:false})
    if(url.includes('/api/detail')){
      reads++
      return Response.json({...record,revision:stale&&reads>1?3:2})
    }
    assert.equal(url,'http://127.0.0.1:4289/api/action')
    const body=JSON.parse(options.body)
    assert.equal(body.revision,2)
    assert.equal(body.matches[0].side,2)
    assert.equal(body.matches[0].result,'loss')
    assert.equal(body.matches[0].rank,'MASTER')
    writes++
    return Response.json({...record,revision:3,matches:body.matches})
  }
  const args=['demo','1','--side','2','--rank','MASTER']
  assert.match(await correct(args,send),/確認用/)
  assert.equal(writes,0)
  assert.match(await correct([...args,'--save'],send),/保存しました/)
  assert.equal(writes,1)
  stale=true;reads=0
  await assert.rejects(correct([...args,'--save'],send),/更新されました/)
  assert.equal(writes,1)
})
test('同キャラで自分側不明でもキャラを検索でき、側別イベントを推定しない',()=>{
  const r={id:'r',status:'ready',label:'',startedAt:'2026-12-28T12:00:00Z',durationMs:4200,
    matches:[{id:'m',side:0,p1:'本田',p2:'Honda',startMs:0,endMs:4000}],
    analysis:{status:'ready',markerKinds:['burnout'],markerCoverage:[1000],markers:[{kind:'burnout',timeMs:1200,player:1}]}}
  assert.equal(searchHistory([r],{self:'本田',enemy:'本田'}).queue.length,1)
  assert.equal(searchHistory([r],{event:'burnout',who:'self'}).unknown,1)
  r.analysis.markerCoverage=[4100];r.analysis.markers=[]
  assert.equal(searchHistory([r],{event:'burnout'}).unknown,1)
})
