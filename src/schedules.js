// HTTP routes for scheduled tasks.
import {HttpError, json} from './core.js';
import {batchItems} from './validate.js';
import {presentSchedule, saveSchedules, changeSchedule} from './schedule-model.js';

const MAX_BATCH = 100;

export async function schedules(request, env, user) {
  const path = new URL(request.url).pathname, method = request.method;
  if (path === '/api/schedules') {
    if (method === 'GET') return json({schedules:(await env.DB.prepare('SELECT * FROM schedules ORDER BY source,name').all()).results.map(presentSchedule)});
    if (method === 'POST') {
      return json({saved:await saveSchedules(env.DB, batchItems(await request.json(), 'schedules', MAX_BATCH, 'schedules'))}, 201);
    }
    throw new HttpError(405, 'Method not allowed');
  }
  const match = path.match(/^\/api\/schedules\/([^/]+)$/);
  if (!match) throw new HttpError(404, 'Not found');
  const row = await env.DB.prepare('SELECT * FROM schedules WHERE id=?').bind(decodeURIComponent(match[1])).first();
  if (!row) throw new HttpError(404, 'Schedule not found');
  if (method === 'GET') return json({schedule:presentSchedule(row)});
  if (method === 'PATCH') return json({schedule:await changeSchedule(env.DB, row, await request.json())});
  if (method === 'DELETE') { await env.DB.prepare('DELETE FROM schedules WHERE id=?').bind(row.id).run(); return json({deleted:true}); }
  throw new HttpError(405, 'Method not allowed');
}
