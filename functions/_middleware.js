const PROJECT = 'yar-order-triage';
const COOKIE = 'yar_vt_id';
const BOT_RE = /bot|crawl|spider|slurp|curl|wget|python|headless|lighthouse|facebookexternalhit|linkedinbot|slackbot|whatsapp|telegrambot|discordbot|preview|scanner|monitor|uptime|ahrefs|semrush|bingpreview|gptbot|claudebot|bytespider|axios|fetch|node-fetch|go-http-client/i;

function getCookie(req, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([a-f0-9-]{36})(?:;|$)`).exec(req.headers.get('cookie') || '');
  return m ? m[1] : null;
}

function cleanTag(raw) {
  if (!raw) return null;
  const s = decodeURIComponent(raw).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
  return s || null;
}

async function logVisit(env, req, id, tag, path) {
  if (!env.VISITS_DB) return;
  const ua = (req.headers.get('user-agent') || '').slice(0, 300);
  const ref = (req.headers.get('referer') || '').slice(0, 400);
  const cf = req.cf || {};
  const likelyHuman = !ua || BOT_RE.test(ua) ? 0 : 1;
  const device = /mobile|android|iphone|ipad/i.test(ua) ? 'mobile' : 'desktop';
  const ts = new Date().toISOString();
  await env.VISITS_DB.prepare(
    `INSERT OR IGNORE INTO visits
     (id, project, ts, tag, path, referrer, country, city, asn, as_org, device, likely_human, user_agent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, PROJECT, ts, tag, path, ref,
    cf.country || null, cf.city || null,
    cf.asn ? String(cf.asn) : null, cf.asOrganization || null,
    device, likelyHuman, ua, ts
  ).run();
}

export async function onRequest(context) {
  const { request, env, next, waitUntil } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const secure = url.protocol === 'https:' ? '; Secure' : '';

  if (request.method === 'POST' && path === '/_vt') {
    const id = getCookie(request, COOKIE);
    if (!id || !env.VISITS_DB) return new Response(null, { status: 204 });
    try {
      const text = await request.text();
      if (text.length <= 4096) {
        const body = JSON.parse(text);
        const activeMs = Math.max(0, Math.min(3600000, Number(body.activeMs) || 0));
        const clicks = Math.max(0, Math.min(10000, Number(body.clicks) || 0));
        const sections = Array.isArray(body.sections) ? body.sections.slice(0, 25) : [];
        const ts = new Date().toISOString();
        waitUntil(
          env.VISITS_DB.prepare(
            `UPDATE visits
             SET active_ms = MAX(active_ms, ?),
                 clicks = MAX(clicks, ?),
                 sections_json = ?,
                 likely_human = CASE WHEN ? >= 1000 OR ? > 0 THEN 1 ELSE likely_human END,
                 updated_at = ?
             WHERE id = ?`
          ).bind(activeMs, clicks, JSON.stringify(sections), activeMs, clicks, ts, id).run().catch(() => {})
        );
      }
    } catch {}
    return new Response(null, { status: 204 });
  }

  if (request.method === 'GET' && path.startsWith('/r/')) {
    const tag = cleanTag(path.slice(3).split('/')[0]);
    const id = crypto.randomUUID();
    waitUntil(logVisit(env, request, id, tag, path).catch(() => {}));
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/',
        'Cache-Control': 'no-store',
        'Set-Cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure}`,
      },
    });
  }

  if (request.method === 'GET' && path === '/llms.txt') {
    waitUntil(logVisit(env, request, crypto.randomUUID(), 'llms', path).catch(() => {}));
    return next();
  }

  if (request.method === 'GET' && (path === '/' || path === '/index.html')) {
    const existing = getCookie(request, COOKIE);
    const resp = await next();
    if (!existing) {
      const id = crypto.randomUUID();
      const tag = cleanTag(url.searchParams.get('ref') || url.searchParams.get('r'));
      waitUntil(logVisit(env, request, id, tag, path).catch(() => {}));
      const newHeaders = new Headers(resp.headers);
      newHeaders.append('Set-Cookie', `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure}`);
      return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: newHeaders });
    }
    return resp;
  }

  return next();
}
