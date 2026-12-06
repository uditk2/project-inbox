import test from 'node:test';
import assert from 'node:assert/strict';
import { InboxClient, hostedOrigin } from '../src/inbox.js';

const HOSTED = 'https://inbox.example.workers.dev';

test('only an https origin is accepted, plus http on localhost for wrangler dev', () => {
  assert.equal(hostedOrigin(HOSTED), HOSTED);
  assert.equal(hostedOrigin('http://localhost:8787'), 'http://localhost:8787');
  for (const url of ['http://example.com', 'http://127.0.0.1.evil.com', 'https://user:pass@inbox.example.com', 'https://inbox.example.com/api', 'https://inbox.example.com/?x=1', 'file:///tmp/inbox', 'not a url', undefined]) assert.throws(() => hostedOrigin(url), url === undefined || url === 'not a url' ? /PROJECT_INBOX_URL/ : /https origin/);
});

test('a missing address or token is explained when a tool runs, not by crashing at startup', async () => {
  const never = async () => { throw new Error('must not call'); };
  await assert.rejects(new InboxClient(undefined, never, 't').accounts(), /Set PROJECT_INBOX_URL/);
  await assert.rejects(new InboxClient('http://example.com', never, 't').accounts(), /https origin/);
  await assert.rejects(new InboxClient(HOSTED, never, undefined).accounts(), /Set PROJECT_INBOX_TOKEN/);
});

test('every request carries the token, redirects are rejected, and keys never come back', async () => {
  const client = new InboxClient(HOSTED, async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer pi_secret');
    if (url.endsWith('/api/session')) return Response.json({ accounts: [{ id: 'a', name: 'Project', mailbox: 'hi@example.com', apiKey: 'must-not-return' }], demo: false });
    assert.deepEqual(JSON.parse(options.body), { accountId: 'a' });
    return Response.json({ synced: 1, hasMore: false });
  }, 'pi_secret');
  assert.equal(JSON.stringify(await client.accounts()).includes('must-not-return'), false);
  assert.deepEqual(await client.sync('a'), { synced: 1, hasMore: false });
});

test('a rejected token, a missing scope and an unreachable server each say what to do', async () => {
  const status = (code, body = {}) => new InboxClient(HOSTED, async () => new Response(JSON.stringify(body), { status: code }), 'pi_old');
  await assert.rejects(status(401).accounts(), /rejected this token/);
  await assert.rejects(status(403, { error: 'This token does not have the tasks:write scope.' }).logTask({ task_date: '2026-12-06', title: 'x' }), /tasks:write scope/);
  await assert.rejects(status(500).accounts(), /failed \(500\)/);
  const down = new InboxClient(HOSTED, async () => { throw new Error('sensitive detail'); }, 'pi_x');
  await assert.rejects(down.accounts(), error => /Cannot connect to Project Inbox at https:\/\/inbox\.example\.workers\.dev/.test(error.message) && !error.message.includes('sensitive'));
});

test('read returns bounded plain text without raw headers, HTML, or provider fields', async () => {
  const client = new InboxClient(HOSTED, async url => {
    assert.ok(url.endsWith('/api/messages/a%2Fb'));
    return Response.json({ id: 'a/b', body_text: 'x'.repeat(31000), body_html: 'private-html', headers: { secret: 'hidden' }, provider_id: 'provider' });
  }, 'pi_secret');
  const result = await client.read('a/b');
  assert.equal(result.text.length, 30000);
  assert.equal(result.truncated, true);
  assert.equal('headers' in result, false);
  assert.equal('body_html' in result, false);
});
