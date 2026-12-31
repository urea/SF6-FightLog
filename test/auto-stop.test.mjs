import test from 'node:test'
import assert from 'node:assert/strict'
import {exitWatcher} from '../lib/auto-stop.mjs'

test('stop only the same active recording after 5 seconds and a second absence check',async()=>{
  let id='',time=0,running=true,calls=0
  const stopped=[]
  const check=exitWatcher({current:()=>id,now:()=>time,probe:async()=>{calls++;return running},stop:key=>{stopped.push(key);id=''}})
  await check();assert.equal(calls,0)
  id='one';await check();time=9000;await check()
  running=false;await check();time+=4999;await check()
  running=true;time++;await check()
  running=false;await check();time+=5000;id='two';await check()
  time+=4999;await check();assert.deepEqual(stopped,[])
  time++;await check();await check();assert.deepEqual(stopped,['two'])
})
test('probe error or manual stop during lookup prevents automatic stop',async()=>{
  let id='one',time=0,probe=async()=>false
  const check=exitWatcher({current:()=>id,now:()=>time,probe:()=>probe(),stop:()=>assert.fail()})
  await check();time+=5000;probe=async()=>{throw Error('unavailable')}
  await assert.rejects(check(),/unavailable/)
  probe=async()=>false;await check();time+=5000
  probe=async()=>{id='two';return false};await check()
})
