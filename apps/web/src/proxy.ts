import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE = 'dc_session';

/**
 * Fast redirects based on the presence of a session cookie. This is UX only — every API call is
 * still authorised by the API, which validates the session server-side.
 */
export function proxy(request: NextRequest) {
  const signedIn = request.cookies.has(SESSION_COOKIE);
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/app') && !signedIn) {
    const url = new URL('/login', request.url);
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }
  if ((pathname === '/login' || pathname === '/signup') && signedIn) {
    return NextResponse.redirect(new URL('/app', request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/app/:path*', '/login', '/signup'],
};
