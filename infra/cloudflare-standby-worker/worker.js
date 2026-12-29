/**
 * Cloudflare Failover Worker for JRMSU Katipunan Campus Library
 *
 * Routes live traffic to the campus origin server (via Cloudflare Tunnel) during
 * operating hours, and transparently fails over to the Cloudflare Pages static
 * standby deployment when the campus PC is offline (e.g., 7:00 PM - 7:00 AM &
 * weekends PHT).
 *
 * Paste-ready ES Module Worker for the Cloudflare Dashboard.
 */

const DEFAULT_STANDBY_ORIGIN = 'https://jrmsu-library-standby.pages.dev';

const FAILOVER_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524, 530]);

const STREAM_OR_MEDIA_TTFB_TIMEOUT_MS = 12000;
const DEFAULT_TTFB_TIMEOUT_MS = 5000;

const STANDBY_API_PAYLOAD = JSON.stringify({
  offline_mode: true,
  status: 'standby',
  message:
    'Live library services, database lookups, and Dr. Rizal AI are temporarily unavailable while the campus server is offline (7:00 PM - 7:00 AM & weekends PHT). You may continue browsing the website.',
});

const STANDBY_MEDIA_PAYLOAD = JSON.stringify({
  offline_mode: true,
  status: 'standby',
  message:
    'Uploaded library media files are temporarily unavailable while the campus server is offline (7:00 PM - 7:00 AM & weekends PHT).',
});

function buildStandbyJsonResponse(body) {
  return new Response(body, {
    status: 503,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Library-Standby': '1',
      'Retry-After': '300',
    },
  });
}

function getTtfbTimeoutMs(pathname) {
  if (pathname.startsWith('/api/ai/') || pathname.startsWith('/media/')) {
    return STREAM_OR_MEDIA_TTFB_TIMEOUT_MS;
  }
  return DEFAULT_TTFB_TIMEOUT_MS;
}

function resolveStandbyOrigin(env) {
  const configured = env && typeof env.STANDBY_PAGES_ORIGIN === 'string'
    ? env.STANDBY_PAGES_ORIGIN.trim()
    : '';
  const origin = configured || DEFAULT_STANDBY_ORIGIN;
  return origin.replace(/\/+$/, '');
}

async function fetchOriginWithTtfbTimeout(request, pathname) {
  const upgradeHeader = request.headers.get('Upgrade');
  if (upgradeHeader && upgradeHeader.toLowerCase() === 'websocket') {
    return fetch(request);
  }

  const controller = new AbortController();
  const timeoutMs = getTtfbTimeoutMs(pathname);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Clear the timer immediately once response headers resolve (TTFB) so live
    // SSE streams (/api/ai/) and large PDF downloads (/media/) are never cut off.
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function serveStandbyFromPages(request, url, env) {
  const standbyOrigin = resolveStandbyOrigin(env);
  const standbyUrl = `${standbyOrigin}${url.pathname}${url.search}`;
  const standbyMethod = request.method === 'HEAD' ? 'HEAD' : 'GET';

  try {
    const standbyResponse = await fetch(standbyUrl, {
      method: standbyMethod,
      redirect: 'follow',
    });

    const headers = new Headers(standbyResponse.headers);
    // Keep page.jrmsukc-library.online fully indexable while served through the Worker.
    headers.delete('X-Robots-Tag');
    headers.set('X-Library-Standby', '1');

    const contentType = (headers.get('Content-Type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    }

    return new Response(standbyResponse.body, {
      status: standbyResponse.status,
      statusText: standbyResponse.statusText,
      headers,
    });
  } catch {
    return buildStandbyJsonResponse(STANDBY_API_PAYLOAD);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Admin safety guard: never intercept or alter admin.* traffic.
    if (url.hostname.startsWith('admin.')) {
      return fetch(request);
    }

    let originResponse = null;
    let originFailed = false;

    try {
      originResponse = await fetchOriginWithTtfbTimeout(request, url.pathname);
      if (FAILOVER_STATUSES.has(originResponse.status)) {
        originFailed = true;
      }
    } catch {
      originFailed = true;
    }

    if (!originFailed && originResponse) {
      return originResponse;
    }

    // Release any unread error body from the failed origin response before failover.
    if (originResponse && originResponse.body) {
      try {
        await originResponse.body.cancel();
      } catch {
        // Ignore cancellation errors on already-closed streams.
      }
    }

    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) {
      return buildStandbyJsonResponse(STANDBY_API_PAYLOAD);
    }

    if (url.pathname.startsWith('/media/')) {
      return buildStandbyJsonResponse(STANDBY_MEDIA_PAYLOAD);
    }

    return serveStandbyFromPages(request, url, env);
  },
};
