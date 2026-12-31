import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {scanFragments,writeWindow} from '../lib/fragments.mjs'

const exec=(cmd,args)=>execFileSync(cmd,['-v','error',...args],{windowsHide:true})
for(const relative of [false,true]){
  test('書き込み途中のmdatは次回に回し、確定した区間のみを再生可能にする '+(relative?'相対位置':'絶対位置'),async t=>{
    const root=fileURLToPath(new URL('../work/',import.meta.url))
    fs.mkdirSync(root,{recursive:true})
    const dir=fs.mkdtempSync(root+'fragments-')
    const file=dir+'/source.mp4',out=dir+'/window.mp4'
    t.after(()=>{for(const name of [file,out])fs.rmSync(name,{force:true});fs.rmdirSync(dir)})
    exec('ffmpeg',['-nostdin','-f','lavfi','-i','testsrc2=size=128x72:rate=30:duration=5',
      '-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=5','-c:a','aac','-c:v','libx264',
      '-preset','ultrafast','-g','30','-sc_threshold','0','-movflags',
      'empty_moov+frag_keyframe'+(relative?'+default_base_moof':''),file])
    const data=fs.readFileSync(file),full=await scanFragments(file)
    assert.equal(full.fragments.length,5)
    assert.ok(Math.abs(full.durationMs-5000)<35)
    const cut=full.fragments[2].endOffset-1
    fs.truncateSync(file,6)
    assert.equal((await scanFragments(file)).durationMs,0)
    fs.appendFileSync(file,data.subarray(6,cut))
    const partial=await scanFragments(file)
    assert.deepEqual(partial.fragments,full.fragments.slice(0,2))
    fs.appendFileSync(file,data.subarray(cut))
    const resumed=await scanFragments(file,partial)
    assert.deepEqual(resumed,full)
    assert.equal(partial.fragments.length,2)
    const {startMs,endMs}=await writeWindow(file,resumed,2100,3500,out)
    assert.equal(startMs,full.fragments[2].startMs)
    assert.equal(endMs,full.fragments[3].endMs)
    const info=JSON.parse(exec('ffprobe',['-show_streams','-of','json',out]))
    assert.deepEqual(info.streams.map(s=>s.codec_name),['h264','aac'])
    for(const stream of info.streams){
      assert.ok(Math.abs(Number(stream.start_time))<0.06)
      assert.ok(Math.abs(Number(stream.duration)-2)<0.06)
    }
    exec('ffmpeg',['-nostdin','-xerror','-i',out,'-map','0:v','-map','0:a','-f','null','-'])
    await assert.rejects(writeWindow(file,full,0,1000,file),{code:'EEXIST'})
    await assert.rejects(writeWindow(file,full,0,1000,out),{code:'EEXIST'})
    assert.deepEqual(fs.readFileSync(file),data)
  })
}
