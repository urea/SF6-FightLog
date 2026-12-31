// PC only. Actions use the same authenticated local endpoint as recording.
export function maintenanceControls({act,attempt,el,button,$,put,visible,notify,paintSettings,refreshList,init,reset,confirmAction}){
  const panel=$('settings')
  let report=null
  async function load(){
    const info=await act('maintenance')
    put('version','FightLog '+info.version+(info.desktop?'':' · 開発版'))
    put('recordPath',info.location)
    visible('installedTools',info.desktop)
    put('updateMessage',info.updateMessage||'')
    visible('updateMessage',info.desktop&&!!info.updateMessage)
    put('maintenanceHint',info.issues.length?'録画情報の要確認 '+info.issues.length+'件':'')
    put('incidentCount',info.events.length+'件')
    const history=$('incidents').querySelector('div')
    history.replaceChildren(...info.events.map(e=>el('p',new Date(e.at).toLocaleString('ja-JP')+'　'+e.message)))
    if(!info.events.length)history.append(el('p','記録された異常はありません。'))
    const errors=$('storageIssues')
    errors.replaceChildren()
    for(const issue of info.issues){
      const row=el('div','')
      row.append(el('span',issue.id+'　'+issue.problem))
      if(issue.repairable){
        const label=issue.source==='backup'?'予備コピーから復元':'動画から再解析'
        row.append(button(label,()=>confirmAction(label,issue.id+'\n'+issue.problem+'\n元の動画と読み取れなかった管理ファイルは残します。',label,async()=>{
          await act('repair',{id:issue.id,source:issue.source})
          await Promise.all([load(),refreshList()])
          notify('録画情報を復旧しました。')
        })))
      }
      errors.append(row)
    }
    paintSettings()
  }
  panel.addEventListener('toggle',()=>{if(panel.open)attempt(load)})
  for(const btn of panel.querySelectorAll('[data-folder]')){
    btn.disabled=init.sandbox
    btn.onclick=()=>attempt(()=>act('openFolder',{kind:btn.dataset.folder}))
  }
  $('resetPrefs').onclick=()=>confirmAction('録画設定を初期化しますか？',
    '自動録画とログイン時の起動をオフ、Windows通知をオンにします。画質は標準、エンコーダは現在のOBS設定に戻ります。\n自動削除の設定・保護状態・録画先・動画・相談記録・個人ファイルは変更しません。',
    '初期化',async()=>{
      const result=await act('resetSettings')
      reset(result)
      visible('codecResult',false)
      notify('録画設定を初期化しました。')
    })
  $('systemCheck').onclick=()=>attempt(async()=>{
    $('systemCheck').dataset.busy='1'
    paintSettings()
    visible('downloadReport',false)
    put('checkResult','OBSの設定、動画処理、文字認識などを確認しています。')
    try{
      report=await act('supportReport')
      const errors=report.checks.filter(c=>!c.ok)
      const result=errors.length?errors.map(c=>c.key+'　'+(c.fix||'要確認')).join('\n'):
        '環境診断の全項目を確認しました。映像とゲーム音は実際の録画で確認してください。'
      put('checkResult',result+'\n診断結果にはバージョン・検査結果・直近の障害履歴を含みます。外部には送信しません。')
      visible('downloadReport',true)
    }catch(e){put('checkResult',e.message)}
    finally{delete $('systemCheck').dataset.busy;paintSettings()}
  })
  $('downloadReport').onclick=()=>{
    if(!report)return
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
    link.download='FightLog-diagnosis.json'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  }
  return load()
}

// Personal JS has the same permissions as the PC UI. Only opt in to an exact
// snapshot, never a filename. Loading it cannot block normal application setup.
export async function personalControls({$,put,visible,notify,init,safeMode},browser=window,load=url=>import(url)){
  if(!init.desktopPid||init.mobile||!init.personal)return
  const {revision,error}=init.personal
  visible('personalOptions',true)
  const enabled=$('personalScripts')
  const status=text=>put('personalStatus',text)
  if(error||!/^[a-f0-9]{64}$/.test(revision)){
    visible('personalLabel',false)
    status(error||'個人用JSを読み込めません。')
    return
  }
  const key='fightlog.approvedScripts'
  const unavailable=()=>{
    enabled.disabled=true
    status('ブラウザに設定を保存できません。個人用JSを使うにはサイトデータの保存を許可してください。')
  }
  try{enabled.checked=browser.localStorage.getItem(key)===revision}catch{return unavailable()}
  enabled.onchange=()=>{
    try{
      if(enabled.checked)browser.localStorage.setItem(key,revision)
      else browser.localStorage.removeItem(key)
      status(safeMode?'通常のURLで開き直すと反映されます。':'ページを再読み込みすると反映されます。')
    }catch{unavailable()}
  }
  if(safeMode){
    enabled.disabled=!enabled.checked
    status('セーフモードでは個人用のCSSとJSを読み込みません。')
    return
  }
  status('録画操作や相談記録にアクセスできます。信頼できるコードだけを有効にしてください。変更後は再度確認が必要です。')
  if(!enabled.checked)return
  try{await load('/personal/'+revision+'/custom.js')}
  catch{
    enabled.checked=false
    try{if(browser.localStorage.getItem(key)===revision)browser.localStorage.removeItem(key)}catch{}
    const problem='個人用JSの読み込みに失敗しました。再読み込みすると無効になります。'
    status(problem)
    notify(problem)
  }
}
