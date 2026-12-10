// BR Mods accounts API — a Cloudflare Worker.
// Holds page passwords and saves page edits into pages.json on GitHub.

// ---------- settings (already filled in for brmods.lol) ----------
const CONFIG = {
  REPO: 'BRModding/brmods',               // the GitHub repo that holds pages.json
  BRANCH: 'main',
  ALLOWED_ORIGINS: ['https://brmods.lol'], // websites allowed to use this API
  SIGNUPS: 'open',                         // 'open' or 'closed'
};
// Only three things go in the Worker's Settings in Cloudflare (never put them in this file;
// the repo is public, so anyone could read them):
//   ACCOUNTS      Bindings → KV namespace   where passwords are stored
//   GITHUB_TOKEN  Variables → Secret        your github_pat_… token
//   ADMIN_KEY     Variables → Secret        your admin password
// Any setting above can still be overridden with a Text variable of the same name.

const NAME_RE = /^[a-z0-9_.-]{2,24}$/i;
const RESERVED = new Set(['index', 'editor', 'pages', 'rules', 'login', 'admin', 'profile', 'common', 'style', 'site',
  'assets', 'worker', 'api', 'cname', '404', 'favicon', 'robots', 'sitemap', 'dashboard', 'settings', 'signup', 'logout']);
const THEMES = ['ink', 'midnight', 'neon', 'paper'];
const ROLES = ['owner', 'admin', 'vip', 'mod', 'verified'];
const ITERATIONS = 50000; // PBKDF2 rounds; kept modest so the free plan's CPU limit isn't hit
const SESSION_DAYS = 30;
const enc = new TextEncoder();

// ---------- small helpers ----------
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((h) => parseInt(h, 16)));
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function utf8ToB64(str) {
  const bytes = enc.encode(str); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

// ---------- passwords + sessions ----------
async function hashPassword(password, saltHex) {
  const salt = saltHex ? unhex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  return { salt: hex(salt), hash: hex(bits) };
}
async function hmac(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
// token = "<who>.<ver>.<expires>.<signature>"; who is a page name or "*admin*"
async function makeToken(env, who, ver) {
  const body = `${who}.${ver}.${Date.now() + SESSION_DAYS * 864e5}`;
  return `${body}.${await hmac(env, body)}`;
}
async function readToken(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length < 4) return null;
  const sig = parts.pop(); const body = parts.join('.');
  if (!safeEqual(sig, await hmac(env, body))) return null;
  const exp = Number(parts.pop()); const ver = Number(parts.pop()); const who = parts.join('.');
  if (!(exp > Date.now())) return null;
  if (who === '*admin*') return { admin: true, name: null };
  const acct = await getAccount(env, who);
  if (!acct || acct.ver !== ver) return null; // password changed → old logins stop working
  return { admin: false, name: who };
}
const acctKey = (name) => 'acct:' + name.toLowerCase();
const getAccount = async (env, name) => JSON.parse((await env.ACCOUNTS.get(acctKey(name))) || 'null');
const putAccount = (env, name, a) => env.ACCOUNTS.put(acctKey(name), JSON.stringify(a));

async function rateLimit(env, key, max, seconds) {
  const k = 'rl:' + key; const n = Number((await env.ACCOUNTS.get(k)) || 0) + 1;
  await env.ACCOUNTS.put(k, String(n), { expirationTtl: Math.max(60, seconds) });
  if (n > max) fail(429, 'Too many tries. Wait a few minutes and try again.');
}

// ---------- GitHub: read + write pages.json ----------
async function gh(env, path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${env.REPO}/contents/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
      'User-Agent': 'brmods-accounts', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers || {}) },
  });
  return r;
}
async function loadPages(env) {
  const r = await gh(env, `pages.json?ref=${encodeURIComponent(env.BRANCH || 'main')}`);
  if (!r.ok) fail(502, `Couldn't read pages.json from GitHub (${r.status}). Check GITHUB_TOKEN and REPO.`);
  const j = await r.json();
  const pages = JSON.parse(b64ToUtf8(j.content));
  return { pages: Array.isArray(pages) ? pages : [], sha: j.sha };
}
// change pages.json with fn(pages) and commit it; retries if someone else saved at the same moment
async function updatePages(env, message, fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { pages, sha } = await loadPages(env);
    const result = await fn(pages);
    const r = await gh(env, 'pages.json', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, sha, branch: env.BRANCH || 'main',
        content: utf8ToB64(JSON.stringify(pages, null, 2) + '\n') }),
    });
    if (r.ok) return result;
    if (r.status !== 409 && r.status !== 422) fail(502, `GitHub refused the save (${r.status}). Check the token's permissions.`);
  }
  fail(503, 'The site is busy saving another change. Try again in a moment.');
}
const findPage = (pages, name) => pages.findIndex((p) => String(p.name).toLowerCase() === name.toLowerCase());

// ---------- validation ----------
function cleanUrl(u) {
  u = String(u || '').trim(); if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  try { const p = new URL(u); return ['http:', 'https:', 'mailto:'].includes(p.protocol) ? p.href.slice(0, 2000) : ''; } catch { return ''; }
}
const clip = (s, n) => String(s ?? '').trim().slice(0, n);
function checkName(name) {
  if (!NAME_RE.test(name || '')) fail(400, 'Page names are 2–24 characters: letters, numbers, . _ -');
  const n = name.toLowerCase();
  if (RESERVED.has(n) || RESERVED.has(n.split('.')[0]) || /\.(html?|js|json|css|png|jpe?g|webp|gif|svg|ico|txt|xml|dll|zip|apk)$/.test(n))
    fail(400, 'That name is reserved.');
}
// what a page owner may set; roles and Plus only change through the admin key
function cleanPage(input, existing, admin) {
  const out = {
    name: existing?.name || input.name,
    display: clip(input.display, 40), emoji: clip(input.emoji, 8), avatar: cleanUrl(input.avatar), bio: clip(input.bio, 280),
    accent: /^#[0-9a-f]{6}$/i.test(input.accent || '') ? input.accent : '#ff7a45',
    theme: THEMES.includes(input.theme) ? input.theme : 'ink',
    links: (Array.isArray(input.links) ? input.links : []).slice(0, 50)
      .map((l) => ({ title: clip(l?.title, 60), url: cleanUrl(l?.url) })).filter((l) => l.url),
    files: (Array.isArray(input.files) ? input.files : []).slice(0, 50)
      .map((f) => ({ name: clip(f?.name, 120), url: cleanUrl(f?.url) })).filter((f) => f.url),
  };
  const unlockUrl = cleanUrl(input.unlock?.url);
  if (unlockUrl) out.unlock = { url: unlockUrl, label: clip(input.unlock?.label, 40) };
  const src = admin ? input : existing || {};
  const roles = (Array.isArray(src.roles) ? src.roles : []).map((r) => String(r).toLowerCase()).filter((r) => ROLES.includes(r));
  if (roles.length) out.roles = [...new Set(roles)];
  if (src.plus) out.plus = true;
  // anyone with Plus can set their own CSS; the admin can set it for any Plus page
  const css = clip(input.css, 20000).replace(/<\/?style/gi, '');
  if (out.plus && css) out.css = css;
  for (const k of ['display', 'emoji', 'avatar', 'bio']) if (!out[k]) delete out[k];
  return out;
}

// ---------- routes ----------
async function route(req, env, ip) {
  const url = new URL(req.url); const p = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'GET' && p === '/') return { ok: true, service: 'brmods accounts', signups: (env.SIGNUPS || 'open') === 'open' };
  if (req.method !== 'POST') fail(405, 'Use POST');
  let body; try { body = await req.json(); } catch { fail(400, 'Send JSON'); }
  const session = body.token ? await readToken(env, body.token) : null;

  if (p === '/login') {
    await rateLimit(env, 'login:' + ip, 20, 900);
    const name = String(body.name || '').trim(); const password = String(body.password || '');
    const acct = name && await getAccount(env, name);
    if (!acct) fail(401, 'Wrong page name or password.');
    const { hash } = await hashPassword(password, acct.salt);
    if (!safeEqual(hash, acct.hash)) fail(401, 'Wrong page name or password.');
    const { pages } = await loadPages(env); const i = findPage(pages, name);
    const real = i >= 0 ? pages[i].name : name;
    return { token: await makeToken(env, real.toLowerCase(), acct.ver), name: real };
  }

  if (p === '/admin-login') {
    await rateLimit(env, 'admin:' + ip, 10, 900);
    if (!env.ADMIN_KEY || !safeEqual(String(body.key || ''), env.ADMIN_KEY)) fail(401, 'Wrong admin key.');
    return { token: await makeToken(env, '*admin*', 0), admin: true };
  }

  if (p === '/signup') {
    if ((env.SIGNUPS || 'open') !== 'open') fail(403, 'Sign-ups are closed right now.');
    await rateLimit(env, 'signup:' + ip, 5, 3600);
    const name = String(body.name || '').trim(); const password = String(body.password || '');
    checkName(name);
    if (password.length < 8) fail(400, 'Passwords need at least 8 characters.');
    if (await getAccount(env, name)) fail(409, 'That name is taken.');
    await updatePages(env, `New page: ${name}`, (pages) => {
      if (findPage(pages, name) >= 0) fail(409, 'That name is taken. If it’s your page, ask the site owner to set a password for it.');
      pages.push({ name, display: name, accent: '#ff7a45', theme: 'ink', links: [], files: [] });
    });
    const acct = { ...(await hashPassword(password)), ver: 1, created: Date.now() };
    await putAccount(env, name, acct);
    return { token: await makeToken(env, name.toLowerCase(), acct.ver), name };
  }

  if (!session) fail(401, 'Your login expired. Log in again.');

  if (p === '/me') return { name: session.name, admin: session.admin };

  if (p === '/save') {
    const target = session.admin ? String(body.page?.name || '') : session.name;
    if (!target) fail(400, 'Missing page name.');
    if (session.admin && !(await getAccount(env, target))) checkName(target);
    let saved;
    await updatePages(env, `${session.admin ? 'Admin' : target}: update ${target}`, (pages) => {
      const i = findPage(pages, target);
      if (i < 0 && !session.admin) fail(404, 'Your page is missing from pages.json.');
      saved = cleanPage({ ...body.page, name: target }, i >= 0 ? pages[i] : null, session.admin);
      if (i >= 0) pages[i] = saved; else pages.push(saved);
    });
    return { ok: true, page: saved };
  }

  if (p === '/password') {
    const newPw = String(body.newPassword || '');
    if (newPw.length < 8) fail(400, 'Passwords need at least 8 characters.');
    let name = session.name;
    if (session.admin) {
      name = String(body.name || '');
      const { pages } = await loadPages(env);
      if (findPage(pages, name) < 0) fail(404, 'No page with that name.');
    } else {
      const acct = await getAccount(env, name);
      const { hash } = await hashPassword(String(body.oldPassword || ''), acct.salt);
      if (!safeEqual(hash, acct.hash)) fail(401, 'Your current password is wrong.');
    }
    const old = await getAccount(env, name);
    const acct = { ...(await hashPassword(newPw)), ver: (old?.ver || 0) + 1, created: old?.created || Date.now() };
    await putAccount(env, name, acct);
    return session.admin ? { ok: true } : { ok: true, token: await makeToken(env, name.toLowerCase(), acct.ver) };
  }

  if (p === '/delete') {
    if (session.admin) fail(400, 'Admins delete pages by editing pages.json.');
    const acct = await getAccount(env, session.name);
    const { hash } = await hashPassword(String(body.password || ''), acct.salt);
    if (!safeEqual(hash, acct.hash)) fail(401, 'Wrong password.');
    await updatePages(env, `Delete page: ${session.name}`, (pages) => {
      const i = findPage(pages, session.name); if (i >= 0) pages.splice(i, 1);
    });
    await env.ACCOUNTS.delete(acctKey(session.name));
    return { ok: true };
  }
  fail(404, 'Not found');
}

function withConfig(raw) {
  const env = { ...raw };
  env.REPO ||= CONFIG.REPO;
  env.BRANCH ||= CONFIG.BRANCH;
  env.SIGNUPS ||= CONFIG.SIGNUPS;
  env.ALLOWED_ORIGINS ||= CONFIG.ALLOWED_ORIGINS.join(',');
  // logins are signed with a key made from ADMIN_KEY unless SESSION_SECRET is set;
  // changing ADMIN_KEY just logs everyone out (passwords are not affected)
  env.SESSION_SECRET ||= raw.ADMIN_KEY ? 'brmods-session:' + raw.ADMIN_KEY : '';
  return env;
}

export default {
  async fetch(req, rawEnv) {
    const env = withConfig(rawEnv);
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400', Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (origin && allowed.length && !allowed.includes(origin)) return json(403, { error: 'This site isn’t allowed to use the API.' });
    for (const k of ['ACCOUNTS', 'GITHUB_TOKEN', 'ADMIN_KEY'])
      if (!env[k]) return json(500, { error: `The API isn’t set up yet: ${k} is missing in the Worker’s Settings.` });
    try {
      return json(200, await route(req, env, req.headers.get('CF-Connecting-IP') || 'unknown'));
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      return json(e.status || 500, { error: e instanceof HttpError ? e.message : 'Something went wrong.' });
    }
  },
};
