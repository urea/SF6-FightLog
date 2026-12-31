// Maintainer only. The private key is never part of the installer or working tree.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash,createPrivateKey,sign,verify} from 'node:crypto'
import {inspectZip,signedBytes} from '../distribution/releases.mjs'

export function signRelease(bytes,privateKey){
  const {version,pins}=inspectZip(bytes)
  const meta={format:1,repository:pins.repository,version,size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex')}
  const payload=signedBytes(meta)
  const signature=sign(null,payload,privateKey)
  if(!verify(null,payload,pins.publicKey,signature))throw Error('配布版に登録した公開鍵と一致しません。')
  return {...meta,signature:signature.toString('base64')}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [zip,key,...rest]=process.argv.slice(2)
    if(!zip||!key||rest.length||path.basename(zip)!=='FightLog.zip')
      throw Error('node scripts/sign-release.mjs <FightLog.zip> <プロジェクト外の秘密鍵.pem>')
    const secret=fs.realpathSync.native(key)
    const rel=path.relative(fs.realpathSync.native(fileURLToPath(new URL('../',import.meta.url))),secret)
    if(!path.isAbsolute(rel)&&!rel.startsWith('..'+path.sep))throw Error('秘密鍵はプロジェクト外で保管してください。')
    const meta=signRelease(fs.readFileSync(zip),createPrivateKey(fs.readFileSync(secret)))
    const output=path.join(path.dirname(zip),'FightLog.update.json')
    fs.writeFileSync(output,JSON.stringify(meta,null,2)+'\n',{flag:'wx'})
    console.log('タグ v'+meta.version+'　配布先 '+meta.repository+'　署名 '+output)
  }catch(e){console.error(e.message);process.exitCode=1}
}
