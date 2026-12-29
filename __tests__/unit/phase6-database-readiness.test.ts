let mockMissing:string[]=[]
const mockProbe=jest.fn()
const mockSelect=jest.fn(),mockLimit=jest.fn()
jest.mock('@/lib/env',()=>({getReadinessReport:()=>({readiness:{required:[{feature:'supabase',missing:mockMissing}]}})}))
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:()=>({select:(...args:any[])=>{mockSelect(...args);return{limit:(n:number)=>{mockLimit(n);return{abortSignal:(signal:AbortSignal)=>mockProbe(signal)}}}}})}}))
import { checkDatabaseReadiness } from '@/lib/supabase/readiness'
beforeEach(()=>{mockMissing=[];jest.clearAllMocks();mockProbe.mockResolvedValue({error:null})})
it('requires an actual successful bounded database response without row data',async()=>{
 expect(await checkDatabaseReadiness()).toBe(true)
 expect(mockSelect).toHaveBeenCalledWith('id',{head:true});expect(mockLimit).toHaveBeenCalledWith(0)
 expect(mockProbe.mock.calls[0][0]).toBeInstanceOf(AbortSignal)
})
it('query failure and timeout both degrade readiness',async()=>{
 mockProbe.mockResolvedValue({error:{code:'08006'}});expect(await checkDatabaseReadiness()).toBe(false)
 mockProbe.mockRejectedValue(new Error('Synthetic timeout'));expect(await checkDatabaseReadiness()).toBe(false)
})
it('missing credentials prevent a database probe',async()=>{
 mockMissing=['SUPABASE_SERVICE_ROLE_KEY'];expect(await checkDatabaseReadiness()).toBe(false);expect(mockProbe).not.toHaveBeenCalled()
})
