// What an agent token may do. A token carries a space-separated list of scopes; people signed in with Google
// and OAuth clients are not limited by this. Any /api/ route that is not listed here is closed to tokens.
import { HttpError } from './core.js';

export const SCOPES = ['mail:read', 'mail:write', 'tasks:read', 'tasks:write'];
export const DEFAULT_SCOPES = SCOPES.join(' ');

export function parseScopes(value) {
  return String(value || '').split(/\s+/).filter(scope => SCOPES.includes(scope));
}

// The scope a request needs, '' when any token may make it, or null when tokens may not make it at all.
export function requiredScope(method, pathname) {
  const read = ['GET', 'HEAD'].includes(method);
  if (pathname === '/api/session') return '';
  if (pathname === '/api/tasks' || pathname.startsWith('/api/tasks/') || pathname === '/api/schedules' || pathname.startsWith('/api/schedules/')) return read ? 'tasks:read' : 'tasks:write';
  if (pathname === '/api/sync') return 'mail:read';                       // pulls mail from Resend into the cache
  if (pathname === '/api/messages') return 'mail:read';
  if (pathname.startsWith('/api/messages/')) {
    if (method === 'DELETE') return null;                                   // permanent deletion is for people, like the MCP's lack of a delete tool
    return read ? 'mail:read' : 'mail:write';                                // PATCH read, archive and trash state
  }
  if (pathname.startsWith('/api/attachments/')) return 'mail:read';
  if (pathname === '/api/drafts') return read ? 'mail:read' : 'mail:write';
  if (pathname.startsWith('/api/drafts/')) return read ? 'mail:read' : 'mail:write';  // .../send
  if (pathname === '/api/send') return 'mail:write';
  return null;                                                              // accounts (Resend keys), feedback, tokens: people only
}

export function checkScope(user, method, pathname) {
  if (user.via !== 'token') return;
  const needed = requiredScope(method, pathname);
  if (needed === null) throw new HttpError(403, 'Agent tokens cannot use this route. Sign in with Google.');
  if (needed && !user.scopes.includes(needed)) throw new HttpError(403, `This token does not have the ${needed} scope. Create a token that includes it on the Agent access page.`);
}
