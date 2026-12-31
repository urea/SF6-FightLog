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

export function supplementalPlayerName(rows,player){
  const shapes=rows.filter(r=>r.field==='playerShape')
  if(shapes.length!==2||distinct(shapes,'frame')!==2)return ''
  const raw=rows.filter(r=>r.field==='opponent')
  const latin=rows.filter(r=>r.field==='playerLatin')
  // Latin OCR can read a Japanese glyph as multiple ASCII letters. Require
  // all four reads to agree and one separate ink run per letter or symbol.
  if(latin.length===4&&shapes.every(s=>s.wide<=13&&
      distinct(latin.filter(r=>r.frame===s.frame),'style')===2)){
    const name=text(latin[0])
    if(/^[a-z][a-z0-9.'-]{2,22}$/i.test(name)&&shapes.every(s=>s.count===name.length)&&
        latin.every(r=>text(r)===name))return player(name)
  }
  // Mixed kana/Latin tags require independent support in both Japanese
  // composites AND the uncombined frames. Never infer missing separators.
  const readings=rows.filter(r=>r.field==='stableName')
  for(const name of new Set(readings.map(compact))){
    if(name.length>23||!/^(?:[\p{Script=Katakana}\p{Script=Hiragana}ー]{2,}[a-zA-Z]{2,}|[a-zA-Z]{2,}[\p{Script=Katakana}\p{Script=Hiragana}ー]{2,})$/u.test(name))continue
    if(!shapes.every(s=>s.wide>=12&&s.count>=name.length&&
      distinct(readings.filter(r=>r.frame===s.frame&&compact(r)===name),'style')>=3))continue
    const support=raw.filter(r=>compact(r)===name)
    if(distinct(support,'frame')>=2&&distinct(support,'style')>=2)return name
  }
  return ''
}
