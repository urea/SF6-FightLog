import {parseArgs} from 'node:util'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {saveMatchEdit} from './edit-match.mjs'
import {matchScore} from '../web/fighters.js'

const usage=[
  'FightLogを起動し、録画と試合を番号で確認します。',
  '  node scripts/correct.mjs',
  '  node scripts/correct.mjs <録画ID>',
  '  node scripts/correct.mjs <録画ID> 2 --side 2 --result loss',
  '  node scripts/correct.mjs <録画ID> 2 --opponent 名前 --mr 1500 --rank MASTER',
  '  node scripts/correct.mjs <録画ID> 2 --start 1:08.25 --end 2:36 --rounds 1:08.25,1:54 --winners 1,2',
  '  node scripts/correct.mjs <録画ID> add --start 3:20 --end 5:00 --p1 本田 --p2 ケン --side 1',
  '  node scripts/correct.mjs <録画ID> 2 --split 1:15',
  '  node scripts/correct.mjs <録画ID> 2 --merge',
  '  node scripts/correct.mjs <録画ID> 2 --remove',
  '時刻は録画の先頭から。m:ss.fff、h:mm:ss.fff、またはミリ秒で指定します。',
  'side・winners は1Pが1、2Pが2、不明なら0。result は win / loss / draw / unknown。',
  '文字情報のクリアは「-」。--merge は次の試合と結合。--remove は試合の区切りだけ削除。',
  '変更内容を確認して、同じコマンドの末尾に --save を付けると保存します。'
].join('\n')
function number(s){
  if(!/^\d+$/.test(s)||!Number.isSafeInteger(+s))throw Error('番号か時刻を確認してください')
  return +s
}
export function timestamp(s){
  if(!s.includes(':'))return number(s)
  const match=/^(?:(\d+):)?(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(s)
  if(!match||match[1]&&+match[2]>=60)throw Error('時刻の形式を確認してください')
  const value=(Number(match[1]||0)*3600+Number(match[2])*60+Number(match[3]))*1000+Number((match[4]||'').padEnd(3,'0'))
  if(!Number.isSafeInteger(value))throw Error('時刻の範囲を確認してください')
  return value
}
const parseOptions=Object.fromEntries([
  ...['side','result','p1','p2','opponent','mr','rank','start','end','rounds','winners','split'].map(k=>[k,{type:'string'}]),
  ...['save','merge','remove','help'].map(k=>[k,{type:'boolean'}])
])
export function operation(matches,target,values){
  const {save,help,split,merge,remove,...changes}=values
  const count=[split!==undefined,merge,remove].filter(Boolean).length
  if(count>1||count&&(target==='add'||Object.keys(changes).length))throw Error('分割・結合・削除は1操作ずつ指定してください')
  const index=target==='add'?-1:number(target)-1
  if(target!=='add'&&!matches[index])throw Error('試合番号を確認してください')
  const matchId=matches[index]?.id
  if(split!==undefined)return {type:'split',matchId,timeMs:timestamp(split)}
  if(merge)return {type:'merge',matchId,nextId:matches[index+1]?.id}
  if(remove)return {type:'remove',matchId}
  for(const key of ['start','end'])if(key in changes){
    changes[key+'Ms']=timestamp(changes[key]);delete changes[key]
  }
  if('side' in changes)changes.side=number(changes.side)
  if('rounds' in changes)changes.rounds=changes.rounds.split(',').map(timestamp)
  if('winners' in changes){
    changes.roundWinners=changes.winners.split(',').map(number)
    delete changes.winners
  }
  if(changes.result==='unknown')changes.result=''
  for(const k of ['p1','p2','rank','opponent','mr'])if(changes[k]==='-')changes[k]=''
  if(changes.mr&&!/^\d{1,4}$/.test(changes.mr))throw Error('MRは数字で指定してください')
  return {type:target==='add'?'add':'update',matchId,changes}
}
import {pcOrigin as origin,portable,verifyServer} from '../lib/desktop.mjs'
const describe=matches=>matches.map((m,i)=>[i+1,m.startMs+'〜'+m.endMs+'ms',m.p1||'1P','対',m.p2||'2P',
  m.side?'自分 '+m.side+'P':'側未確定',matchScore(m)||'未確定',m.opponent,m.rank,m.mr?m.mr+'MR':'',
  (m.firstRound?'R'+m.firstRound+'から ':'ラウンド ')+m.rounds.join(','),m.roundWinners?'勝者 '+m.roundWinners.join(','):''].filter(Boolean).join('　')).join('\n')
export async function correct(args,send=fetch){
  const {positionals,values}=parseArgs({args,options:parseOptions,allowPositionals:true})
  const [id,target]=positionals
  if(values.help)return usage
  if(portable&&send===fetch)await verifyServer()
  if(positionals.length>2||id&&!/^[\w-]{1,80}$/.test(id)||!target&&Object.keys(values).length)throw Error(usage)
  async function get(endpoint){
    const response=await send(origin+endpoint,{redirect:'error',signal:AbortSignal.timeout(10000)})
    if(!response.ok)throw Error('FightLogで対象の録画を確認してください')
    return response.json()
  }
  if(!id){
    const list=await get('/api/list')
    return (list.map(r=>[r.id,new Date(r.startedAt).toLocaleString('ja-JP'),r.label,r.matches.length+'試合'].join('　')).join('\n')||'録画がありません')+'\n\n'+usage
  }
  const record=await get('/api/detail?id='+id)
  if(record.id!==id||record.status!=='ready')throw Error('整理が終わった録画を指定してください')
  if(!target)return describe(record.matches)||'登録済みの試合はありません'
  const op=operation(record.matches,target,values)
  const outcome=await saveMatchEdit(id,op,{send,preview:!values.save,expectedRevision:record.revision})
  return (outcome.saved?'保存しました':values.save?'変更はありません':'確認用です。保存には末尾に --save を付けてください')+'\n'+describe(outcome.matches)
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(await correct(process.argv.slice(2)))}
  catch(e){console.error(e.cause?.code==='ECONNREFUSED'?'先に start.cmd でFightLogを起動してください':e.message);process.exitCode=1}
}
