// Round winners use screen positions. Only the match result uses the player's
// perspective. A missing KO, a timeout or a truncated match need not decide it.
export function resultForSide(side, roundWinners, manualResult, firstRound=1) {
  if (['win','loss','draw',''].includes(manualResult)) return manualResult
  if (side !== 1 && side !== 2) return ''
  let winner = manualResult
  if (winner !== 1 && winner !== 2) {
    if (!Array.isArray(roundWinners)) return ''
    if ([2,3].includes(firstRound) && firstRound+roundWinners.length===4) {
      // The HUD established 1-1 before the last KO, not the order of
      // unseen rounds. A partial recording alone never sets firstRound.
      winner=roundWinners.at(-1)
    } else {
      if (![2,3].includes(roundWinners.length)) return ''
      const [a,b,c] = roundWinners
      // Two already confirmed victories should have ended a best-of-three.
      if (a && a === b && roundWinners.length === 3) return ''
      winner = a && a === b ? a : c && (a === c || b === c) ? c : 0
    }
  }
  return winner===1||winner===2 ? side === winner ? 'win' : 'loss' : ''
}

// Preserve a person's correction across side changes (including a temporary
// reset to unknown). Draws and explicitly cleared results are valid edits.
export function correctedWinner(side, result) {
  if ((side === 1 || side === 2) && (result === 'win' || result === 'loss'))
    return result === 'win' ? side : 3 - side
  return result
}
