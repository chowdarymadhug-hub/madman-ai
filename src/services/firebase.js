import { createRemoteJWKSet, jwtVerify } from 'jose';

const project = 'madman-ai-technologies';
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));

export async function verifyFirebase(token) {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const {payload} = await jwtVerify(token, keys, {
    algorithms:['RS256'], issuer:'https://securetoken.google.com/'+project,
    audience:project, requiredClaims:['exp','iat','auth_time','sub'], maxTokenAge:'10m'
  });
  const now = Date.now()/1000;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128 ||
      !Number.isInteger(payload.auth_time) || payload.auth_time > now || now-payload.auth_time > 600) return null;
  const provider = payload.firebase?.sign_in_provider;
  if (['password','google.com'].includes(provider) && payload.email_verified === true &&
      typeof payload.email === 'string' && payload.email) return {email:payload.email,uid:payload.sub};
  return null;
}
