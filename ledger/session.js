import {DatabaseSync} from 'node:sqlite';
import {initialTime, applyAdjust, seedTimetable} from '../station/timetable.js';
import {board, minute, must, showOptions} from '../station/availability.js';
import {adjustShift, checkInCount, effectiveOccupancy} from '../station/adjust.js';
import {booking, change, history, present, tracking} from '../reservations/ticket.js';
import {enter, queue} from '../reservations/door.js';
import {register, brief} from '../station/report.js';
import {alternatives} from '../station/suggest.js';
import {arrival, printable} from '../reservations/pass.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

const parse = row => JSON.parse(row.value);

export function visits(path) {
  seedTimetable();
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, minute INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, input TEXT NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS adjustments (slot TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO clock VALUES (1,?)').run(initialTime);
  const moment = db.prepare('SELECT minute FROM clock WHERE id=1');
  const moveClock = db.prepare('UPDATE clock SET minute=? WHERE id=1');
  const now = () => moment.get().minute;
  const all = db.prepare('SELECT value FROM tickets');
  const find = db.prepare('SELECT value FROM tickets WHERE key=?');
  const append = db.prepare('INSERT INTO tickets VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const received = db.prepare('SELECT input,value FROM messages WHERE id=?');
  const save = db.prepare('INSERT INTO messages VALUES (?,?,?)');
  const loadAdjustments = db.prepare('SELECT value FROM adjustments');
  const upsertAdjustment = db.prepare('INSERT INTO adjustments VALUES (?,?) ON CONFLICT(slot) DO UPDATE SET value=excluded.value');
  const tickets = () => all.all().map(parse);
  for (const row of loadAdjustments.all()) {
    const plan = parse(row);
    applyAdjust(plan);
  }

  function ticket(key) {
    const row = find.get(tracking(key));
    must(row, 'not_found', '查不到这个预约代码', 404);
    return parse(row);
  }

  function submit(command, id, input) {
    must(typeof id === 'string' && /^[a-zA-Z0-9-]{8,90}$/u.test(id), 'request_key',
      '请提供本次办理编号', 400);
    const intent = JSON.stringify(canonical({command, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = received.get(id);
      if (prior) {
        must(prior.input === intent, 'different_request', '该操作号已用于不同的请求');
        db.exec('COMMIT');
        return {...parse(prior), reused: true};
      }
      let page = null;
      const active = now();
      if (command === 'advance') {
        const next = minute(input.minute);
        must(next > active, 'clock_reverse', '演示时间只能向后推进');
        moveClock.run(next);
      } else if (command === 'adjust') {
        const held = tickets();
        const {spec, origin, checked} = adjustShift(input, held, active);
        const plan = {id: spec.id, start: spec.start, end: spec.end, limit: spec.limit, at: active};
        upsertAdjustment.run(spec.id, JSON.stringify(plan));
        applyAdjust(plan);
        const holders = held.filter(item => item.slot === spec.id && item.stage === 'booked');
        const seatsForBooked = Math.max(0, spec.limit - checked);
        const blockedCount = Math.max(0, holders.length - seatsForBooked);
        const keepBlocked = new Set(holders.slice(holders.length - blockedCount).map(item => item.key));
        for (const item of holders) {
          const shouldBlock = keepBlocked.has(item.key);
          if (item.blocked === shouldBlock) continue;
          const updated = shouldBlock
            ? {...item, blocked: true, revision: item.revision + 1,
              events: [...item.events, {kind: 'block', at: active, slot: spec.id}]}
            : {...item, blocked: false};
          append.run(updated.key, JSON.stringify(updated));
        }
        page = {slot: spec.id, start: spec.start, end: spec.end, limit: spec.limit,
          origin: {start: origin.start, end: origin.end, limit: origin.limit},
          checked, blocked: blockedCount, now: active};
      } else {
        const all = tickets();
        let record;
        if (command === 'book') record = booking(input, all, active);
        else if (command === 'move' || command === 'cancel') record = change(ticket(input.key), command, input, all, active);
        else {
          must(['arrive', 'call', 'finish'].includes(command), 'missing_action', '没有这样的操作', 404);
          record = enter(ticket(input.key), command, input, all, active);
        }
        append.run(record.key, JSON.stringify(record));
        page = present(record, active);
      }
      const result = {operation: command, now: now(), ticket: page};
      save.run(id, intent, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    submit,
    board: () => board(now()),
    options: (id, search) => showOptions(id, search, tickets(), now()),
    read: key => present(ticket(key), now()),
    history: key => history(ticket(key)),
    door: id => queue(id, tickets(), now()),
    register: id => ({now: now(), slots: register(id, tickets(), now())}),
    brief: (id, target, from, through) => brief(id, target, tickets(), now(), from, through),
    alternatives: request => alternatives(tickets(), now(), request),
    arrival: key => {
      const held = tickets();
      const record = present(ticket(key), now());
      return {ticket: record,
        arrival: arrival(record, queue(record.place.id, held, record.now),
          checkInCount(held, record.slot), effectiveOccupancy(held, record.slot, record.now))};
    },
    printable: key => {
      const record = ticket(key);
      return printable(present(record, now()), history(record));
    },
    close: () => db.close(),
  };
}
