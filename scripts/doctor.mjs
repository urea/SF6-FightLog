import path from 'node:path'
import {fileURLToPath} from 'node:url'
import fs from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {preferences,codecs,probeEncoders,encoderInProfile} from '../lib/capture-options.mjs'
import {loadMoves} from '../lib/moves.mjs'
import {probeOcr} from '../lib/detect-names.mjs'
import {portable} from '../lib/desktop.mjs'
import {recordsPath} from '../lib/storage.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const exec=promisify(execFile)
async function output(program,args){
  const {stdout}=await exec(program,args,{windowsHide:true,timeout:15000})
  return stdout.trim()
}
export async function diagnose(dir=root){
  const checks=[]
  const check=(group,key,ok,message,fix='')=>checks.push({group,key,ok:!!ok,message,...(!ok&&fix?{fix}:{})})
  const [major,minor]=process.versions.node.split('.').map(Number)
  check('基本','Node.js',major>22||major===22&&minor>=17,process.version,'Node.js 22.17 以降を使用してください')
  const probeFile=path.join(dir,'.write-test-'+randomUUID())
  let writable=false
  try{
    fs.writeFileSync(probeFile,'',{flag:'wx'})
    writable=true
    fs.unlinkSync(probeFile)
  }catch{writable=false}
  check('基本','保存先',writable,writable?Math.floor(fs.statfsSync(dir).bavail*fs.statfsSync(dir).bsize/1073741824)+' GB 空き':'書き込み不可','利用者が書き込めるローカルフォルダに展開してください')
  let storage=false
  try{
    const folder=recordsPath(dir)
    if(!fs.existsSync(folder)&&folder===path.join(dir,'records'))storage=writable
    else{
      const sample=path.join(folder,'.write-test-'+randomUUID())
      fs.writeFileSync(sample,'',{flag:'wx'})
      fs.unlinkSync(sample)
      storage=true
    }
  }catch{}
  check('録画','録画先',storage,storage?'書き込み可':'書き込み不可','ドライブを接続し直すか、終了後に Data.cmd で保存先を確認してください')
  for(const name of ['ffmpeg','ffprobe']){
    const version=await output(name,['-version']).catch(()=>'')
    check('基本',name,!!version,version.split(' ')[2]||'未検出','両方の実行ファイルをPATHに追加してください')
  }
  const python=await output('python',['-X','utf8','-c','import sys,numpy,cv2; print(sys.version.split()[0],numpy.__version__,cv2.__version__); sys.exit(0 if sys.version_info >= (3,10) else 1)']).catch(()=>'')
  check('整理','Python / NumPy / OpenCV',!!python,python||'未検出','Python 3.10 以降と numpy、opencv-python を用意してください')
  for(const {language,ok,missing} of await probeOcr()){
    check('整理','Windows OCR '+language,ok,ok?'テスト画像の処理成功':missing?'未導入':'読み取り失敗',
      missing?'Windowsの言語機能を確認してください':'Windows OCRと付属の lib/detect-ocr.ps1 が利用可能か確認してください')
  }
  const obs=path.join(dir,'runtime/obs')
  const config=path.join(obs,'config/obs-studio')
  const basic=path.join(config,'basic/profiles/FightLog/basic.ini')
  let auth=false,encoder=''
  try{
    const ws=JSON.parse(fs.readFileSync(path.join(config,'plugin_config/obs-websocket/config.json'),'utf8').replace(/^\uFEFF/,''))
    auth=ws.auth_required===true&&ws.server_enabled===true&&ws.server_port===4469&&typeof ws.server_password==='string'&&!!ws.server_password
    encoder=encoderInProfile(basic)
  }catch{}
  const installed=['bin/64bit/obs64.exe','core/obs-websocket/obs-websocket.dll','core/win-capture/win-capture.dll',
    'core/win-wasapi/win-wasapi.dll','portable_mode.txt','config/obs-studio/basic/scenes/FightLog.json'].every(rel=>fs.existsSync(path.join(obs,rel)))
  check('録画','専用OBS',installed&&auth&&encoder,installed?'設定 '+(codecs[encoder]?.label||'要確認')+'、認証 '+(auth?'有効':'要確認'):'未導入',
    '初回は node scripts/setup-obs.mjs を実行してください。既存の設定は上書きしません')
  if(!installed)for(const tool of ['tar.exe','curl.exe']){
    const found=!!(await output('where.exe',[tool]).catch(()=>''))
    check('初回','OBS準備用 '+tool,found,found?'利用可':'未検出','OBSの初回準備に使用します')
  }
  const prefs=preferences(path.join(dir,'runtime/capture.json'))
  const choice=prefs.read().encoder
  const targets=await probeEncoders()
  const target=choice==='profile'?encoder:choice
  const usable=targets.filter(x=>x.ok).map(c=>codecs[c.key].label)
  check('録画','H.264 の合成映像出力',target?targets.some(t=>t.key===target&&t.ok):usable.length>0,
    usable.join('、')||'利用できるエンコーダなし','グラフィックドライバーと録画設定のエンコーダを確認してください')
  if(prefs.warning())check('録画','設定',false,prefs.warning())
  const moves=await loadMoves('',dir===root?undefined:path.join(dir,'reference/moves')).catch(()=>null)
  check('資料','技・フレーム検索',!!moves,moves?moves.characters.length+'キャラ':'保存版なし','reference/moves の初期ファイルを確認してください')
  if(portable)for(const c of checks){
    if(!c.ok&&['ffmpeg','ffprobe','Node.js','Python / NumPy / OpenCV','専用OBS'].includes(c.key))
      c.fix='FightLogを終了し、Setup.cmd で再診断してください'
  }
  return {checks,targets,ready:checks.every(c=>c.ok)}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const result=await diagnose()
  if(process.argv.includes('--report')){
    fs.mkdirSync(path.join(root,'runtime'),{recursive:true})
    const report=path.join(root,'runtime/diagnosis.json')
    const tmp=report+'.'+randomUUID()+'.tmp'
    fs.writeFileSync(tmp,JSON.stringify({at:new Date().toISOString(),...result},null,2)+'\n',{flag:'wx'})
    fs.renameSync(tmp,report)
    if(result.checks.some(c=>!c.ok&&(c.group==='基本'||c.key.startsWith('Python'))))process.exitCode=1
  }
  if(process.argv.includes('--json'))console.log(JSON.stringify(result))
  else{
    for(const c of result.checks)console.log((c.ok?'○':'△')+' '+c.group+'　'+c.key+'　'+c.message+(c.fix?'\n　'+c.fix:''))
    for(const t of result.targets)console.log('　'+codecs[t.key].label+'　'+(t.ok?'初期化成功':t.reason))
    console.log('録画テストは行いません。専用OBS、ゲーム映像、ゲーム音は初回の短い録画で確認してください。')
  }
  if(!result.ready&&process.argv.includes('--strict'))process.exitCode=1
}
