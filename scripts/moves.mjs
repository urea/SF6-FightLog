import {chooseMoves,coverage,findMoves,roster,versions} from '../lib/moves.mjs'

const help=[
  'node scripts/moves.mjs <キャラ名> [技名またはコマンド] [条件]',
  'node scripts/moves.mjs 本田 中足',
  'node scripts/moves.mjs ケン 迅雷下段',
  'node scripts/moves.mjs 本田 --category normal --startup-max 5',
  'node scripts/moves.mjs --list | --coverage | --versions',
  '',
  '--category normal|special|drive|throw|super_art|taunt',
  '--startup-max <発生の上限>   --limit <表示件数、既定25>',
  '--recorded YYYY-MM-DD      当日以前の取得を優先。対応パッチは別途確認',
  '--snapshot <コミットID>     7桁以上の前方一致で保存版を固定',
  '',
  '検索はPC内で完結。資料の版・出典・更新方法は reference/moves/README.md に記載。'
].join('\n')

async function run(args){
  if(!args.length||args[0]==='--help'||args[0]==='-h')return help
  const words=[],options={}
  let mode=''
  for(let i=0;i<args.length;i++){
    const arg=args[i]
    if(!arg.startsWith('--')){words.push(arg);continue}
    if(['--list','--coverage','--versions'].includes(arg)){
      if(mode)throw Error('一覧・集計・版のいずれかを選んでください')
      mode=arg
      continue
    }
    const key={'--snapshot':'snapshot','--recorded':'recorded','--category':'category','--startup-max':'startupMax','--limit':'limit'}[arg]
    if(!key||key in options||!args[i+1]||args[i+1].startsWith('--'))throw Error('オプションを確認してください。--help で使い方を表示します')
    options[key]=['startupMax','limit'].includes(key)?Number(args[++i]):args[++i]
  }
  if(mode&&(words.length||Object.keys(options).some(k=>k!=='snapshot'||mode==='--versions'))){
    throw Error('一覧・集計には --snapshot のみ併用可能です。--versions は単独で指定してください')
  }
  if(mode==='--versions')return versions()
  const name=words.shift()
  if(!name&&!mode)throw Error('キャラ名を指定してください。--list で確認できます')
  const data=await chooseMoves({name,...options})
  if(mode==='--list')return roster(data)
  if(mode==='--coverage')return coverage(data)
  return findMoves(data,name,words.join(' '),options)
}
try{
  const value=await run(process.argv.slice(2))
  console.log(typeof value==='string'?value:JSON.stringify(value,null,2))
}catch(e){
  console.error(e.code==='ENOENT'?'技データの保存版が見つかりません。reference/moves/README.md を確認してください':e.message)
  process.exitCode=1
}
