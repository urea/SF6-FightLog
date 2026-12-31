import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

test('相談の案内はクリック後だけ場所を取得し、クリップボードを使えなければ手動コピーを案内する',async()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  let selected=false,calls=0,copied
  const fields={copyProject:{},projectPath:{select(){selected=true}},codexGuide:{},copyStatus:{}}
  const navigator={clipboard:{writeText(value){copied=value}}}
  const start=source.indexOf('function setupCodexGuide(')
  const end=source.indexOf('\n}',start)+2
  vm.runInNewContext(source.slice(start,end)+'\nsetupCodexGuide()',{
    $:id=>fields[id],attempt:run=>run(),visible:(id,v)=>{fields[id].hidden=!v},put:(id,v)=>{fields[id].value=v},
    act:async name=>{assert.equal(name,'projectFolder');calls++;return {folder:'対戦 用'}},navigator
  })
  assert.equal(calls,0);assert.equal(fields.codexGuide.hidden,false)
  await fields.copyProject.onclick()
  assert.equal(copied,'対戦 用');assert.equal(fields.projectPath.hidden,true);assert.equal(fields.copyProject.disabled,false)
  delete navigator.clipboard
  await fields.copyProject.onclick()
  assert.equal(selected,true);assert.equal(fields.projectPath.hidden,false)
  assert.equal(fields.projectPath.value,'対戦 用');assert.match(fields.copyStatus.value,/Ctrl\+C/)
})

test('動画下の攻撃表示にはダメージだけを残し、始動・締めの欄を作らない',()=>{
  const read=file=>fs.readFileSync(new URL('../web/'+file,import.meta.url),'utf8')
  const html=read('index.html'),source=read('app.js')
  const panel=html.slice(html.indexOf('<section id="readout"'),html.indexOf('<div id="commentary"'))
  for(const p of [1,2])assert.ok(panel.includes('id="damage'+p+'"'))
  assert.doesNotMatch(panel+read('style.css'),/technique|id="combo[12]"/)
  assert.doesNotMatch(source.slice(source.indexOf('function showReadout('),source.indexOf("visible('commentary'")),/starter|finisher|始動|締め/)
})

test('ラウンドのダメージ一覧は単発を含む全件を時刻順に表示し、選んだ攻撃を再生する',()=>{
  const source=fs.readFileSync(new URL('../web/app.js', import.meta.url),'utf8')
  const html=fs.readFileSync(new URL('../web/index.html', import.meta.url),'utf8')
  assert.equal(/includeSingle|単発も表示/.test(html+source),false,'旧単発フィルターは不要')
  const el=(tag,text)=>({tag,text,children:[],append(...items){this.children.push(...items)}})
  const box=el('div')
  let played
  const render=vm.runInNewContext(source.slice(source.indexOf('function comboList(view)'),source.indexOf('function roundTable(view)'))+'\ncomboList',{
    $:id=>({comboRows:box})[id],put(){},el,
    button:(text,click)=>({...el('button',text),click}),
    shortTime:String,sideClass:()=>'',pct:n=>n+'%',digits:new Intl.NumberFormat('ja-JP'),
    gauges:{maxHP:name=>name==='ケン'?10000:null},
    playPart:(...args)=>{played=args}
  })
  const combos=[
    {player:2,startMs:1500,endMs:3000,loss:20,hits:3,starter:'中足',finisher:'頭突き'},
    {player:1,startMs:3500,endMs:3800,loss:12,hits:2},
    {player:2,startMs:4500,endMs:4500,loss:5,hits:1}
  ]
  const view={stats:{combos},names:['','ケン',''],labels:['','相手','自分'],rows:[]}
  render(view)
  assert.deepEqual(box.children.map(line=>line.children.map(cell=>cell.text)),[
    ['時刻','攻撃側','推定ダメージ'],['▶ 1500','自分','≈2,000'],['▶ 3500','相手','12%'],
    ['▶ 4500','自分','≈500']
  ])
  box.children[1].click()
  assert.deepEqual(played,[view,1500,3000,'自分の攻撃'])
  box.children[3].click()
  assert.deepEqual(played,[view,4500,4500,'自分の攻撃'])
})

test('振り返りの試合選択は一行だけ。相談記録の有無と手動選択に従い、広い画面の成績はダメージ欄に併設する',()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8')
  assert.doesNotMatch(html+source,/toggleThumbs|matchPreview|setThumbnails/)
  const pane=vm.runInNewContext(source.slice(source.indexOf('function reviewPane('),source.indexOf('function displayPane('))+'\nreviewPane')
  for(const wide of [false,true]){
    assert.equal(pane('',true,wide),'notes')
    assert.equal(pane('',false,wide),'damage')
    assert.equal(pane('damage',true,wide),'damage')
    assert.equal(pane('notes',false,wide),'notes')
    assert.equal(pane('stats',true,wide),wide?'damage':'stats')
  }
})
