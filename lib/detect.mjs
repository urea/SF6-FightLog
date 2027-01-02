// Square-pixel 16:9, SF6 まねもん HUD, best of 3 rounds.
// Keep the menu / intro / results in the original video, not in the round index.
import { spawn } from 'node:child_process'
import { setPriority, constants } from 'node:os'
import { labelConfidence, looksLikeJP } from './detect-labels.mjs'
import { readNames } from './detect-names.mjs'
import { resultForSide } from './detect-result.mjs'
import { hudFilter, frameSize as SIZE, textSamples } from './detect-hud.mjs'

const WIDTH = 1600, PERIOD = 500

// Coordinates and bar colours measured in sf6-combo-capture/hud.mjs.
// Read inwards to outwards. The empty part and damage trail must account
// for most of the pixels outside the contiguous health segment.
function bar(rgb, y, x, step) {
  let valid = 0, fill = 0, disconnected = 0
  const n = 144
  for (let i = 0; i < n; i++) {
    const k = (y * WIDTH + x + i * step) * 3
    const r = rgb[k], g = rgb[k + 1], b = rgb[k + 2]
    const hp = r >= 194 && g >= 143 && b < 147 && g - b > 66 && r - b > 89
    const blue = r < 105 && g < 145 && b > 100 && b > g + 44 && b > r + 50
    const red = r >= 150 && r > g + 50 && r > b + 45 && b <= 135
    if (hp || red || blue) valid++
    if (hp) {
      if (i - fill <= 3) fill = i + 1
      else disconnected++
    }
  }
  // A jumping fighter can hide the inner end of a full bar. If most of
  // the bar is still yellow beyond a gap, try another row instead of a KO.
  return valid >= n * .85 && disconnected < n / 2 ? fill / n : null
}

// Reject solid screens: the middle (clock) must interrupt the bands.
export function readBars(rgb,includeEmpty=false) {
  let emptyRows=0
  for (const dy of [0, -2, 2, -5, 5, -9, 9, 13, 17]) {
    const y = 75 + dy
    const left = bar(rgb, y, 734, -4)
    if (left == null) continue
    const right = bar(rgb, y, 865, 4)
    if (right == null) continue
    const empty=left===0 && right===0
    if (empty && !includeEmpty) continue
    let gap = 0
    for (let x = 747; x < 854; x += 2) {
      const k = (y * WIDTH + x) * 3
      if (rgb[k] < 148 && rgb[k + 2] < 110 || Math.abs(rgb[k] - rgb[k + 2]) < 42) gap++
    }
    if (gap < 5) continue
    if (empty) {emptyRows++; continue}
    return {left, right, dy}
  }
  // Never treat two empty bars as evidence of a new round. The tracker
  // may need them to decide a KO when one player had subpixel health.
  return emptyRows>=2 ? {left:0,right:0,dy:0} : null
}

function timerInk(rgb,dy) {
  return (x0,x1,y0,y1)=>{
    let n=0
    for (let y=y0+dy;y<y1+dy;y++) for (let x=x0;x<x1;x++) {
      const i=(y*WIDTH+x)*3
      if (rgb[i+2]-rgb[i]>80 && rgb[i+1]>50 && rgb[i+2]>150) n++
    }
    return n/((x1-x0)*(y1-y0))
  }
}

// An infinity timer interrupts a match. A bright bridge alone can be a timer
// digit, so check both holes, the outline and the space above the symbol.
export function trainingTimer(rgb,dy=0) {
  if (dy>12 || dy< -20) return false
  const cyan=timerInk(rgb,dy)
  return cyan(793,807,60,80)>.93 &&
    cyan(780,790,67,77)<.5 && cyan(810,820,67,77)<.5 &&
    cyan(773,827,58,63)>.85 && cyan(773,827,78,83)>.85 &&
    cyan(757,843,40,48)<.15
}

// Only consulted on a possible refill with no intervening HUD break.
// Look for both digits and the upper loop, right stroke and open lower
// left of each 9. No readable clock means no veto (e.g. a covered HUD).
function clockPastStart(rgb,dy=0) {
  if(!rgb || dy>6 || dy< -20) return false
  const cyan=timerInk(rgb,dy)
  const digits=[758,802]
  if(!digits.every(x=>{
    const ink=cyan(x,x+40,46,89)
    return ink>.3 && ink<.94
  }))return false
  const nine=x=>cyan(x+4,x+11,55,66)>.6 && cyan(x+28,x+36,54,68)>.6 &&
    cyan(x+13,x+27,69,75)>.65 && cyan(x+10,x+19,80,85)<.45
  return !digits.every(nine)
}

function crop(rgb, x, y, width, height) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const k = ((y + Math.floor(i / width)) * WIDTH + x + i % width) * 3
    data[i*4] = rgb[k]
    data[i*4+1] = rgb[k+1]
    data[i*4+2] = rgb[k+2]
    data[i*4+3] = 255
  }
  return {data, width, height}
}

export function youSide(rgb, dy=0) {
  const scores = [177, 1392].map(x => labelConfidence(crop(rgb,x-8,56+dy,47,21), {kind:'match'}))
  return Math.max(...scores) > .77 && Math.abs(scores[0]-scores[1]) > .12
    ? (scores[0] > scores[1] ? 1 : 2) : 0
}

// On the standard best-of-three HUD, an earned round lights the small
// rhombus nearest the timer. Each side can have a different colour. Both
// bright lettering and its darker coloured surround must be present.
export function bothHavePoint(rgb,dy=0) {
  if(!Number.isInteger(dy)||dy < -20||dy>20||rgb.length<WIDTH*96*3)return false
  for(const right of [false,true]){
    let bright=0,shadow=0,coloured=0,border=0
    for(let y=31;y<=43;y++)for(let x=673;x<=698;x++){
      const k=3*((y+dy)*WIDTH+(right?WIDTH-1-x:x))
      const r=rgb[k],g=rgb[k+1],b=rgb[k+2]
      const max=Math.max(r,g,b),min=Math.min(r,g,b)
      if(max-min<50)continue
      if(x<680||x>690||y<33||y>40){
        // An unlit marker over a colourful stage can match the centre,
        // but lacks the dark saturated rim of the illuminated diamond.
        if(max<150&&min<=25)border++
        continue
      }
      coloured++
      if(max>=160)bright++
      if(max<146)shadow++
    }
    if(coloured<70||bright<26||shadow<4||border<36)return false
  }
  return true
}

// Persist state across supers with invisible bars. A short loss of HUD is
// not a new round. Wait for two independent samples of refilled health.
export function roundTracker(previous={}) {
  // Copy the unfinished round only. A failing decode must not advance the
  // tracker used for a retry. Completed rounds are immutable here.
  const rounds = previous.rounds?.slice()??[]
  let current=structuredClone(previous.current)
  let {pending,first,training=0,breakBefore=false}=previous

  function pushRound() {
    if(current?.pointFrames>=3 && current.pointFrames*3>=current.pointSamples*2)
      current.deciding=true
    if (current?.count >= 3) rounds.push(current)
    current = null
  }

  function add(t, hud, rgb) {
    const {left, right, dy=0} = hud
    if (!current) {
      current = {start:t, count:0, lowSamples:0, winner:0, side:0, zeros:0, samples:[0,0,0], shots:[], breakBefore,
        pointFrames:0, pointSamples:0}
      breakBefore=false
    }
    const priorTime = current.last
    current.last = t
    current.count++
    // Read only during live play at the start of this recorded round.
    // An icon lit by the KO itself cannot establish the preceding score.
    if(rgb&&current.count<=12&&left>0&&right>0&&!current.winner){
      current.pointSamples++
      if(bothHavePoint(rgb,dy))current.pointFrames++
    }
    if (rgb && (current.count <= 8 || current.count % 10 === 0 && !current.side)) {
      const side = youSide(rgb,dy)
      if (side && ++current.samples[side] >= 2)
        current.side = current.samples[3-side] >= 2 ? 0 : side
    }
    if (rgb && [3,7,12].includes(current.count)) {
      const shot = textSamples(rgb,dy)
      if (shot) {
        for (const [i,x] of [1,1504].entries()) {
          const letters=crop(rgb,x,23+dy,96,20)
          shot[i].jp=looksLikeJP(letters) || looksLikeJP(letters,205)
        }
        current.shots.push(shot)
      }
    }
    const depleted = left === 0 && right > 0 ? 2 : right === 0 && left > 0 ? 1 : 0
    if (depleted) {
      current.zeros = current.previous === depleted ? current.zeros + 1 : 1
      // A subpixel sliver can look empty for several seconds. A player
      // who keeps taking damage during that time has not yet won.
      const hp=Math.max(left,right)
      // A single unreadable sample (hit flash, shake) breaks the count of
      // consecutive zero frames, but not a proven counterattack. Retain
      // that evidence only for the same side and a non-refilling bar.
      const resume=current.visible?.continued&&current.visible.side===depleted&&
        t-priorTime<=PERIOD*2+100&&hp<=current.visible.low+1/144
      if(current.zeros===1&&!resume)current.visible={side:depleted,start:t,initial:hp,low:hp,drops:0}
      const visible=current.visible
      visible.empty=0
      if(visible.low-hp>=1.9/144){
        visible.low=hp
        visible.drops++
      }
      if(t-visible.start>=1500 && visible.drops>=2 && visible.initial-hp>=.04)
        visible.continued=true
      // A surviving sliver of HP is valid. Require one more sample when it is
      // only one or two pixels wide to guard against a transient bar artifact.
      if(visible.continued)current.winner=0
      else if (current.zeros >= (hp>.02 ? 2 : 3)) current.winner = depleted
    } else {
      current.zeros = 0
      current.visible=null
      if (Math.min(left,right) > 0) current.winner = 0
    }
    current.previous = depleted
    if(Math.min(left,right) < .89) current.lowSamples++
  }

  return {
    observe(t, hud, rgb) {
      if (hud && rgb && (trainingTimer(rgb) || hud.dy && trainingTimer(rgb,hud.dy))) {
        first = pending = null
        if (++training === 2) {
          pushRound()
          breakBefore=true
        }
        return
      }
      if(hud && hud.left===0 && hud.right===0){
        first=pending=null
        const v=current?.visible
        // A double empty reading by itself could be a double KO or a
        // transition. Only resolve it after evidence of continued play.
        if(v?.continued && v.low<=.08 && t-current.last<=1000){
          current.last=t
          if(++v.empty>=2)current.winner=3-v.side
        }
        return
      }
      if (!hud) {
        first = pending = null
        if (current) {
          current.zeros=0
          if(current.visible)current.visible.empty=0
        }
        return
      }
      training=0
      if (current && t-current.last > 22_000) pushRound()
      if (!current) {
        if (!first) { first = {t,hud}; return }
        add(first.t,first.hud)
        first = null
      }
      const full = Math.min(hud.left,hud.right) >= .96
      // Ignore an isolated dip at any time, as well as FIGHT occlusions.
      // A real break can still separate rounds with a missed KO.
      const continuous = t-current.last < 1500
      if (full && continuous && !current.winner && (current.lowSamples===1 || t-current.start<5000))
        current.lowSamples=0
      if (current.lowSamples && full) {
        if (!pending) {
          pending = {t,hud,running:continuous && clockPastStart(rgb,hud.dy)}
          return
        }
        // Two clocks already counting down: the bars have just reappeared.
        // Store only a boolean in pending; scanHud reuses its RGB buffer.
        if (pending.running && clockPastStart(rgb,hud.dy)) current.lowSamples=0
        else pushRound()
        add(pending.t,pending.hud)
      } else if (pending) {
        // A single-frame reset is insufficient evidence for a boundary.
        current.zeros = 0
      }
      pending = null
      add(t,hud,rgb)
    },
    checkpoint(endMs) {
      // Do not flush at fragment boundaries. Wait for a refill, a return
      // to training or a real break in the HUD, including after a KO.
      if(current&&endMs-current.last>22_000)pushRound()
      return {rounds,current,pending,first,training,breakBefore}
    },
    finish() {
      pushRound()
      return rounds
    }
  }
}

export function groupRounds(rounds, durationMs) {
  const groups = []
  let game
  for (const round of rounds) {
    const gap = game ? round.start - game.last - PERIOD : Infinity
    // In a normal set stop after the second win, or after three rounds
    // when a KO was obscured. A long menu/intermission can reset earlier.
    if (!game || round.breakBefore || game.winner || game.rounds.at(-1).deciding || game.rounds.length >= 3 || gap > 20_000 ||
        // A recording may begin with the final round of an earlier match.
        // A rematch has a longer HUD gap than the normal 2–3s round reset.
        (game.rounds.length===1 && game.rounds[0].winner && game.side && round.side && gap>=3500) ||
        (game.rounds.length === 2 && gap > 6000 && game.wins[1]+game.wins[2] < 2) ||
        (game.side && round.side && game.side !== round.side)) {
      game = {rounds:[], wins:[0,0,0], winner:0, side:0}
      groups.push(game)
    }
    game.rounds.push(round)
    game.side ||= round.side
    game.last = round.last
    if (round.winner && ++game.wins[round.winner] === 2) game.winner = round.winner
  }
  return groups.map((g, i) => {
    const starts = g.rounds.map(r=>r.start)
    const roundWinners = g.rounds.map(r=>r.winner||0)
    // Count backwards from a confirmed 1-1. This also covers a recording
    // beginning in round two whose first visible KO did not end the set.
    const firstRound = starts.length<3 && g.rounds.at(-1).deciding ? 4-starts.length : 1
    const startMs = starts[0]
    const endMs = Math.min(durationMs, groups[i+1]?.rounds[0].start ?? Infinity, g.last+PERIOD+1500)
    return {
      startMs, endMs, rounds:starts, roundWinners, side:g.side,
      ...(firstRound>1?{firstRound}:{}),
      result:resultForSide(g.side,roundWinners,undefined,firstRound),
      p1:'', p2:'', opponent:'', mr:'', rank:''
    }
  }).filter(g=>g.endMs>g.startMs)
}

async function scanHud(file, onFrame, live=false, window) {
  const child = spawn('ffmpeg', [
    '-v','error','-nostdin','-protocol_whitelist','file','-threads',live?'2':'4',
    ...(window?['-ss',String(window[0]/1000),'-t',String((window[1]-window[0])/1000)]:[]),
    ...(live?['-xerror','-skip_frame','noref']:[]),'-i',file,'-an','-sn',
    '-filter_complex_threads',live?'1':'2','-filter_complex',live?liveFilter:hudFilter,'-map','[packed]',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'
  ], {windowsHide:true, stdio:['ignore','pipe','pipe']})
  if(live&&child.pid)try{setPriority(child.pid,constants.priority.PRIORITY_BELOW_NORMAL)}catch{}
  let problem = '', frameNo = 0, used = 0
  child.stderr.on('data',chunk=>{ problem=(problem+chunk).slice(-600) })
  child.on('error',e=>{problem=e.message})
  const closed = new Promise(resolve=>child.once('close',resolve))
  const buffer = Buffer.allocUnsafe(SIZE)
  try {
    for await (const chunk of child.stdout) {
      for (let i = 0; i < chunk.length;) {
        const n = chunk.copy(buffer,used,i)
        i += n
        used += n
        if (used !== SIZE) continue
        used = 0
        onFrame(frameNo++*PERIOD,buffer)
      }
    }
    if (await closed !== 0||used) throw Error(problem || '動画の読み取りに失敗しました')
    return frameNo
  } finally {
    if (child.exitCode === null) child.kill()
  }
}

export async function detect(file, durationMs, onProgress = ()=>{}, window) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return []
  const [start,end]=window??[0,durationMs]
  if(!(start>=0&&end>start&&end<=durationMs))throw Error('試合の検出区間が不正です')
  const scanner = roundTracker()
  let progress=-1
  await scanHud(file,(ms,buffer)=>{
    if(start+ms>=end)return
    scanner.observe(start+ms,readBars(buffer,true),buffer)
    const pct=Math.min(90,Math.floor(ms*90/(end-start)))
    if(pct!==progress)onProgress(progress=pct)
  },false,window)
  const rounds = scanner.finish()
  const games = groupRounds(rounds,end)
  const samples = new Map(rounds.map(r => [r.start, r.shots]))
  await readNames(games,samples,r=>{
    const pct=Math.floor(90+9*r)
    if (pct!==progress) onProgress(progress=pct)
  })
  onProgress(100)
  return games
}

// Inspect a completed window once. Its media timestamps can still refer to
// the original recording, so zero the PTS before sampling to avoid padding
// the start with many minutes of identical frames.
const liveFilter=hudFilter.replace('[0:v:0]','[0:v:0]setpts=PTS-STARTPTS,')

export function liveDetector(resume){
  let state,until=resume?.throughMs??0,busy=false,lastSample=-Infinity
  const deferred=[...resume?.pending??[]]
  const matches=[]
  const result=()=>structuredClone({matches})
  return {
    // A restart needs the beginning of the unfinished game, including any
    // earlier rounds in it. Persist timestamps only, never HUD images.
    checkpoint(){
      const pending=deferred.slice()
      let throughMs=state?.first?.t??until
      if(state){
        const groups=groupRounds(state.current?[...state.rounds,state.current]:state.rounds,until)
        if(state.current)throughMs=groups.pop().startMs
        for(const g of groups)pending.push([g.startMs,Math.min(throughMs,g.endMs)])
      }
      return {throughMs,pending}
    },
    async push(file,startMs,endMs){
      if(!Number.isSafeInteger(startMs)||startMs<0||!Number.isSafeInteger(endMs)||endMs<=startMs)
        throw Error('先行解析区間が不正です')
      if(busy)throw Error('先行解析中です')
      if(endMs<=until)return result()
      if((state||until)&&startMs>until+PERIOD)throw Error('先行解析区間に欠落があります')
      busy=true
      try{
        const scanner=roundTracker(state)
        let last=lastSample
        const frames=await scanHud(file,(offset,frame)=>{
          const t=startMs+offset
          if(t<until||t>=endMs||t-last<PERIOD/2)return
          last=t
          scanner.observe(t,readBars(frame,true),frame)
        },true)
        if(!frames&&endMs-startMs>=PERIOD)throw Error('先行解析区間の映像を読み取れません')
        const snap=scanner.checkpoint(endMs)
        // Use the open round only to bound the previous game's end. The
        // open round itself can never be published at the end of a chunk.
        const rounds=snap.rounds
        const all=snap.current?[...rounds,snap.current]:rounds
        const games=groupRounds(all,endMs)
        const fresh=games.filter(g=>g.startMs>=(matches.at(-1)?.endMs??0)&&
          g.rounds.at(-1)!==snap.current?.start&&g.endMs<endMs&&
          resultForSide(1,g.roundWinners,undefined,g.firstRound))
        if(fresh.length){
          const samples=new Map(rounds.map(r=>[r.start,r.shots]))
          await readNames(fresh,samples)
          const cutoff=fresh.at(-1).endMs
          // A later confirmed win can flush an earlier undecided game.
          // Keep its bounds for a full-quality pass after the file closes.
          for(const g of games)if(g.endMs<=cutoff&&!fresh.includes(g))deferred.push([g.startMs,g.endMs])
          snap.rounds=rounds.filter(r=>r.start>=cutoff)
          matches.push(...fresh)
        }
        state=snap
        lastSample=last
        until=endMs
        return result()
      }finally{busy=false}
    }
  }
}
