import fs from 'node:fs'
import vm from 'node:vm'
function worker(){
 const routes:any[]=[];const handlers:Record<string,any[]>={}
 const focus=jest.fn(),open=jest.fn(),show=jest.fn(async()=>{}),cacheDelete=jest.fn(async()=>true)
 const strategy=(kind:string)=>class{kind=kind;constructor(public options:any){}}
 const context:any={URL,Response,caches:{keys:async()=>['liftgo-user-data-v2','liftgo-static-v2'],delete:cacheDelete},console:{log:jest.fn(),warn:jest.fn()},importScripts:()=>{},workbox:{core:{skipWaiting(){},clientsClaim(){}},navigationPreload:{enable(){}},routing:{registerRoute:(match:any,strategy:any)=>routes.push({match,strategy})},strategies:{CacheFirst:strategy('cache'),NetworkFirst:strategy('network-first'),NetworkOnly:strategy('network-only'),StaleWhileRevalidate:strategy('stale')},expiration:{ExpirationPlugin:class{}},backgroundSync:{Queue:class{}}},self:{clients:{claim(){}},location:{origin:'https://synthetic.invalid'},addEventListener:(name:string,handler:any)=>(handlers[name]??=[]).push(handler),registration:{showNotification:show}},clients:{matchAll:async()=>[{url:'https://synthetic.invalid/povprasevanja/test',focus}],openWindow:open}}
 vm.runInNewContext(fs.readFileSync('public/sw.js','utf8'),context)
 return {routes,handlers,focus,open,show,cacheDelete}
}
it('private account API responses never use a shared offline cache',()=>{
 const w=worker();const route=w.routes.find(r=>r.match({url:new URL('https://synthetic.invalid/api/partner/me'),request:{destination:'',method:'GET'}}))
 expect(route.strategy.kind).toBe('network-only')
})
it('malformed push payload does not crash the push handler',async()=>{
 const w=worker();let pending:Promise<any>|undefined
 expect(()=>w.handlers.push[0]({data:{json:()=>{throw new Error('invalid JSON')}},waitUntil:(p:Promise<any>)=>{pending=p}})).not.toThrow()
 await pending;expect(w.show).toHaveBeenCalled()
})
it('relative notification links focus an existing matching tab',async()=>{
 const w=worker();let pending:Promise<any>|undefined
 w.handlers.notificationclick[0]({notification:{close:jest.fn(),data:{url:'/povprasevanja/test'}},waitUntil:(p:Promise<any>)=>{pending=p}})
 await pending;expect(w.focus).toHaveBeenCalled();expect(w.open).not.toHaveBeenCalled()
})

it('activation clears old private responses while retaining public static cache',async()=>{
 const w=worker();let pending:Promise<any>|undefined
 w.handlers.activate[0]({waitUntil:(p:Promise<any>)=>{pending=p}})
 await pending
 expect(w.cacheDelete).toHaveBeenCalledWith('liftgo-user-data-v2')
 expect(w.cacheDelete).not.toHaveBeenCalledWith('liftgo-static-v2')
})
