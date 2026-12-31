// Compare in-game nameplates, handwritten edits and names used in questions.
const fighters = new Map(Object.entries({
  アキ:'AKI', ブランカ:'BLANKA', キャミィ:'CAMMY', キャミー:'CAMMY', 春麗:'CHUNLI',
  チュンリー:'CHUNLI', ヴァイパー:'CVIPER', Cヴァイパー:'CVIPER', バイパー:'CVIPER',
  ディージェイ:'DEEJAY', ダルシム:'DHALSIM', エド:'ED', エレナ:'ELENA',
  ガイル:'GUILE', ジェイミー:'JAMIE', ジェイピー:'JP', ジュリ:'JURI',
  ケン:'KEN', キンバリー:'KIMBERLY', リリー:'LILY', ルーク:'LUKE', 舞:'MAI',
  不知火舞:'MAI', マノン:'MANON', ベガ:'MBISON', VEGA:'MBISON', ラシード:'RASHID',
  リュウ:'RYU', サガット:'SAGAT', テリー:'TERRY', イングリッド:'INGRID',
  本田:'EHONDA', E本田:'EHONDA', エドモンド本田:'EHONDA', HONDA:'EHONDA', 豪鬼:'AKUMA', GOUKI:'AKUMA',
  ザンギエフ:'ZANGIEF', マリーザ:'MARISA', アレックス:'ALEX', アルジュン:'ARJUN',
  ヤスミン:'YASMINE', YASMIN:'YASMINE'
}))
const roster = new Set(fighters.values())
// Prefer the first Japanese spelling for each character. JP is shorter as-is.
const labels = new Map([['JP','JP']])
for (const [name,key] of fighters) {
  if (!labels.has(key)) labels.set(key,name)
}

export function normalize(name) {
  const key = String(name ?? '').normalize('NFKC').toUpperCase().replace(/[\s._\-・]/gu, '')
  if (/^(?:\?+|不明|未確定|未判定|UNKNOWN|—|–)$/.test(key)) return ''
  return fighters.get(key) ?? key
}

export function recognized(name) {
  return roster.has(normalize(name))
}

export function fighterLabel(name) {
  return labels.get(normalize(name)) ?? '不明'
}

// Only an explicitly supplied character can suggest a side. Never turn a
// suggestion into a stored side, a search hit or a win/loss.
export function sideHint({side,p1,p2}, self) {
  const a=normalize(p1), b=normalize(p2), target=normalize(self)
  if (side || !roster.has(a) || !roster.has(b) || a === b) return 0
  return a === target ? 1 : b === target ? 2 : 0
}

export function historyPlayerDetail({opponent,rank}) {
  return [opponent,/^MASTER$/i.test(rank?.trim())?'':rank].filter(Boolean).join(' · ')
}

export function opponentLabel(m) {
  const side = m.side
  const left = fighterLabel(m.p1)
  const right = fighterLabel(m.p2)
  if (side === 1) return right
  if (side === 2 || left === right) return left
  return left + ' vs ' + right
}

// Never add timestamps for missing rounds in a partial recording.
export function roundNumber(m,index) {
  return index+([2,3].includes(m.firstRound)&&m.firstRound+m.rounds?.length===4 ? m.firstRound : 1)
}

// Results are player-relative. Infer the score only for a standard best of three.
export function matchScore(m) {
  const {result,rounds}=m
  if (result === 'draw') return '引分'
  if (result !== 'win' && result !== 'loss') return ''
  const won = result === 'win'
  const count=Array.isArray(rounds)?roundNumber(m,rounds.length-1):0
  if (count!==2 && count!==3) return won ? '勝' : '負'
  const loserScore = count - 2
  return won ? `2-${loserScore}勝` : `${loserScore}-2負`
}

// Rate is based on decided games only, including those without a full score.
export function recordStats(matches) {
  let wins=0,losses=0,draws=0
  for(const {result} of matches){
    if(result==='win')wins++
    else if(result==='loss')losses++
    else if(result==='draw')draws++
  }
  const decided=wins+losses
  return {wins,losses,draws,unknown:matches.length-decided-draws,
    rate:decided?Math.round(wins*100/decided):null}
}
