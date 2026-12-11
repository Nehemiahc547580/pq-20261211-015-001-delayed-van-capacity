import assert from 'node:assert/strict';
import {compareOffers} from './competition.js';

const marked = (page, key, value) => page.locator('[data-' + key + (value ? '="' + value + '"' : '') + ']');

async function tap(page, key, value) {
  await marked(page, key, value).click();
}

async function result(page, command, target, status = 201) {
  const wait = page.waitForResponse(reply => reply.url().endsWith('/api/actions/' + command));
  await target.click();
  const response = await wait;
  assert.equal(response.status(), status, await response.text());
  const body = await response.json();
  const pattern = status < 300 ? /办理已确认|原办理结果/u : /已满|更新|过期/u;
  await page.getByRole('status').filter({hasText: pattern}).waitFor();
  return body;
}

async function retrieve(page, id) {
  await page.getByRole('button', {name: '找回预约卡'}).click();
  await page.getByLabel('到场代码').fill(id);
  await page.getByRole('button', {name: '查找预约'}).click();
  await marked(page, 'code', id).waitFor();
}

async function move(page, reserved) {
  await tap(page, 'move');
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  const receipt = await result(page, 'move', marked(page, 'slot', 'grove-c'));
  assert.equal(receipt.ticket.key, reserved.key);
  assert.equal(receipt.ticket.revision, 1);
  assert.equal(receipt.ticket.slot, 'grove-c');
  return receipt.ticket;
}

async function advance(page) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await page.getByLabel('推进演示时钟').fill('08:22');
  const response = await result(page, 'advance', marked(page, 'clock'));
  assert.equal(response.now, 502);
}

async function lostArrival(page) {
  let first;
  await page.route('**/api/actions/arrive', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    first = await response.json();
    await route.abort('failed');
  }, {times: 1});
  await tap(page, 'arrive');
  const resume = page.getByRole('button', {name: '确认刚才的操作'});
  await resume.waitFor();
  const restored = await result(page, 'arrive', resume, 200);
  assert.deepEqual(restored, {...first, reused: true});
  return restored.ticket;
}

async function downloadReport(page, filename) {
  const trigger = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载本班小结'}).click();
  const file = await trigger;
  const input = await file.createReadStream();
  const parts = [];
  for await (const piece of input) parts.push(piece);
  assert.equal(file.suggestedFilename(), filename);
  return Buffer.concat(parts).toString('utf8');
}

async function takeOther(client, origin) {
  const response = await client.post(origin + '/api/actions/book', {
    headers: {'x-operation': 'competing-worker'},
    data: {role: 'parcel', slot: 'grove-c'},
  });
  assert.equal(response.status(), 201);
  return (await response.json()).ticket;
}

async function delayAndShrink(page) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'adjust', 'grove').waitFor();
  await marked(page, 'adjust-submit').waitFor();
  const box = marked(page, 'adjust', 'grove');
  await box.getByLabel('调整班次').selectOption('grove-d');
  await box.getByLabel('顺延开始时刻').fill('09:25');
  await box.getByLabel('顺延结束时刻').fill('09:55');
  await box.getByLabel('压缩后接待上限').fill('0');
  const response = await result(page, 'adjust', marked(page, 'adjust-submit'));
  assert.equal(response.ticket.limit, 0);
  assert.deepEqual([response.ticket.start, response.ticket.end], [565, 595]);
  assert.equal(response.ticket.checked, 0);
  assert.equal(response.ticket.blocked, 1);
}

async function openSummary(page, site) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', site).waitFor();
  await tap(page, 'report');
  await marked(page, 'adjusted-slot', 'grove-d').waitFor();
  await tap(page, 'report-slot', 'grove-d');
}

export async function walk(page, monitor, origin) {
  await page.goto(origin, {waitUntil: 'load'});
  await marked(page, 'site', 'grove').waitFor();
  const initial = await monitor.metrics();
  const competition = await compareOffers(page, origin, monitor);
  monitor.boundary('choice');
  await tap(page, 'site', 'grove');
  await marked(page, 'calendar', 'grove').waitFor();
  const role = page.getByLabel('岗位');
  await role.selectOption('driver');
  await tap(page, 'filter');
  await page.getByText('与岗位不匹配').first().waitFor();
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  await role.selectOption('parcel');
  await tap(page, 'filter');
  await marked(page, 'slot', 'grove-b').waitFor();

  monitor.boundary('booking');
  const reserved = (await result(page, 'book', marked(page, 'slot', 'grove-b'))).ticket;
  assert.equal(reserved.state, 'booked');
  assert.equal(await marked(page, 'arrive').isDisabled(), true);
  monitor.boundary('move');
  const moved = await move(page, reserved);
  const other = await takeOther(page.request, origin);
  assert.notEqual(other.key, moved.key);

  monitor.boundary('shift');
  await advance(page);
  await retrieve(page, moved.key);
  const first = await lostArrival(page);
  assert.equal(first.number, 1);
  await page.getByRole('button', {name: '现场工作台'}).click();
  await tap(page, 'assist');
  await page.getByLabel('到场代码').fill(other.key);
  await page.getByRole('button', {name: '核对票证'}).click();
  const second = (await result(page, 'arrive', marked(page, 'assist-arrive'))).ticket;
  assert.equal(second.number, 2);

  const third = (await page.request.post(origin + '/api/actions/book', {
    headers: {'x-operation': 'third-grove-d-rider'}, data: {role: 'rider', slot: 'grove-d'},
  }).then(async reply => {
    if (reply.status() !== 201) console.log('third booking failed', reply.status(), await reply.text());
    assert.equal(reply.status(), 201);
    return (await reply.json()).ticket;
  }));
  await delayAndShrink(page);
  await page.getByLabel('推进演示时钟').fill('09:15');
  await result(page, 'advance', marked(page, 'clock'));
  await retrieve(page, third.key);
  await marked(page, 'blocked-note').waitFor();
  const blockedCard = /^[a-f0-9]{16}$/u.test(await marked(page, 'code', third.key).textContent());
  const denied = await page.request.post(origin + '/api/actions/arrive', {
    headers: {'x-operation': 'blocked-arrival-shift-full'},
    data: {key: third.key, revision: 1, station: 'grove'},
  });
  assert.equal(denied.status(), 409);
  assert.equal((await denied.json()).code, 'shift_full');

  monitor.boundary('queue');
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'call', '2').waitFor();
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);
  await result(page, 'call', marked(page, 'call', '1'));
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);
  const ended = (await result(page, 'finish', marked(page, 'finish', '1'))).ticket;
  assert.equal(ended.state, 'served');
  assert.equal(await marked(page, 'call', '2').isEnabled(), true);

  await page.getByRole('button', {name: '找回预约卡'}).click();
  await page.getByLabel('到场代码').fill(third.key);
  await page.getByRole('button', {name: '查找预约'}).click();
  await marked(page, 'code', third.key).waitFor();
  await tap(page, 'move');
  await marked(page, 'calendar', 'grove').waitFor();
  await page.getByLabel('选择其他服务点').selectOption('hall');
  await marked(page, 'calendar', 'hall').waitFor();
  await marked(page, 'slot', 'hall-d').waitFor();
  const rescued = await result(page, 'move', marked(page, 'slot', 'hall-d'));
  assert.equal(rescued.ticket.slot, 'hall-d');
  assert.equal(rescued.ticket.blocked, false);
  monitor.boundary('history');
  await tap(page, 'history', third.key);
  await marked(page, 'history-event', 'block').waitFor();
  await page.getByRole('button', {name: '返回预约卡'}).click();
  await marked(page, 'code', third.key).waitFor();

  monitor.boundary('summary');
  await openSummary(page, 'grove');
  const groveSheet = await downloadReport(page, 'grove-d.txt');
  assert.match(groveSheet, /顺延后 09:25–09:55 · 现行容量 0/u);
  assert.match(groveSheet, /顺延缩容/u);
  assert.match(groveSheet, /受阻原卡/u);
  await page.getByRole('button', {name: '现场工作台'}).click();
  await page.getByLabel('当前服务点').selectOption('hall');
  await marked(page, 'desk', 'hall').waitFor();
  await tap(page, 'report');
  await tap(page, 'report-slot', 'hall-d');
  const hallSheet = await downloadReport(page, 'hall-d.txt');
  assert.match(hallSheet, /改签转入 1/u);

  monitor.boundary('history');
  await retrieve(page, moved.key);
  await tap(page, 'history', moved.key);
  await marked(page, 'history-event', 'finish').waitFor();
  const actions = await page.locator('[data-history-event]').allTextContents();
  const end = await monitor.metrics();
  assert.equal(end.display.viewport, end.display.content);
  assert.equal(end.display.content, 388);
  return {initial, end, requests: monitor.rows(),
    result: {competition, actions, first: first.number, second: second.number, stage: ended.state,
      blocked: blockedCard, rescue: rescued.ticket.slot, groveSheet, hallSheet}};
}
