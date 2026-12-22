import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const flag = (value) => String(value ?? 'false').toLowerCase() === 'true';
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_BASE_URL: z.string().url().default('http://127.0.0.1:3000'),
  SESSION_SECRET: z.string().default('development-only-change-this-session-secret-32'),
  DATABASE_PATH: z.string().default('./storage/database/madman.sqlite'),
  UPLOAD_DIR: z.string().default('./storage/private/uploads'),
  BACKUP_DIR: z.string().default('./storage/backups'),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(100).default(20),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional().or(z.literal('')),
  ADMIN_BOOTSTRAP_TOKEN: z.string().optional().default(''),
  SMTP_HOST: z.string().optional().default(''), SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z.string().optional().default('false'), SMTP_USER: z.string().optional().default(''),
  SMTP_PASSWORD: z.string().optional().default(''), SMTP_FROM: z.string().optional().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().optional().default(''), WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
  WHATSAPP_API_VERSION: z.string().default('v23.0'),
  TWILIO_ACCOUNT_SID:z.string().optional().default(''),TWILIO_AUTH_TOKEN:z.string().optional().default(''),TWILIO_FROM_NUMBER:z.string().optional().default(''),
  OPENAI_API_KEY:z.string().optional().default(''),OPENAI_MODEL:z.string().default('gpt-4.1-mini'),
  RAZORPAY_KEY_ID: z.string().optional().default(''), RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''), PAYMENTS_LIVE: z.string().optional().default('false'),
  S3_ENDPOINT: z.string().optional().default(''), S3_REGION: z.string().optional().default(''),
  S3_BUCKET: z.string().optional().default(''), S3_ACCESS_KEY_ID: z.string().optional().default(''),
  S3_SECRET_ACCESS_KEY: z.string().optional().default('')
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) throw new Error(`Invalid environment configuration: ${parsed.error.issues.map(x => x.path.join('.')+': '+x.message).join('; ')}`);
const raw = parsed.data;
if (raw.NODE_ENV === 'production' && (raw.SESSION_SECRET.startsWith('development-only') || raw.SESSION_SECRET.startsWith('replace-') || raw.SESSION_SECRET.length < 32)) {
  throw new Error('Production requires a random SESSION_SECRET of at least 32 characters.');
}
if (raw.NODE_ENV === 'production') {
  const base = new URL(raw.APP_BASE_URL);
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('Production APP_BASE_URL must be an HTTPS origin without a path, query or credentials.');
  }
  if (!raw.SMTP_HOST || !raw.SMTP_FROM) {
    throw new Error('Production requires SMTP_HOST and SMTP_FROM for account verification and recovery.');
  }
  if (raw.SMTP_USER && !raw.SMTP_PASSWORD) throw new Error('SMTP_PASSWORD is required when SMTP_USER is set.');
}
const resolvePath = value => path.isAbsolute(value) ? value : path.resolve(projectRoot, value);

export const config = Object.freeze({
  ...raw, projectRoot, isProduction: raw.NODE_ENV === 'production', isTest: raw.NODE_ENV === 'test',
  sessionTtlMs: raw.SESSION_TTL_HOURS * 60 * 60 * 1000,
  maxUploadBytes: raw.MAX_UPLOAD_MB * 1024 * 1024,
  databasePath: resolvePath(raw.DATABASE_PATH), uploadDir: resolvePath(raw.UPLOAD_DIR), backupDir: resolvePath(raw.BACKUP_DIR),
  smtpEnabled: Boolean(raw.SMTP_HOST && raw.SMTP_FROM),
  whatsappEnabled: Boolean(raw.WHATSAPP_ACCESS_TOKEN && raw.WHATSAPP_PHONE_NUMBER_ID),
  smsEnabled:Boolean(raw.TWILIO_ACCOUNT_SID&&raw.TWILIO_AUTH_TOKEN&&raw.TWILIO_FROM_NUMBER),
  aiEnabled:Boolean(raw.OPENAI_API_KEY),
  s3Enabled: Boolean(raw.S3_BUCKET&&raw.S3_REGION&&raw.S3_ACCESS_KEY_ID&&raw.S3_SECRET_ACCESS_KEY),
  razorpayEnabled: Boolean(raw.RAZORPAY_KEY_SECRET && raw.RAZORPAY_KEY_ID.startsWith(flag(raw.PAYMENTS_LIVE)?'rzp_live_':'rzp_test_')),
  paymentsLiveRequested: flag(raw.PAYMENTS_LIVE)
});

if (config.paymentsLiveRequested && (!config.isProduction || !config.razorpayEnabled || !raw.RAZORPAY_WEBHOOK_SECRET)) {
  throw new Error('Live payments require production mode, live Razorpay credentials and a webhook secret.');
}
