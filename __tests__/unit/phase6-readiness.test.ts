const keys=['NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY','NEXT_PUBLIC_APP_URL','STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','STRIPE_CONNECT_WEBHOOK_SECRET','NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY']
const original=Object.fromEntries(keys.map(k=>[k,process.env[k]]))
afterEach(()=>{for(const k of keys){if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k]};jest.resetModules()})
it('development Supabase defaults cannot satisfy production readiness',()=>{
 Object.assign(process.env,{NEXT_PUBLIC_SUPABASE_URL:'http://localhost:54321',NEXT_PUBLIC_SUPABASE_ANON_KEY:'development-anon-key',SUPABASE_SERVICE_ROLE_KEY:'development-service-role-key',NEXT_PUBLIC_APP_URL:'https://qa.synthetic.invalid',STRIPE_SECRET_KEY:'sk_test_synthetic',STRIPE_WEBHOOK_SECRET:'whsec_synthetic',STRIPE_CONNECT_WEBHOOK_SECRET:'whsec_connect_synthetic',NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:'pk_test_synthetic'})
 jest.resetModules();const {getReadinessReport}=require('@/lib/env')
 const result=getReadinessReport();expect(result.readiness.ok).toBe(false)
 expect(result.readiness.required.find((r:any)=>r.feature==='supabase').missing).toEqual(expect.arrayContaining(['NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY']))
 expect(JSON.stringify(result)).not.toContain('development-service-role-key')
})
