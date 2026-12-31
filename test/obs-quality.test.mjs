import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {applyQuality,matchesVideo,profileMatches} from '../lib/obs-quality.mjs'
import {captureOptions,preferences,encoderInProfile} from '../lib/capture-options.mjs'

const oldIni=[
  '[General]','Name=FightLog','[Output]','Mode=Simple','FilenameFormatting=FightLog_%CCYY',
  '[SimpleOutput]','FilePath=D:/OBS 動画','RecEncoder=nvenc','RecQuality=Small','VBitrate=6000',
  '[Video]','BaseCX=1920','BaseCY=1080','OutputCX=1920','OutputCY=1080','FPSType=0','FPSCommon=60',
  '[AdvOut]','RecEncoder=none','Encoder=obs_x264','RecFilePath=D:/録画','Track1Bitrate=160',
  '[Other]','Mode=Simple','Encoder=demo',''
].join('\r\n')
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fightlog-quality-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file=path.join(dir,'basic.ini'),json=path.join(dir,'recordEncoder.json')
  fs.writeFileSync(file,oldIni)
  return {file,json,read:()=>fs.readFileSync(file,'utf8'),params:()=>JSON.parse(fs.readFileSync(json,'utf8'))}
}
test('旧設定は標準に移行し、画質指定を保存。未知の値を拒否する',t=>{
  const {file}=fixture(t)
  fs.writeFileSync(file,JSON.stringify({encoder:'profile',autoStart:true}))
  const box=preferences(file)
  assert.deepEqual(box.read(),{encoder:'profile',autoStart:true,quality:'standard'})
  for(const quality of ['standard','compact','high']){
    box.save({...box.read(),quality})
    assert.equal(preferences(file).read().quality,quality)
  }
  for(const quality of ['low','constructor','__proto__',[],null,['compact'],30])assert.throws(()=>captureOptions({quality}))
})
test('NVENC録画は映像のビットレート固定を使わず各CQP・解像度・60fpsに切り替わる',async t=>{
  const {file,params,read,json}=fixture(t)
  assert.equal(profileMatches(file,'profile','standard'),false)
  for(const [preset,width,height,qp] of [['standard',1920,1080,30],['compact',1280,720,26],['high',1920,1080,23]]){
    await applyQuality(file,'profile',preset,()=>true)
    assert.equal(profileMatches(file,'nvenc',preset),true)
    assert.equal(profileMatches(file,'amd',preset),false)
    assert.equal(encoderInProfile(file),'nvenc')
    assert.match(read(),/\[Output\]\r\nMode=Advanced\r\n/)
    assert.match(read(),/RecEncoder=obs_nvenc_h264_tex/)
    assert.match(read(),/RecFilePath=D:\/録画/)
    assert.match(read(),/RecFormat2=hybrid_mp4/)
    assert.match(read(),/Track1Bitrate=192/)
    assert.match(read(),/VBitrate=6000/)
    assert.match(read(),/\[Other\]\r\nMode=Simple\r\nEncoder=demo/)
    assert.ok(read().includes('OutputCX='+width+'\r\nOutputCY='+height))
    assert.match(read(),/FPSCommon=60/)
    assert.equal(params().rate_control,'CQP')
    assert.equal(params().cqp,qp)
    assert.equal(params().preset,'p5')
    assert.equal(params().bitrate,undefined)
    const video={outputWidth:width,outputHeight:height,fpsNumerator:60000,fpsDenominator:1000}
    assert.ok(matchesVideo(video,preset))
    assert.ok(!matchesVideo({...video,fpsDenominator:1001},preset))
    assert.ok(!matchesVideo({...video,outputHeight:999},preset))
  }
  fs.writeFileSync(json,JSON.stringify({...params(),cqp:42}))
  assert.equal(profileMatches(file,'profile','high'),false)
})
test('QSV、AMF、x264は録画専用の設定を使い、エンコーダ切替時は前のキーを残さない',async t=>{
  const {file,params,read}=fixture(t)
  for(const [encoder,id] of [['qsv','obs_qsv11_v2'],['amd','h264_texture_amf'],['x264','obs_x264']]){
    await applyQuality(file,encoder,'compact',()=>true)
    assert.equal(encoderInProfile(file),encoder)
    assert.ok(read().includes('RecEncoder='+id+'\r\n'))
    assert.ok(profileMatches(file,'profile','compact'))
    assert.equal(params().rate_control,encoder==='x264'?'CRF':'CQP')
    assert.equal(params().cqp,encoder==='x264'?undefined:26)
    assert.equal(params().crf,encoder==='x264'?26:undefined)
  }
})
test('録画中・別プロファイル・破損時に書き換えず、新規導入では録画フォルダを引き継ぐ',async t=>{
  const {file,json,read}=fixture(t)
  await assert.rejects(applyQuality(file,'nvenc','standard',()=>false),/終了/)
  assert.equal(read(),oldIni)
  assert.equal(fs.existsSync(json),false)
  fs.writeFileSync(file,oldIni.replace('Name=FightLog','Name=Test'))
  await assert.rejects(applyQuality(file,'nvenc','standard',()=>true))
  assert.equal(fs.existsSync(json),false)
  fs.writeFileSync(file,oldIni.split('[AdvOut]')[0])
  await applyQuality(file,'profile','high',()=>true)
  assert.ok(profileMatches(file,'profile','high'))
  assert.match(read(),/RecFilePath=D:\/OBS 動画/)
  const current=read()
  fs.writeFileSync(json,'{')
  await assert.rejects(applyQuality(file,'nvenc','compact',()=>true))
  assert.equal(read(),current)
  assert.equal(fs.readFileSync(json,'utf8'),'{')
})
