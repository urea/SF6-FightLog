import {fileURLToPath} from 'node:url'
import {library} from '../lib/library.mjs'
import {recordsPath} from '../lib/storage.mjs'
import {exportMatch} from '../lib/export-match.mjs'

const usage='node scripts/export-match.mjs <録画ID> <試合ID> <revision> [PC内の出力先フォルダ]'
const args=process.argv.slice(2)
if(args.length===1&&args[0]==='--help'){
  console.log(usage+'\n既定の保存先は FightLog 直下の exports/。新しいフォルダに match.mp4 と notes.md を保存します。')
}else{
  try{
    const [id,matchId,value,dir]=args
    if(args.length<3||args.length>4||!/^\d+$/.test(value))throw Error(usage)
    const lib=library(recordsPath(fileURLToPath(new URL('../',import.meta.url))))
    const out=dir??fileURLToPath(new URL('../exports/',import.meta.url))
    const result=await exportMatch(lib,{id,matchId,revision:Number(value)},out)
    console.log(JSON.stringify({outputDir:out,...result},null,2))
  }catch(e){console.error(e.message);process.exitCode=1}
}
