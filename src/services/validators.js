import { z } from 'zod';
import { randomUUID } from 'node:crypto';

const email=z.string().trim().toLowerCase().email().max(254);
const optionalEmail=z.union([email,z.literal('')]).optional();
const phone=z.string().trim().regex(/^\+?[0-9 ()-]{8,20}$/,'Enter a valid phone number').optional().or(z.literal(''));
const shortText=(max=160)=>z.string().trim().min(1).max(max);
const optionalText=(max=2000)=>z.string().trim().max(max).optional().default('');
export const schemas={
  login:z.object({email,password:z.string().min(1).max(256),expectedPortal:z.enum(['student','trainer','employee_support','professional','admin']).optional()}),
  employeeRegistration:z.object({fullName:shortText(120),email,phone,password:z.string().min(14).max(128)}),
  selfRegistration:z.object({role:z.enum(['student','trainer','professional']),fullName:shortText(120),email,phone, password:z.string().min(14).max(128),branchId:z.string().min(1).max(80).optional().or(z.literal('')),courseId:z.string().min(1).max(80).optional().or(z.literal('')),mode:z.enum(['Online','Offline','Flexible']).optional(),jobTitle:optionalText(120),employer:optionalText(160),primaryTechnology:optionalText(120),supportGoal:optionalText(2000),consent:z.literal(true)}),
  admission:z.object({fullName:shortText(120),email,phone,qualification:optionalText(120),courseId:z.string().max(80).optional().or(z.literal('')),courseName:optionalText(160),branchId:z.string().max(80).optional().or(z.literal('')),mode:z.enum(['Online','Offline','Hybrid','Flexible']).optional(),notes:optionalText(2000),consent:z.literal('on').or(z.literal(true))}),
  courseEnquiry:z.object({fullName:shortText(120).optional(),name:shortText(120).optional(),email:optionalEmail,phone,courseId:z.string().max(80).optional().or(z.literal('')),courseName:optionalText(160),course:optionalText(160),mode:optionalText(40),branchId:z.string().max(80).optional().or(z.literal('')),message:optionalText(2000)}).refine(x=>x.fullName||x.name,{path:['fullName'],message:'Name is required'}),
  contact:z.object({fullName:shortText(120).optional(),name:shortText(120).optional(),email:optionalEmail,phone,service:optionalText(120),message:shortText(2000),branchId:z.string().max(80).optional().or(z.literal(''))}).refine(x=>x.fullName||x.name,{path:['fullName'],message:'Name is required'}),
  supportTicket:z.object({technology:shortText(80),category:optionalText(80),subject:shortText(180),description:shortText(5000),priority:z.enum(['Low','Normal','High','Urgent']).default('Normal')}),
  ticketReply:z.object({message:shortText(5000)}),
  ticketStatus:z.object({status:z.enum(['Open','In Progress','Waiting for User','Resolved','Closed']),note:optionalText(1000)}),
  course:z.object({slug:z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),name:shortText(160),categoryId:z.coerce.number().int().positive().optional().nullable(),level:shortText(50).default('Beginner'),duration:optionalText(80),shortDescription:optionalText(3000),skills:z.array(z.string().trim().min(1).max(80)).max(30).default([]),feeMinor:z.coerce.number().int().nonnegative().optional().nullable(),currency:z.string().length(3).default('INR'),status:z.enum(['Draft','Published','Archived']).default('Draft')}),
  branch:z.object({code:z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/),name:shortText(160),address:shortText(500),city:shortText(100),state:shortText(100),pincode:z.string().max(12).optional().default(''),phone:phone, email:z.union([email,z.literal('')]).optional(),managerName:optionalText(120),latitude:z.coerce.number().min(-90).max(90).optional().nullable(),longitude:z.coerce.number().min(-180).max(180).optional().nullable(),modes:z.array(z.enum(['Online','Offline'])).min(1).max(2).default(['Online','Offline']),status:z.enum(['Active','Inactive']).default('Active')}),
  invite:z.object({fullName:shortText(120),email,phone:phone,role:z.enum(['admin','trainer','employee_support']),branchId:z.string().optional().nullable(),permissions:z.array(z.string().max(80)).max(40).default([])}),
  profile:z.object({fullName:shortText(120),phone:phone,city:optionalText(100),qualification:optionalText(120)}),
  batch:z.object({name:shortText(160),branchId:z.string().min(1),courseId:z.string().min(1),trainerId:z.string().optional().nullable(),classroomId:z.string().optional().nullable(),mode:z.enum(['Online','Offline','Hybrid']),capacity:z.coerce.number().int().min(1).max(500),startDate:z.string().date(),endDate:z.string().date().optional().or(z.literal('')),status:z.enum(['Draft','Published','Active','Completed','Cancelled']).default('Draft')}),
  trainerBatch:z.object({name:shortText(160),courseId:z.string().min(1),classroomId:z.string().optional().nullable(),mode:z.enum(['Online','Offline']),capacity:z.coerce.number().int().min(1).max(500),startDate:z.string().date(),endDate:z.string().date().optional().or(z.literal(''))}),
  schedule:z.object({topic:shortText(180),startsAt:z.string().datetime(),endsAt:z.string().datetime(),meetingUrl:z.union([z.string().url().startsWith('https://'),z.literal('')]).optional(),roomName:optionalText(120)}),
  assignment:z.object({title:shortText(180),instructions:shortText(5000),dueAt:z.string().datetime().optional().or(z.literal('')),allowResubmit:z.coerce.boolean().default(false)}),
  submission:z.object({answerText:optionalText(12000)}),
  grade:z.object({status:z.enum(['Under Review','Needs Changes','Completed']),score:z.coerce.number().min(0).max(100).optional().nullable(),feedback:optionalText(4000)}),
  manualPayment:z.object({studentId:z.string().optional().nullable(),admissionId:z.string().optional().nullable(),amountMinor:z.coerce.number().int().positive(),purpose:shortText(180),status:z.enum(['Pending','Paid','Failed','Cancelled']),paidAt:z.string().datetime().optional().nullable()}),
  job:z.object({title:shortText(160),company:shortText(160),description:shortText(5000),skills:z.array(z.string().max(80)).max(30).default([]),location:optionalText(100),experience:optionalText(80),published:z.coerce.boolean().default(false),closesAt:z.string().date().optional().or(z.literal(''))}),
  jobApplication:z.object({jobId:z.string().optional().or(z.literal('')),fullName:shortText(120),email,qualification:optionalText(120),targetRole:optionalText(160),resumeFileId:z.string().optional().nullable(),branchId:z.string().max(80).optional().or(z.literal('')),consent:z.literal('on').or(z.literal(true))}),
  permissionGrant:z.object({userId:z.string().uuid(),permissions:z.array(z.object({code:shortText(80),branchId:z.string().default('*'),effect:z.enum(['allow','deny'])})).max(100)}),
  content:z.object({contentType:shortText(60),slug:z.string().trim().min(1).max(100),title:shortText(180),body:z.record(z.string(),z.unknown()),published:z.coerce.boolean().default(false),position:z.coerce.number().int().default(0)})
};

export function reference(prefix='MM'){return `${prefix}-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${randomUUID().slice(0,8).toUpperCase()}`}
export function zodParse(schema,body){const result=schema.safeParse(body);if(!result.success){const error=new Error('Please check the submitted fields.');error.name='ZodError';error.issues=result.error.issues;throw error;}return result.data}
