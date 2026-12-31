import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import { readNames,stablePlayerCrops } from '../lib/detect-names.mjs'
import { applyReadings } from '../lib/detect-profile.mjs'
import { frameSize,hudFilter,textSamples } from '../lib/detect-hud.mjs'
import { looksLikeJP } from '../lib/detect-labels.mjs'
import { roundTracker,groupRounds,bothHavePoint } from '../lib/detect.mjs'
import { editMatches } from '../lib/match-edit.mjs'
import { normalize } from '../lib/library.mjs'
import { opponentLabel,recordStats,matchScore,roundNumber } from '../web/fighters.js'
import { compareMatches,evaluateRecording } from './identity-eval.mjs'

function you(...sides) {
  const rows=[
    '##.....##....#####.....##....##',
    '###...##....#######....##....##',
    '.##...##...###...###...##....##',
    '.###.###...##.....##...##....##',
    '..#####...###.....###..##....##',
    '..#####...###......##..##....##',
    '...###....##.......##..##....##',
    '...###....###......##..##....##',
    '...###....###.....###..##....##',
    '...###.....##.....##...##....##',
    '...###.....###...###...###...##',
    '...###......#######.....######.',
    '...##........#####.......####..'
  ]
  const data=Buffer.alloc(frameSize)
  for(const side of sides) {
    const x0=side===1?177:1392
    for(let y=0;y<rows.length;y++)for(let x=0;x<rows[y].length;x++){
      if(rows[y][x]==='#'){
        const i=((60+y)*1600+x0+x)*3
        data.fill(255,i,i+3)
      }
    }
  }
  return data
}

function scoreHud(...sides) {
  const data=you(2)
  for(const side of sides)for(let y=31;y<=43;y++)for(let x=673;x<=698;x++){
    const offset=3*(y*1600+(side===1?x:1599-x))
    const centre=x>=680&&x<=690&&y>=33&&y<=40
    const colour=side===1?centre&&y<37?[207,121,230]:[72,0,104]:centre&&y<37?[128,210,112]:[40,114,8]
    data.set(colour,offset)
  }
  return data
}

test('両者の取得マークがそろい、KOを確認できた最終ラウンドにだけスコアを付ける',()=>{
  const both=scoreHud(1,2),leftOnly=scoreHud(1)
  assert.ok(bothHavePoint(both))
  const sky=Buffer.from(leftOnly)
  for(let y=31;y<=43;y++)for(let x=673;x<=698;x++)
    sky.set(y<37?[42,69,110]:[89,143,201],3*(y*1600+1599-x))
  for(const img of [leftOnly,sky,scoreHud(2),you(2),Buffer.alloc(frameSize,Buffer.from([255,125,10]))])
    assert.equal(bothHavePoint(img),false)
  function read(images,ko=1) {
    const tracker=roundTracker()
    for(const [index,img] of images.entries())tracker.observe(index*500,{left:.52,right:.34},img)
    for(let i=0;i<2;i++)tracker.observe((images.length+i)*500,{left:ko===2?0:.52,right:ko===1?0:.34},both)
    return normalize(groupRounds(tracker.finish(),6000),6000)[0]
  }
  for(const images of [[both,both,leftOnly,leftOnly],[leftOnly,leftOnly,leftOnly,leftOnly],[both,both,both,leftOnly,leftOnly]]){
    const m=read(images)
    assert.equal(m.result,'')
    assert.equal(m.firstRound,undefined)
  }
  const images=[both,both,leftOnly,both,both]
  const m=read(images)
  assert.equal(m.firstRound,3)
  assert.equal(m.side,2)
  assert.equal(m.result,'loss')
  assert.equal(matchScore(m),'1-2負')
  assert.equal(roundNumber(m,0),3)
  assert.deepEqual(m.rounds,[0])
  assert.deepEqual(m.roundWinners,[1])
  assert.equal(matchScore(read(images,2)),'2-1勝')
  assert.equal(read(images,0).result,'')
  assert.equal(edit(m,{side:1}).result,'win')
  assert.equal(edit(m,{side:0}).result,'')
  assert.equal(edit(m,{result:'win'}).result,'win')
  assert.equal(edit(m,{roundWinners:[2]}).result,'win')
  assert.equal(edit(m,{rounds:[0,1300]}).firstRound,undefined)
  assert.equal(edit(m,{startMs:800}).result,'')
  assert.equal(edit(m,{endMs:1800}).result,'')
})

test('最終ラウンドだけの録画にすぐ再戦が続いても前の結果を持ち越さない',()=>{
  const rounds=[{winner:1,side:1,deciding:true,start:0,last:20000},
    {winner:2,side:1,start:22500,last:45000},{winner:2,side:1,start:48000,last:80000}]
  const games=groupRounds(rounds,82000)
  assert.deepEqual(games.map(m=>m.rounds),[[0],[22500,48000]])
  assert.deepEqual(games.map(matchScore),['2-1勝','0-2負'])
  assert.equal(roundNumber(games[1],0),1)
})

test('第2ラウンドからの録画は1-1を示す最終ラウンドを基準にし、未収録の1Rを追加しない',()=>{
  const rounds=[{winner:2,side:1,start:0,last:20000},
    {winner:1,side:1,deciding:true,start:22500,last:45000}]
  const [m]=normalize(groupRounds(rounds,48000),48000)
  assert.deepEqual(m.rounds,[0,22500])
  assert.deepEqual(m.roundWinners,[2,1])
  assert.equal(m.firstRound,2)
  assert.equal(roundNumber(m,0),2)
  assert.equal(roundNumber(m,1),3)
  assert.equal(matchScore(m),'2-1勝')
  assert.equal(edit(m,{side:2}).result,'loss')
  assert.equal(edit(m,{roundWinners:[2,0]}).result,'')
  assert.equal(edit(m,{roundWinners:[2,2]}).result,'loss')
  assert.equal(matchScore(edit(m,{roundWinners:[2,2]})),'1-2負')
  assert.equal(normalize([{...m,firstRound:3}],48000)[0].result,'')
  assert.equal(normalize([{...m,rounds:[22500,0]}],48000)[0].firstRound,undefined)
})

test('two independent YOU observations work for either side, unknown character and mirrors',async()=>{
  for(const side of [1,2]){
    const data=you(side)
    const tracker=roundTracker()
    for(let i=0;i<8;i++)tracker.observe(500*i,{left:1,right:i%4<2?1:0,dy:0},data)
    const rounds=tracker.finish()
    const [m]=groupRounds(rounds,4000)
    assert.equal(m.side,side)
    assert.deepEqual(m.roundWinners,[1,1])
    assert.equal(m.result,side===1?'win':'loss')
    await readNames([m],new Map())
    assert.equal(m.side,side)
    for(const [p1,p2] of [['KEN','RYU'],['KEN','KEN'],['KEN','E. HONDA']]){
      const copy={...m}
      applyReadings(copy,[{field:'p1',frame:0,text:p1},{field:'p2',frame:0,text:p2}])
      assert.equal(copy.side,side)
      assert.equal(copy.p1,p1)
      assert.equal(copy.p2,p2)
    }
  }
})

test('weak, conflicting and simultaneous YOU evidence does not attribute the match',()=>{
  for (const sequence of [[[1],[],[],[]], [[1],[1],[2],[2]], [[1,2],[1,2],[1,2]]]) {
    const tracker=roundTracker()
    tracker.observe(0,{left:1,right:1,dy:0},you())
    sequence.forEach((sides,i)=>tracker.observe((i+1)*500,{left:.8,right:.9,dy:0},you(...sides)))
    assert.equal(tracker.finish()[0].side,0)
  }
})

test('a brighter JP mask rejects dim background specks without changing the YOU threshold',()=>{
  const width=96,height=20,data=Buffer.alloc(width*height*4)
  function block(x,y,w,h,luma=255){
    for(let i=y;i<y+h;i++) data.fill(luma,(i*width+x)*4,(i*width+x+w)*4)
  }
  block(13,3,3,12)
  block(7,11,3,4)
  block(8,14,7,3)
  block(19,3,3,14)
  block(19,3,8,3)
  block(26,4,3,5)
  block(19,9,8,2)
  block(55,4,2,3,180)
  const crop={width,height,data}
  assert.equal(looksLikeJP(crop),false)
  assert.equal(looksLikeJP(crop,205),true)
  block(26,12,3,5)
  assert.equal(looksLikeJP(crop,205),false)
})

test('packed lettering bands are read from the correct side without flipping glyphs',()=>{
  const packed=Buffer.alloc(frameSize)
  for(const [x,y,n] of [[200,12,43],[480+480-476,12,89],[16,13,152],[480+480-156,13,211]]){
    const i=((96+y)*1600+x)*3
    packed.fill(n,i,i+3)
  }
  const [p1,p2]=textSamples(packed)
  assert.equal(p1.opponent.gray[0],43)
  assert.equal(p2.opponent.gray[0],89)
  assert.equal(p1.mr.gray[0],152)
  assert.equal(p2.mr.gray[0],211)
  const [offsetLeft,offsetRight]=textSamples(packed,-5)
  assert.equal(offsetLeft.panel.gray[4*276],43)
  assert.equal(offsetRight.panel.gray[4*276],89)
})

test('下線を見つけるには別々の映像で文字の下に線が必要。空白から補わない',()=>{
  function panel(right,line=true){
    const gray=new Uint8Array(276*36)
    const paint=(x,y,w,h,c)=>{
      for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)gray[j*276+i+(right?152:0)]=c
    }
    paint(24,9,14,15,231)
    paint(41,9,14,15,226)
    paint(66,8,10,17,240)
    paint(79,8,9,17,243)
    paint(91,8,9,17,251)
    if(line)paint(56,26,8,2,146)
    return {width:276,height:36,gray}
  }
  for(const right of [true,false]){
    const samples=Array.from({length:6},()=>panel(right))
    samples[0].gray.fill(255,12*276,14*276)
    const pair=stablePlayerCrops(samples,right)
    assert.equal(pair.length,2)
    for(const field of pair){
      assert.equal(field.name,undefined)
      assert.ok(field.prefix.width>30)
      assert.ok(field.suffix.width>30)
      assert.equal(Math.max(...field.prefix.gray),231)
      assert.equal(Math.max(...field.suffix.gray),251)
    }
    assert.equal(stablePlayerCrops(samples.slice(0,3),right).length,0)
    const noLine=Array.from({length:6},()=>panel(right,false))
    assert.ok(stablePlayerCrops(noLine,right).every(p=>p.name&&!p.prefix))
    assert.equal(stablePlayerCrops(samples.map((v,i)=>i%2?v:noLine[i]),right).length,0)
  }
})

test('native lettering crops → Windows OCR → only the opposite profile', {
  skip:process.platform!=='win32'||!existsSync('C:/Windows/Fonts/arialbd.ttf')
}, async t=>{
  let languages=''
  try {
    languages=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]::AvailableRecognizerLanguages.LanguageTag'
    ],{windowsHide:true,encoding:'utf8'})
  } catch { /* Windows OCR is optional. */ }
  if (!/en-US/i.test(languages)) return t.skip('en-US OCR is unavailable')
  const draw=(text,x,y)=>"drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text='"+text+"':fontcolor=white:x="+x+":y="+y+":fontsize=18"
  const filters=[draw('1674 MR',52,112),draw('TrainingA',204,112),draw('RYU',10,30),
    draw('KEN',1850,30),draw('15800 LP',1780,112),draw('DemoB',1650,112),draw('DIAMOND',1760,164)]
  const buffer=execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i',
    'color=black:size=1920x1080:r=2:d=2,'+filters.join(','),'-filter_complex_threads','2',
    '-filter_complex',hudFilter,'-map','[packed]','-frames:v','3','-pix_fmt','rgb24','-f','rawvideo','pipe:1'
  ],{windowsHide:true,maxBuffer:frameSize*4})
  const shots=[0,1,2].map(i=>textSamples(buffer.subarray(i*frameSize,(i+1)*frameSize)))
  const games=[1,2,0].map(side=>({side,rounds:[0]}))
  await readNames(games,new Map([[0,shots]]))
  assert.deepEqual(games.map(m=>[m.p1,m.p2,m.opponent,m.mr,m.rank]),[
    ['RYU','KEN','DemoB',undefined,'DIAMOND'],
    ['RYU','KEN','TrainingA','1674','MASTER'],
    ['RYU','KEN',undefined,undefined,undefined]
  ])
})

function votes(input){
  return Object.entries(input).flatMap(([field,text])=>[0,1,2].flatMap(frame=>
    [0,1].map(style=>({field,text,frame,style}))))
}

test('profile readings require a side, multiple frames, and an explicit MR unit',()=>{
  const input=votes({opponent:'練 習 用',mr:'１４８０ ＭＲ',p1:'KEN',p2:'RYU'})
  for (const side of [1,2]){
    const m={side}
    applyReadings(m,input)
    assert.deepEqual(m,{side,p1:'KEN',p2:'RYU',opponent:'練習用',mr:'1480',rank:'MASTER',
      ocrFields:['opponent','mr','rank']})
  }
  const unknown={side:0}
  applyReadings(unknown,input)
  assert.deepEqual(unknown,{side:0,p1:'KEN',p2:'RYU'})
  const once={side:1}
  applyReadings(once,input.filter(row=>row.frame===0))
  assert.equal(once.mr,undefined)
  assert.equal(once.opponent,undefined)
  const lp={side:1}
  applyReadings(lp,votes({opponent:'Demo_123',mr:'14500 LP',rank:'Diamond'}))
  assert.equal(lp.rank,'DIAMOND')
  assert.equal(lp.mr,undefined)
  assert.equal(lp.opponent,'Demo_123')
  const conflict={side:1}
  applyReadings(conflict,votes({rank:'PLATINUM',mr:'1799 MR'}))
  assert.deepEqual(conflict,{side:1})
  const uncertain={side:2}
  applyReadings(uncertain,votes({mr:'15-49 MR',opponent:'PCケン'}))
  assert.deepEqual(uncertain,{side:2})
})

test('OCR abstains on conflicting results and never replaces a correction',()=>{
  const ambiguous={side:1}
  applyReadings(ambiguous,[...votes({opponent:'One',mr:'1800 MR'}),...votes({opponent:'Two',mr:'1700 MR'})])
  assert.deepEqual(ambiguous,{side:1,rank:'MASTER',ocrFields:['rank']})
  const corrected={side:1,p1:'リュウ',opponent:'テスト',mr:'1678',rank:'MASTER'}
  const m=structuredClone(corrected)
  applyReadings(m,votes({p1:'KEN',opponent:'DEMO',mr:'1450 MR',rank:'MASTER'}))
  assert.deepEqual(m,corrected)
})

test('相手名の追加判定は独立した2組で一致し、下線の前後は元の読みでも確認する',()=>{
  const name=rows=>{
    const game={side:2}
    applyReadings(game,rows)
    return game.opponent
  }
  const mixed=votes({opponent:'テスト 123',stablePrefix:'テスト',stableDigits:'123'}).filter(r=>r.frame<2)
  assert.equal(name(mixed),'テスト_123')
  assert.equal(name(mixed.filter(r=>r.frame===0)),undefined)
  assert.equal(name(mixed.filter(r=>r.frame===0||r.style===1)),undefined)
  assert.equal(name(mixed.filter(r=>r.field!=='opponent')),undefined)
  assert.equal(name(mixed.filter(r=>r.field!=='stableDigits')),undefined)
  assert.equal(name(mixed.map(r=>r.field==='stableDigits'?{...r,text:'128'}:r)),undefined)
  assert.equal(name(mixed.map(r=>r.field==='stableDigits'&&r.frame===1?{...r,text:'126'}:r)),undefined)
  assert.equal(name(votes({stableName:'練習用'})),'練習用')
  assert.equal(name(votes({stableName:'強カテスト'})),undefined)
  assert.equal(name(votes({stableName:'ケン123'})),undefined)
  assert.equal(name(votes({opponent:'テスト_123'})),undefined)
  const saved={side:2,opponent:'訂正済み'}
  applyReadings(saved,mixed)
  assert.equal(saved.opponent,'訂正済み')
})

test('a recurring stylized glyph can identify a long roster name but never determines the player side',()=>{
  const game={side:0}
  applyReadings(game,votes({p1:'SRGRT',p2:'CANNY'}))
  assert.deepEqual(game,{side:0,p1:'SAGAT',p2:'CAMMY'})
  const uncertain={side:0}
  applyReadings(uncertain,votes({p1:'SRGOT',p2:'KEM'}))
  assert.deepEqual(uncertain,{side:0})
})

const base={id:'a',startMs:0,endMs:6000,rounds:[0,2000,4000],roundWinners:[2,1,2],p1:'KEN',p2:'RYU',side:0}
function edit(m,changes) {
  return editMatches({durationMs:Math.max(8000,m.endMs),matches:[m]},{type:'update',matchId:m.id,changes})[0]
}

test('attributing a previously unknown side recomputes the match and history statistics',()=>{
  const [m]=normalize([base],8000)
  assert.equal(m.result,'')
  const player=edit(m,{side:2})
  assert.equal(player.result,'win')
  assert.equal(opponentLabel(player),'ケン')
  assert.equal(recordStats([player]).wins,1)
  assert.equal(edit(player,{side:1}).result,'loss')
  const fixed=edit(player,{result:'loss'})
  assert.equal(edit(fixed,{side:1}).result,'win')
  assert.equal(edit(edit(fixed,{side:0}),{side:2}).result,'loss')
  assert.equal(edit(fixed,{roundWinners:[2,1,2]}).result,'win')
  assert.equal(edit(edit(player,{result:''}),{side:1}).result,'')
  assert.equal(edit(edit(player,{result:'draw'}),{side:1}).result,'draw')
  assert.deepEqual(player.roundWinners,[2,1,2])
})

test('side changes invalidate only the automatic profile fields',()=>{
  const [m]=normalize([{...base,side:2,opponent:'A',mr:1450,rank:'MASTER',ocrFields:['opponent','mr','rank']}],8000)
  const withName=edit(m,{opponent:'訂正済'})
  assert.deepEqual(withName.ocrFields,['mr','rank'])
  const changed=edit(withName,{side:1,mr:1700})
  assert.equal(changed.opponent,'訂正済')
  assert.equal(changed.mr,'1700')
  assert.equal(changed.rank,'')
  assert.equal(changed.ocrFields,undefined)
  const legacy={...base,side:2,result:'win',opponent:'手入力',mr:'1450'}
  delete legacy.roundWinners
  const corrected=edit(edit(legacy,{side:0}),{side:1})
  assert.equal(corrected.result,'loss')
  assert.equal(corrected.opponent,'手入力')
  assert.equal(corrected.roundWinners,undefined)
})

test('round winners follow their timestamps through sorting, retiming and truncation',()=>{
  const [m]=normalize([{...base,side:2,rounds:[2000,0,4000],roundWinners:[1,2,2]}],8000)
  assert.deepEqual(m.roundWinners,[2,1,2])
  assert.equal(m.result,'win')
  assert.deepEqual(edit(m,{startMs:100}).roundWinners,[2,1,2])
  assert.deepEqual(edit(m,{startMs:2000}).roundWinners,[1,2])
  assert.deepEqual(edit(m,{rounds:[0,1200,4000]}).roundWinners,[2,0,2])
  assert.deepEqual(edit(m,{rounds:[2000,4000]}).roundWinners,[2,1,2])
  assert.deepEqual(edit(m,{rounds:[2000,4000],roundWinners:[1,2,1]}).roundWinners,[1,2,1])
  const truncated=edit(m,{endMs:4000})
  assert.equal(truncated.result,'')
  assert.deepEqual(truncated.roundWinners,[2,1])
  assert.throws(()=>edit(m,{roundWinners:[3,1,2]}),/勝者/)
  assert.throws(()=>edit(m,{roundWinners:[1]}),/勝者/)
  const split=editMatches({durationMs:8000,matches:[m]},{type:'split',matchId:m.id,timeMs:2500})
  assert.ok(split.every(x=>!x.result && !x.roundWinners))
})

test('the offline comparison pairs each interval once and reports only counts',async()=>{
  const saved=[0,3000,10000].map(startMs=>({...base,startMs,endMs:startMs+3000,
    side:1,mr:'1481',opponent:'SamplePlayer',rank:'MASTER'}))
  const estimates=[{...saved[0],side:2,startMs:2000,endMs:3500,mr:'1480',opponent:'',p1:'ケン'},
    {...saved[2],startMs:9999},{...saved[2],startMs:17000,endMs:20000}]
  const stats=compareMatches(saved,estimates)
  assert.equal(stats.paired,2)
  assert.equal(stats.missing,1)
  assert.equal(stats.extra,1)
  assert.equal(stats.profilesOnWrongSide,1)
  assert.equal(stats.fields.p1.agree,2)
  assert.equal(stats.fields.mr.different,1)
  assert.equal(stats.fields.opponent.blank,1)
  assert.doesNotMatch(JSON.stringify(stats),/SamplePlayer|1481|1480/)
  await assert.rejects(evaluateRecording('../elsewhere'),/録画ID/)
})
