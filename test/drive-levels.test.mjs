import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import {roundStats} from '../web/combo.js'
import {roundDrive} from '../web/timeline.js'

const match={startMs:1000,endMs:5000,rounds:[1000,3000]}
const stats=(data,i=0)=>roundStats({matches:[match]},data,match,i)

test('保存済みゲージは録画時刻で抽出し、トレモ・KO後・別ラウンドの値を混ぜない',()=>{
  const data={
    context:{trainingUntilMs:1200},
    points:[[1200,100,100],[2700,0,70],[2900,100,100],[3000,100,100]],
    drivePoints:[[1000,6,6],[1200,5.2,6],[2700,0,2.1],[2800,0,2.3],[3000,6,6],[5000,1,0]]
  }
  const original=structuredClone(data)
  assert.deepEqual(roundDrive(data,stats(data)),[[1200,5.2,6],[2700,0,2.1]])
  assert.deepEqual(roundDrive(data,stats(data,1)),[[3000,6,6]])
  assert.deepEqual(data,original)
})

test('ゲージの未保存・測定不能・実測ゼロが区別され、片側の欠測は他方に影響しない',()=>{
  const round=stats({points:[]})
  assert.equal(roundDrive({},round),null)
  assert.deepEqual(roundDrive({drivePoints:[]},round),[])
  const drivePoints=[[1000,0,null],[1100,-1,6],[1200,5.5,7],[1300,'2',NaN]]
  assert.deepEqual(roundDrive({drivePoints},round),[[1000,0,null],[1100,null,6],[1200,5.5,null],[1300,null,null]])
})

// Draw the same SVG on desktop and in the initially hidden mobile stats tab.
// No video, canvas, observer or timer is available to fill it in later.
function charts(drivePoints){
  const src=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8')
  assert.doesNotMatch(src,/sampleDriveGauge|driveLevels|\.getImageData\(/)
  const el=(tag,text)=>({
    tag,text,children:[],attrs:{},
    append(...items){this.children.push(...items)},
    setAttribute(name,value){this.attrs[name]=value},
    getBoundingClientRect:()=>({left:20,width:400})
  })
  const box=el('div')
  let seekMs
  const draw=vm.runInNewContext(src.slice(src.indexOf('function drawGraphs('),src.indexOf('function renderClock('))+'\ndrawGraphs',{
    gauges:{roundDrive},el,document:{createElementNS:(_,tag)=>el(tag)},$:()=>box,
    seek:ms=>{seekMs=ms},revealScreen(){}
  })
  const data={points:[[1000,100,100],[2400,75,80]],drivePoints}
  const view={data,stats:stats(data),cursors:[]}
  draw(view)
  const [hp,drive]=box.children
  function children(node,tag){
    return node.tag===tag?[node]:node.children.flatMap(child=>children(child,tag))
  }
  const paths=graph=>children(graph,'path').map(node=>node.attrs.d)
  return {
    hp:paths(hp),drive:paths(drive),note:children(drive,'small')[0].text,
    click:()=>{drive.onclick({detail:1,clientX:220});return seekMs}
  }
}

test('保存値から即時にグラフを描き、欠測や長い空白をまたがず、クリックで元の時刻に移動する',()=>{
  const graph=charts([[1000,6,6],[1100,null,3],[1200,3,0],[1800,0,3],[1900,0,6]])
  assert.deepEqual(graph.drive,['M0 2M40 31M160 60H180V60','M0 2H20V31H40V60M160 31H180V2'])
  assert.equal(graph.note,'推定 0 – 6本')
  assert.equal(graph.click(),1999)
})

test('旧録画と判定不能のラウンドは説明を分け、HPはどちらでも表示する',()=>{
  const old=charts(),unknown=charts([[1000,null,null]])
  assert.equal(old.note,'未保存')
  assert.equal(unknown.note,'判定できません')
  assert.deepEqual(old.drive,['',''])
  assert.deepEqual(unknown.drive,['',''])
  assert.ok(old.hp.every(path=>path.includes('H')))
  assert.deepEqual(old.hp,unknown.hp)
})
