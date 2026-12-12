// Run against the built static site, including the WebAssembly module.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const site = 'http://127.0.0.1:8991/';
const [before, after] = await Promise.all(['before', 'after'].map(async side => {
  const file = new URL(`../examples/combined/${side}.json`, import.meta.url);
  return (await readFile(file, 'utf8'))
    .replaceAll('orders', 'private_shop_canary')
    .replaceAll('"Alias": "o"', '"Alias": "private_alias_canary"');
}));

// Distinct names make it possible to catch accidentally exported paths as well.
function plans(template, times, side) {
  return times.map((ms, index) => {
    const doc = JSON.parse(template);
    doc[0]['Execution Time'] = ms;
    return {
      name: `private_file_canary_${side}_${index}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc)),
    };
  });
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
  headless: true,
});
const issues = [];
let ready = false;
let step = 'initial load';

try {
  const context = await browser.newContext({
    acceptDownloads: true, viewport: { width: 1366, height: 900 },
    locale: 'es-ES', serviceWorkers: 'block',
  });
  // Intercept at context level to include requests initiated by dedicated workers.
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (ready || url.origin !== new URL(site).origin)) {
      issues.push(`${step}: unexpected ${request.method()} to ${url.origin}${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => issues.push(`${step}: ${error.message}`));
  page.on('websocket', () => issues.push(`${step}: unexpected WebSocket`));
  page.on('console', msg => {
    if (msg.type() === 'error') issues.push(`${step}: console error: ${msg.text()}`);
  });
  const el = id => page.locator('#' + id);
  const click = id => el(id).click();

  async function verdict(expected) {
    await page.locator('#decision[data-verdict="' + expected + '"]').waitFor({ state: 'visible' });
    await page.locator('#download:enabled').waitFor();
    assert.equal(await el('notice').isVisible(), false, step);
  }

  async function exported(expected) {
    const [download] = await Promise.all([page.waitForEvent('download'), click('download')]);
    assert.equal(await download.failure(), null);
    const text = await readFile(await download.path(), 'utf8');
    const data = JSON.parse(text);
    assert.equal(data.verdict, expected);
    assert.doesNotMatch(text, /private_\w+_canary|customer_id|ALTER TABLE|DROP INDEX CONCURRENTLY/i);
    await download.delete();
    return data;
  }

  async function notice() {
    await el('notice').waitFor({ state: 'visible' });
    await page.locator('#run:enabled').waitFor();
    assert.ok((await el('notice').innerText()).trim(), step);
    assert.ok(await el('download').isDisabled(), step);
    assert.ok(await el('report').isHidden(), step);
  }

  async function mobile() {
    await page.setViewportSize({ width: 390, height: 844 });
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 391, `${step}: page is ${width}px wide on a 390px viewport`);
    assert.ok(await el('run').isVisible());
    assert.ok(await el('download').isVisible());
  }

  try {
    assert.ok((await page.goto(site)).ok());
    await verdict('BLOCK');
    assert.equal(await page.locator('html').getAttribute('lang'), 'es');
    assert.match(await el('msAfter').innerText(), /85,5/);
    assert.match(await el('findings').innerText(), /DDL002/);
    assert.ok(await el('planTrees').locator('.treeNode').count() >= 2);
    assert.match(await el('planTrees').innerText(), /Seq Scan/);
    assert.doesNotMatch(await el('planTrees').innerText(), /orders|customer_id/i);
    ready = true;

    step = 'language and mobile report';
    await click('language');
    await page.locator('html[lang="en"]').waitFor();
    assert.match(await page.locator('h1').innerText(), /Review a database change/i);
    await mobile();
    await click('language');
    await page.locator('html[lang="es"]').waitFor();

    step = 'fast and MySQL examples';
    await click('fast');
    await verdict('PASS');
    await click('mysql');
    await verdict('BLOCK');
    assert.match(await el('findings').innerText(), /MY001/);
    assert.equal(await el('dialect').inputValue(), 'mysql');
    assert.ok(await el('planResult').isHidden());

    step = 'editing the example must discard simulated plans';
    await click('slow');
    await el('planResult').waitFor({ state: 'visible' });
    const migration = 'ALTER TABLE private_table_canary ADD COLUMN private_column_canary text;';
    await el('sql').fill(migration);
    assert.ok(await el('download').isDisabled(), 'stale exports must be disabled after editing');
    await click('run');
    await verdict('PASS');
    assert.ok(await el('planResult').isHidden(), 'demo plans leaked into manual SQL');
    await exported('PASS');

    step = 'warning-only SQL';
    await el('sql').fill('DROP INDEX CONCURRENTLY private_index_canary;');
    await click('run');
    await verdict('REVIEW');
    assert.match(await el('findings').innerText(), /DDL002/);
    await exported('REVIEW');

    step = 'partial plan pair';
    await click('clearForm');
    assert.equal(await el('sql').inputValue(), '');
    assert.ok(await el('download').isDisabled());
    await el('sql').fill(migration);
    await el('before').setInputFiles(plans(before, [4], 'old'));
    await click('run');
    await notice();

    step = 'invalid JSON';
    await el('after').setInputFiles({
      name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{'),
    });
    await click('run');
    await notice();

    step = 'real pair, redacted export';
    await el('after').setInputFiles(plans(after, [85.5], 'new'));
    await click('run');
    await verdict('BLOCK');
    assert.match(await el('msAfter').innerText(), /85,5/);
    await exported('BLOCK');
    await mobile();

    step = 'sample minimum on otherwise equivalent plans';
    await page.setViewportSize({ width: 1366, height: 900 });
    await el('before').setInputFiles(plans(before, [3, 4, 5], 'baseline'));
    await el('after').setInputFiles(plans(before, [4, 4], 'candidate'));
    if (!await el('min').isVisible()) await page.locator('#limits summary').click();
    await el('min').fill('3');
    await click('run');
    await verdict('BLOCK');
    const insufficient = await exported('BLOCK');
    assert.ok(JSON.stringify(insufficient).includes('insufficient_samples'));

    step = 'enough samples, median robust to one outlier';
    await el('after').setInputFiles(plans(before, [3, 4, 500], 'candidate'));
    await click('run');
    await verdict('PASS');
    assert.ok(await el('planResult').isVisible());
    assert.match(await el('msAfter').innerText(), /^\s*4(?:[,.]0+)?(?:\s*ms)?\s*$/i);
    await exported('PASS');

    step = 'final reset';
    await click('clearForm');
    assert.equal(await el('sql').inputValue(), '');
    for (const id of ['before', 'after', 'uploadSql']) {
      assert.equal(await el(id).evaluate(input => input.files.length), 0);
    }
    assert.ok(await el('download').isDisabled());
    assert.ok(await el('report').isHidden());
    assert.deepEqual(issues, []);
    console.log('Passed examples, custom SQL, plan uploads, redaction, sample policy, mobile and offline checks.');
  } catch (error) {
    console.error('Failed step:', step, issues);
    console.error('Visible output:', await el('output').innerText({ timeout: 2_000 }).catch(() => 'unavailable'));
    throw error;
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
}
