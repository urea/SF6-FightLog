export function createPlaylist(){
  let items=[],position=-1
  const current=()=>items[position]
  function clear(){items=[];position=-1}
  function begin(matches){
    items=matches.map(item=>({...item}))
    position=items.length?0:-1
    return current()
  }
  function resolve(record){
    const item=current()
    if(item&&record?.id===item.id&&record.durationMs>=item.endMs)
      return record.matches.find(m=>m.id===item.mid&&m.startMs===item.startMs&&m.endMs===item.endMs)
  }
  function step(direction){
    if(!current()||!items[position+direction])return
    position+=direction
    return current()
  }
  return {begin,clear,current,resolve,step,get length(){return items.length},get number(){return position+1}}
}
