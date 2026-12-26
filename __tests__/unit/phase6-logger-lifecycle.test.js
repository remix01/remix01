const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const ts=require('typescript')

it.each(['lib/observability/agentLogger.ts','lib/agent/guardrails/rateGuard.ts'])('idle housekeeping in %s does not keep a Node process alive',modulePath=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'liftgo-logger-'))
 try{
  const source=ts.transpileModule(fs.readFileSync(path.join(process.cwd(),modulePath),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const file=path.join(dir,'idle.cjs')
  fs.writeFileSync(file,`const Module=require('node:module');const original=Module._load;Module._load=function(name,...args){if(name==='@/lib/supabase-admin')return {supabaseAdmin:{}};if(name==='@/lib/observability/alerting')return {anomalyDetector:{record(){}}};if(name==='@/lib/cache/redis-client')return {getRedis(){return null}};return original.call(this,name,...args)};\n${source}\nprocess.stdout.write('logger imported');`)
  const result=spawnSync(process.execPath,[file],{timeout:2000,encoding:'utf8'})
  expect(result.stdout).toContain('logger imported')
  expect(result.status).toBe(0)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
