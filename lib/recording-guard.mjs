import fs from 'node:fs'

// Keep room for OBS to finalize the MP4 even while other applications write.
const GiB=1024**3
function available(folder){
  const {bavail,bsize}=fs.statfsSync(folder)
  return bavail*bsize
}

// The server owns the recording. No browser polling or open tab is required.
export function recordingGuard({folder,current,busy,status,absent=async()=>false,stop,interrupted,
  alert,recovered=()=>{},free=available,now=()=>performance.now()}){
  let checking=false,id='',lost=0,idle=0,elapsed,advanced=0,retryAt=0
  const issues=new Map()
  function report(code,title,message){
    if(issues.has(code))return
    issues.set(code,message)
    alert(title,message,code)
  }
  function clear(...codes){
    const had=issues.size
    for(const code of codes)issues.delete(code)
    if(had&&!issues.size)recovered()
  }
  function reset(target){
    id=target
    lost=idle=retryAt=0
    elapsed=undefined
    issues.clear()
  }
  function space(){
    const bytes=free(folder)
    if(!Number.isFinite(bytes)||bytes<0)throw Error()
    return bytes
  }
  function preflight(){
    let bytes
    try{bytes=space()}catch{
      throw Object.assign(Error('録画先の空き容量を確認できません。ドライブの接続を確認してください。'),{code:'disk_preflight'})
    }
    if(bytes<2*GiB)throw Object.assign(Error('録画を開始するには保存先の空き容量を2 GB以上確保してください。'),{code:'disk_preflight'})
    reset('')
  }
  async function check(){
    if(checking||busy())return
    const target=current()
    if(!target)return
    if(target!==id)reset(target)
    const changed=()=>busy()||current()!==target
    checking=true
    try{
      let state
      try{state=await status()}catch{state={}}
      if(changed())return
      if(!state?.ready||state.unowned){
        idle=0
        if(++lost<2)return
        // A network error is not a stop. Only reconcile a closed OBS process
        // when Windows independently confirms its absence.
        let gone=false
        if(state?.offline&&!state.unowned){
          try{gone=await absent()}catch{}
          if(changed())return
        }
        if(!gone){
          report('obs_lost','録画状態を確認できません','専用OBSの接続と録画状態を確認してください。')
          return
        }
      }else if(!state.recording){
        lost=0
        if(++idle<2)return
      }else{
        lost=idle=0
        clear('obs_lost')
        if(elapsed===undefined||state.elapsedMs!==elapsed){
          elapsed=state.elapsedMs
          advanced=now()
        }
        if(state.paused||now()-advanced>=15000){
          report('obs_stalled','録画が進んでいません','専用OBSで一時停止やエラーが発生していないか確認してください。')
        }else clear('obs_stalled')
        let bytes
        try{bytes=space()}catch{
          report('disk_error','録画先にアクセスできません','保存先の接続と空き容量を確認してください。')
          return
        }
        clear('disk_error')
        if(bytes<=GiB){
          if(now()<retryAt)return
          report('disk_stop','容量保護のため録画を停止します','空き容量が1 GB以下です。録画の保存結果を確認してください。')
          retryAt=now()+15000
          try{await stop(target)}catch{
            if(current()===target)report('disk_stop_failed','録画停止を確認できません','容量不足です。専用OBSの録画状態を確認してください。')
          }
        }else if(bytes<5*GiB){
          report('disk_warning','録画先の空き容量が少なくなりました','残り5 GB未満です。1 GB以下になると録画を停止します。')
        }else clear('disk_warning','disk_stop','disk_stop_failed')
        return
      }
      report('obs_stopped','録画が途中で止まりました','保存できた範囲を確認します。続ける場合は録画画面から再開してください。')
      await interrupted(target)
    }finally{checking=false}
  }
  return {check,preflight,message:()=>Array.from(issues.values()).at(-1)||''}
}
