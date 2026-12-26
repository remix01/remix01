/** @jest-environment node */
let mockRole:string|null=null
let mockProvider=true
let mockQueryError=false
let mockSuspended=false
const mockRequireAdmin=jest.fn()
const mockLog=jest.fn()
const mockWrites=jest.fn()
const mockFrom=jest.fn((table:string)=>{
 const filters:Array<(row:any)=>boolean>=[];let payload:any
 const run=()=>{
  if(table==='obrtnik_profiles')return {data:mockProvider?{id:'worker'}:null,error:mockQueryError?{code:'08006',message:'Synthetic unavailable'}:null}
  const row={id:'worker',role:mockRole,is_suspended:mockSuspended}
  if(!filters.every(f=>f(row)))return {data:null,error:{code:'PGRST116'}}
  if(payload){mockWrites(payload);mockSuspended=payload.is_suspended}
  return {data:{id:'worker'},error:null}
 }
 const q:any={select:()=>q,update:(value:any)=>{payload=value;return q},eq:(key:string,value:any)=>{filters.push(r=>r[key]===value);return q},or:(value:string)=>{if(value!=='role.eq.obrtnik,role.is.null')throw Error('Unexpected role predicate');filters.push(r=>r.role==='obrtnik'||r.role===null);return q},maybeSingle:async()=>run(),single:async()=>run()}
 return q
})
jest.mock('@/lib/admin-auth',()=>({requireAdmin:(...args:any[])=>mockRequireAdmin(...args)}))
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:(table:string)=>mockFrom(table)},logAction:(...args:any[])=>mockLog(...args)}))
jest.mock('@/lib/services/canonicalWriteGateway',()=>({canonicalWriteGateway:{}}))
jest.mock('@/lib/notifications',()=>({sendNotification:jest.fn()}))
jest.mock('@/lib/onboarding/state-machine',()=>({transitionOnboardingState:jest.fn()}))
jest.mock('next/cache',()=>({revalidatePath:jest.fn()}))
import {suspendiranjPartnerja,reaktivirajPartnerja} from '@/app/admin/actions'
beforeEach(()=>{jest.clearAllMocks();mockRole=null;mockProvider=true;mockQueryError=false;mockSuspended=false;mockRequireAdmin.mockResolvedValue({userId:'synthetic-admin'})})
it.each(['obrtnik',null])('can suspend and reactivate an existing provider with role %s',async role=>{
 mockRole=role
 await suspendiranjPartnerja('worker','Synthetic reason');expect(mockSuspended).toBe(true)
 expect(await reaktivirajPartnerja('worker')).toEqual({success:true});expect(mockSuspended).toBe(false)
 expect(mockRole).toBe(role);expect(mockWrites.mock.calls.map(c=>c[0])).toEqual([{is_suspended:true},{is_suspended:false}])
 expect(mockRequireAdmin).toHaveBeenCalledWith(['super_admin','support'],'status')
 expect(mockLog).toHaveBeenCalledWith('synthetic-admin','PROVIDER_SUSPENDED','profiles','worker',undefined,expect.objectContaining({is_suspended:true}))
})
it.each(['narocnik','admin','future-role'])('does not suspend a profile with unrelated role %s',async role=>{
 mockRole=role;await expect(suspendiranjPartnerja('worker')).rejects.toBeDefined();expect(mockWrites).not.toHaveBeenCalled();expect(mockLog).not.toHaveBeenCalled()
})
it('a null role alone cannot establish that the account is a provider',async()=>{
 mockProvider=false;await expect(suspendiranjPartnerja('worker')).rejects.toBeDefined();expect(mockWrites).not.toHaveBeenCalled();expect(mockLog).not.toHaveBeenCalled()
})
it('provider lookup failure blocks the write and audit success',async()=>{
 mockQueryError=true;await expect(suspendiranjPartnerja('worker')).rejects.toBeDefined();expect(mockWrites).not.toHaveBeenCalled();expect(mockLog).not.toHaveBeenCalled()
})
it('non-admin reaches neither lookup nor update',async()=>{
 mockRequireAdmin.mockRejectedValue(Error('FORBIDDEN'));await expect(suspendiranjPartnerja('worker')).rejects.toThrow('FORBIDDEN');expect(mockFrom).not.toHaveBeenCalled();expect(mockLog).not.toHaveBeenCalled()
})
