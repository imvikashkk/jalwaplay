import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const PUBLIC = ['/auth', '/api', '/payment', '/subscription'];
const CLICK_COOKIE_MAX_AGE = 60 * 60 * 48; // 48 hours

function withClickCookies(res: NextResponse, req: NextRequest): NextResponse {
  const sp = req.nextUrl.searchParams;
  const c = sp.get('c');
  const clickToken = sp.get('token');
  const opts = { path: '/', maxAge: CLICK_COOKIE_MAX_AGE, sameSite: 'lax' as const, httpOnly: true, secure: process.env.NODE_ENV === 'production' };
  if (c)          res.cookies.set('mr_c', c, opts);
  if (clickToken) res.cookies.set('mr_ctoken', clickToken, opts);
  return res;
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const token = req.cookies.get('mr_token')?.value;
  const hasSub = req.cookies.get('mr_has_sub')?.value;
  const adminToken = req.cookies.get('mr_admin')?.value;

  // Admin routes
  if (pathname.startsWith('/admin')) {
    if (pathname.startsWith('/admin_auth')) {
      if (adminToken) return NextResponse.redirect(new URL('/admin', req.url));
      return NextResponse.next();
    }
    if (!adminToken) return NextResponse.redirect(new URL('/admin_auth', req.url));
    return NextResponse.next();
  }

  // Logged in users should not access auth pages
  if (token && pathname.startsWith('/auth')) {
    return NextResponse.redirect(new URL('/', req.url));
  }

  // Public routes — allow
  if (PUBLIC.some((p) => pathname.startsWith(p))) {
    return withClickCookies(NextResponse.next(), req);
  }

  // Not logged in → auth (preserve campaign click params)
  if (!token) {
    const sp = req.nextUrl.searchParams;
    const authUrl = new URL('/auth', req.url);
    if (sp.get('c'))     authUrl.searchParams.set('c',     sp.get('c')!);
    if (sp.get('token')) authUrl.searchParams.set('token', sp.get('token')!);
    return withClickCookies(NextResponse.redirect(authUrl), req);
  }

  // Logged in but no subscription → subscription page (preserve campaign click params)
  if (
    hasSub !== '1' &&
    pathname !== '/subscription' &&
    !pathname.startsWith('/profile')
  ) {
    const sp = req.nextUrl.searchParams;
    const subUrl = new URL('/subscription', req.url);
    if (sp.get('c'))     subUrl.searchParams.set('c',     sp.get('c')!);
    if (sp.get('token')) subUrl.searchParams.set('token', sp.get('token')!);
    return withClickCookies(NextResponse.redirect(subUrl), req);
  }

  return withClickCookies(NextResponse.next(), req);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|assets|upi).*)'],
};
