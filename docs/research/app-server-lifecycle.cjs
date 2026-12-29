// Run from the checkout with Node 24 and npm ci. Only synthetic input.
const fs = require('node:fs'), http = require('node:http')
const {spawn} = require('node:child_process'), {once} = require('node:events')
const {setTimeout: sleep} = require('node:timers/promises')
const WS = require('ws')
process.umask(0o077)
async function until(test) {
  for (let i=0;i<200;i++) {
    if (test()) return
    await sleep(25)
  }
  throw Error('timeout: '+test)
}
async function run(mode,scenario) {
  const cwd = fs.mkdtempSync('/tmp/as1-run-'), sock = cwd+'/rpc'
  let stream, child, id=0, starts=0, steers=0, replies=0, calls=0
  const sockets=[]
  const server=http.createServer((req,res)=>{
    req.resume()
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
    calls++
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    const emit=(type,data)=>res.write('data: '+JSON.stringify({type,...data})+'\n\n')
    emit('response.created',{response:{id:'r'+calls}})
    const done=()=>{emit('response.completed',{response:{id:'r'+calls,status:'completed'}});res.end()}
    if (scenario==='question' && calls===1) {
      const item={type:'function_call',name:'request_user_input',call_id:'q',arguments:JSON.stringify({
        questions:[{id:'choice',header:'Pick',question:'Pick one?',options:[
          {label:'A',description:'First'},{label:'B',description:'Second'}]}]})}
      emit('response.output_item.added',{item})
      emit('response.output_item.done',{item})
      return done()
    }
    const item={type:'message',role:'assistant',id:'msg'+calls,content:[]}
    emit('response.output_item.added',{item})
    const delta=delta=>emit('response.output_text.delta',{delta})
    delta('alpha ')
    stream=()=>{
      delta('omega')
      emit('response.output_item.done',{item:{...item,content:[{type:'output_text',text:'alpha omega'}]}})
      done()
    }
    if (calls>1 && scenario!=='steer') stream()
  })
  const unix=mode.startsWith('unix')
  function launch() {
    child=spawn('codex',['app-server','--listen',unix?'unix://'+sock:'stdio://'],{
      cwd,env:{PATH:process.env.PATH,HOME:cwd,CODEX_HOME:cwd,
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1'},
      stdio:['pipe','pipe','ignore']})
  }
  async function connect() {
    const frames=[]
    let dropped
    const receive=s=>{
      const f=JSON.parse(s)
      if (f.method || f.id!==dropped) frames.push(f)
    }
    let send
    if (unix) {
      await until(()=>fs.existsSync(sock))
      const ws=new WS('ws+unix://'+sock+':/')
      sockets.push(ws)
      ws.on('message',receive)
      await once(ws,'open')
      send=x=>ws.send(JSON.stringify(x))
    } else {
      require('node:readline').createInterface({input:child.stdout}).on('line',receive)
      send=x=>child.stdin.write(JSON.stringify(x)+'\n')
    }
    async function rpc(method,params,drop=false) {
      const key=++id
      if (drop) dropped=key
      send({id:key,method,params})
      if (drop) return
      const find=()=>frames.find(f=>!f.method && f.id===key)
      await until(find)
      if (find().error) throw Error(method+' '+find().error.message)
      return find().result
    }
    await rpc('initialize',{clientInfo:{name:'as1_probe',version:'1'}})
    send({method:'initialized'})
    return {frames,rpc,send}
  }
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    fs.writeFileSync(cwd+'/config.toml',`model_provider="fixture"
model="gpt-5.4"
[features]
default_mode_request_user_input=true
[model_providers.fixture]
name="Fixture"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
request_max_retries=0
stream_max_retries=0
`)
    launch()
    const a=await connect()
    const {thread:{id:threadId}}=await a.rpc('thread/start',{cwd,sandbox:'read-only',approvalPolicy:'never'})
    const input=[{type:'text',text:'synthetic',text_elements:[]}]
    const op=crypto.randomUUID()
    starts++
    const ack=await a.rpc('turn/start',{threadId,input,clientUserMessageId:op},scenario==='lost')
    const question=f=>f.method==='item/tool/requestUserInput'
    const delta=f=>f.method==='item/agentMessage/delta'
    const terminal=f=>f.method==='turn/completed'
    await until(()=>a.frames.some(scenario==='question'?question:delta))
    const turnId=a.frames.find(f=>f.method==='turn/started').params.turn.id
    if (ack && ack.turn.id!==turnId) throw Error('identity')
    if (scenario==='steer') {
      steers++
      if ((await a.rpc('turn/steer',{threadId,expectedTurnId:turnId,input})).turnId!==turnId) throw Error('steer')
      await until(()=>calls===2)
    }
    if (unix) {
      const ws=sockets[0], closed=once(ws,'close')
      if (mode==='unix-close') ws.close()
      else ws.terminate()
      await closed
    } else {
      const closed=once(child,'exit')
      if (mode==='stdio-term') child.kill('SIGTERM')
      if (mode==='upstream-kill') child.kill('SIGKILL')
      child.stdin.end()
      await Promise.race([closed,sleep(2500,0,{ref:false})])
      if (child.exitCode===null && !child.signalCode) throw Error('child still alive')
      launch()
    }
    await sleep(400)
    const b=await connect()
    const read=async()=> (await b.rpc('thread/read',{threadId,includeTurns:true})).thread
    const view=t=>t.turns.map(u=>[u.id===turnId?'same':'other',u.status,
      u.items.map(x=>x.type==='agentMessage'?x.text:x.clientId===op?'matched':x.type)])
    const before=view(await read())
    const preResume=b.frames.filter(question).length
    const resumed=view((await b.rpc('thread/resume',{threadId})).thread)
    await sleep(400)
    const q=b.frames.find(question)
    if (q && q.params.threadId===threadId && q.params.turnId===turnId) {
      replies++
      b.send({id:q.id,result:{answers:{choice:{answers:['A']}}}})
    }
    stream?.()
    await sleep(1000)
    console.log(JSON.stringify({mode,scenario,starts,steers,replies,calls,preResume,before,resumed,
      questions:b.frames.filter(question).length,sameRequest:q && q.id===a.frames.find(question).id,
      deltas:b.frames.filter(delta).map(f=>f.params.delta),
      completed:b.frames.filter(terminal).map(f=>f.params.turn.id===turnId),final:view(await read())}))
  } finally {
    for (const ws of sockets) ws.terminate()
    if (child?.pid && child.exitCode===null && !child.signalCode) {
      const exit=once(child,'exit')
      child.kill('SIGKILL')
      await exit
    }
    server.closeAllConnections()
    server.close()
    fs.rmSync(cwd,{recursive:true,force:true})
  }
}
;(async()=>{
  for (const mode of ['unix-close','unix-drop','stdio-term','stdio-eof','upstream-kill'])
    for (const scenario of ['stream','steer','question','lost'])
      await run(mode,scenario)
})()
