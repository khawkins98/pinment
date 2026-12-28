// Exercise production files in Chromium, with every page request served locally.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const site = path.resolve(process.argv[2] || 'dist');
const extension = path.resolve('dist/extension');
const base = 'https://www.allaboutken.com/pinment/';
const bundle = 'pinment-bookmarklet.js';
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  args: ['--enable-unsafe-extension-debugging'],
  ignoreDefaultArgs: ['--disable-extensions'],
});
try {
  context.setDefaultTimeout(20000);
  const page = context.pages()[0];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let loads = 0;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://target.test') {
      const headers = url.pathname === '/strict' ? { 'Content-Security-Policy': "script-src 'none'" } : {};
      return route.fulfill({ contentType: 'text/html', headers, body: '<h1>Review target</h1>' });
    }
    if (url.href.startsWith(base)) {
      const file = url.pathname.slice('/pinment/'.length) || 'index.html';
      if (file === bundle) loads++;
      try {
        return await route.fulfill({ path: path.join(site, file) });
      } catch {
        // Record missing files alongside unexpected requests.
      }
    }
    errors.push(url.href);
    await route.abort();
  });

  await page.goto(base);
  assert.deepEqual(errors, [], 'Hub assets must load from the Pages build');
  const link = page.locator('#bookmarklet[href^="javascript:"]');
  // Check visibility and pointer access without running the loader on the hub.
  await link.click({ trial: true });
  const loader = await link.getAttribute('href');
  assert.match(loader, /^javascript:/);
  await page.goto('https://target.test/');
  async function toggle(inject) {
    await inject();
    await page.getByText('Start annotating on this page').click();
    await page.locator('#pinment-panel').waitFor();
    await inject();
    await page.locator('#pinment-panel').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#pinment-overlay, #pinment-styles').count(), 0);
  }
  await toggle(() => page.evaluate(href => { location.href = href; }, loader));
  assert.equal(loads, 2);
  console.log('Bookmarklet activated and toggled off');

  await page.goto('https://target.test/strict');
  const browser = await context.browser().newBrowserCDPSession();
  // A toolbar click before the service worker registers its listener can be lost.
  const workerReady = context.waitForEvent('serviceworker');
  const { id } = await browser.send('Extensions.loadUnpacked', { path: extension });
  const { targetInfos } = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const worker = await workerReady;
  assert.equal(await worker.evaluate(() => chrome.action.onClicked.hasListeners()), true);
  const targetInfo = targetInfos.find(tab => tab.url === page.url());
  assert.ok(targetInfo, 'Expected a tab for the strict CSP target');
  await toggle(() => browser.send('Extensions.triggerAction', { id, targetId: targetInfo.targetId }));
  assert.equal(loads, 2);
  const packaged = await readFile(path.join(extension, bundle));
  assert.ok(packaged.equals(await readFile(path.join(site, bundle))), 'Extension bundle differs from site');
  assert.deepEqual(errors, []);
  console.log('Extension activated and toggled off under strict CSP');
} finally {
  await context.close();
}
