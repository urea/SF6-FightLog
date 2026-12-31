// Completely synthetic recordings. No OBS processes, real libraries or network
// interfaces are involved. This script is excluded from the standalone package.
import path from 'node:path'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {library,writeJSON} from '../lib/library.mjs'
import {timelineQueue} from '../lib/timeline.mjs'
const root=fileURLToPath(new URL('../',import.meta.url))

export async function fixture({movie=true,dir=root}={}){
  const work=path.join(dir,'work')
  fs.mkdirSync(work,{recursive:true})
  const base=fs.mkdtempSync(path.join(work,'demo-'))
  const lib=library(base)
  const local=path.join(base,'_local')
  const records=[]
  const run=(...args)=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin',...args],{windowsHide:true})
  const cache=timelineQueue(lib,async()=>({
    points:[[500,100,100],[1100,100,92],[1500,100,83],[3100,76,83],[4700,100,100],[5100,86,100]],
    events:[{timeMs:1100,player:1,loss:8},{timeMs:1500,player:1,loss:9},{timeMs:3100,player:2,loss:24},{timeMs:5100,player:2,loss:14,saCandidate:3}],
    markers:[{timeMs:1100,player:1,kind:'punish'},{timeMs:2850,player:2,kind:'burnout'}],
    markerKinds:['burnout','counter','punish']
  }),path.join(local,'analysis'))
  for(let n=0;n<2;n++){
    const r=lib.create('デモ対戦 '+(n+1),'ready',Date.parse('2026-12-'+(n?25:20)+'T19:15:00+09:00'))
    const folder=lib.dir(r.id),file=path.join(folder,r.file)
    if(movie){
      run('-f','lavfi','-i','testsrc2=duration=8:size=640x360:rate=30','-f','lavfi','-i','anullsrc=channel_layout=stereo:sample_rate=48000:d=8','-vf','hue=h='+n*90,
        '-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',file)
      run('-ss','1','-i',file,'-frames:v','1','-vf','scale=240:-2',path.join(folder,'poster.jpg'))
      for(const key of ['A','B'])fs.copyFileSync(path.join(folder,'poster.jpg'),path.join(folder,'thumb-'+key+'.jpg'))
    }else fs.writeFileSync(file,'synthetic-video-content-for-range-tests')
    Object.assign(r,{durationMs:8000,hasAudio:true,fps:30,
      matches:[
        {id:'A',startMs:500,endMs:3600,rounds:[500,2066,2770],roundWinners:[1,2,2],side:1,p1:'本田',p2:'ケン',result:'loss',opponent:'Demo',mr:'1580',rank:'MASTER'},
        {id:'B',startMs:4700,endMs:7650,rounds:[4700,6180],roundWinners:[2,2],side:2,p1:'春麗',p2:'本田',result:'win',opponent:'Player',mr:'1620',rank:'MASTER'}],
      notes:[
        {id:'aw',timeMs:850,text:'【試合全体】ケン戦｜画面端の守り\nバーンアウト前の残りゲージに注目。'},
        {id:'ah',timeMs:1540,text:'【解説】差し返し成功\n届く距離で中足からつなげた。'},
        {id:'as',timeMs:3100,text:'【解説】迅雷への対応\nガード後の選択肢を確認。'},
        {id:'bw',timeMs:4700,text:'【試合全体】春麗戦｜対空の成功'},
        {id:'rec',timeMs:500,text:'【試合全体】録画全体｜連戦の総評\n迅雷対策をトレモで試す。'}]})
    lib.save(r)
    writeJSON(path.join(folder,'timeline-context.json'),{
      comments:[{timeMs:1520,noteId:'ah',text:'差し返し成功！',tone:'good'}],
      combos:[{player:1,startMs:1000,endMs:1800,starter:'中足',finisher:'頭突き'}]})
    cache.schedule(r)
    records.push(r)
  }
  await cache.idle()
  return {base,lib,local,records}
}
export async function startDemo(data,dir=root){
  const args=['server.mjs','--test-library','--allow-test-viewer','--fixture='+path.basename(data.base),'--port=0']
  const child=spawn(process.execPath,args,{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe']})
  let err=''
  child.stderr.on('data',s=>err+=s)
  const origin=await new Promise((resolve,reject)=>{
    child.stdout.on('data',s=>{
      const url=/http:\/\/127\.0\.0\.1:\d+/.exec(s.toString())
      if(url)resolve(url[0])
    })
    child.on('error',reject)
    child.once('exit',()=>reject(Error('テストサーバーを起動できません '+err)))
  })
  return {...data,origin,async stop(){
    if(child.exitCode===null&&child.signalCode===null){
      const stopped=once(child,'exit')
      child.kill()
      await stopped
    }
  }}
}
export function removeDemo(base,dir=root){
  const here=fs.realpathSync(base)
  if(path.dirname(here)!==fs.realpathSync(path.join(dir,'work'))||!/^demo-[A-Za-z0-9]{6}$/.test(path.basename(here)))throw Error('テスト用パス不一致')
  const results=path.join(path.dirname(here),'exports-'+path.basename(here))
  if(fs.existsSync(results)&&fs.realpathSync(results)===results)fs.rmSync(results,{recursive:true,force:true,maxRetries:3})
  fs.rmSync(here,{recursive:true,force:true,maxRetries:3})
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const data=await startDemo(await fixture())
  console.log(data.origin)
  const stop=async()=>{await data.stop();removeDemo(data.base);process.exit(0)}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  process.stdin.once('data',stop)
  setTimeout(stop,3600000).unref()
}
