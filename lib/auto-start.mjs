import fs from 'node:fs'
import path from 'node:path'
import {writeJSON} from './library.mjs'
import {gameProbe} from './auto-stop.mjs'

// Once per game session, including manual starts. A lost StartRecord response
// must never cause a second attempt. The stop watcher owns end-of-game saves.
export function startWatcher({enabled,current,busy,launch,start,probe=gameProbe(),status,file,now=()=>performance.now()}){
  let checking=false,latched=false,launched=false,absentAt=null,notice='',generation=0
  let fired='',failure='',starting=false
  // Do not infer manual recovery from localized status messages. A latched
  // session must remain manually restartable even before the next poll.
  function phase(){
    if(!enabled())return 'off'
    if(current())return 'recording'
    if(failure)return 'failed'
    return latched&&!starting?'manual':'waiting'
  }
  if(file&&fs.existsSync(file)){
    try{fired=JSON.parse(fs.readFileSync(file,'utf8')).session||''}catch{}
  }
  function saveSession(){
    const id=probe.session?.()
    if(!id||id===fired)return
    fired=id
    if(file)try{
      fs.mkdirSync(path.dirname(file),{recursive:true})
      writeJSON(file,{session:id})
    }catch{console.warn('自動録画の開始状態を保存できません。SF6の起動中はサーバーを再起動しないでください')}
  }
  function suppress(){
    latched=true
    saveSession()
    notice=failure=''
    generation++
  }
  async function started(){
    suppress()
    // A manual start or recovery can occur before the next automatic process poll.
    // Refresh once, even when automatic capture is currently switched off.
    if(!probe.session)return
    const run=generation
    try{if(await probe()&&run===generation)saveSession()}catch{}
  }
  function reset(){
    latched=launched=false
    absentAt=null
    notice=failure=''
    generation++
  }
  async function check(){
    if(checking||busy())return
    if(current()){
      if(!latched)suppress()
      if(!probe.session?.()&&enabled()){
        checking=true
        try{if(await probe())saveSession()}catch{}finally{checking=false}
      }
      return
    }
    if(!enabled()&&!latched)return
    checking=true
    const run=generation
    const blocked=()=>run!==generation||busy()||current()||!enabled()
    try{
      if(!await probe()){
        if(run!==generation)return
        if(absentAt===null)absentAt=now()
        if(now()-absentAt>=3000)reset()
        if(!latched)notice=failure=''
        return
      }
      absentAt=null
      if(blocked())return
      if(probe.session?.()){
        const id=probe.session()
        if(id===fired)latched=true
        else if(latched&&fired){reset();return}
        else if(latched)saveSession()
      }
      if(latched){
        notice||='この起動中の自動録画は終了しました。手動で再開できます。'
        return
      }
      notice='SF6を検出しました。録画の準備中です。'
      let state=await status()
      if(blocked())return
      if(state.recording||state.unowned){suppress();return}
      if(state.offline&&!launched){
        launched=true
        await launch()
        if(blocked())return
        state=await status()
      }
      if(blocked())return
      if(state.recording||state.unowned){suppress();return}
      if(!state.ready){
        failure||=state.message||'専用OBSに接続できません。'
        return
      }
      failure=''
      if(!state.game){
        notice='SF6のゲーム画面を待っています。'
        return
      }
      if(!await probe()||blocked())return
      starting=latched=true
      saveSession()
      await start()
      notice=''
    }catch(e){
      if(run===generation)failure=e.message.slice(0,250)
    }finally{checking=starting=false}
  }
  return {check,suppress,started,ended:reset,phase,message:()=>enabled()?failure||notice:''}
}
