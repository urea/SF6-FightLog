// Keep the existing 1600-wide bar/YOU detector. Pack only the small 1080p
// lettering regions below it in the same FFmpeg stream. This avoids a second
// decode of the recording and losing strokes in Japanese names by downscaling.
const width=1600, barHeight=96, stripHeight=48
const bands=[
  [0,96,480], [1440,96,480],       // MR and player name
  [0,148,192], [1728,148,192],     // rank badge
  [0,16,128], [1792,16,128]        // character
]
const bandName=(i)=>'[band'+i+']'
const outName=(i)=>'[out'+i+']'
const names=fn=>bands.map((_,i)=>fn(i)).join('')
export const hudFilter=[
  '[0:v:0]fps=2:start_time=0,split[hud][text]',
  '[hud]crop=iw:ih*96/900:0:0,scale=1600:96:flags=bilinear[base]',
  '[text]crop=iw:ih*196/1080:0:0,scale=1920:196:flags=bilinear,split='+bands.length+names(bandName),
  ...bands.map(([x,y,w],i)=>bandName(i)+'crop='+[w,stripHeight,x,y].join(':')+outName(i)),
  names(outName)+'hstack=inputs='+bands.length+'[strip]',
  '[base][strip]vstack=inputs=2[packed]'
].join(';')
export const frameSize=width*(barHeight+stripHeight)*3

// One byte per pixel, in memory only. White text on the coloured panels has
// all three channels bright. Taking the minimum rejects much of the artwork.
export function textSamples(rgb, dy=0) {
  if (rgb.length<frameSize) return
  const shift=Math.round(dy*1.2)
  function strip(index,x0,x1,y0,y1,offsetY=shift) {
    const [,top,span]=bands[index]
    const left=bands.slice(0,index).reduce((sum,b)=>sum+b[2],0)
    const x=left+(index%2===0 ? x0 : span-x1)
    const y=barHeight+y0-top+offsetY
    const w=x1-x0,h=y1-y0
    if(y<barHeight||y+h>barHeight+stripHeight)return
    const gray=new Uint8Array(w*h)
    for(let row=0;row<h;row++){
      let offset=((row+y)*width+x)*3
      for(let col=0;col<w;col++,offset+=3)
        gray[row*w+col]=Math.min(rgb[offset],rgb[offset+1],rgb[offset+2])
    }
    return {width:w,height:h,gray}
  }
  return [0,1].map(i=>({
    fighter:strip(4+i,6,118,28,52),
    mr:strip(i,16,156,109,132),
    mrPanel:strip(i,16,156,104,140,0),
    opponent:strip(i,200,476,108,134),
    // A wider fixed-height crop for comparing stationary letters, including
    // low punctuation. Bar sampling can move vertically between frames.
    panel:strip(i,200,476,104,140,0),
    rank:strip(2+i,12,180,163,186)
  }))
}
