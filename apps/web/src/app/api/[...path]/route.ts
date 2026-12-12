/**
 * Same-origin proxy to the Express API. The browser only ever talks to this origin, so the
 * session cookie stays first-party (no CORS, no third-party cookies), and API_INTERNAL_URL is
 * read at runtime (no rebuild per environment). Bodies and responses are streamed, which keeps
 * uploads memory-light and lets Server-Sent Events flow through unbuffered.
 */
import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const FORWARD_REQUEST_HEADERS = [
  'cookie',
  'content-type',
  'content-length',
  'origin',
  'user-agent',
  'accept',
  'x-request-id',
];
const DROP_RESPONSE_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
]);

async function forward(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const configured = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
  // Hosting platforms often provide a bare host:port for private networking.
  const base = /^https?:\/\//.test(configured) ? configured : `http://${configured}`;
  const target = new URL(
    `/api/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`,
    base,
  );

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  // The rightmost X-Forwarded-For entry is the one our host's proxy added (the real peer).
  // Entries to its left are supplied by the client and could be forged to dodge rate limits.
  const clientIp =
    req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || req.headers.get('x-real-ip');
  if (clientIp) headers.set('x-forwarded-for', clientIp);

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      redirect: 'manual',
      signal: req.signal,
      // Required by Node's fetch to stream a request body.
      ...(hasBody ? { duplex: 'half' } : {}),
    } as RequestInit);
  } catch {
    return Response.json(
      {
        error: {
          code: 'api_unreachable',
          message: 'The server is not reachable right now. Please try again.',
        },
      },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROP_RESPONSE_HEADERS.has(key.toLowerCase()) && key.toLowerCase() !== 'set-cookie') {
      responseHeaders.set(key, value);
    }
  });
  for (const cookie of upstream.headers.getSetCookie())
    responseHeaders.append('set-cookie', cookie);

  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
