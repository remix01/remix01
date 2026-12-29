import {requireIsolatedSupabase,requireIsolatedDatabase,requireIsolatedApp,requireStripeTestMode} from '../helpers/isolatedEnvironment'
const mockFrom=jest.fn()
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:(...args:any[])=>mockFrom(...args)}}))
import {testDb} from '../integration/helpers/testDb'
const names=['LIFTGO_ISOLATED_TEST_DATABASE','NEXT_PUBLIC_SUPABASE_URL','LIFTGO_ISOLATED_TEST_SUPABASE_HOST','DATABASE_URL','LIFTGO_ISOLATED_TEST_DATABASE_HOST','TEST_BASE_URL','LIFTGO_ISOLATED_TEST_APP_HOST','STRIPE_SECRET_KEY','NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY']
const original=Object.fromEntries(names.map(k=>[k,process.env[k]]))
beforeEach(()=>names.forEach(k=>delete process.env[k]))
afterAll(()=>names.forEach(k=>{if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k]}))
it('credentials and a local URL alone do not authorize a destructive reset',()=>{
 process.env.NEXT_PUBLIC_SUPABASE_URL='http://localhost:54321';expect(requireIsolatedSupabase).toThrow('ISOLATED_TEST_ENV_REQUIRED')
})
it('the reset helper rejects an unapproved target before issuing any delete',async()=>{
 mockFrom.mockClear();process.env.NEXT_PUBLIC_SUPABASE_URL='https://unapproved.invalid'
 await expect(testDb.reset()).rejects.toThrow('ISOLATED_TEST_ENV_REQUIRED')
 expect(mockFrom).not.toHaveBeenCalled()
})
it('an unapproved remote project is rejected before SQL',()=>{
 process.env.LIFTGO_ISOLATED_TEST_DATABASE='1';process.env.NEXT_PUBLIC_SUPABASE_URL='https://unapproved.invalid';expect(requireIsolatedSupabase).toThrow('host has not been approved')
})
it('explicit disposable local database and app targets are allowed',()=>{
 Object.assign(process.env,{LIFTGO_ISOLATED_TEST_DATABASE:'1',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:54321',DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1:54322/synthetic',TEST_BASE_URL:'http://127.0.0.1:3000'})
 expect(requireIsolatedSupabase).not.toThrow();expect(requireIsolatedDatabase).not.toThrow();expect(requireIsolatedApp).not.toThrow()
})
it.each(['sk_live_synthetic','rk_live_synthetic','unexpected_synthetic'])('rejects non-test Stripe credentials %s',key=>{
 process.env.STRIPE_SECRET_KEY=key;process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY='pk_test_synthetic';expect(requireStripeTestMode).toThrow('STRIPE_TEST_MODE_REQUIRED')
})
it('a test secret with a live publishable key is also rejected',()=>{
 process.env.STRIPE_SECRET_KEY='sk_test_synthetic';process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY='pk_live_synthetic';expect(requireStripeTestMode).toThrow()
})
