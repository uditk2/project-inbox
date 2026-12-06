#!/usr/bin/env node
// Moves task history from a JSON export into the hosted D1 database, keeping every id and timestamp.
// It only prints SQL. Nothing is written until you run that SQL yourself, and it is safe to run twice:
// rows that are already there are skipped, so a repeat never duplicates anything.
//
//   node cloudflare/import-tasks.mjs tasks-export.json > tasks-import.sql
//   npx wrangler d1 execute project-inbox --remote -c cloudflare/wrangler.jsonc --file tasks-import.sql
//   node cloudflare/import-tasks.mjs --verify > tasks-verify.sql      # counts and a look at the newest rows
//   npx wrangler d1 execute project-inbox --remote -c cloudflare/wrangler.jsonc --file tasks-verify.sql
//
// The export is {"tasks":[...], "task_events":[...], "schedules":[...]} with the columns of migrations
// 0007_tasks, 0009_task_events and 0008_schedules. Counts are printed to stderr so you can compare them
// with what you exported.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TASK_COLUMNS = ['id', 'task_date', 'project', 'kind', 'title', 'destination', 'status', 'result_url', 'notes', 'external_ref', 'created_at', 'updated_at', 'schedule_source', 'schedule_external_id'];
const TASK_REQUIRED = ['id', 'task_date', 'title', 'status', 'created_at', 'updated_at'];
const TASK_TEXT_DEFAULTS = { project: '', kind: 'other', destination: '', result_url: '', notes: '', schedule_source: '', schedule_external_id: '' };
const EVENT_COLUMNS = ['id', 'task_id', 'at', 'status', 'note'];
const SCHEDULE_COLUMNS = ['id', 'source', 'external_id', 'name', 'cadence_type', 'cadence', 'enabled', 'starts_at', 'updated_at'];
const SCHEDULE_REQUIRED = ['id', 'source', 'external_id', 'name', 'cadence_type', 'cadence', 'updated_at'];

const literal = value => value === null || value === undefined ? 'NULL' : typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

function rows(data, key, columns, required, defaults = {}) {
  const list = data[key] ?? [];
  if (!Array.isArray(list)) throw new Error(`"${key}" must be a list`);
  return list.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${key}[${index}] must be an object`);
    for (const column of required) if (typeof row[column] !== 'string' || !row[column]) throw new Error(`${key}[${index}] is missing ${column}`);
    return Object.fromEntries(columns.map(column => [column, row[column] ?? defaults[column] ?? null]));
  });
}

export function buildImportSql(data) {
  const tasks = rows(data, 'tasks', TASK_COLUMNS, TASK_REQUIRED, TASK_TEXT_DEFAULTS);
  const events = rows(data, 'task_events', EVENT_COLUMNS, EVENT_COLUMNS.filter(column => column !== 'note'), { note: '' });
  const schedules = rows(data, 'schedules', SCHEDULE_COLUMNS, SCHEDULE_REQUIRED, { enabled: 1 });
  const ids = new Set(tasks.map(task => task.id));
  if (ids.size !== tasks.length) throw new Error('Two tasks share an id');
  const orphan = events.find(event => !ids.has(event.task_id));
  if (orphan) throw new Error(`Event ${orphan.id} belongs to task ${orphan.task_id}, which is not in the export`);
  const insert = (table, columns, list) => list.map(row => `INSERT OR IGNORE INTO ${table} (${columns.join(',')}) VALUES (${columns.map(column => literal(row[column])).join(',')});`);
  const sql = [
    '-- Project Inbox: import of task history. Safe to run more than once.',
    ...insert('tasks', TASK_COLUMNS, tasks),
    ...insert('task_events', EVENT_COLUMNS, events),
    ...insert('schedules', SCHEDULE_COLUMNS, schedules)
  ].join('\n') + '\n';
  return { sql, counts: { tasks: tasks.length, task_events: events.length, schedules: schedules.length } };
}

// Counts to compare with the export, and the newest rows to look at by eye.
export const verifySql = () => [
  "SELECT (SELECT COUNT(*) FROM tasks) AS tasks, (SELECT COUNT(*) FROM task_events) AS task_events, (SELECT COUNT(*) FROM schedules) AS schedules;",
  "SELECT task_date, project, kind, title, destination, status, result_url, external_ref FROM tasks ORDER BY task_date DESC, created_at DESC LIMIT 15;"
].join('\n') + '\n';

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = process.argv[2];
  if (arg === '--verify') process.stdout.write(verifySql());
  else if (!arg) { console.error('Usage: node cloudflare/import-tasks.mjs <export.json> > import.sql\n       node cloudflare/import-tasks.mjs --verify > verify.sql'); process.exit(1); }
  else {
    try {
      const { sql, counts } = buildImportSql(JSON.parse(readFileSync(arg, 'utf8')));
      console.error(`Prepared ${counts.tasks} tasks, ${counts.task_events} task events, ${counts.schedules} schedules.`);
      process.stdout.write(sql);
    } catch (error) { console.error(`Cannot import: ${error.message}`); process.exit(1); }
  }
}
