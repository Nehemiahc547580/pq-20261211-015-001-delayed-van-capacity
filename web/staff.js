import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

const groups = [
  {key: 'active', title: '办理中'}, {key: 'waiting', title: '等候区'}, {key: 'done', title: '已办结'},
];

function line(row, site, send, command, disabled) {
  const entry = el('li', {}, h(3, '排队号 ' + row.number), p(row.label + ' · ' + row.slot));
  if (command) {
    entry.append(group(button(command === 'call' ? '叫号' : '确认办结', () => send(command, {
      station: site, key: row.key, revision: row.revision,
    }), {disabled, ['data-' + command]: row.number})));
  }
  return entry;
}

function adjustPanel(site, send, reload) {
  const holder = el('div', {'data-adjust': site.id});
  if (site.type !== '流动车') {
    holder.append(p('固定点不允许发起流动车晚点变更。', {class: 'muted'}));
    return holder;
  }
  const picker = el('select', {name: 'slot', required: true});
  const startAt = el('input', {type: 'time', name: 'start', required: true});
  const endAt = el('input', {type: 'time', name: 'end', required: true});
  const limit = el('input', {type: 'number', name: 'limit', min: '0', max: '99', required: true});
  const note = el('p', {class: 'muted'});
  const sheet = form(async values => {
    await send('adjust', {slot: values.get('slot'),
      start: Number(parseHour(values.get('start'))), end: Number(parseHour(values.get('end'))),
      limit: Number(values.get('limit'))}, reload);
  }, el('label', {}, '调整班次', picker),
  el('label', {}, '顺延开始时刻', startAt), el('label', {}, '顺延结束时刻', endAt),
  el('label', {}, '压缩后接待上限', limit), note,
  group(el('button', {type: 'submit', 'data-adjust-submit': true}, '发起晚点缩容')));
  holder.append(panel(h(3, '流动车晚点与容量调整'), sheet));
  call('report/' + site.id).then(record => {
    picker.replaceChildren(...record.slots.map(item => option(item.id,
      item.label + (item.adjusted ? '（已顺延 · 容量 ' + item.capacity + '）' : ' · 容量 ' + item.capacity))));
    const fill = () => {
      const chosen = record.slots.find(item => item.id === picker.value);
      const checked = chosen.queued + chosen.called + chosen.served;
      startAt.min = hour(Math.max(record.now, chosen.start));
      endAt.min = hour(chosen.end);
      limit.min = String(checked);
      if (!startAt.value) startAt.value = hour(Math.max(record.now, chosen.start));
      if (!endAt.value) endAt.value = hour(chosen.end);
      if (!limit.value) limit.value = String(chosen.capacity);
      note.textContent = '原时段 ' + chosen.label + ' · 原容量 ' + chosen.capacity +
        ' · 已签到 ' + checked + ' 人（下限）' + (chosen.adjusted ? ' · 本班已顺延过' : '');
    };
    picker.addEventListener('change', () => {
      startAt.value = ''; endAt.value = ''; limit.value = ''; fill();
    });
    fill();
  }).catch(error => { note.textContent = error.message; });
  return holder;
}

export async function staff(host, sites, scope, changed, openReport, assist) {
  const picker = el('select', {name: 'staff-site'}, ...sites.map(item => option(item.id, item.name)));
  const now = el('input', {name: 'minute', type: 'time', required: true});
  const queues = el('div', {'aria-live': 'polite'});
  const adjust = el('div', {});
  const clock = form(values => changed('advance', {minute: Number(parseHour(values.get('minute')))}, reload),
    el('label', {}, '推进演示时钟', now), group(el('button', {type: 'submit', 'data-clock': true}, '更新时间')));
  host.replaceChildren(h(2, '现场工作台'), p('本机合成演示'),
    panel(el('label', {}, '当前服务点', picker), clock, group(button('刷新现场队列', reload, {class: 'alt'}),
      button('协助签到', () => assist(sites.find(item => item.id === picker.value)), {'data-assist': true, class: 'alt'}),
      button('班次小结', () => openReport(sites.find(item => item.id === picker.value)), {'data-report': true, class: 'alt'}))),
    adjust, queues);
  let local;
  picker.addEventListener('change', reload);
  async function reload() {
    local?.abort();
    local = new AbortController();
    const signal = AbortSignal.any([scope, local.signal]);
    const id = picker.value;
    queues.textContent = '正在查看现场…';
    adjust.replaceChildren(adjustPanel(sites.find(item => item.id === id),
      (operation, body, resume) => changed(operation, body, resume), reload));    try {
      const data = await call('desk/' + id, {signal});
      if (signal.aborted) return;
      now.min = hour(data.now);
      now.value = hour(data.now);
      const submit = (operation, body) => changed(operation, body, reload);
      const stages = groups.map(({key, title}) => {
        const cards = data[key].map((item, index) => line(item, id, submit,
          key === 'active' ? 'finish' : key === 'waiting' ? 'call' : null,
          key === 'waiting' && (index > 0 || data.active.length > 0)));
        return panel(h(3, title, {'data-queue': key}), cards.length
          ? el('ol', {class: 'timeline'}, ...cards) : p('暂无号码。'));
      });
      queues.replaceChildren(h(2, data.site.name, {'data-desk': id}), ...stages);
    } catch (error) {
      if (!signal.aborted) queues.textContent = error.message;
    }
  }
  await reload();
}
