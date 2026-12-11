import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {visits} from '../ledger/session.js';
import {portal} from '../ledger/http.js';
import {trace, waterfall, phases, stability, standard} from './trace.js';
import {walk} from './journey.js';

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});

async function visit(variant) {
  const model = visits(':memory:');
  const service = portal(model, resolve('dist', variant));
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const context = await browser.newContext({viewport: standard.viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  try {
    const origin = 'http://127.0.0.1:' + service.address().port;
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const logger = await trace(context, page, origin);
    const happened = await walk(page, logger, origin);
    const buckets = phases(happened.requests);
    assert.deepEqual(errors, []);
    for (const category of ['capacity', 'ticket', 'queue', 'history']) assert.equal(buckets.entry[category], undefined);
    const entryRequests = happened.requests.filter(row => row.phase === 'entry').map(row => row.path);
    assert.ok(entryRequests.every(path => !/^\/api\/(slots|ticket|desk|report)\//u.test(path)),
      '首屏不得提前请求班次、票证、队列或小结接口');
    assert.ok(happened.requests.filter(row => row.phase === 'choice' && row.category === 'capacity')
      .every(row => row.path === '/api/slots/grove'));
    assert.ok(happened.requests.find(row => row.phase === 'history' && row.category === 'history' && row.status === 200));
    assert.equal(happened.end.display.viewport, happened.end.display.content);
    const layout = stability(happened.end.display.layout);
    assert.ok(layout <= .1);
    if (variant === 'split') {
      for (const [feature, phase] of [['calendar', 'alternatives'], ['suggestions', 'alternatives'], ['ticket', 'booking'], ['staff', 'shift'],
        ['report', 'summary'], ['history', 'history']]) {
        const content = manifest.split.find(item => item.sources.includes('web/' + feature + '.js'));
        assert.ok(content?.url.startsWith('chunks/'));
        assert.ok(happened.requests.some(row => row.path === '/' + content.url && row.phase === phase), feature);
      }
    }
    return {outcome: happened.result, buckets, layout, initial: happened.initial,
      finish: happened.end.display, runtime: happened.end.values, waterfall: waterfall(happened.requests)};
  } finally {
    await context.close();
    await new Promise((resolve, reject) => service.close(error => error ? reject(error) : resolve()));
    model.close();
  }
}

try {
  const single = await visit('single');
  const split = await visit('split');
  assert.deepEqual(split.outcome, single.outcome);
  assert.ok(split.buckets.entry.script.wire < single.buckets.entry.script.wire * .7);
  assert.ok(split.buckets.entry.script.wire <= 10500, '拆包首屏脚本不得超过 10500 字节');
  for (const variant of [single, split]) {
    assert.equal(variant.finish.content, 388);
    assert.equal(variant.finish.viewport, variant.finish.content);
    assert.ok(variant.layout <= .1);
  }
  const output = {chromium: browser.version(), standard, single, split};
  if (process.env.VISIT_REPORT) {
    const where = resolve(process.env.VISIT_REPORT);
    await mkdir(where, {recursive: true});
    await writeFile(resolve(where, 'traffic.json'), JSON.stringify(output, null, 2) + '\n');
  }
  const brief = ({waterfall, ...body}) => ({...body, count: waterfall.length});
  console.log(JSON.stringify({...output, single: brief(single), split: brief(split)}, null, 2));
} finally {
  await browser.close();
}
