const mockAdminLoad = jest.fn()
let mockFailLoad = true
let mockUser: {id:string} | null = null
let mockAdmin: {id:string,aktiven:boolean,vloga:string} | null = null
const mockEq = jest.fn()
jest.mock('@supabase/ssr', () => ({createServerClient: () => ({auth:{getUser:async()=>({data:{user:mockUser},error:null})}})}))
jest.mock('@/lib/supabase-admin', () => {
  mockAdminLoad()
  if (mockFailLoad) throw new Error('Synthetic missing admin configuration')
  return {supabaseAdmin:{from:()=>({select(){return this},eq(...args:unknown[]){mockEq(...args);return this},maybeSingle:async()=>({data:mockAdmin,error:null})})}}
})
const request = () => ({url:'http://localhost/admin',nextUrl:new URL('http://localhost/admin'),headers:new Headers({host:'localhost'}),cookies:{getAll:()=>[]}})
beforeEach(() => {jest.resetModules();jest.clearAllMocks();mockFailLoad=true;mockUser=null;mockAdmin=null})
it('loading middleware does not initialize privileged database access', () => {
  expect(()=>require('../../proxy')).not.toThrow()
  expect(mockAdminLoad).not.toHaveBeenCalled()
})
it('a guest is redirected before loading the admin client', async () => {
  const {proxy}=require('../../proxy')
  const response=await proxy(request())
  expect(response.headers.get('location')).toContain('/prijava?redirectTo=%2Fadmin')
  expect(mockAdminLoad).not.toHaveBeenCalled()
})
it('an authenticated user is denied when the admin client cannot initialize', async () => {
  mockUser={id:'synthetic-user'}
  const log=jest.spyOn(console,'error').mockImplementation(()=>{})
  try {
    const {proxy}=require('../../proxy');const response=await proxy(request())
    expect(response.headers.get('location')).toBe('http://localhost/')
    expect(mockAdminLoad).toHaveBeenCalledTimes(1);expect(log).toHaveBeenCalled()
  } finally {log.mockRestore()}
})
it.each([null,{id:'synthetic-admin',aktiven:false,vloga:'support'}])('denies a missing or inactive admin record',async record=>{
  mockUser={id:'synthetic-user'};mockFailLoad=false;mockAdmin=record
  const {proxy}=require('../../proxy');const response=await proxy(request())
  expect(response.headers.get('location')).toContain('/prijava?redirectTo=%2Fadmin')
  expect(mockEq).toHaveBeenCalledWith('auth_user_id','synthetic-user')
})
it('retains the active admin check and user-scoped lookup',async()=>{
  mockUser={id:'synthetic-user'};mockFailLoad=false;mockAdmin={id:'synthetic-admin',aktiven:true,vloga:'support'}
  const {proxy}=require('../../proxy');const response=await proxy(request())
  expect(response.headers.get('x-middleware-next')).toBe('1')
  expect(mockEq).toHaveBeenCalledWith('auth_user_id','synthetic-user')
})
