import {slots, span, time, originalSlot} from './timetable.js';
import {must, minute, slot, station} from './availability.js';
import {observed} from '../reservations/ticket.js';
import {effectiveOccupancy} from './adjust.js';

const states = ['booked', 'queued', 'called', 'served', 'cancelled', 'expired'];
const label = {booked: '未签到', queued: '等候', called: '正在受理', served: '已办结',
  cancelled: '已取消', expired: '过期未到'};
const kinds = {book: '预约', move: '改签转入', moveOut: '改签转出',
  arrive: '签到', call: '受理', finish: '办结', cancel: '取消',
  adjust: '顺延缩容', block: '满额受阻'};

export function register(location, tickets, now) {
  station(location);
  return slots.filter(window => window.station === location).map(window => {
    const tally = Object.fromEntries(states.map(field => [field, 0]));
    let blocked = 0;
    for (const ticket of tickets) {
      if (ticket.slot !== window.id) continue;
      if (ticket.blocked && ticket.stage === 'booked') blocked++;
      else tally[observed(ticket, now)]++;
    }
    const occupied = effectiveOccupancy(tickets, window.id, now);
    const origin = originalSlot(window.id);
    return {
      id: window.id, label: span(window), start: window.start, end: window.end, capacity: window.limit,
      adjusted: window.adjusted === true, origin: origin ? {start: origin.start, end: origin.end, limit: origin.limit} : null,
      isOpen: window.start > now, blocked,
      ...tally,
      available: window.start <= now ? 0 : Math.max(0, window.limit - occupied),
    };
  });
}

const rank = {book: 0, adjust: 1, block: 2, arrive: 3, call: 4, finish: 5, move: 6, moveOut: 7, cancel: 8};

function event(ticket, step) {
  const primary = {...step, number: step.number ?? null};
  if (step.kind !== 'move') return [primary];
  return [primary, {...primary, slot: step.from, kind: 'moveOut', blocked: step.blocked ?? false}];
}

function adjustEvents(slotId) {
  const origin = originalSlot(slotId);
  if (!origin) return [];
  const current = slot(slotId);
  return [{at: origin.adjustedAt, kind: 'adjust', slot: slotId, number: null,
    detail: {from: origin.start, to: current.start, end: current.end, limit: current.limit, baseLimit: origin.limit}}];
}

export function brief(place, target, tickets, now, from, through) {
  const at = station(place);
  const slotInfo = slot(target);
  must(slotInfo.station === place, 'wrong_station', '查询的时段不在该服务点', 404);
  const lower = from === null ? 0 : minute(from, '开始');
  const upper = through === null ? now : minute(through, '结束');
  must(lower <= upper && upper <= now, 'invalid_scope', '请选择已经经过的有效办理时间范围', 422);
  const actions = tickets.flatMap(ticket => ticket.events.flatMap(step => event(ticket, step)));
  const events = [...actions.filter(step => step.slot === slotInfo.id && step.at >= lower && step.at <= upper),
    ...adjustEvents(slotInfo.id).filter(step => step.at >= lower && step.at <= upper)]
    .sort((a, b) => a.at - b.at || (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
  const tally = Object.fromEntries(Object.keys(kinds).map(kind => [kind, 0]));
  for (const step of events) tally[step.kind]++;
  return {
    at, target, period: span(slotInfo), adjusted: slotInfo.adjusted === true,
    capacity: slotInfo.limit, origin: originalSlot(slotInfo.id),
    from: lower, through: upper, total: events.length,
    tally: Object.entries(tally).map(([kind, count]) => ({kind, label: kinds[kind], count})),
    events: events.map(step => ({at: step.at, kind: step.kind, label: kinds[step.kind],
      number: step.number, detail: step.detail ?? null, blocked: step.blocked ?? false})),
  };
}

export function shiftSheet(site, data, windows, now) {
  const chosen = windows.find(window => window.id === data.target);
  const entries = states.map(state => label[state] + ' ' + chosen[state]);
  const schedule = data.adjusted && data.origin
    ? ['原计划 ' + span({start: data.origin.start, end: data.origin.end}) + ' · 原容量 ' + data.origin.limit,
      '顺延后 ' + data.period + ' · 现行容量 ' + data.capacity]
    : ['班次 ' + data.period + ' · 容量 ' + data.capacity];
  return [
    site.name + ' · 班次小结', ...schedule, '生成时间 ' + time(now),
    '办理记录范围 ' + time(data.from) + '–' + time(data.through),
    '当前人数 ' + entries.join(' · '),
    ...(chosen.blocked ? ['满额受阻 ' + chosen.blocked] : []), '',
    ...data.tally.map(item => item.label + ' ' + item.count), '',
    ...data.events.map(item => time(item.at) + ' · ' + item.label +
      (item.detail ? ' · ' + time(item.detail.from) + ' 顺延至 ' + time(item.detail.to) +
        ' · 容量 ' + item.detail.baseLimit + ' 调至 ' + item.detail.limit : '') +
      (item.number ? ' · ' + item.number + ' 号' : '') +
      (item.blocked ? ' · 受阻原卡' : '')),
    '',
  ].join('\n');
}
