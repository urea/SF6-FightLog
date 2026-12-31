export function sharingControls({act,attempt,el,$,put,visible}){
  let view,requesting=false,qrFor=''
  const panel=$('settings'),list=$('devices'),select=$('network'),toggle=$('sharingSwitch')
  const action=(mode,detail)=>act('sharing',{mode,...detail})
  function draw(s){
    const on=!!s.origin,direct=s.access==='lan'
    if(!view||JSON.stringify(s.interfaces)!==JSON.stringify(view.interfaces)){
      const value=select.value
      select.replaceChildren(...s.interfaces.map(n=>new Option(n.name+' · '+n.address,n.address)))
      if(s.interfaces.length>1)select.prepend(new Option('自宅のネットワークを選択',''))
      if(s.interfaces.length>1||s.interfaces.some(n=>n.address===value))select.value=value
    }
    select.hidden=on||!direct||!s.interfaces.length
    toggle.disabled=!on&&(!direct||!select.value)
    toggle.textContent=on?'共有を停止':'共有を開始'
    const url=direct&&on?s.origin+'/':''
    put('lanUrl',url)
    put('lanSummary',on?'共有中':'オフ')
    put('lanHint',!direct?'URLだけで視聴するには、録画・保存処理の完了後にFightLogサーバーを再起動してください。':
      on?'同じ自宅ネットワークでこのURLを開くと、録画と相談記録を閲覧できます。共有を停止すると全端末の接続が切れます。':
      !s.interfaces.length?'自宅ネットワークのIPv4アドレスを確認できません。':
      '同じネットワークでURLを知っている人は誰でも録画と相談記録を閲覧できます。通信は暗号化されないため、自宅でご利用ください。')
    if(!view||url!==qrFor||JSON.stringify(view.devices)!==JSON.stringify(s.devices)){
      const devices=url?s.devices:[]
      list.replaceChildren(...devices.map(d=>el('span',d.ip+' · 端末 '+d.id,'mono')))
      if(devices.length)list.prepend(el('span','最近のアクセス','muted'))
    }
    if(url!==qrFor){
      qrFor=url
      visible('localQr',false)
      if(url)action('qr').then(({qr})=>{
        if(qr&&qrFor===url){$('localQr').src=qr;visible('localQr',true)}
      }).catch(()=>{})
    }
    view=s
  }
  async function update(mode='status',data={}){
    if(requesting&&mode==='status')return
    const id=requesting=Symbol()
    try{
      const s=await action(mode,data)
      if(requesting===id)draw(s)
    }finally{if(requesting===id)requesting=false}
  }
  select.onchange=()=>{toggle.disabled=view?.access!=='lan'||!select.value}
  toggle.onclick=()=>attempt(async()=>{
    toggle.disabled=true
    try{await update(view?.origin?'off':'on',{address:select.value})}
    finally{if(view)toggle.disabled=!view.origin&&(view.access!=='lan'||!select.value)}
  })
  panel.addEventListener('toggle',()=>{if(panel.open)attempt(()=>update())})
  setInterval(()=>{if(panel.open&&!$('record').hidden)attempt(()=>update())},2400)
  attempt(()=>update())
}
