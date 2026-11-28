import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/app.js';
import { openDatabase } from '../src/sqlite.js';
import { hash, insertMessage } from '../src/core.js';

const TOKEN = 'pim_test_access_token_long_enough_123';
async function fixture() {
  const DB = openDatabase(':memory:', new URL('../migrations/', import.meta.url));
  const env = {
    DB, AUTH_MODE: 'google', ALLOWED_EMAILS: 'owner@example.com',
    SESSION_SECRET: 'test-session-secret-with-32-or-more-chars', CREDENTIALS_KEY: 'test-encryption-key-32-characters-long',
    MAIL_ACCOUNTS_JSON: JSON.stringify([{ id: 'slayfit', name: 'SlayFit', mailbox: 'udit@slayfit.example', apiKey: 're_test_key_not_for_agents' }])
  };
  await DB.prepare("INSERT INTO oauth_tokens (token_hash,kind,client_id,email,expires_at,created_at) VALUES (?,'access','c1','owner@example.com',?,?)").bind(await hash(TOKEN), Math.floor(Date.now() / 1000) + 3600, new Date().toISOString()).run();
  await insertMessage(DB, { id: 'slayfit:in:orig', account_id: 'slayfit', provider_id: 'orig', direction: 'inbound', sender: 'Reader <reader@example.com>', recipients: '["udit@slayfit.example"]', subject: 'Hello', body_text: 'Hi there', body_loaded: 1, message_id: '<orig@example.com>', received_at: new Date().toISOString() }).run();
  return { env, DB };
}
let id = 0;
const rpc = (env, method, params, token = TOKEN) => worker.fetch(new Request('https://inbox.example/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
}), env);
const tool = async (env, name, args = {}) => (await (await rpc(env, 'tools/call', { name, arguments: args })).json()).result;
const ok = async (env, name, args) => { const r = await tool(env, name, args); assert.equal(r.isError, undefined, JSON.stringify(r)); return JSON.parse(r.content[0].text); };

test('hosted MCP drafts, sends and replies with attachments, behind OAuth', async () => {
  const { env, DB } = await fixture();
  const originalFetch = globalThis.fetch; let sends = 0; let sent;
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') { sends++; sent = JSON.parse(options.body); return Response.json({ id: `prov-${sends}` }); }
    return Response.json({});
  };
  try {
    assert.equal((await rpc(env, 'tools/list', {}, 'pim_wrong_token_that_is_long_enough_x')).status, 401);
    const names = (await (await rpc(env, 'tools/list', {})).json()).result.tools.map(t => t.name);
    for (const n of ['send_message', 'reply_to_message', 'compose_message', 'send_draft', 'list_drafts']) assert.ok(names.includes(n), n);

    const pdf = Buffer.from('%PDF-1.4 hello').toString('base64');
    const files = [{ filename: 'report.pdf', content: pdf, contentType: 'application/pdf' }, { filename: 'big.zip', url: 'https://files.example.com/big.zip' }];
    const result = await ok(env, 'send_message', { accountId: 'slayfit', to: ['someone@example.com'], subject: 'Report', text: 'Attached.', attachments: files });
    assert.equal(sends, 1); assert.ok(result.draftId && result.id);
    assert.deepEqual(sent.attachments, [{ filename: 'report.pdf', content_type: 'application/pdf', content: pdf }, { filename: 'big.zip', path: 'https://files.example.com/big.zip' }]);
    assert.equal(sent.from, 'SlayFit <udit@slayfit.example>');

    assert.deepEqual(await ok(env, 'send_draft', { draftId: result.draftId }), { id: result.id });
    assert.equal(sends, 1, 'retrying a sent draft does not send again');
    assert.ok(!JSON.stringify(await ok(env, 'list_drafts')).includes(pdf));

    await ok(env, 'reply_to_message', { messageId: 'slayfit:in:orig', text: 'Thanks!', attachments: [files[0]] });
    assert.equal(sends, 2); assert.equal(sent.subject, 'Re: Hello'); assert.deepEqual(sent.to, ['reader@example.com']);
    assert.equal(sent.headers['In-Reply-To'], '<orig@example.com>');

    const draft = await ok(env, 'compose_message', { accountId: 'slayfit', to: ['a@example.com'], subject: 'Later', text: 'Draft only' });
    assert.equal(draft.status, 'draft'); assert.equal(sends, 2);

    assert.equal((await tool(env, 'send_message', { accountId: 'slayfit', to: ['a@example.com'], subject: 'Bad', text: 'x', attachments: [{ filename: '../x.pdf', content: pdf }] })).isError, true);
    assert.equal((await tool(env, 'reply_to_message', { messageId: result.id, text: 'self' })).isError, true);
    assert.equal(sends, 2);
    const row = await DB.prepare('SELECT attachments FROM messages WHERE id=?').bind(result.id).first();
    assert.ok(!row.attachments.includes(pdf));
  } finally { globalThis.fetch = originalFetch; DB.close(); }
});
