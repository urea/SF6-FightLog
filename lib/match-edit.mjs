import {normalize} from './library.mjs'
import {correctedWinner} from './detect-result.mjs'

const fields=new Set(['startMs','endMs','rounds','roundWinners','p1','p2','side','result','opponent','mr','rank'])

function revise(m,changes){
  if(!changes||typeof changes!=='object'||Array.isArray(changes)||!Object.keys(changes).length||
     Object.keys(changes).some(k=>!fields.has(k)))throw Error('試合情報の変更項目を確認してください')
  const next={...m,...changes}
  if(next.startMs!==m.startMs||next.endMs!==m.endMs||'rounds' in changes)delete next.firstRound
  if('side' in changes&&![0,1,2].includes(next.side))throw Error('自分側は1、2、不明なら0を指定してください')
  if('result' in changes){
    if(!['win','loss','draw',''].includes(next.result))throw Error('勝敗を確認してください')
    next.manualResult=correctedWinner(next.side,next.result)
  }else if('roundWinners' in changes){
    delete next.manualResult
  }else if(!m.roundWinners&&m.manualResult===undefined&&m.side!==next.side&&m.result){
    // Old recordings have only the player-relative result. Preserve it even
    // when the edit temporarily clears the player's side.
    next.manualResult=correctedWinner(m.side,m.result)
  }
  if(m.ocrFields){
    next.ocrFields=m.ocrFields.filter(key=>{
      if(key in changes)return false
      if(m.side===next.side)return true
      next[key]=''
      return false
    })
  }
  if('rounds' in changes){
    if(!Array.isArray(next.rounds)||next.rounds.some(t=>!Number.isSafeInteger(t)||t<next.startMs||t>=next.endMs))
      throw Error('ラウンド開始位置を試合区間内のミリ秒で指定してください')
    // R1 is implicit when only the later markers are entered. Bind any
    // matching winners before normalize() sorts and clips the round list.
    if(!next.rounds.includes(next.startMs)&&
       (!('roundWinners' in changes)||next.roundWinners?.length===next.rounds.length+1))
      next.rounds=[next.startMs,...next.rounds]
    if(next.roundWinners&&!('roundWinners' in changes)){
      const winners=new Map(m.rounds.map((t,i)=>[t,m.roundWinners[i]]))
      next.roundWinners=next.rounds.map(t=>winners.get(t)??0)
    }
  }else if(m.startMs!==next.startMs){
    // The old start was R1, not an additional round when moving the start earlier.
    next.rounds=[next.startMs,...(m.rounds??[]).filter(t=>t!==m.startMs)]
    if(m.roundWinners&&!('roundWinners' in changes)){
      // Moving past an entire round does not transfer its KO to the new start.
      if(m.rounds.length>1&&next.startMs>=m.rounds[1]){
        next.rounds=m.rounds.slice(1)
        next.roundWinners=m.roundWinners.slice(1)
      }
    }
  }
  return next
}

function resetResult(m){
  const copy={...m,result:''}
  delete copy.manualResult
  delete copy.roundWinners
  delete copy.firstRound
  return copy
}

export function editMatches(record,op){
  const matches=record.matches.slice()
  if(op?.type==='add'){
    matches.push(revise({},op.changes))
  }else{
    const i=matches.findIndex(m=>m.id===op?.matchId)
    if(!op?.matchId||i<0)throw Error('対象の試合IDを確認してください')
    const m=matches[i]
    switch(op.type){
      case 'update':
        matches[i]=revise(m,op.changes)
        break
      case 'split':
        if(!Number.isSafeInteger(op.timeMs)||op.timeMs<=m.startMs||op.timeMs>=m.endMs)
          throw Error('試合の途中に分割位置を指定してください')
        // normalize retains round markers inside each half and assigns the new ID.
        matches.splice(i,1,{...resetResult(m),endMs:op.timeMs},
          {...resetResult(m),id:undefined,startMs:op.timeMs})
        break
      case 'merge': {
        const next=matches[i+1]
        if(!next||next.id!==op.nextId)throw Error('結合先には直後の試合IDを指定してください')
        matches.splice(i,2,{...resetResult(m),endMs:next.endMs,rounds:[...m.rounds,...next.rounds]})
        break
      }
      case 'remove':
        matches.splice(i,1)
        break
      default: throw Error('試合の編集操作を確認してください')
    }
  }
  return normalize(matches,record.durationMs)
}
