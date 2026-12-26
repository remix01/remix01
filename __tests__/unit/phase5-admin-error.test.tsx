import {renderToStaticMarkup} from 'react-dom/server'
jest.mock('@/lib/supabase-admin',()=>({supabaseAdmin:{from:()=>{
 const q:any={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,then:(resolve:any)=>Promise.resolve({data:null,count:null,error:{message:'unavailable'}}).then(resolve)};return q
}}}))
import Page from '@/app/admin/migracije/page'
it('profile query failure shows an error without invented zero KPI values',async()=>{
 const html=renderToStaticMarkup(await Page())
 expect(html).toContain('Napaka pri branju podatkov')
 expect(html).not.toContain('Verificiranih')
})
