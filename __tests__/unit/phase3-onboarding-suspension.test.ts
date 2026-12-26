jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{}}))
jest.mock('@/lib/events',()=>({eventBus:{emit:jest.fn()}}))
import { deriveOnboardingState } from '@/lib/onboarding/state-machine'
it('completed Stripe onboarding does not override disciplinary suspension',()=>{
  const snapshot = {userId:'synthetic',role:'obrtnik',obrtnikProfileExists:true,businessName:'Synthetic',description:'Synthetic',isVerified:true,verificationStatus:'verified',stripeAccountId:'acct_synthetic',stripeOnboarded:true,isSuspended:true}
  expect(deriveOnboardingState(snapshot as any).state).toBe('suspended')
})
