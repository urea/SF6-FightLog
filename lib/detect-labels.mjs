// SF6-FightLog: YOU templates and player label matching adapted from sf6-combo-capture/hud.mjs.
const patterns = {
  match: [
    '##.....##....#####.....##....##',
    '###...##....#######....##....##',
    '.##...##...###...###...##....##',
    '.###.###...##.....##...##....##',
    '..#####...###.....###..##....##',
    '..#####...###......##..##....##',
    '...###....##.......##..##....##',
    '...###....###......##..##....##',
    '...###....###.....###..##....##',
    '...###.....##.....##...##....##',
    '...###.....###...###...###...##',
    '...###......#######.....######.',
    '...##........#####.......####..',
  ],
  cpu: [
    '##......###.....#####......##......##',
    '###.....##....########.....##......##',
    '.##....###...###....###....##......##',
    '.##....##....##......###...##......##',
    '..##..###...###.......##...##......##',
    '..##..##....##........###..##......##',
    '...#####....##........###..##......##',
    '...####.....##........###..##......##',
    '...####.....##........###..##......##',
    '....##......##........###..##......##',
    '....##......##........###..##......##',
    '....##......###.......##...##......##',
    '....##......###......###...##......##',
    '....##.......###.....###...###....###',
    '....##........#########.....########.',
    '....##.........#######.......######..',
    '.................##............##....',
  ],
};

const templates = Object.fromEntries(Object.entries(patterns).map(([kind, rows]) => [kind, {
  width: rows[0].length,
  height: rows.length,
  points: rows.flatMap((row, y) => Array.from(row, (mark, x) => mark === '#' ? [x, y] : null).filter(Boolean)),
}]));

function labelPixels(crop, threshold=152) {
  const { width, height, data } = crop;
  const mask = new Uint8Array(width * height);
  const stride = width + 1;
  const integral = new Uint16Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let whiteCount = 0;
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      const i = pixel * 4;
      const low = Math.min(data[i], data[i + 1], data[i + 2]);
      if (low >= threshold && Math.max(data[i], data[i + 1], data[i + 2]) - low <= 48 && data[i + 3] >= 128) {
        mask[pixel] = 1;
        whiteCount += 1;
      }
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + whiteCount;
    }
  }
  return { width, height, mask, stride, integral };
}

function matchLabel(pixels, template) {
  const { width, height, mask, stride, integral } = pixels;
  const expected = template.points.length;
  const maxCount = Math.min(expected * 1.7, template.width * template.height * 0.92);
  let best = 0;
  for (let y = 0; y <= height - template.height; y++) {
    const top = y * stride;
    const bottom = (y + template.height) * stride;
    for (let x = 0; x <= width - template.width; x++) {
      const count = integral[bottom + x + template.width] - integral[bottom + x]
        - integral[top + x + template.width] + integral[top + x];
      // A sparse or nearly solid patch cannot match the glyph contours.
      if (count < expected * 0.5 || count > maxCount) continue;

      let intersection = 0;
      for (const [dx, dy] of template.points) intersection += mask[(y + dy) * width + x + dx];
      const score = 2 * intersection / (expected + count);
      best = Math.max(best, score);
    }
  }
  return best;
}

export function labelConfidence(crop, region) {
  const template = templates[region.kind];
  if (!template || crop.width < template.width || crop.height < template.height) return 0;
  return matchLabel(labelPixels(crop), template);
}

// Short names can be skipped entirely by Windows OCR. Require both glyphs
// and their empty areas: J has a hook and P has no lower right leg.
export function looksLikeJP(crop, threshold=152) {
  const {width,height,mask} = labelPixels(crop,threshold)
  const spans = []
  let top = height, bottom = -1
  for (let x=0; x<width; x++) {
    let n=0
    for (let y=0; y<height; y++) {
      if (mask[y*width+x]) {
        top=Math.min(top,y)
        bottom=Math.max(bottom,y)
        n++
      }
    }
    if (!n) continue
    if (spans.at(-1)?.end === x) spans.at(-1).end++
    else spans.push({start:x,end:x+1})
  }
  const h = bottom-top+1
  if (spans.length !== 2 || h < 8 || h > 19 || spans[1].start-spans[0].end > h*.55) return false
  const boxes = spans.map(({start,end}) => end-start)
  if (boxes.some(w => w < h*.35 || w > h*1.15)) return false
  function density(i,x0,x1,y0,y1) {
    const x = spans[i].start, w = boxes[i]
    let count=0, n=0
    for(let a=Math.floor(x0*w);a<Math.ceil(x1*w);a++)
      for(let b=Math.floor(y0*h);b<Math.ceil(y1*h);b++){
        count+=mask[(top+b)*width+x+a]
        n++
      }
    return count/n
  }
  return density(0,.68,1,.08,.74)>.45 && density(0,0,.55,.16,.56)<.15 &&
    density(0,0,.43,.65,.95)>.20 && density(0,.16,.75,.82,1)>.37 &&
    density(1,0,.25,0,1)>.5 && density(1,.15,.8,0,.22)>.39 &&
    density(1,.74,1,.1,.49)>.25 && density(1,.42,.95,.68,1)<.13 &&
    density(1,.25,.74,.38,.60)>.24
}
