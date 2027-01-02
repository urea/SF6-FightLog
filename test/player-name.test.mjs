import test from 'node:test'
import assert from 'node:assert/strict'
import {queuePlayerName} from '../lib/player-name.mjs'
import {stablePlayerCrops} from '../lib/detect-names.mjs'
import {applyReadings} from '../lib/detect-profile.mjs'

function panels(right,widths,gap=3){
  return Array.from({length:6},(_,frame)=>{
    const gray=new Uint8Array(276*36)
    let x=right?276-23-widths.reduce((a,b)=>a+b)-gap*(widths.length-1):23
    for(const w of widths){
      // A thin horizontal kana stroke is only bright on the center line.
      for(let y=9;y<24;y++)if(w!==14||y===16)gray.fill(240,y*276+x,y*276+x+w)
      x+=w+gap
    }
    gray[20*276+frame*2]=232
    return {width:276,height:36,gray}
  })
}

function readings(field,text,count){
  return [0,1].flatMap(frame=>Array.from({length:count},(_,style)=>({field,frame,style,text})))
}
function read(rows,side=1){
  const game={side}
  applyReadings(game,rows)
  return game
}
function shape(widths,right=true,gap=3){
  const rows=[]
  const crops=stablePlayerCrops(panels(right,widths,gap),right)
  for(const [frame,{name}] of crops.entries())queuePlayerName(name,frame,()=>{},rows)
  return rows
}

test('Latin fallback requires all independent English readings and matching character widths',()=>{
  for(const right of [false,true]){
    const sizes=shape([6,8,6,8,8],right)
    const rows=[...sizes,...readings('playerLatin','TestX',2)]
    assert.deepEqual(read(rows),{side:1,opponent:'TestX',ocrFields:['opponent']})
    assert.equal(read(rows,0).opponent,undefined)
    assert.equal(read(rows.slice(0,-1)).opponent,undefined)
    assert.equal(read(rows.map(r=>({...r,frame:0}))).opponent,undefined)
    assert.equal(read(rows.map(r=>({...r,style:1}))).opponent,undefined)
    assert.equal(read([...sizes,...readings('playerLatin','Demo',2)]).opponent,undefined)
    assert.equal(read([...sizes,...readings('playerLatin','123MR',2)]).opponent,undefined)
    rows.at(-1).text='TestY'
    assert.equal(read(rows).opponent,undefined)
  }
})

test('a long kana stroke does not crop the tag, mixed spelling requires raw and composite support',()=>{
  for(const right of [false,true]){
    const widths=[8,9,13,14,13]
    const sizes=shape(widths,right)
    assert.deepEqual(sizes.map(s=>s.count),[5,5])
    const jp=readings('stableName','AB テース',3),raw=readings('opponent','ABテース',2)
    const rows=[...sizes,...jp,...raw]
    assert.equal(read(rows).opponent,'ABテース')
    assert.equal(read([...sizes,...jp]).opponent,undefined)
    assert.equal(read([...sizes,...jp,...raw.slice(0,2)]).opponent,undefined)
    assert.equal(read([...sizes,...jp.slice(0,-1),...raw]).opponent,undefined)
    assert.equal(read([...shape(widths,right,8),...jp,...raw]).opponent,undefined)
    assert.equal(read(rows.map(r=>r.text?{...r,text:'123テース'}:r)).opponent,undefined)
    const saved={side:1,opponent:'訂正済み'}
    applyReadings(saved,rows)
    assert.deepEqual(saved,{side:1,opponent:'訂正済み'})
  }
})

test('a single dim frame may be omitted only if the two independent label widths then agree',()=>{
  for(const right of [false,true]){
    const widths=Array(7).fill(13)
    const frames=panels(right,widths)
    const expected=stablePlayerCrops(frames,right)
    function dimMiddle(frame){
      const inset=23+3*(13+3)
      const x=right?frame.width-inset-13:inset
      for(let y=9;y<24;y++)frame.gray.fill(95,y*276+x,y*276+x+13)
    }
    const omitted=[]
    dimMiddle(frames[1])
    assert.deepEqual(stablePlayerCrops(frames,right,i=>omitted.push(i)),expected)
    assert.deepEqual(omitted,[1])
    assert.deepEqual(stablePlayerCrops(frames.slice(0,4),right),[])
    dimMiddle(frames[3])
    assert.deepEqual(stablePlayerCrops(frames,right),[])
  }
})

test('a complete player tag must be legible in both composites and separate match frames',()=>{
  for(const name of ['テース@Video','ABC@テスト','Ab@Team','東京.ABC','ABC-テース','東京ABC']){
    const widths=Array.from(name,c=>/[a-zA-Z]/.test(c)?8:13)
    for(const right of [false,true]){
      const sizes=shape(widths,right)
      const stable=readings('stableName',name.replace('@',' ＠ '),3)
      const raw=readings('opponent',name,2)
      const rows=[...sizes,...stable,...raw]
      assert.equal(read(rows,right?1:2).opponent,name)
      assert.equal(read(rows,0).opponent,undefined)
      assert.equal(read([...stable,...raw]).opponent,undefined)
      assert.equal(read([...sizes,...stable.slice(0,-1),...raw]).opponent,undefined)
      assert.equal(read([...sizes,...stable,...raw.slice(0,2)]).opponent,undefined)
      assert.equal(read([...sizes,...stable,...raw.map(r=>({...r,style:0}))]).opponent,undefined)
      const saved={side:2,opponent:'手入力'}
      applyReadings(saved,rows)
      assert.deepEqual(saved,{side:2,opponent:'手入力'})
    }
  }
})

test('do not infer missing separators, accept conflicting tags or veto ordinary names for stray noise',()=>{
  const sizes=shape([13,13,13,13,8,8,8,8])
  const stable=readings('stableName','テスト@Team',3)
  const raw=readings('opponent','テスト@Team',2)
  const other=readings('opponent','テスト@Demo',2)
  const short=readings('opponent','テスト',3)
  assert.equal(read([...sizes,...stable,...raw,...other]).opponent,undefined)
  assert.equal(read([...sizes,...stable,...short]).opponent,undefined)
  assert.equal(read([...sizes,...stable,...raw,...short]).opponent,'テスト@Team')
  assert.equal(read([...sizes,...stable,...readings('opponent','テストTeam',2)]).opponent,undefined)
  assert.equal(read([...short,raw[0],other[3]]).opponent,'テスト')
  for(const name of ['@Team','AB@@CD','123@123','テスト@','テスト@TeamPlus']){
    assert.equal(read([...sizes,...readings('stableName',name,3),...readings('opponent',name,2)]).opponent,undefined)
  }
})
