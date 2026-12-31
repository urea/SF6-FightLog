// Read legacy media clocks for previously saved recordings and links.
import {clockMap} from '../web/timeline.js'
export {savedTime as mapSourceMs} from '../web/timeline.js'

export function mapFinalMs(trim,ms){
  const map=clockMap(trim)
  return map?map.backward(ms):ms
}
export function remapRecord(record,trim){
  const map=clockMap(trim)
  if(!map)return {...record}
  const matches=record.matches.map(m=>({...map.interval(m),rounds:m.rounds.map(map.required)}))
  const notes=record.notes.map(n=>({...n,timeMs:map.required(n.timeMs)}))
  return {...record,trim,durationMs:map.duration,matches,notes}
}
export function remapContext(context,trim){
  if(!context)return context
  const map=clockMap(trim),out={...context}
  if(!map)return out
  if(context.comments)out.comments=context.comments.map(c=>({...c,timeMs:map.required(c.timeMs)}))
  if(context.combos)out.combos=context.combos.map(map.interval)
  // A training threshold is a boundary, not an annotation on a frame.
  const t=context.trainingUntilMs
  if(t!=null)out.trainingUntilMs=map.forward(t)??map.ranges.find(r=>r.from>=t)?.start??map.duration
  return out
}
export function remapTimeline(data,trim){
  if(!data)return data
  const map=clockMap(trim),out={...data}
  if(!map)return out
  for(const field of ['points','drivePoints'])if(data[field])out[field]=data[field].flatMap(([t,...values])=>{
    const ms=map.forward(t)
    return ms==null?[]:[[ms,...values]]
  })
  for(const field of ['events','markers']){
    if(data[field])out[field]=data[field].flatMap(item=>{
      const timeMs=map.forward(item.timeMs)
      return timeMs==null?[]:[{...item,timeMs}]
    })
  }
  if(data.markerCoverage)out.markerCoverage=data.markerCoverage.map(map.forward).filter(t=>t!=null)
  if(data.context)out.context=remapContext(data.context,trim)
  return out
}
