// The PC may serve a private stylesheet and a small, explicitly trusted module
// tree. The browser only imports custom.js; it decides which plugins to import.
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'

const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false,bigint:true})
const maxFile=256*1024
function check(ok){if(!ok)throw Error('個人ファイルを読み込めません。')}
function fileBytes(file){
  const before=stat(file)
  check(before?.isFile()&&before.nlink===1n&&before.size<=maxFile)
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0))
  try{
    const opened=fs.fstatSync(fd,{bigint:true})
    check(opened.isFile()&&opened.nlink===1n&&opened.dev===before.dev&&opened.ino===before.ino&&opened.size===before.size)
    const buffer=Buffer.alloc(Number(opened.size))
    check(fs.readSync(fd,buffer)===buffer.length)
    return buffer
  }finally{fs.closeSync(fd)}
}

export function personalAssets(root){
  const dir=path.join(root,'personal')
  let modules=new Map()
  function stylesheet(){
    try{if(stat(dir)?.isDirectory())return fileBytes(path.join(dir,'style.css'))}catch{}
    return null
  }
  function refresh(){
    modules=new Map()
    try{
      if(!stat(dir)?.isDirectory()||!stat(path.join(dir,'custom.js')))return null
      const files=new Map([['custom.js',fileBytes(path.join(dir,'custom.js'))]])
      const plugins=path.join(dir,'plugins')
      if(stat(plugins)){
        check(stat(plugins).isDirectory())
        const names=fs.readdirSync(plugins).filter(name=>/\.js$/i.test(name)).sort()
        check(names.length<=32)
        for(const name of names){
          check(/^[\p{L}\p{N}_-]{1,100}\.js$/u.test(name)&&!/^(?:aux|prn|nul|con|com\d|lpt\d)\./i.test(name))
          files.set('plugins/'+name,fileBytes(path.join(plugins,name)))
        }
      }
      // Reuse the exact bytes approved by this browser. An edit changes every
      // module URL and requires a new opt-in, including after a data restore.
      const sum=createHash('sha256')
      for(const [name,bytes] of files)sum.update(JSON.stringify([name,bytes.length])).update(bytes)
      const revision=sum.digest('hex')
      for(const [name,bytes] of files)modules.set('/personal/'+revision+'/'+name,bytes)
      return {revision}
    }catch{
      return {error:'個人用JSを読み込めません。ファイルの名前、容量、リンクの有無を確認してください。'}
    }
  }
  function script(urlPath){
    try{return modules.get(decodeURIComponent(urlPath))??null}catch{return null}
  }
  return {refresh,stylesheet,script}
}
