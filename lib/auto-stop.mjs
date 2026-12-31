import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'
const exec=promisify(execFile)

// Ask Windows only on initial lookup, process exit and final confirmation.
// Signal zero checks the cached PID without sending a signal.
export function gameProbe(){
  let pid=0,session=''
  const probe=async()=>{
    if(pid){
      try{process.kill(pid,0);return true}catch{pid=0}
    }
    const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
    const command="$ErrorActionPreference='Stop'; $games=[System.Diagnostics.Process]::GetProcessesByName('StreetFighter6'); if($games.Count){$stamp=0; try{$stamp=$games[0].StartTime.ToUniversalTime().Ticks}catch{}; '{0}-{1}' -f $games[0].Id,$stamp}else{'0-0'}"
    const {stdout}=await exec(exe,['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:5000})
    const found=/^(\d+)-(\d+)$/.exec(stdout.trim())
    if(!found)throw Error('SF6のプロセス確認に失敗しました')
    pid=Number(found[1])
    session=pid?found[0]:''
    return pid>0
  }
  probe.session=()=>session
  return probe
}
export function exitWatcher({current,stop,probe=gameProbe(),now=()=>performance.now()}){
  let id='',deadline=0,checking=false
  return async()=>{
    if(checking)return
    const target=current()
    if(id!==target){id=target;deadline=0}
    if(!target||(deadline&&now()<deadline))return
    checking=true
    try{
      const running=await probe()
      if(current()!==target||running){deadline=0;return}
      if(!deadline){deadline=now()+5000;return}
      deadline=0
      await stop(target)
    }catch(error){
      deadline=0
      throw error
    }finally{checking=false}
  }
}
