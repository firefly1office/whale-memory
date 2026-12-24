// 依赖由入口传入。此页面没有连接线上账号的能力。
export function mountDesk(openSession){
  const $=id=>document.getElementById(id)
  const icons={
    pen:'M13 6l5 5m-4-6 2-2q1-1 2 0l3 3q1 1 0 2L8 21H3v-5z',
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    moon:'M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z',
    calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M7 3v4M17 3v4M4 10h16M8 15h3',
    back:'M20 12H4M11 5l-7 7 7 7',plus:'M5 12h14M12 5v14',
    cross:'M5 5l14 14M5 19 19 5',pause:'M8 5v14M16 5v14',
    history:'M3 4v5h5M3 9a9 9 0 1 1 .5 7M12 7v5l4 2',
    save:'M4 3h13l4 4v14H3V3zm3 18v-8h10v8M8 3v5h8V3',
    device:'M3 5h18v12H3zM1 20h22',
    check:'M4 12l5 5L20 6',arrow:'M9 6l6 6-6 6'
  }
  function icon(name){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('class','icon')
    svg.setAttribute('aria-hidden','true')
    const p=document.createElementNS(svg.namespaceURI,'path')
    p.setAttribute('d',icons[name])
    svg.append(p)
    return svg
  }
  document.querySelectorAll('[data-icon]').forEach(el=>el.prepend(icon(el.dataset.icon)))
  // 海岸铺满横幅，日轮、灯塔和船保留原比例。窄屏将两侧主体移回画内。
  const scene=document.querySelector('.scene')
  function frame(){
    const {width,height}=scene.getBoundingClientRect()
    if(!height)return
    const ratio=(width/1600)/(height/540)
    const shift=Math.max(0,(width-innerWidth)/width)*1600
    for(const el of scene.querySelectorAll('[data-anchor]')){
      const [x,y,portrait]=el.dataset.anchor.split(' ').map(Number)
      const dx=(portrait-x)*Math.min(1,shift/476)
      const scale=Math.min(1,1/ratio)
      el.setAttribute('transform','translate('+(x+dx)+' '+y+') scale('+scale+' '+scale*ratio+') translate('+(-x)+' '+(-y)+')')
    }
  }
  new ResizeObserver(frame).observe(scene)
  const statusNames={active:'可编辑',paused:'已搁置',done:'已定稿'}
  const messages={
    forbidden:'当前没有访问权限，或这个页面已经失效。草稿仍留在编辑框里，请重新打开书桌。',
    invalid:'请检查输入的内容。',not_found:'没有找到这一项。',
    inactive:'作品已搁置或定稿。请重新打开后再恢复。',
    read_required:'请重新打开当前稿后再保存。',conflict:'内容已经变化，请重新打开。',
    create_pending:'上次新建的结果还未确认。请先保留文字，去作品架核对。要另建一件，请从「新建作品」开始。',
    operation_conflict:'这次操作与此前同号操作不一致，请重新打开后再试。',
    storage_error:'这次操作的结果未确认。请保留当前内容，稍后再核对。',
    unconfirmed:'结果未确认。请保留当前内容；原样重试会沿用本次操作号。',
    page_expired:'这个页面已失效。草稿仍留在编辑框里，请重新打开书桌。',
    no_opportunity:'现在没有开放的空档。可以先在「我的空档」留出一段时间。',
    not_open:'空档还没到点。到点后再从书架或新建作品进入。',
    closing:'这段时间正在收尾，暂时不能写入。草稿已留在编辑框里。',
    deadline:'这段时间已截止，这次操作的结果未确认。请保留当前内容。',
    unresolved:'有尚未确认的保存，当前已暂停写入和新预约。请保留草稿，等待受信核对。',
    unavailable:'书桌宿主暂不可用。请保留当前内容。',
    budget:'本次可用的操作次数已用完。',
    quota:'这次空档的可开放次数已用完。',
    overlap:'这段时间与已有空档重叠。',
    outside_window:'这段时间超出了可安排的范围。',
    too_late:'这段时间已经开始或结束，不能再改约。'
  }
  let session,active=null,view,busy=false,pendingExit=null,historyPage=0,plan,toastTimer
  let uncertain=false, historical=false
  const retries=new Map()
  const isDirty=()=>view==='editor'&&($('text').value!==(active?.text??'')||$('title').value!==(active?.title??''))
  function say(message){
    const dlg=document.querySelector('dialog[open]')
    if(dlg){
      let m=dlg.querySelector('.message')
      if(!m){
        m=document.createElement('p')
        m.className='message'
        m.setAttribute('role','alert')
        dlg.append(m)
      }
      m.textContent=message
      return
    }
    clearTimeout(toastTimer)
    $('toast').textContent=message
    $('toast').hidden=false
    toastTimer=setTimeout(()=>{$('toast').hidden=true},4500)
  }
  async function run(fn){
    if(busy)return
    busy=true
    const fields=[$('text'),$('title')]
    const editable=fields.filter(f=>!f.readOnly)
    for(const f of editable)f.readOnly=true
    try{
      await fn()
    }catch(e){
      say(messages[e.code]||messages.storage_error)
    }finally{
      busy=false
      if(view==='editor')editorControls()
    }
  }
  const on=(id,fn)=>$(id).onclick=()=>run(fn)
  const read=(name,args={})=>session.invoke(name,args)
  // 提交结果不明时，同一页面重试原请求必须沿用原操作号，不能再创建一份作品。
  async function write(name,args){
    const body=JSON.stringify(args)
    const old=retries.get(name)
    // 新建回执不明时，编辑内容不代表要求再创建一件。
    const pendingCreate=name==='workspace_create'&&old
    if(pendingCreate&&(old.blocked||old.body!==body))throw {code:'create_pending'}
    const operationId=old?.body===body?old.operationId:crypto.randomUUID()
    retries.set(name,{body,operationId})
    let response
    try{response=await read(name,{...args,operationId})}catch{}
    if(!response||response.code==='storage_error'){
      if(name.startsWith('workspace_'))uncertain=true
      throw {code:'unconfirmed'}
    }
    // 旧号跨空档被拒不代表原稿未落库，保留操作号直至明确离开。
    if(pendingCreate&&!response.ok){
      if(response.code==='operation_conflict'){
        retries.set(name,{...old,blocked:true})
        throw {code:'create_pending'}
      }
      return response
    }
    retries.delete(name)
    return response
  }
  function checked(obj){if(!obj?.ok)throw obj??new Error();return obj}
  function show(id){
    $('toast').hidden=true
    for(const section of document.querySelectorAll('main>section'))section.hidden=section.id!==id
    document.querySelector('nav').hidden=id==='rest'
    $('items').replaceChildren()
    $('text').value=''
    $('title').value=''
    $('preview').textContent=''
    $('conflict').hidden=true
    $('version').textContent=''
    $('draft').textContent=''
    active=null
    uncertain=false
    historical=false
    retries.clear()
    view=id
    window.scrollTo(0,0)
  }
  function leave(fn){
    if(!isDirty()&&!uncertain)return fn()
    pendingExit=fn
    $('warning').showModal()
  }
  on('stay',()=>$('warning').close())
  on('discard',()=>{
    const action=pendingExit
    $('warning').close()
    pendingExit=null
    return action?.()
  })
  for(const dlg of document.querySelectorAll('dialog')){
    const cross=dlg.querySelector('.cross')
    if(cross)cross.onclick=()=>dlg.close()
    dlg.addEventListener('close',()=>{
      if(dlg.open)return
      dlg.querySelector('.message')?.remove()
      if(dlg.id==='versions')$('preview').textContent=''
      if(dlg.id==='slot'){
        stopSlotPoll()
        slotFormDirty=false
        plan=null
        $('current').textContent=''
        for(const input of dlg.querySelectorAll('input'))input.value=''
      }
      if(dlg.id==='warning')pendingExit=null
    })
  }
  function home(){
    if(!session)session=openSession()
    $('today').textContent=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'}).format(new Date()).replace('日','日  ·  ')
    show('home')
    frame()
  }
  on('brand',()=>leave(home))
  on('open',home)
  on('homeFromShelf',home)
  function close(){
    stopSlotPoll()
    session?.close()
    session=null
    show('rest')
  }
  on('close',()=>leave(close))
  async function shelf(){
    const {items}=checked(await read('workspace_list'))
    show('library')
    $('empty').hidden=!!items.length
    for(const item of items){
      const b=document.createElement('button')
      b.className='entry'
      const cover=document.createElement('span')
      cover.className='cover'
      cover.append(icon('book'))
      const title=document.createElement('strong')
      title.textContent=item.title.trim()?item.title:'未命名'
      const state=document.createElement('span')
      state.textContent=statusNames[item.status]
      state.append(icon('arrow'))
      b.append(cover,title,state)
      b.onclick=()=>run(()=>load(item.itemId))
      $('items').append(b)
    }
  }
  on('shelf',shelf)
  on('libraryFromEditor',()=>leave(shelf))
  function editorControls(){
    const writable=!active||active.status==='active'
    $('title').readOnly=!!active
    $('title').title=active?'保存后标题固定':''
    $('text').readOnly=!writable
    $('state').textContent=active?statusNames[active.status]:'新作品'
    $('version').textContent=active?'第 '+active.revision+' 版':''
    $('states').hidden=!active
    $('resume').hidden=writable
    $('pause').hidden=$('finish').hidden=!writable
    $('save').hidden=!writable
    $('history').hidden=!active
    $('draft').textContent=uncertain?'需要重新载入核对':isDirty()?'有未保存的改动':active?'已保存':''
    const blocked=retries.get('workspace_create')?.blocked===true
    if(blocked)$('draft').textContent='新建结果待核对，请先保留文字并查看作品架'
    $('save').disabled=blocked||!!active&&!isDirty()
    $('pause').disabled=$('finish').disabled=isDirty()
  }
  function editor(row){
    show('editor')
    active=row
    $('title').value=row?.title??''
    $('text').value=row?.text??''
    $('text').scrollTop=0
    $('text').style.height=''
    editorControls()
    if(!row)$('title').focus()
  }
  on('new',()=>editor(null))
  on('another',()=>editor(null))
  $('title').oninput=$('text').oninput=editorControls
  async function load(itemId){
    editor(checked(await read('workspace_read',{itemId})))
  }
  function protect(r){
    if(!r.ok&&['inactive','conflict','read_required'].includes(r.code))$('conflict').hidden=false
    return checked(r)
  }
  async function save(){
    const title=$('title').value, text=$('text').value
    if(title.length>200){say('标题过长，请缩短到 200 个字符以内。');return}
    if(new TextEncoder().encode(text).length>16384){say('正文超过 16 KiB，未提交。请先复制保留原文。');return}
    const row=active
    // 查旧版后本次机会的写凭证可能失效。只在明确保存时复核原基线，绝不替换编辑框。
    if(row&&historical){
      const head=protect(await read('workspace_read',{itemId:row.itemId}))
      if(head.version!==row.version||head.revision!==row.revision||head.status!=='active'||head.text!==row.text)
        return protect({ok:false,code:'conflict'})
      historical=false
    }
    const res=protect(await (row?
      write('workspace_save',{itemId:row.itemId,baseRevision:row.revision,baseVersion:row.version,text}):
      write('workspace_create',{title,text})))
    // 写入成功后按回执对应的版本复核，不能把较新的正文当作本次保存。
    active={itemId:res.itemId,title,text,version:res.version,revision:res.revision,status:res.status}
    $('title').value=title
    let next
    try{next=await read('workspace_read',{itemId:res.itemId})}catch{}
    if(!next?.ok||next.version!==res.version||next.text!==text||next.title!==title){
      uncertain=true
      $('conflict').hidden=false
      say('收到保存回执，最新内容尚未核实。请先保留编辑框里的文字。')
      return
    }
    active=next
    uncertain=false
    $('conflict').hidden=true
    say(res.unchanged?'正文未变，保留原版':'已保存到书桌')
  }
  on('save',save)
  on('reload',()=>leave(()=>load(active.itemId)))
  for(const [button,status] of [['pause','paused'],['finish','done'],['resume','active']]){
    on(button,async()=>{
      // 查看历史后，网关的本次读凭证已按受信语义清掉；改状态前先重新读当前稿，
      // 并核对仍与编辑框里的作品一致，不把旧基线带进新写。
      if(historical){
        const head=protect(await read('workspace_read',{itemId:active.itemId}))
        if(head.version!==active.version||head.revision!==active.revision||
           head.status!==active.status||head.text!==active.text)
          return protect({ok:false,code:'conflict'})
        historical=false
      }
      const r=protect(await write('workspace_set_status',{itemId:active.itemId,baseVersion:active.version,status}))
      await load(r.itemId)
      say(statusNames[status])
    })
  }
  async function preview(revision){
    const row=checked(await read('workspace_read',{itemId:active.itemId,revision}))
    historical=true
    historyPage=revision
    $('preview').textContent=row.text
    $('preview').scrollTop=0
    $('page').textContent='第 '+revision+' 版'
    $('prev').disabled=revision<=1
    $('next').disabled=revision>=active.revision
    if(!$('versions').open)$('versions').showModal()
  }
  on('history',()=>preview(active.revision))
  on('prev',()=>preview(historyPage-1))
  on('next',()=>preview(historyPage+1))
  const shanghai=ms=>new Date(ms+8*3600000).toISOString().slice(0,19)
  const dateOf=ms=>shanghai(ms).slice(0,10)
  const clockTime=ms=>{const t=shanghai(ms).slice(11,19);return t.endsWith(':00')?t.slice(0,5):t}
  const display=ms=>{const s=shanghai(ms);return s.slice(0,10)+' '+(s.endsWith(':00')?s.slice(11,16):s.slice(11,19))}
  const timeInput=ms=>{const t=shanghai(ms).slice(11,19);return t.endsWith(':00')?t.slice(0,5):t}
  const timeOfInput=(date,time)=>{
    const m=/^(\d\d):(\d\d)(?::(\d\d))?$/.exec(time)
    return m?Date.parse(date+'T'+m[1]+':'+m[2]+':'+(m[3]??'00')+'+08:00'):NaN
  }
  const slotStateLabel=state=>({
    none:'还没有安排空档',
    scheduled:'已安排（到点由宿主开放）',
    offered:'已到点，等待进入',
    active:'开放中（写者在线）',
    closing:'正在收尾（撤回或截止已受理，写者尚未退出）',
    closed:'已结束',
    cancelled:'已撤回',
    expired:'已过期',
    not_entered:'到点未进入',
    blocked:'已被阻断',
    unresolved:'未决（保存结果未确认，新空档已暂停）',
    declined:'已婉拒'
  }[state]??'状态未知')
  let slotFormDirty=false, slotTimer=null, slotPollBusy=false
  function windowText(slot){
    if(!slot)return ''
    const end=dateOf(slot.startMs)===dateOf(slot.endMs)?clockTime(slot.endMs):display(slot.endMs)
    return display(slot.startMs)+' — '+end
  }
  function fillSlotInputs(view){
    const now=Date.now()
    $('date').min=dateOf(now)
    if(view.canEdit&&view.slot){
      $('date').value=dateOf(view.slot.startMs)
      $('start').value=timeInput(view.slot.startMs)
      $('end').value=timeInput(view.slot.endMs)
    }else{
      const next=now+86400000
      $('date').value=dateOf(next)
      $('start').value='15:00'
      $('end').value='16:00'
    }
    slotFormDirty=false
  }
  function renderSlot(view,{fill=false,keepPlan=false}={}){
    if(!keepPlan)plan=view
    const label=slotStateLabel(view.state)
    let text=view.slot?label+' · '+windowText(view.slot):label
    if(view.state==='unresolved'&&view.reason==='process_lost')text+=' · 写者异常退出'
    if(view.scopeUnresolved&&view.state!=='unresolved')text+=' · 另有未决保存，新空档已暂停'
    $('current').textContent=text
    const editable=!!(view.canEdit||view.canSchedule)
    $('date').disabled=$('start').disabled=$('end').disabled=!editable
    $('plan').disabled=!editable
    $('plan').textContent=view.canEdit?'保存改约':(view.canSchedule?'留出空档':'暂不可安排')
    $('cancelSlot').hidden=!view.canCancel
    $('cancelSlot').disabled=!view.canCancel
    if(fill)fillSlotInputs(view)
  }
  function stopSlotPoll(){
    if(slotTimer){clearInterval(slotTimer);slotTimer=null}
  }
  async function refreshSlot(){
    if(!$('slot').open||slotPollBusy)return
    slotPollBusy=true
    try{
      const prev=plan
      const view=checked(await read('time_read'))
      renderSlot(view,{keepPlan:true})
      const wasEditable=!!(prev&&(prev.canEdit||prev.canSchedule))
      if(!wasEditable&&(view.canEdit||view.canSchedule)&&!slotFormDirty)fillSlotInputs(view)
    }catch{}
    finally{slotPollBusy=false}
  }
  function startSlotPoll(){
    stopSlotPoll()
    slotTimer=setInterval(refreshSlot,500)
  }
  async function calendar(){
    const view=checked(await read('time_read'))
    slotFormDirty=false
    renderSlot(view,{fill:true})
    if(!$('slot').open)$('slot').showModal()
    startSlotPoll()
  }
  on('clock',calendar)
  async function book(cancel){
    if(!$('slot').open)return
    const baseVersion=plan.version
    const date=$('date').value
    const startMs=timeOfInput(date,$('start').value),endMs=timeOfInput(date,$('end').value)
    if(!cancel&&!(startMs>Date.now()&&endMs>startMs)){
      say('请选择未来的时间，结束须晚于同一天的开始。');return
    }
    if(!cancel&&endMs-startMs>3600000){say('一段时间最长 1 小时。');return}
    const result=await (cancel?write('time_cancel',{baseVersion}):write('time_set',{baseVersion,startMs,endMs}))
    if(result.code==='conflict'){say('空档已经更改，请关闭后重新查看。');return}
    checked(result)
    if(cancel){
      renderSlot(result)
      if(result.state==='closing')say('撤回已受理，写者正在退出。')
      else if(result.state==='cancelled')say('空档已撤回。')
      else if(result.state==='closed')say('空档已结束。')
      else if(result.alreadyClosing)say('这段时间正在收尾。')
      else say('空档状态已更新。')
      if(result.canSchedule&&!slotFormDirty)fillSlotInputs(result)
      return
    }
    $('slot').close()
    say(result.state==='scheduled'?'空档已安排，到点后由宿主开放。':'空档状态已更新。')
  }
  on('plan',()=>book(false))
  on('cancelSlot',()=>book(true))
  for(const id of ['date','start','end'])$(id).oninput=()=>{slotFormDirty=true}
  window.addEventListener('beforeunload',e=>{
    if(!isDirty()&&!uncertain)return
    e.preventDefault()
    e.returnValue=true
  })
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&view==='editor'){
      e.preventDefault()
      if(!document.querySelector('dialog[open]')&&!$('save').hidden&&!$('save').disabled)run(save)
    }
  })
  home()
}
