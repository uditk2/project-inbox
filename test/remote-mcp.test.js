import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/app.js';
import { openDatabase } from '../scripts/d1-sqlite.js';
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

test('hosted MCP keeps the task calendar: log, progress by reference, history, schedules', async () => {
  const { env, DB } = await fixture();
  try {
    const names = (await (await rpc(env, 'tools/list', {})).json()).result.tools.map(t => t.name);
    for (const n of ['log_task', 'update_task', 'get_task', 'list_tasks', 'sync_schedules', 'update_schedule', 'list_schedules']) assert.ok(names.includes(n), n);
    assert.equal(names.length, 16);

    const logged = await ok(env, 'log_task', { task_date: '2026-12-02', title: 'Paizix submission', project: 'gamesweb', kind: 'listing', status: 'sent', external_ref: 'paizix-1' });
    const again = await ok(env, 'log_task', { task_date: '2026-12-02', title: 'Paizix submission', status: 'published', result_url: 'https://example.com/listing', external_ref: 'paizix-1' });
    assert.equal(again.tasks[0].id, logged.tasks[0].id);
    const listed = await ok(env, 'list_tasks', { from: '2026-12-01', to: '2026-12-31', project: 'gamesweb' });
    assert.equal(listed.tasks.length, 1); assert.equal(listed.tasks[0].status, 'published');

    await ok(env, 'log_task', { task_date: '2026-12-03', title: 'Directory submission', project: 'gamesweb', kind: 'listing', status: 'in_progress', external_ref: 'dir-1', schedule_source: 'claude', schedule_external_id: 'trig_1', note: 'Started from the scheduled run' });
    const sent = await ok(env, 'update_task', { external_ref: 'dir-1', status: 'sent', note: 'Provider accepted it' });
    assert.equal(sent.task.status, 'sent'); assert.equal(sent.task.title, 'Directory submission');
    await ok(env, 'update_task', { id: sent.task.id, status: 'published', result_url: 'https://example.com/dir' });
    const history = await ok(env, 'get_task', { id: sent.task.id });
    assert.deepEqual(history.events.map(e => e.status), ['in_progress', 'sent', 'published']);
    assert.equal(history.events[1].note, 'Provider accepted it');
    assert.equal((await tool(env, 'update_task', { external_ref: 'nope', status: 'sent' })).isError, true);
    assert.equal((await tool(env, 'update_task', { status: 'sent' })).isError, true);
    assert.equal((await tool(env, 'log_task', { task_date: '2026-02-30', title: 'Bad date' })).isError, true);
    assert.equal((await tool(env, 'get_task', { id: 'missing' })).isError, true);

    await ok(env, 'sync_schedules', { schedules: [{ source: 'claude', external_id: 'trig_1', name: 'News queue', cadence_type: 'cron', cadence: 'CRON_TZ=Asia/Calcutta 0 9 * * *' }, { source: 'codex', external_id: 'daily-post', name: 'Daily post', cadence_type: 'rrule', cadence: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0' }] });
    await ok(env, 'sync_schedules', { schedules: [{ source: 'claude', external_id: 'trig_1', name: 'News queue (renamed)', cadence_type: 'cron', cadence: '0 9 * * *', enabled: false }] });
    const schedules = (await ok(env, 'list_schedules')).schedules;
    assert.equal(schedules.length, 2); assert.equal(schedules.find(s => s.source === 'claude').enabled, false);
    const resumed = await ok(env, 'update_schedule', { source: 'claude', external_id: 'trig_1', enabled: true, cadence: '30 9 * * 1-5' });
    assert.equal(resumed.schedule.enabled, true); assert.equal(resumed.schedule.cadence, '30 9 * * 1-5'); assert.equal(resumed.schedule.name, 'News queue (renamed)');
    assert.equal((await tool(env, 'update_schedule', { source: 'claude', external_id: 'missing', enabled: false })).isError, true);
    assert.equal((await tool(env, 'sync_schedules', { schedules: [{ source: 'claude', external_id: 'x', name: 'Bad', cadence_type: 'cron', cadence: '; DROP TABLE tasks' }] })).isError, true);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM tasks').first()).n, 2);
  } finally { DB.close(); }
});
