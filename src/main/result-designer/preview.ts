import {BrowserWindow,session as electronSession} from 'electron'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {resultDesignPolicy} from '../../shared/result-design-document'
import {resultPresentationDocument} from './document'
import {deliveryText} from '../../shared/contact-content'
import {resultReadingDOMText} from '../../shared/result-reading-integrity'
import type {PreviewAction,PreviewObservation} from '../../shared/result-design'
import type {DesignPreviewPort,PreviewInput,PreviewSession,PreviewRequest} from './preview-port'

/** Dedicated renderer, ephemeral session, no preload or Node, no network or navigation. */
export class ElectronDesignPreview implements DesignPreviewPort {
  private sessions=new Map<string,PreviewSession>()
  private pendingWindows=new Set<()=>Promise<void>>()
  private stopped=false
  constructor(private directory:string){}
  async dispatch(message:PreviewRequest):Promise<unknown>{
    if(message.operation==='open'){
      const id=randomUUID(),session=await this.open(message.input,new AbortController().signal)
      if(this.stopped){await session.close();throw new Error('预览服务已关闭。')}
      this.sessions.set(id,session);return id
    }
    const session=this.sessions.get(message.sessionId)
    if(message.operation==='close'){if(session)await session.close();this.sessions.delete(message.sessionId);return}
    if(!session)throw new Error('预览会话已关闭。')
    return message.operation==='act'?session.act(message.action):session.inspect()
  }
  async close(){this.stopped=true;const close=[...this.pendingWindows];this.sessions.clear();await Promise.all(close.map(fn=>fn()))}
  async open(input:PreviewInput,signal:AbortSignal):Promise<PreviewSession>{
    signal.throwIfAborted()
    if(this.stopped)throw new Error('预览服务已关闭。')
    const {width,height,theme}=input.environment
    if(![375,1024].includes(width)||height!==(width===375?700:768)||!['light','dark'].includes(theme))throw new Error('预览视口无效。')
    const nonce=randomUUID(),url=`chouyu-result://preview/${randomUUID()}`
    const document=resultPresentationDocument(input.snapshot,input.code,input.environment,nonce)
    const ses=electronSession.fromPartition(`result-preview-${randomUUID()}`)
    ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));ses.setPermissionCheckHandler(()=>false)
    ses.webRequest.onBeforeRequest((details,callback)=>callback({cancel:details.url!==url||details.resourceType!=='mainFrame'}))
    const window=new BrowserWindow({show:false,width,height,useContentSize:true,focusable:false,webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false}})
    let closed=false,protocolRegistered=false
    const close=async()=>{if(closed)return;closed=true;this.pendingWindows.delete(close);clearTimeout(lifetime);signal.removeEventListener('abort',aborted);if(!window.isDestroyed())window.destroy();if(protocolRegistered)ses.protocol.unhandle('chouyu-result');await ses.clearStorageData()}
    const aborted=()=>{void close()};signal.addEventListener('abort',aborted,{once:true})
    const lifetime=setTimeout(()=>{void close()},120000)
    this.pendingWindows.add(close)
    const errors:string[]=[]
    window.webContents.on('console-message',details=>{if(details.level==='error')errors.push(details.message.slice(0,400))})
    window.webContents.on('render-process-gone',()=>errors.push('预览进程已退出'))
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    window.webContents.on('will-navigate',e=>e.preventDefault());window.webContents.on('will-attach-webview',e=>e.preventDefault())
    const bounded=async<T>(run:()=>Promise<T>):Promise<T>=>{
      if(closed)throw new Error('预览会话已关闭。');signal.throwIfAborted()
      let timer:ReturnType<typeof setTimeout>|undefined
      try{return await Promise.race([run(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{void close();reject(new Error('预览操作超时。'))},15000)})])}
      finally{clearTimeout(timer)}
    }
    // Code passed here is host-owned and runs in a separate JavaScript world.
    const inspect=async():Promise<PreviewObservation>=>bounded(async()=>{
      const observations=await window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:`(()=>{
        const semantic=${Boolean(input.code.a2ui)};
        const sections=${JSON.stringify(input.snapshot.sections.map(s=>({id:s.id,body:input.code.a2ui?deliveryText(s.body):s.body}))).replace(/</g,'\\u003c')};
        const visible=el=>{for(let p=el;p;p=p.parentElement){const s=getComputedStyle(p),alpha=s.color.startsWith('rgba(')?Number(s.color.slice(5,-1).split(',')[3]):1;if(alpha<0.9||s.display==='none'||s.visibility!=='visible'||Number(s.opacity)<0.9||parseFloat(s.fontSize)<12||s.clipPath!=='none'||s.filter!=='none')return false;if(['hidden','clip'].includes(s.overflowY)&&p.scrollHeight>p.clientHeight+2)return false}const r=el.getBoundingClientRect();return r.width>40&&r.height>12&&r.right>0&&r.left<innerWidth&&r.bottom+scrollY>0&&r.top+scrollY<document.documentElement.scrollHeight&&el.scrollHeight<=el.clientHeight+2};
        const normalize=text=>semantic?text.replace(/\\s/g,''):text;
        const semanticText=${resultReadingDOMText.toString()};
        const reached=[],intact=sections.every(s=>{const nodes=semantic?[...document.querySelectorAll('[data-result-section]')].filter(el=>el.getAttribute('data-result-section')===s.id).map(el=>el.querySelector('.contact-markdown')):[...document.querySelectorAll('[data-result-body]')].filter(el=>el.getAttribute('data-result-body')===s.id);if(nodes.length!==1||!nodes[0]||normalize(semantic?semanticText(nodes[0]):nodes[0].textContent)!==normalize(s.body))return false;if(visible(nodes[0]))reached.push(s.id);return true});
        const all=[...document.querySelectorAll('button,a[href],input,select,summary')];
        const controls=all.map((el,i)=>{el.setAttribute('data-preview-control',String(i));const targets=(el.getAttribute('data-reading-targets')||'').split(',').filter(Boolean);return {el,id:String(i),label:el.getAttribute('aria-label')||el.textContent?.trim()||'',...(targets.length?{targets}:{})}}).filter(c=>visible(c.el)).slice(0,100).map(({el,...c})=>c);
        return {complete:intact&&reached.length===sections.length,intact,reached,controls,overflow:document.documentElement.scrollWidth>innerWidth+2,scroll:{y:scrollY,maxY:Math.max(0,document.documentElement.scrollHeight-innerHeight)}};
      })()`}]) as {complete:boolean;intact:boolean;reached:string[];controls:{id:string;label:string;targets?:string[]}[];overflow:boolean;scroll:{y:number;maxY:number}}
      const screenshot=await window.webContents.capturePage(),screenshotId=randomUUID()
      mkdirSync(this.directory,{recursive:true});writeFileSync(join(this.directory,`${screenshotId}.png`),screenshot.toPNG())
      return {width,height,theme,screenshotId,imageUrl:screenshot.toDataURL(),contentComplete:observations.complete,
        contentIntact:observations.intact,reachedSections:observations.reached,scroll:observations.scroll,
        interactionsPassed:!observations.overflow&&observations.controls.every(c=>Boolean(c.label)),controls:observations.controls,
        errors:[...errors,...(observations.overflow?['页面横向溢出']:[])]}
    })
    try{
      // Serve the document in this ephemeral session only. Long results must not
      // enter Chromium's navigation URL (or be echoed into load failure messages).
      ses.protocol.handle('chouyu-result',request=>request.method==='GET'&&request.url===url
        ?new Response(document,{headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`${resultDesignPolicy(nonce)}; sandbox allow-scripts`,'Cache-Control':'no-store'}})
        :new Response('预览页面不存在。',{status:404}))
      protocolRegistered=true
      await bounded(()=>window.loadURL(url))
      if(input.code.a2ui)await bounded(()=>window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:`new Promise((resolve,reject)=>{const start=Date.now();const check=()=>{if(document.querySelector('[data-reading-error]'))return reject(Error('成果组件预览失败'));if(document.querySelectorAll('[data-reading-section]').length===${input.snapshot.sections.length})return requestAnimationFrame(()=>requestAnimationFrame(resolve));if(Date.now()-start>10000)return reject(Error('成果组件预览超时'));setTimeout(check,20)};check()})`}]))
      return {inspect,close,act:async(action:PreviewAction)=>{
        await bounded(async()=>{
          if(action.kind==='scroll'&&'fraction' in action&&Number.isFinite(action.fraction)&&action.fraction>=0&&action.fraction<=1)await window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:`window.scrollTo({top:Math.max(0,document.documentElement.scrollHeight-innerHeight)*${action.fraction},behavior:'instant'})`}])
          else if(action.kind==='scroll'&&'y' in action&&Number.isFinite(action.y)&&Math.abs(action.y)<=100000)await window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:`window.scrollTo({top:${action.y},behavior:'instant'})`}])
          else if(action.kind==='key'&&['Tab','Enter','Escape','ArrowDown','ArrowUp'].includes(action.key)){window.webContents.sendInputEvent({type:'keyDown',keyCode:action.key});window.webContents.sendInputEvent({type:'keyUp',keyCode:action.key})}
          else if(action.kind==='click'&&/^\d{1,3}$/.test(action.target)){
            const point=await window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:`(()=>{const el=document.querySelector('[data-preview-control="${action.target}"]');if(!el)throw Error('控件已失效');el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`}])
            window.webContents.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1});window.webContents.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1})
          }else throw new Error('预览操作无效。')
          // Scroll listeners and layout changes must settle before inspection.
          await window.webContents.executeJavaScriptInIsolatedWorld(999,[{code:'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))'}])
        });return inspect()
      }}
    }catch(error){await close();throw error}
  }
}
