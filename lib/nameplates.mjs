// The nameplate is a fixed, high-contrast wordmark. Draw approximate block
// shapes in a 6 x 10 grid; no portraits, user images or recording IDs needed.
// Each number is a six-bit row, high bit on the left.
const strokes={
 A:[30,63,51,51,51,63,51,51,51,51],
 B:[62,63,51,51,62,63,51,51,63,62],
 C:[30,63,51,48,48,48,48,51,63,30],
 D:[62,63,51,51,51,51,51,51,63,62],
 E:[63,63,48,48,62,62,48,48,63,63],
 F:[63,63,48,48,62,62,48,48,48,48],
 G:[30,63,51,48,55,55,51,51,63,30],
 H:[51,51,51,51,63,63,51,51,51,51],
 I:[63,63,63,63,63,63,63,63,63,63],
 J:[3,3,3,3,3,3,3,51,63,30],
 K:[51,51,51,54,60,60,54,51,51,51],
 L:[48,48,48,48,48,48,48,48,63,63],
 M:[51,63,63,63,63,51,51,51,51,51],
 N:[51,51,59,59,63,63,55,55,51,51],
 O:[30,63,51,51,51,51,51,51,63,30],
 P:[62,63,51,51,63,62,48,48,48,48],
 R:[62,63,51,51,63,62,54,51,51,51],
 S:[30,63,51,48,62,31,3,51,63,30],
 T:[63,63,12,12,12,12,12,12,12,12],
 U:[51,51,51,51,51,51,51,51,63,30],
 V:[51,51,51,51,51,51,51,30,30,12],
 W:[51,51,51,51,51,63,63,63,63,51],
 X:[51,51,51,30,12,12,30,51,51,51],
 Y:[51,51,51,51,30,12,12,12,12,12],
 Z:[63,63,3,6,6,12,24,48,63,63],
 '.':[0,0,0,0,0,0,0,0,63,63],
 '-':[0,0,0,0,63,63,0,0,0,0],
 ' ':[0,0,0,0,0,0,0,0,0,0]
}
const widths={I:3.5,J:8,E:8.4,L:7.4,K:8.4,M:10.4,T:8,W:11,'.':3.4,'-':6,' ':1}
const spellings={'AKI':'A.K.I.','E. HONDA':'E.HONDA','C. VIPER':'C.VIPER','M. BISON':'M.BISON'}
const W=112,H=24,h=16
// Compile the whole label before comparing. The recognizer never decodes
// individual letters or substitutes a similar-looking character in a name.
function pattern(name){
  const word=spellings[name]??name
  const gap=name==='AKI'?3.75:3.35
  let x=0
  const letters=[...word].map(c=>{
    const width=widths[c]??9
    const part={start:x,width,shape:strokes[c]}
    x+=width+gap
    return part
  })
  const width=Math.round(x-gap)
  const ink=[]
  for(const part of letters){
    const start=Math.round(part.start),end=Math.round(part.start+part.width)
    for(let y=0;y<h;y++){
      const mask=part.shape[Math.floor((y+.5)*10/h)]
      for(let col=start;col<end;col++){
        const bit=5-Math.floor((col-start+.5)*6/(end-start))
        if(mask&(1<<bit))ink.push(y*W+col)
      }
    }
  }
  return {name,width,ink:Uint16Array.from(ink)}
}
const templates=['AKI','BLANKA','CAMMY','CHUN-LI','C. VIPER','DEE JAY','DHALSIM','ED','ELENA',
  'GUILE','JAMIE','JP','JURI','KEN','KIMBERLY','LILY','LUKE','MAI','MANON',
  'M. BISON','RASHID','RYU','SAGAT','TERRY','VEGA','INGRID','YASMIN','YASMINE',
  'E. HONDA','AKUMA','GOUKI','ZANGIEF','MARISA','ALEX','ARJUN'].map(pattern)

// Reject flat bright areas of a portrait. Letters have a dark outline within
// five pixels even if the background is white.
function foreground(gray){
  const out=new Float32Array(W*H)
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const i=y*W+x,g=gray[i]
    if(g<130)continue
    let left=g,right=g,above=g,below=g
    for(let n=2;n<=5;n++){
      if(x>=n)left=Math.min(left,gray[i-n])
      if(x+n<W)right=Math.min(right,gray[i+n])
      if(y>=n)above=Math.min(above,gray[i-n*W])
      if(y+n<H)below=Math.min(below,gray[i+n*W])
    }
    const edge=Math.min(Math.max(left,right),Math.max(above,below))
    out[i]=Math.min(1,(g-130)/90,(g-edge)/85)
  }
  return out
}

// Compare a label to a fixed outer edge. Search a small translation only;
// the full HUD was already normalized to 1080p by detect-hud.
export function rankPlate(crop,right){
  if(crop?.width!==W||crop.height!==H||crop.gray?.length!==W*H)return []
  const a=foreground(crop.gray)
  const sums=new Float32Array(W+1)
  for(let x=0;x<W;x++){
    let energy=0
    for(let y=0;y<H;y++)energy+=a[y*W+x]**2
    sums[x+1]=sums[x]+energy
  }
  if(sums[W]<55)return []
  const ranked=[]
  for(const {name,width,ink} of templates){
    const start=right?W-4-width:6
    let score=0
    for(let x=start-1;x<=start+1;x++){
      const energy=sums[Math.min(W,x+width+3)]-sums[Math.max(0,x-3)]
      if(energy<ink.length*.38||energy>ink.length*2)continue
      const tail=right?sums[x]-sums[Math.max(0,x-13)]:sums[Math.min(W,x+width+13)]-sums[x+width]
      const norm=Math.sqrt((energy+tail*.75)*ink.length)
      for(let y=1;y<=5;y++){
        let dot=0
        const at=y*W+x
        for(let k=0;k<ink.length;k++)dot+=a[at+ink[k]]
        score=Math.max(score,dot/norm)
      }
    }
    ranked.push({name,score})
  }
  return ranked.sort((a,b)=>b.score-a.score)
}

// Count independent HUD samples, never multiple rescalings of a single frame.
// Leave weak or conflicting readings for the existing OCR fallback.
export function matchNameplate(shots,side){
  let name='',votes=0,frames=0
  for(const shot of shots){
    const crop=shot[side]?.fighter
    if(!crop)continue
    frames++
    const [a,b]=rankPlate(crop,side===1)
    if(!a||a.score<.725||a.score-b.score<.08)continue
    if(name&&name!==a.name)return ''
    name=a.name
    votes++
  }
  return votes>=2&&votes>=.6*frames?name:''
}
