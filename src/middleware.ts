import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { guard, resolveMiddlewareAccountType, type AccountType } from '@/lib/route-guard';
import { supabaseConfigured } from '@/lib/env';

export async function middleware(req: NextRequest) {
  const configured = supabaseConfigured();
  let res = NextResponse.next({ request: req });
  let authed = false;
  let accountType: AccountType | null = null;

  if (configured) {
    const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value }) => req.cookies.set(name, value));
          res = NextResponse.next({ request: req });
          list.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
        },
      },
    });
    const { data } = await sb.auth.getUser(); // validates JWT with Supabase Auth (not just cookie presence)
    authed = !!data.user;
    if (data.user) {
      accountType = await resolveMiddlewareAccountType(sb, data.user.id);
    }
  }

  const g = guard({ pathname: req.nextUrl.pathname, authed, configured, accountType });
  if (g.action === 'redirect') {
    const url = req.nextUrl.clone();
    url.pathname = g.to;
    url.search = '';
    return NextResponse.redirect(url);
  }
  return res;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)'] };
