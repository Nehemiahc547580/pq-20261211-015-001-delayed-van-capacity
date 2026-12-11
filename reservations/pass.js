import {time} from '../station/timetable.js';
import {arrivalLead} from '../station/timing.js';

const stages = {
  booked: '尚未签到', queued: '已签到等候', called: '正在受理', served: '已办结',
  expired: '已过签到时段', cancelled: '已取消',
};
const journal = {book: '预约', move: '更换时段', cancel: '取消', arrive: '签到',
  call: '叫号', finish: '办结', block: '满额受阻'};

export function arrival(ticket, queue, checked, occupied) {
  const {state, number, now, start, end, key} = ticket;
  const waiting = queue.waiting;
  if (state === 'queued') {
    return {allowed: false, ahead: waiting.findIndex(row => row.key === key) + queue.active.length,
      now, state, number};
  }
  if (state === 'booked') {
    const inWindow = now >= start - arrivalLead && now <= end;
    if (ticket.blocked) {
      const freed = inWindow && checked < ticket.capacity && occupied <= ticket.capacity;
      return {allowed: freed, blocked: !freed, now, state, number,
        opens: start - arrivalLead, until: end};
    }
    return {allowed: inWindow, opens: start - arrivalLead, until: end,
      now, state, number};
  }
  return {allowed: false, now, state, number};
}

export function printable(ticket, events) {
  const content = [
    '流动车到场调度台 · 预约卡',
    '到场代码 ' + ticket.key,
    '当前状态 ' + (ticket.blocked ? '名额缩减受阻' : stages[ticket.state]) + ' · 工作版 ' + ticket.revision,
    '服务点 ' + ticket.place.name,
    '预约时段 ' + ticket.time + (ticket.adjusted ? '（已顺延）' : '') + ' · ' + ticket.roleName,
    '打印时点 ' + time(ticket.now),
  ];
  if (ticket.number) content.push('排队号 ' + ticket.number);
  if (ticket.blocked) content.push('本班名额已满，请凭此代码改约其他尚有空位的班次或取消，原卡不会按爽约作废。');
  else if (ticket.state === 'booked') content.push('签到时间 ' + time(ticket.start - arrivalLead) + ' 至 ' + time(ticket.end));
  content.push('', ticket.place.note, '', '办理记录');
  for (const entry of events) {
    content.push(time(entry.at) + ' · ' + journal[entry.kind] + ' · ' + entry.place + ' · ' + entry.time +
      (entry.number ? ' · ' + entry.number + ' 号' : ''));
  }
  return content.join('\n') + '\n';
}
