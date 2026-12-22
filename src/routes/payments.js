import { Router } from 'express';
import Razorpay from 'razorpay';
import { createHmac,timingSafeEqual,randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';
import { requireAuth,requireRole } from '../middleware/auth.js';
import { asyncRoute,audit } from '../middleware/http.js';
import { reference } from '../services/validators.js';
import { portalFeatures } from '../services/learner-access.js';

const router=Router();
const secureEqualHex=(given,expected)=>{try{if(typeof given!=='string'||!/^[a-f0-9]{64}$/i.test(given))return false;const a=Buffer.from(given,'hex'),b=Buffer.from(expected,'hex');return a.length===b.length&&timingSafeEqual(a,b)}catch{return false}};
export function verifyRazorpaySignature(orderId,paymentId,signature,secret=config.RAZORPAY_KEY_SECRET){
  if(!orderId||!paymentId||!signature||!secret)return false;
  return secureEqualHex(signature,createHmac('sha256',secret).update(`${orderId}|${paymentId}`).digest('hex'));
}
function paymentDisabled(){const e=new Error('Online payments are unavailable until Razorpay is configured.');e.statusCode=503;e.code='PAYMENTS_NOT_CONFIGURED';return e}

router.get('/history',requireAuth,requireRole('student'),(req,res)=>{
  const student=db.prepare('SELECT id FROM students WHERE user_id=?').get(req.user.id);
  if(student&&!portalFeatures(student.id).billing)return res.status(403).json({error:{code:'FEATURE_DISABLED',message:'Billing is disabled by your administrator.'}});
  if(!student)return res.json({items:[]});
  const rows=db.prepare(`SELECT p.id,p.reference,p.amount_minor AS amountMinor,p.currency,p.status,p.purpose,p.paid_at AS paidAt,p.created_at AS createdAt,i.id AS invoiceId,i.invoice_number AS invoiceNumber
    FROM payments p LEFT JOIN invoices i ON i.payment_id=p.id WHERE p.student_id=? ORDER BY p.created_at DESC`).all(student.id);
  res.json({items:rows});
});

router.post('/orders',requireAuth,requireRole('student'),asyncRoute(async(req,res)=>{
  if(!config.razorpayEnabled)throw paymentDisabled();
  const invoiceId=String(req.body.invoiceId||'');
  const student=db.prepare('SELECT id FROM students WHERE user_id=?').get(req.user.id);
  if(student&&!portalFeatures(student.id).billing)return res.status(403).json({error:{code:'FEATURE_DISABLED',message:'Billing is disabled by your administrator.'}});
  const invoice=student&&db.prepare(`SELECT i.* FROM invoices i WHERE i.id=? AND i.student_id=? AND i.status='Issued'`).get(invoiceId,student.id);
  if(!invoice)return res.status(404).json({error:{code:'INVOICE_NOT_FOUND',message:'No payable invoice was found.'}});
  const existing=invoice.payment_id&&db.prepare("SELECT po.provider_order_id,p.id AS paymentId FROM payment_orders po JOIN payments p ON p.id=po.payment_id WHERE p.id=? AND p.status='Pending'").get(invoice.payment_id);
  if(existing)return res.json({keyId:config.RAZORPAY_KEY_ID,orderId:existing.provider_order_id,paymentId:existing.paymentId,amount:invoice.amount_minor,currency:invoice.currency});
  const payId=randomUUID(),order=await new Razorpay({key_id:config.RAZORPAY_KEY_ID,key_secret:config.RAZORPAY_KEY_SECRET}).orders.create({amount:invoice.amount_minor,currency:invoice.currency,receipt:reference('PAY').slice(0,40),notes:{invoiceId:invoice.id,studentId:student.id}});
  db.transaction(()=>{
    db.prepare('INSERT INTO payments(id,reference,student_id,amount_minor,currency,method,status,purpose) VALUES(?,?,?,?,?,?,?,?)').run(payId,reference('PAY'),student.id,invoice.amount_minor,invoice.currency,'razorpay','Pending',invoice.description);
    db.prepare('INSERT INTO payment_orders(id,payment_id,provider_order_id) VALUES(?,?,?)').run(randomUUID(),payId,order.id);
    db.prepare('UPDATE invoices SET payment_id=? WHERE id=?').run(payId,invoice.id);
  })();
  audit(req,'create_payment_order','payment',payId,{amountMinor:invoice.amount_minor,currency:invoice.currency});
  res.status(201).json({keyId:config.RAZORPAY_KEY_ID,orderId:order.id,paymentId:payId,amount:invoice.amount_minor,currency:invoice.currency});
}));

router.post('/verify',requireAuth,requireRole('student'),asyncRoute(async(req,res)=>{
  if(!config.razorpayEnabled)throw paymentDisabled();
  const student=db.prepare('SELECT id FROM students WHERE user_id=?').get(req.user.id);
  if(student&&!portalFeatures(student.id).billing)return res.status(403).json({error:{code:'FEATURE_DISABLED',message:'Billing is disabled by your administrator.'}});
  const {razorpay_order_id:orderId,razorpay_payment_id:paymentId,razorpay_signature:signature}=req.body;
  if(!verifyRazorpaySignature(orderId,paymentId,signature))return res.status(400).json({error:{code:'PAYMENT_SIGNATURE_INVALID',message:'Payment could not be verified.'}});
  const order=student&&db.prepare(`SELECT po.id,po.payment_id,p.amount_minor,p.currency,p.status,p.student_id FROM payment_orders po JOIN payments p ON p.id=po.payment_id WHERE po.provider_order_id=? AND p.student_id=?`).get(orderId,student.id);
  if(!order)return res.status(404).json({error:{code:'PAYMENT_NOT_FOUND',message:'Payment order was not found for this account.'}});
  const providerPayment=await new Razorpay({key_id:config.RAZORPAY_KEY_ID,key_secret:config.RAZORPAY_KEY_SECRET}).payments.fetch(paymentId);
  if(providerPayment.order_id!==orderId||providerPayment.status!=='captured'||Number(providerPayment.amount)!==order.amount_minor||providerPayment.currency!==order.currency)
    return res.status(409).json({error:{code:'PAYMENT_NOT_CAPTURED',message:'Payment has not been captured for the expected amount yet.'}});
  db.transaction(()=>{
    db.prepare(`UPDATE payment_orders SET provider_payment_id=?,signature_verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(paymentId,order.id);
    db.prepare(`UPDATE payments SET status='Paid',paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(order.payment_id);
    db.prepare(`UPDATE invoices SET status='Paid' WHERE payment_id=?`).run(order.payment_id);
  })();
  audit(req,'verify_payment','payment',order.payment_id,{provider:'razorpay'});
  res.json({ok:true,message:'Payment verified.'});
}));

export async function razorpayWebhook(req,res){
  if(!config.razorpayEnabled)return res.status(503).json({error:{code:'PAYMENTS_NOT_CONFIGURED',message:'Payments are not configured.'}});
  if(!Buffer.isBuffer(req.body))return res.status(400).json({error:{code:'INVALID_WEBHOOK',message:'Expected a JSON webhook body.'}});
  if(!config.RAZORPAY_WEBHOOK_SECRET)return res.status(503).json({error:{code:'WEBHOOK_NOT_CONFIGURED',message:'Payment webhook secret is not configured.'}});
  const signature=req.get('x-razorpay-signature')||'';
  const expected=createHmac('sha256',config.RAZORPAY_WEBHOOK_SECRET).update(req.body).digest('hex');
  if(!secureEqualHex(signature,expected))return res.status(400).json({error:{code:'WEBHOOK_SIGNATURE_INVALID',message:'Webhook signature was not valid.'}});
  let event;
  try{event=JSON.parse(req.body.toString('utf8'))}catch{return res.status(400).json({error:{code:'INVALID_WEBHOOK',message:'Webhook body is invalid.'}})}
  const eventId=req.get('x-razorpay-event-id')||'';
  if(eventId&&db.prepare('SELECT 1 FROM payment_orders WHERE webhook_event_id=?').get(eventId))return res.status(200).json({received:true,duplicate:true});
  if(event.event==='payment.captured'){
    const providerPaymentId=event.payload?.payment?.entity?.id,providerOrderId=event.payload?.payment?.entity?.order_id;
    const entity=event.payload?.payment?.entity;
    const row=providerOrderId&&db.prepare('SELECT po.id,po.payment_id,p.amount_minor,p.currency FROM payment_orders po JOIN payments p ON p.id=po.payment_id WHERE po.provider_order_id=?').get(providerOrderId);
    if(row&&(!providerPaymentId||Number(entity.amount)!==row.amount_minor||entity.currency!==row.currency))return res.status(400).json({error:{code:'PAYMENT_AMOUNT_MISMATCH',message:'Webhook payment details do not match the order.'}});
    if(row){db.transaction(()=>{
      db.prepare(`UPDATE payment_orders SET provider_payment_id=COALESCE(provider_payment_id,?),webhook_event_id=? WHERE id=?`).run(providerPaymentId||null,eventId||null,row.id);
      db.prepare(`UPDATE payments SET status='Paid',paid_at=COALESCE(paid_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=?`).run(row.payment_id);
      db.prepare("UPDATE invoices SET status='Paid' WHERE payment_id=?").run(row.payment_id);
    })()}
  }
  res.status(200).json({received:true});
}

export default router;
