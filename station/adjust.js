import {must, minute, slot} from './availability.js';
import {applyAdjust, findStation, originalSlot} from './timetable.js';

const onSite = ['queued', 'called', 'served'];

export function checkInCount(tickets, id) {
  return tickets.filter(ticket => ticket.slot === id && onSite.includes(ticket.stage)).length;
}

export function effectiveOccupancy(tickets, id, now) {
  const spec = slot(id);
  return tickets.filter(ticket => ticket.slot === id &&
    !['cancelled', 'expired'].includes(ticket.stage) &&
    !(ticket.stage === 'booked' && !ticket.blocked && now > spec.end)).length;
}

export function adjustShift(input, tickets, now) {
  const id = String(input.slot ?? '');
  const spec = slot(id);
  const place = findStation(spec.station);
  must(place.type === '流动车', 'fixed_station', '固定点不允许发起流动车晚点变更', 422);
  const origin = originalSlot(id) ?? {start: spec.start, end: spec.end, limit: spec.limit};
  const start = minute(input.start, '新开始时刻');
  const end = minute(input.end, '新结束时刻');
  const limit = input.limit;
  must(Number.isSafeInteger(limit) && limit >= 0 && limit <= 99, 'invalid_capacity', '请给出当天合法的接待上限', 422);
  must(start >= origin.start && end >= origin.end, 'time_regress', '顺延时刻不得早于原计划时段', 422);
  must(start < end, 'invalid_window', '开始时刻须早于结束时刻', 422);
  must(start >= now, 'past_window', '新开始时刻不能落在当前时刻之前的过去窗口', 422, {now});
  const checked = checkInCount(tickets, id);
  must(limit >= checked, 'below_checkins', '缩减后的容量不能低于已完成现场签到的人数', 422, {checked});
  const result = applyAdjust({id, start, end, limit});
  return {spec: result, origin, checked};
}

