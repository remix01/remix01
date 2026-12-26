const mockList=jest.fn(),mockApply=jest.fn()
jest.mock('@/lib/stripe/client',()=>({stripe:{refunds:{list:(...args:any[])=>mockList(...args)}}}))
jest.mock('@/lib/services/paymentStateService',()=>({applyStripePaymentEvent:(...args:any[])=>mockApply(...args)}))
jest.mock('@/lib/stripe/handlers/checkoutCompleted',()=>({handleCheckoutCompleted:jest.fn()}))
jest.mock('@/lib/stripe/handlers/paymentSucceeded',()=>({handlePaymentSucceeded:jest.fn(),syncEscrowPayment:jest.fn()}))
jest.mock('@/lib/stripe/handlers/paymentFailed',()=>({handlePaymentFailed:jest.fn()}))
jest.mock('@/lib/stripe/handlers/subscriptionUpdated',()=>({handleSubscriptionUpdated:jest.fn()}))
jest.mock('@/lib/stripe/handlers/connectAccount',()=>({handleConnectAccount:jest.fn()}))
jest.mock('@/lib/stripe/handlers/invoiceEvents',()=>({handleInvoicePaymentFailed:jest.fn(),handleInvoicePaymentSucceeded:jest.fn()}))
import {stripeWebhookHandlers} from '@/lib/stripe/handlers'
const refund=(id:string,amount:number)=>({id,amount,status:'succeeded',currency:'eur',charge:'ch_synthetic',payment_intent:'pi_synthetic'})
const event=(refunds:any)=>({id:'evt_synthetic',type:'charge.refunded',data:{object:{id:'ch_synthetic',payment_intent:'pi_synthetic',amount:25000,amount_refunded:25000,currency:'eur',refunded:true,refunds}}}) as any
beforeEach(()=>{jest.clearAllMocks();mockApply.mockResolvedValue({applied:true})})
it('reconciles a full refund made from multiple successful partial refunds',async()=>{
 await expect(stripeWebhookHandlers['charge.refunded'](event({data:[refund('re_a',10000),refund('re_b',15000)],has_more:false}))).resolves.toBeUndefined()
 expect(mockApply).toHaveBeenCalledWith(expect.objectContaining({eventKind:'charge_refunded',metadata:expect.objectContaining({refundIds:['re_a','re_b']})}))
})
it('reads the remaining refund pages before confirming the full returned amount',async()=>{
 mockList.mockResolvedValue({data:[refund('re_b',15000)],has_more:false})
 await expect(stripeWebhookHandlers['charge.refunded'](event({data:[refund('re_a',10000)],has_more:true}))).resolves.toBeUndefined()
 expect(mockList).toHaveBeenCalledWith(expect.objectContaining({charge:'ch_synthetic',starting_after:'re_a'}))
 expect(mockApply).toHaveBeenCalledTimes(1)
})
it('does not confirm a short or failed refund set as fully returned',async()=>{
 await expect(stripeWebhookHandlers['charge.refunded'](event({data:[refund('re_a',10000),{...refund('re_b',15000),status:'failed'}],has_more:false}))).rejects.toThrow()
 expect(mockApply).not.toHaveBeenCalled()
})
it.each([
 {rows:[{...refund('re_a',25000),currency:'usd'}]},
 {rows:[{...refund('re_a',25000),charge:'ch_other'}]},
 {rows:[refund('re_a',10000),refund('re_a',15000)]},
])('rejects inconsistent refund references %#',async ({rows})=>{
 await expect(stripeWebhookHandlers['charge.refunded'](event({data:rows,has_more:false}))).rejects.toThrow('Refund references')
 expect(mockApply).not.toHaveBeenCalled()
})
