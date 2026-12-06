import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { buildImportSql, verifySql } from '../cloudflare/import-tasks.mjs';

const migrations = new URL('../migrations/', import.meta.url);
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of readdirSync(migrations).filter(n => n.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  return db;
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const task = (n, extra = {}) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, task_date: '2026-12-0' + n, project: 'gamesweb', kind: 'listing', title: `Task ${n}`, destination: 'example.com', status: 'published', result_url: 'https://example.com/x', notes: "It's \"quoted\"; DROP TABLE tasks;", external_ref: `ref-${n}`, created_at: '2026-12-03T10:00:00.000Z', updated_at: '2026-12-03T11:00:00.000Z', ...extra });
const event = (n, taskId) => ({ id: `11111111-0000-4000-8000-00000000000${n}`, task_id: taskId, at: '2026-12-03T10:00:00.000Z', status: 'in_progress', note: "Started 'now'" });

test('import keeps ids and timestamps, escapes text, and never duplicates on a second run', () => {
  const data = { tasks: [task(1), task(2, { external_ref: null })], task_events: [event(1, task(1).id), event(2, task(1).id), event(3, task(2).id)], schedules: [] };
  const { sql, counts } = buildImportSql(data);
  assert.deepEqual(counts, { tasks: 2, task_events: 3, schedules: 0 });
  const db = database();
  db.exec(sql); db.exec(sql);
  assert.equal(count(db, 'tasks'), 2); assert.equal(count(db, 'task_events'), 3);
  const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(task(1).id);
  assert.equal(row.notes, task(1).notes); assert.equal(row.created_at, '2026-12-03T10:00:00.000Z'); assert.equal(row.updated_at, '2026-12-03T11:00:00.000Z');
  assert.equal(db.prepare('SELECT external_ref FROM tasks WHERE id=?').get(task(2).id).external_ref, null);
  assert.equal(db.prepare('SELECT note FROM task_events WHERE id=?').get(event(1, '').id).note, "Started 'now'");
  db.exec(verifySql().split('\n')[0]);
});

test('import fills text defaults, keeps schedules, and refuses bad exports before printing anything', () => {
  const bare = { id: 'a', task_date: '2026-12-01', title: 'Bare', status: 'planned', created_at: 'x', updated_at: 'x' };
  const schedule = { id: 's1', source: 'claude', external_id: 't1', name: 'Queue', cadence_type: 'cron', cadence: '0 9 * * *', updated_at: '2026-12-03T00:00:00.000Z' };
  const db = database();
  db.exec(buildImportSql({ tasks: [bare], schedules: [schedule] }).sql);
  assert.deepEqual([db.prepare('SELECT project,kind,notes FROM tasks').get()].map(r => ({ ...r })), [{ project: '', kind: 'other', notes: '' }]);
  assert.equal(db.prepare('SELECT enabled FROM schedules').get().enabled, 1);
  assert.throws(() => buildImportSql({ tasks: [task(1), task(1)] }), /share an id/);
  assert.throws(() => buildImportSql({ tasks: [task(1)], task_events: [event(1, 'missing')] }), /not in the export/);
  assert.throws(() => buildImportSql({ tasks: [{ ...task(1), title: undefined }] }), /missing title/);
  assert.throws(() => buildImportSql({ tasks: 'nope' }), /must be a list/);
  assert.throws(() => buildImportSql({ tasks: [null] }), /must be an object/);
});
