import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {visits} from '../ledger/session.js';
import {findSlot, resetTimetable} from '../station/timetable.js';
import {local, operations, temp} from './harness.js';

test('mobile shifts can be delayed and shrunk while the fixed hall point rejects the change', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  const a = task.book('grove-c', 'driver');
  const b = task.book('grove-c', 'parcel');
  task.advance(505);
  const arrived = task.stage('arrive', a);
  assert.equal(arrived.number, 1);
  const plan = task.send('adjust', {slot: 'grove-c', start: 525, end: 555, limit: 1}, 'adjust-grove-c');
  assert.equal(plan.ticket.limit, 1);
  assert.deepEqual([plan.ticket.start, plan.ticket.end], [525, 555]);
  assert.equal(plan.ticket.checked, 1);
  const spec = findSlot('grove-c');
  assert.deepEqual([spec.start, spec.end, spec.limit, spec.adjusted], [525, 555, 1, true]);
  assert.throws(() => task.send('adjust', {slot: 'hall-a', start: 500, end: 530, limit: 1}, 'adjust-hall-point'),
    error => error.code === 'fixed_station');
  assert.throws(() => task.send('adjust', {slot: 'grove-c', start: 504, end: 555, limit: 1}, 'regress-time-check'),
    error => error.code === 'time_regress');
  task.advance(530);
  assert.throws(() => task.send('adjust', {slot: 'grove-c', start: 520, end: 555, limit: 1}, 'past-window-check'),
    error => error.code === 'past_window');
  assert.throws(() => task.send('adjust', {slot: 'grove-c', start: 530, end: 555, limit: 0}, 'below-checkins-check'),
    error => error.code === 'below_checkins' && error.details.checked === 1);
  assert.equal(findSlot('grove-c').limit, 1);
  assert.equal(desk.read(b.key).blocked, true);
  assert.equal(desk.read(a.key).blocked, false);
});

test('a blocked original card never expires past the adjusted end and can move once or cancel with its code', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  const first = task.book('grove-c', 'driver');
  const second = task.book('grove-c', 'parcel');
  task.send('adjust', {slot: 'grove-c', start: 525, end: 555, limit: 1}, 'shrink-grove-c');
  const blocked = desk.read(second.key);
  assert.equal(blocked.blocked, true);
  assert.equal(desk.arrival(second.key).arrival.blocked, true);
  assert.equal(desk.arrival(second.key).arrival.allowed, false);
  const options = desk.options('grove', {role: 'parcel', start: 520, end: 600}).windows
    .find(row => row.id === 'grove-c');
  assert.equal(options.reason, 'full');
  assert.equal(options.adjusted, true);
  const moved = task.send('move', {key: second.key, slot: 'grove-d', revision: blocked.revision}, 'rescue-move').ticket;
  assert.equal(moved.slot, 'grove-d');
  assert.equal(moved.blocked, false);
  assert.equal(moved.revision, blocked.revision + 1);
  const history = desk.history(second.key);
  assert.equal(history.find(item => item.kind === 'block').slot, 'grove-c');
  assert.equal(history.at(-1).kind, 'move');
  assert.equal(desk.read(first.key).blocked, false);

  const parcel = task.book('grove-b', 'parcel');
  task.book('grove-a', 'rider');
  const rider = task.book('grove-a', 'rider');
  task.send('adjust', {slot: 'grove-a', start: 460, end: 490, limit: 1}, 'shrink-grove-a-late');
  assert.equal(desk.read(rider.key).blocked, true);
  task.advance(600);
  assert.equal(desk.read(rider.key).state, 'booked');
  assert.equal(desk.read(parcel.key).state, 'expired');
  const cancel = task.send('cancel', {key: rider.key, revision: desk.read(rider.key).revision},
    'blocked-cancel-late').ticket;
  assert.equal(cancel.state, 'cancelled');
});

test('a freed real seat immediately reopens check-in for remaining holders inside the adjusted window', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  const one = task.book('grove-d', 'driver');
  const two = task.book('grove-d', 'parcel');
  const three = task.book('grove-d', 'rider');
  task.advance(532);
  task.stage('arrive', one);
  task.send('adjust', {slot: 'grove-d', start: 545, end: 575, limit: 2}, 'shrink-grove-d-seats');
  assert.equal(desk.read(three.key).blocked, true);
  assert.equal(desk.read(two.key).blocked, false);
  task.advance(545);
  assert.throws(() => task.send('arrive', {key: three.key, revision: desk.read(three.key).revision,
    station: 'grove'}, 'blocked-arrive-denied'), {code: 'shift_full'});
  const row = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(row.blocked, 1);
  assert.equal(row.available, 0);
  const rescue = task.send('move', {key: three.key, slot: 'hall-d', revision: desk.read(three.key).revision},
    'blocked-out-to-hall').ticket;
  assert.equal(rescue.place.id, 'hall');
  const checked = task.stage('arrive', two);
  assert.equal(checked.number, 2);
  const after = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(after.queued, 2);
  assert.equal(after.available, 0);
  assert.equal(after.capacity, 2);
  assert.ok(desk.register('grove').slots.every(item => item.available >= 0));

  const early = task.book('river-c', 'rider');
  const latecomer = task.book('river-c', 'parcel');
  task.send('adjust', {slot: 'river-c', start: 580, end: 610, limit: 1}, 'shrink-river-c-window');
  assert.equal(desk.read(latecomer.key).blocked, true);
  task.advance(611);
  assert.equal(desk.read(latecomer.key).state, 'booked');
  assert.throws(() => task.send('arrive', {key: latecomer.key, revision: desk.read(latecomer.key).revision,
    station: 'river'}, 'blocked-window-closed'), {code: 'window_closed'});
  assert.equal(desk.read(early.key).state, 'expired');
});

test('external booking and cross-shift transfer stay blocked until occupancy drops under the new limit', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  task.book('grove-c', 'driver');
  task.book('grove-c', 'parcel');
  task.send('adjust', {slot: 'grove-c', start: 525, end: 555, limit: 1}, 'cap-grove-c-hold');
  assert.throws(() => task.book('grove-c'), {code: 'full'});
  const other = task.book('grove-b');
  assert.throws(() => task.send('move', {key: other.key, slot: 'grove-c', revision: other.revision},
    'transfer-into-full'), {code: 'full'});
  const row = desk.register('grove').slots.find(item => item.id === 'grove-c');
  assert.equal(row.blocked, 1);
  assert.equal(row.booked, 1);
  assert.equal(row.available, 0);
  assert.equal(row.capacity, 1);
  assert.equal(row.adjusted, true);
  assert.deepEqual([row.start, row.end], [525, 555]);
});

test('the summary and text export show the adjusted window, capacity and downstream transfer flow', async t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  task.book('grove-c', 'driver');
  const squeezed = task.book('grove-c', 'parcel');
  task.send('adjust', {slot: 'grove-c', start: 525, end: 555, limit: 1}, 'shrink-for-report');
  const moved = task.send('move', {key: squeezed.key, slot: 'hall-c', revision: desk.read(squeezed.key).revision},
    'blocked-to-hall').ticket;
  assert.equal(moved.place.id, 'hall');
  const record = desk.brief('grove', 'grove-c', null, null);
  assert.equal(record.adjusted, true);
  assert.equal(record.capacity, 1);
  assert.equal(record.period, '08:45–09:15');
  assert.deepEqual(record.events.map(item => item.kind), ['book', 'book', 'adjust', 'block', 'moveOut']);
  assert.equal(record.tally.find(item => item.kind === 'adjust').count, 1);
  assert.equal(record.tally.find(item => item.kind === 'moveOut').count, 1);
  const outbound = record.events.find(item => item.kind === 'moveOut');
  assert.equal(outbound.blocked, true);
  const hall = desk.brief('hall', 'hall-c', null, null);
  assert.equal(hall.events.at(-1).kind, 'move');
  const batch = desk.register('grove');
  const {shiftSheet} = await import('../station/report.js');
  const sheet = shiftSheet(record.at, record, batch.slots, record.now);
  assert.match(sheet, /顺延后 08:45–09:15 · 现行容量 1/u);
  assert.match(sheet, /顺延缩容/u);
  assert.match(sheet, /受阻原卡/u);
});

test('adjustments survive a restart and keep replay idempotent through the x-operation contract', async t => {
  t.after(resetTimetable);
  const file = join(await temp(t), 'adjust.sqlite');
  const first = visits(file);
  let created;
  try {
    const task = operations(first);
    created = task.book('grove-c', 'driver');
    task.book('grove-c', 'parcel');
    const once = first.submit('adjust', 'restart-adjust-key', {slot: 'grove-c', start: 530, end: 560, limit: 1});
    const replay = first.submit('adjust', 'restart-adjust-key', {slot: 'grove-c', start: 530, end: 560, limit: 1});
    assert.equal(replay.reused, true);
    assert.deepEqual(replay.ticket, once.ticket);
    assert.throws(() => first.submit('adjust', 'restart-adjust-key', {slot: 'grove-c', start: 531, end: 560, limit: 1}),
      {code: 'different_request'});
  } finally {
    first.close();
  }
  const reopened = local(t, file);
  const spec = findSlot('grove-c');
  assert.deepEqual([spec.start, spec.end, spec.limit], [530, 560, 1]);
  assert.equal(reopened.read(created.key).blocked, false);
});

test('home board, slot view and cross-station finder immediately reflect the adjusted window', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  task.book('river-a', 'driver');
  task.send('adjust', {slot: 'river-a', start: 530, end: 560, limit: 1}, 'delay-river-a-view');
  const board = desk.board();
  const river = board.sites.find(site => site.id === 'river');
  assert.equal(river.next, 530);
  const view = desk.options('river', {role: 'driver', start: null, end: null}).windows
    .find(row => row.id === 'river-a');
  assert.deepEqual([view.starts, view.ends], [530, 560]);
  assert.equal(view.reason, 'full');
  assert.equal(view.adjusted, true);
  const cross = desk.alternatives({role: 'driver', site: 'river', start: 525, end: 600});
  const riverResult = cross.result.find(row => row.site.id === 'river');
  assert.equal(riverResult.first.id, 'river-b');
  assert.equal(cross.reasons.full, 1);
  const parcelView = desk.alternatives({role: 'parcel', site: 'river', start: 525, end: 600});
  assert.equal(parcelView.result.find(row => row.site.id === 'river').first.id, 'river-b');
});

test('raising the capacity back unblocks holders while repeated shrinking keeps blocking deterministic', t => {
  t.after(resetTimetable);
  const desk = local(t);
  const task = operations(desk);
  const a = task.book('grove-d', 'driver');
  const b = task.book('grove-d', 'parcel');
  const c = task.book('grove-d', 'rider');
  task.send('adjust', {slot: 'grove-d', start: 560, end: 590, limit: 1}, 'shrink-d-first-pass');
  assert.equal(desk.read(c.key).blocked, true);
  assert.equal(desk.read(b.key).blocked, true);
  assert.equal(desk.read(a.key).blocked, false);
  task.send('adjust', {slot: 'grove-d', start: 560, end: 590, limit: 3}, 'restore-d-capacity');
  assert.equal(desk.read(c.key).blocked, false);
  assert.equal(desk.read(b.key).blocked, false);
  const row = desk.register('grove').slots.find(item => item.id === 'grove-d');
  assert.equal(row.blocked, 0);
  assert.equal(row.available, 0);
  task.send('adjust', {slot: 'grove-d', start: 560, end: 590, limit: 2}, 'shrink-d-second-pass');
  assert.equal(desk.read(c.key).blocked, true);
  assert.equal(desk.read(b.key).blocked, false);
  assert.equal(desk.register('grove').slots.find(item => item.id === 'grove-d').blocked, 1);
});
