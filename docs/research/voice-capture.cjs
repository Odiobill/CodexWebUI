const {chromium,webkit,devices}=require('playwright')
;(async()=>{
  const server=require('node:http').createServer((req,res)=>{
    const data=req.url==='/frames.js' ? {
        contentType:'text/javascript',
        body:`registerProcessor('frames',class extends AudioWorkletProcessor {
          process(inputs) {
            const channel=inputs[0]?.[0]
            if(channel?.some(x=>x!==0)) { this.port.postMessage(channel); return false }
            return true
          }
        })`
      } : {contentType:'text/html',headers:{'Content-Security-Policy':"default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"},body:'<title>VO1</title>'}
    res.writeHead(200,{'Content-Type':data.contentType,...data.headers})
    res.end(data.body)
  })
  server.listen(0,'127.0.0.1')
  await require('node:events').once(server,'listening')
  try { for (const engine of [chromium,webkit]) {
    const browser=await engine.launch()
    try {
      const page=await browser.newPage(engine===webkit?devices['iPhone 13']:{})
      await page.goto('http://127.0.0.1:'+server.address().port+'/')
      console.log(engine.name(),browser.version(),await page.evaluate(async()=>{
        const SR=window.SpeechRecognition||window.webkitSpeechRecognition
        const result={secure:isSecureContext,mic:!!navigator.mediaDevices?.getUserMedia,
          speech:!!SR,local:!!SR&&'processLocally' in SR.prototype,worklet:!!window.AudioWorkletNode}
        result.recorder=!!window.MediaRecorder
        const ctx=new AudioContext(),osc=ctx.createOscillator(),dest=ctx.createMediaStreamDestination()
        osc.connect(dest)
        osc.start()
        await ctx.resume()
        try {
          await ctx.audioWorklet.addModule('/frames.js')
          const node=new AudioWorkletNode(ctx,'frames')
          const frames=new Promise(resolve=>node.port.onmessage=e=>resolve(e.data.length))
          osc.connect(node)
          node.connect(ctx.destination) // Processor writes silence.
          result.frames=await Promise.race([frames,new Promise(r=>setTimeout(()=>r(0),2000))])
          result.rate=ctx.sampleRate
          node.disconnect()
        } catch(e){result.frames=e.name}
        if(result.recorder) for(const mimeType of ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus']){
          if(!MediaRecorder.isTypeSupported(mimeType)){result[mimeType]=false;continue}
          try {
            const rec=new MediaRecorder(dest.stream,{mimeType})
            const blobs=[]
            rec.ondataavailable=e=>blobs.push(e.data)
            const done=new Promise(resolve=>rec.onstop=resolve)
            rec.start()
            await new Promise(resolve=>setTimeout(resolve,700))
            rec.stop()
            await done
            const blob=new Blob(blobs)
            result[mimeType]=[blobs[0]?.type,blob.size]
            try {result[mimeType].push((await ctx.decodeAudioData(await blob.arrayBuffer())).duration)}
            catch(e){result[mimeType].push(e.name)}
          }catch(e){result[mimeType]=e.name}
        }
        osc.stop()
        dest.stream.getTracks().forEach(t=>t.stop())
        await ctx.close()
        return result
      }))
    }finally{await browser.close()}
  }} finally {server.close()}
})()
