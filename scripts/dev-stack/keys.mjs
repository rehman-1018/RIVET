// Prints the local anon / service-role JWTs (signed with the local-only secret) as env lines.
import { createHmac } from 'node:crypto';
const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
export const sign = (claims, secret = process.env.STACK_JWT_SECRET) => { const h = b({ alg: 'HS256', typ: 'JWT' }), p = b(claims), s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url'); return `${h}.${p}.${s}`; };
if (import.meta.url === `file://${process.argv[1]}`) {
  const exp = Math.floor(Date.now() / 1000) + 10 * 365 * 86400;
  console.log(`NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${sign({ role: 'anon', iss: 'local-stack', exp })}\nSUPABASE_SERVICE_ROLE_KEY=${sign({ role: 'service_role', iss: 'local-stack', exp })}`);
}
