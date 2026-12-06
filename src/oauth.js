// OAuth for the hosted app's remote MCP endpoint (/mcp), following the MCP authorization spec:
// protected resource metadata, authorization server metadata, dynamic client registration, and the
// authorization code flow with PKCE. People approve with the existing Google sign-in (the signed-in
// session), so only addresses on ALLOWED_EMAILS can grant access. Clients get short-lived access
// tokens that can only reach the /mcp endpoint, which has no delete or archive tools.
import { HttpError, hash } from './core.js';
import { authenticate, allowedEmails, seal, unseal } from './auth.js';

const encoder = new TextEncoder();
const ACCESS_SECONDS = 3600;
const REFRESH_SECONDS = 30 * 24 * 3600;
const CODE_SECONDS = 300;
const REQUEST_SECONDS = 600;
const MAX_CLIENTS = 500;
export const SCOPE = 'mail:read';

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (prefix, size = 32) => `${prefix}${b64url(crypto.getRandomValues(new Uint8Array(size)))}`;
const now = () => Math.floor(Date.now() / 1000);
const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Session-Id',
  'Cache-Control': 'no-store'
};
const jsonCors = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { ...cors, ...headers } });
const oauthError = (error, description, status = 400) => jsonCors({ error, error_description: description }, status);

// Claude's own callback addresses, plus loopback addresses for desktop and command-line clients.
export function allowedRedirect(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return ['claude.ai', 'claude.com'].includes(url.hostname);
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function noticePage(title, message, status, links = '') {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Project Inbox · ${escapeHtml(title)}</title><link rel="icon" href="/favicon.svg"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,Arial,sans-serif;background:#f6f7fb;color:#24324a}main{background:#fff;border:1px solid #e3e7f0;border-radius:16px;padding:36px;max-width:420px;box-shadow:0 8px 30px rgba(36,50,74,.08)}h1{font-size:21px;margin:0 0 10px}p{margin:0 0 18px;color:#5b6a85}ul{margin:0 0 22px;padding-left:20px;color:#5b6a85}.row{display:flex;gap:12px;flex-wrap:wrap}a.button{display:inline-block;background:#24324a;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;font-weight:600}a.quiet{display:inline-block;color:#24324a;text-decoration:none;padding:11px 20px;border-radius:10px;border:1px solid #e3e7f0}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${message}</p>${links}</main></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

const metadataProtectedResource = origin => ({ resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ['header'], scopes_supported: [SCOPE], resource_name: 'Project Inbox' });
const metadataAuthorizationServer = origin => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  registration_endpoint: `${origin}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [SCOPE]
});

async function register(request, env) {
  if (!env.DB) throw new HttpError(503, 'Database is not configured');
  let body;
  try { body = await request.json(); } catch { return oauthError('invalid_client_metadata', 'Send JSON.'); }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(u => typeof u === 'string' && allowedRedirect(u))) return oauthError('invalid_redirect_uri', 'Use Claude callback addresses or a loopback address.');
  if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') return oauthError('invalid_client_metadata', 'Only public clients are supported.');
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.replace(/[\r\n<>]/g, ' ').trim().slice(0, 100) : 'MCP client';
  const id = random('pic_client_', 18);
  await env.DB.prepare('INSERT INTO oauth_clients (id,name,redirect_uris,created_at) VALUES (?,?,?,?)').bind(id, name, JSON.stringify(uris), new Date().toISOString()).run();
  await env.DB.prepare('DELETE FROM oauth_clients WHERE id NOT IN (SELECT id FROM oauth_clients ORDER BY created_at DESC LIMIT ?)').bind(MAX_CLIENTS).run();
  return jsonCors({ client_id: id, client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE }, 201);
}

function redirectTo(redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) if (value) target.searchParams.set(key, value);
  return new Response(null, { status: 302, headers: { Location: target.href, 'Cache-Control': 'no-store' } });
}

async function authorize(request, env) {
  const url = new URL(request.url);
  const q = url.searchParams;
  const client = await env.DB.prepare('SELECT * FROM oauth_clients WHERE id=?').bind(q.get('client_id') || '').first();
  const redirectUri = q.get('redirect_uri') || '';
  // A bad client or redirect address never redirects anywhere: it ends on this page.
  if (!client || !JSON.parse(client.redirect_uris).includes(redirectUri)) return noticePage('Cannot continue', 'This sign-in request is not valid. Start again from the app that sent you here.', 400);
  const state = q.get('state') || '';
  const challenge = q.get('code_challenge') || '';
  if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return redirectTo(redirectUri, { error: 'invalid_request', error_description: 'Use response_type=code with an S256 code challenge.', state });
  const user = await authenticate(request, env);
  if (!user) return new Response(null, { status: 302, headers: { Location: `/auth/login?next=${encodeURIComponent(url.pathname + url.search)}`, 'Cache-Control': 'no-store' } });
  const req = await seal(env, 'oauth-request', { c: client.id, r: redirectUri, h: challenge, s: state, e: user.email }, REQUEST_SECONDS);
  const deny = redirectTo(redirectUri, { error: 'access_denied', state }).headers.get('Location');
  const host = new URL(redirectUri).host;
  const links = `<div class="row"><a class="button" href="/oauth/approve?req=${encodeURIComponent(req)}">Allow</a><a class="quiet" href="${escapeHtml(deny)}">Cancel</a></div>`;
  return noticePage('Allow access to your mail?', `<strong>${escapeHtml(client.name)}</strong> (${escapeHtml(host)}) is asking to connect to Project Inbox as ${escapeHtml(user.email)}. It will be able to:</p><ul><li>list your projects and read your mail</li><li>fetch new mail from Resend</li><li>write drafts, and send or reply as your projects when you ask it to</li><li>read and update your task calendar</li></ul><p>It cannot delete or archive mail. You can cut off access at any time.`, 200, links);
}

async function approve(request, env) {
  const user = await authenticate(request, env);
  if (!user) return noticePage('Sign in first', 'Your session ended. Start the connection again from the app.', 401);
  const data = await unseal(env, 'oauth-request', new URL(request.url).searchParams.get('req'));
  if (!data || data.e !== user.email) return noticePage('Link expired', 'That approval link expired. Start the connection again from the app.', 400);
  const code = random('pic_code_');
  await env.DB.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(now()).run();
  await env.DB.prepare('INSERT INTO oauth_codes (code_hash,client_id,redirect_uri,code_challenge,email,expires_at) VALUES (?,?,?,?,?,?)').bind(await hash(code), data.c, data.r, data.h, data.e, now() + CODE_SECONDS).run();
  return redirectTo(data.r, { code, state: data.s });
}

async function issue(env, clientId, email) {
  const access = random('pim_');
  const refresh = random('pir_');
  const stamp = new Date().toISOString();
  await env.DB.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').bind(now()).run();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO oauth_tokens (token_hash,kind,client_id,email,expires_at,created_at) VALUES (?,?,?,?,?,?)').bind(await hash(access), 'access', clientId, email, now() + ACCESS_SECONDS, stamp),
    env.DB.prepare('INSERT INTO oauth_tokens (token_hash,kind,client_id,email,expires_at,created_at) VALUES (?,?,?,?,?,?)').bind(await hash(refresh), 'refresh', clientId, email, now() + REFRESH_SECONDS, stamp)
  ]);
  return jsonCors({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE });
}

async function token(request, env) {
  const form = new URLSearchParams(await request.text());
  const grant = form.get('grant_type');
  if (grant === 'authorization_code') {
    const verifier = form.get('code_verifier') || '';
    // The code is single use: it is deleted the moment it is looked up, whatever happens next.
    const row = await env.DB.prepare('DELETE FROM oauth_codes WHERE code_hash=? RETURNING *').bind(await hash(form.get('code') || '')).first();
    if (!row || row.expires_at < now() || row.client_id !== form.get('client_id') || row.redirect_uri !== form.get('redirect_uri')) return oauthError('invalid_grant', 'The code is invalid, expired or already used.');
    const expected = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || expected !== row.code_challenge) return oauthError('invalid_grant', 'The code verifier does not match.');
    if (!allowedEmails(env).includes(row.email)) return oauthError('invalid_grant', 'This account does not have access.');
    return issue(env, row.client_id, row.email);
  }
  if (grant === 'refresh_token') {
    // Refresh tokens rotate: the old one stops working as soon as it is used.
    const row = await env.DB.prepare("DELETE FROM oauth_tokens WHERE token_hash=? AND kind='refresh' RETURNING *").bind(await hash(form.get('refresh_token') || '')).first();
    if (!row || row.expires_at < now() || row.client_id !== form.get('client_id')) return oauthError('invalid_grant', 'The refresh token is invalid or expired.');
    if (!allowedEmails(env).includes(row.email)) return oauthError('invalid_grant', 'This account does not have access.');
    return issue(env, row.client_id, row.email);
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

// The signed-in person behind a Bearer access token, or null. The allow list is checked on every call.
export async function verifyAccess(request, env) {
  const value = request.headers.get('Authorization')?.match(/^Bearer (pim_[A-Za-z0-9_-]{20,128})$/)?.[1];
  if (!value || !env.DB) return null;
  const row = await env.DB.prepare("SELECT email,expires_at FROM oauth_tokens WHERE token_hash=? AND kind='access'").bind(await hash(value)).first();
  if (!row || row.expires_at < now() || !allowedEmails(env).includes(row.email)) return null;
  return { email: row.email, via: 'oauth' };
}

// Routes under /.well-known/oauth-* and /oauth/. Returns null for any other path.
export async function oauthRoutes(request, env) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith('/.well-known/oauth-') && !pathname.startsWith('/oauth/')) return null;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const origin = new URL(request.url).origin;
  const browser = pathname === '/oauth/authorize' || pathname === '/oauth/approve';
  try {
    if (request.method === 'GET' && pathname.startsWith('/.well-known/oauth-protected-resource')) return jsonCors(metadataProtectedResource(origin));
    if (request.method === 'GET' && pathname.startsWith('/.well-known/oauth-authorization-server')) return jsonCors(metadataAuthorizationServer(origin));
    if (!env.DB) throw new HttpError(503, 'Database is not configured');
    if (request.method === 'POST' && pathname === '/oauth/register') return await register(request, env);
    if (request.method === 'POST' && pathname === '/oauth/token') return await token(request, env);
    if (request.method === 'GET' && pathname === '/oauth/authorize') return await authorize(request, env);
    if (request.method === 'GET' && pathname === '/oauth/approve') return await approve(request, env);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return browser ? noticePage('Cannot continue', escapeHtml(error.message), error.status) : jsonCors({ error: error.message }, error.status);
  }
  return browser ? noticePage('Not found', 'Nothing here.', 404) : jsonCors({ error: 'Not found' }, 404);
}
