import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import {isIPv4} from 'node:net'
import {networkInterfaces} from 'node:os'
import {randomBytes} from 'node:crypto'
import {writeJSON} from './library.mjs'

const secret=()=>randomBytes(24).toString('hex')
const readable=new Set(['/','/mark.svg','/style.css','/app.js','/fighters.js','/timeline.js','/combo.js','/search.js','/playlist.js','/sharing.js',
  '/api/init','/api/list','/api/history','/api/detail','/api/timeline','/video','/poster','/thumb'])
const validId=s=>typeof s==='string'&&/^[a-f0-9]{8}$/.test(s)
const addressMask=address=>address.split('.').reduce((n,v)=>(n<<8)|+v,0)
export function privateAddress(ip){
  if(!isIPv4(ip))return false
  const [a,b]=ip.split('.').map(Number)
  return a===10||(a===192&&b===168)||(a===172&&b>=16&&b<=31)
}
export function sameSubnet(network,ip){
  return isIPv4(ip)&&isIPv4(network.netmask)&&!!addressMask(network.netmask)&&
    (addressMask(network.address)&addressMask(network.netmask))===(addressMask(ip)&addressMask(network.netmask))
}
export function candidates(interfaces=networkInterfaces()){
  return Object.entries(interfaces).flatMap(([name,items])=>items.flatMap(({address,netmask,internal})=>
    !internal&&privateAddress(address)&&isIPv4(netmask)&&addressMask(netmask)?[{name,address,netmask}]:[]))
}
export const canWatch=r=>r.durationMs>0&&(['ready','indexing'].includes(r.status)||
  ['recording','preparing'].includes(r.status)&&r.liveParts?.length>0&&r.matches?.every(m=>r.liveParts.some(p=>p.id===m.id)))
export function mobileSpot(file,device){
  if(!fs.existsSync(file))throw Error('スマホで選択中の録画はありません')
  const {positions,pid}=JSON.parse(fs.readFileSync(file,'utf8'))
  if(pid)try{process.kill(pid,0)}catch{throw Error('スマホ視聴のサーバーが終了しました')}
  const spots=positions.filter(p=>validId(p.device)&&p.id&&Date.now()<p.expires)
  if(device&&!validId(device))throw Error('端末IDを確認してください')
  if(!device&&spots.length>1)throw Error('スマホの選択が複数あります。--device に端末IDを指定してください '+spots.map(p=>p.device).join(' / '))
  const spot=spots.find(p=>!device||p.device===device)
  if(!spot)throw Error('指定のスマホで選択中の録画はありません')
  return spot
}

// LAN access is controlled by the listening interface and share switch.
// Browser IDs separate playback positions only. No cookie is needed to read.
export function sharing({serve,lib,file,interfaces=candidates,now=Date.now,wall=Date.now,localTest=false}){
  let server,network,origin='',timer,starting=false,lastSeen=0
  const tickets=new Map(),streams=new Map()
  const idleMs=15*60*1000
  function saveSpots(){
    const positions=[]
    for(const item of tickets.values())if(item.spot)
      positions.push({...item.spot,device:item.id,expires:item.expires,origin})
    if(positions.length||fs.existsSync(file)){
      fs.mkdirSync(path.dirname(file),{recursive:true})
      writeJSON(file,{pid:process.pid,positions})
    }
  }
  function sweep(){
    let changed=false
    for(const item of tickets.values())if(item.expires<=now()){
      tickets.delete(item.token)
      if(item.spot)changed=true
    }
    if(changed)saveSpots()
  }
  function status(){
    sweep()
    const devices=[...tickets.values()].map(({id,ip})=>({id,ip}))
    return {interfaces:interfaces().map(({address,name})=>({address,name})),origin,devices,access:'lan'}
  }
  function position(item,data){
    if(!item||tickets.get(item.token)!==item||item.expires<=now())throw Error('スマホの画面を再読み込みしてください')
    const {id,timeMs,paused,owner}=data
    if(typeof owner!=='string'||!/^[\w-]{1,80}$/.test(owner))throw Error('端末の画面を確認してください')
    if(!id){
      if(item.spot?.owner!==owner)return {}
      item.spot=null
    }else{
      const r=lib.read(id)
      if(!canWatch(r)||!Number.isSafeInteger(timeMs)||timeMs<0||timeMs>r.durationMs)throw Error('再生位置が不正です')
      const match=r.matches.find(m=>m.startMs<=timeMs&&timeMs<m.endMs)
      item.spot={id,timeMs,paused:paused===true,matchId:match?.id??'',owner,updatedAt:new Date(now()).toISOString(),...(r.liveParts||r?.manualTrim&&!r.trim?{source:true}:{})}
    }
    saveSpots()
    return {}
  }
  function identify(req,res,ip){
    const cookie=req.headers.cookie?.match(/(?:^|;\s*)flView=([a-f0-9]{48})(?:;|$)/)?.[1]
    let item=tickets.get(req.headers['x-fightlog']||cookie)
    if(!item||item.ip!==ip){
      if(tickets.size>=128){
        const oldest=[...tickets.values()].sort((a,b)=>a.expires-b.expires)[0]
        tickets.delete(oldest.token)
        if(oldest.spot)saveSpots()
      }
      item={ip,id:randomBytes(4).toString('hex'),token:secret()}
      tickets.set(item.token,item)
    }
    item.expires=now()+idleMs
    if(cookie!==item.token)res.setHeader('Set-Cookie','flView='+item.token+'; HttpOnly; SameSite=Strict; Path=/api/init')
    if(item.spot&&(!item.savedUntil||item.expires-item.savedUntil>=60000)){
      saveSpots()
      item.savedUntil=item.expires
    }
    return item
  }
  async function handle(req,res){
    const ip=req.socket.remoteAddress
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    function send(data={},status=200,type='application/json'){
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8'})
      res.end(typeof data==='string'?data:JSON.stringify(data))
    }
    if(!origin||!network||wall()-lastSeen>30000||!sameSubnet(network,ip)||(!localTest&&!privateAddress(ip))||
        'http://'+req.headers.host!==origin||req.headers.origin&&req.headers.origin!==origin)return send({},403)
    const url=new URL(req.url,origin),p=url.pathname
    const get=req.method==='GET'||req.method==='HEAD'
    if(url.origin!==origin||(!get&&(req.method!=='POST'||req.headers.origin!==origin))||
       (p!=='/'&&req.headers['sec-fetch-site']==='cross-site'))return send({},403)
    sweep()
    if(get?!readable.has(p):p!=='/api/action')return send({},403)
    let item
    if(!get){
      item=tickets.get(req.headers['x-fightlog'])
      if(!item||item.ip!==ip)return send({},403)
    }else if(p==='/api/init'){
      item=identify(req,res,ip)
    }
    const count=streams.get(ip)||0
    if(count>=40)return send({},429)
    streams.set(ip,count+1)
    res.once('close',()=>{
      const left=(streams.get(ip)||1)-1
      if(left)streams.set(ip,left)
      else streams.delete(ip)
    })
    return serve(req,res,{origin,token:item?.token,device:item?.id,current:data=>position(item,data)})
  }
  function disable(){
    if(starting)throw Error('共有の準備中です')
    clearInterval(timer)
    const old=server
    origin='';server=network=null
    tickets.clear();streams.clear()
    if(old){old.close();old.closeAllConnections();saveSpots()}
    return status()
  }
  async function enable(address,port=0){
    if(starting||server)throw Error('共有中です')
    const selected=interfaces().find(i=>i.address===address)
    if(!selected||!(localTest?address==='127.0.0.1':privateAddress(address)))throw Error('共有する自宅のネットワークを選んでください')
    starting=true
    const listener=http.createServer((req,res)=>handle(req,res).catch(()=>res.destroy()))
    listener.requestTimeout=15000
    listener.headersTimeout=10000
    listener.maxConnections=80
    try{
      await new Promise((resolve,reject)=>{
        listener.once('error',reject)
        listener.listen(port,address,()=>{listener.removeListener('error',reject);resolve()})
      })
      network=selected
      server=listener
      origin='http://'+address+':'+server.address().port
      saveSpots()
      lastSeen=wall()
      timer=setInterval(()=>{
        try{
          if(wall()-lastSeen>30000||!interfaces().some(i=>i.address===address&&i.netmask===network.netmask&&i.name===network.name))disable()
          else {lastSeen=wall();sweep()}
        }catch{if(server)disable()}
      },3000)
      timer.unref()
      listener.on('error',()=>{if(server===listener)disable()})
      return status()
    }catch(e){
      clearInterval(timer)
      listener.close()
      origin='';server=network=null
      throw e
    }finally{starting=false}
  }
  function forget(id){
    let changed=false
    for(const item of tickets.values())if(item.spot?.id===id){item.spot=null;changed=true}
    if(changed)saveSpots()
  }
  return {status,enable,disable,forget}
}
