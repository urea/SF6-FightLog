// Supplement the existing, conservative player-name vote. Each frame here is
// a composite of a different group of HUD samples from this match only.
export function queuePlayerName(crop,frame,enqueue,rows){
  const {gray,width,height}=crop
  let last=-1,maxGap=0,run=0,wide=0,count=0
  for(let x=0;x<width;x++){
    let ink=false
    for(let y=2;y<height-3;y++){
      if(gray[y*width+x]>=195){ink=true;break}
    }
    if(!ink){run=0;continue}
    if(!run){
      count++
      if(last>=0)maxGap=Math.max(maxGap,x-last-1)
    }
    run++
    wide=Math.max(wide,run)
    last=x
  }
  // An internal space or a faint separator could disappear in the OCR.
  if(maxGap>5||count<3)return
  rows.push({field:'playerShape',frame,count,wide})
  if(wide<=13)enqueue('playerLatin',frame,crop,[[90,215,5,4],[125,215,4,3]])
}

const text=row=>row.text.normalize('NFKC').trim()
const compact=row=>text(row).replace(/\s+/gu,'')
const distinct=(rows,key)=>new Set(rows.map(row=>row[key])).size

const tagPart=/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ーa-zA-Z0-9]+$/u
const mixed=/^(?:[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{2,}[.'・-]?[a-zA-Z]{2,}|[a-zA-Z]{2,}[.'・-]?[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{2,})$/u

function supportedSpellings(rows){
  const names=new Set()
  for(const [name,votes] of Map.groupBy(rows,compact)){
    if(distinct(votes,'frame')>=2&&distinct(votes,'style')>=2)names.add(name)
  }
  return names
}

// Preserve explicit separators before the ordinary vote can drop them.
// Only trust a full spelling repeated on raw frames AND both composites.
export function confirmedPlayerTag(rows){
  const raw=supportedSpellings(rows.filter(r=>r.field==='opponent'))
  const readings=rows.filter(r=>r.field==='stableName')
  const stable=supportedSpellings(readings)
  const candidates=new Set([...raw,...stable].filter(name=>name.includes('@')||mixed.test(name)))
  // Undefined defers to the ordinary vote. Conflicting or incomplete tags
  // return empty so that a truncated alternative cannot win instead.
  if(!candidates.size)return
  if(candidates.size!==1)return ''
  const [name]=candidates
  if(!raw.has(name)||!stable.has(name)||name.length>23)return ''
  const tagged=name.includes('@')
  if(tagged){
    const parts=name.split('@')
    if(parts.length!==2||!parts.every(part=>tagPart.test(part))||!/\p{L}/u.test(name))return ''
  }
  const shapes=rows.filter(r=>r.field==='playerShape')
  if(shapes.length!==2||distinct(shapes,'frame')!==2)return ''
  return shapes.every(s=>s.count>=name.length&&(tagged||s.wide>=12)&&
    distinct(readings.filter(r=>r.frame===s.frame&&compact(r)===name),'style')>=3)?name:''
}

export function supplementalPlayerName(rows,player){
  const shapes=rows.filter(r=>r.field==='playerShape')
  if(shapes.length!==2||distinct(shapes,'frame')!==2)return ''
  const latin=rows.filter(r=>r.field==='playerLatin')
  // Latin OCR can read a Japanese glyph as multiple ASCII letters. Require
  // all four reads to agree and one separate ink run per letter or symbol.
  if(latin.length===4&&shapes.every(s=>s.wide<=13&&
      distinct(latin.filter(r=>r.frame===s.frame),'style')===2)){
    const name=text(latin[0])
    if(/^[a-z][a-z0-9.'-]{2,22}$/i.test(name)&&shapes.every(s=>s.count===name.length)&&
        latin.every(r=>text(r)===name))return player(name)
  }
  return ''
}
