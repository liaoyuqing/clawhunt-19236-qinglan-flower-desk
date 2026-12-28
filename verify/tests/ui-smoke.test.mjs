import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DEMO_PASSWORD, findBrowser, shotDir, startApp, targetDir } from '../lib/harness.mjs';

let browser = null;
before(async () => {
  const exe = findBrowser();
  assert.ok(exe, 'a Chromium-based browser executable is required for the UI suite');
  browser = await chromium.launch({ executablePath: exe, headless: true });
});
after(async () => { if (browser) await browser.close(); });

async function openApp() {
  const app = await startApp(targetDir());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(12000);
  return { app, page };
}
async function login(page, base, username, password = String(DEMO_PASSWORD)) {
  await page.goto(base + '/');
  await page.getByTestId('login-username').fill(username);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-password').press('Enter');
  await page.getByTestId('current-user').waitFor();
}
async function shot(page, name) {
  const file = path.join(shotDir(), name);
  await page.screenshot({ path: file, fullPage: true });
  assert.ok(fs.statSync(file).size > 5000, 'screenshot ' + name + ' should be non-trivial');
}

test('ui: keyboard login and the subscriber weekly calendar still work after the changes', async () => {
  const { app, page } = await openApp();
  try {
    await login(page, app.base, 'sub1');
    assert.match(await page.getByTestId('current-user').innerText(), /沈星/);
    await page.getByTestId('order-row-1').waitFor();
    const total = await page.locator('[data-testid^="order-row-"]').count();
    assert.equal(total, 9);
    await page.getByTestId('orders-filter-week').selectOption('2027-W01');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="order-row-"]').length === 1);
    assert.match(await page.getByTestId('order-status-1').innerText(), /scheduled/);
    await shot(page, 'ui-calendar.png');
  } finally { await page.close(); await app.stop(); }
});

test('ui: retention choices start unselected and confirm-cancel needs the explicit checkbox', async () => {
  const { app, page } = await openApp();
  try {
    await login(page, app.base, 'sub1');
    await page.getByTestId('nav-retention').click();
    await page.getByTestId('retention-choice-pause').waitFor();
    assert.equal(await page.locator('input[name="retention-choice"]').count(), 4);
    assert.equal(await page.locator('input[name="retention-choice"]:checked').count(), 0);
    assert.equal(await page.getByTestId('retention-choice-submit').isDisabled(), true);
    await page.getByTestId('retention-choice-confirm_cancel').check();
    await page.getByTestId('confirm-cancel-checkbox').waitFor();
    assert.equal(await page.getByTestId('retention-choice-submit').isDisabled(), true);
    await page.getByTestId('confirm-cancel-checkbox').check();
    assert.equal(await page.getByTestId('retention-choice-submit').isDisabled(), false);
    await page.getByTestId('retention-choice-submit').click();
    const msg = await page.getByTestId('retention-message').innerText();
    assert.match(msg, /confirm_cancel/);
    assert.match(msg, /已停发未截单周单 9 张/);
    await shot(page, 'ui-retention.png');
    await page.getByTestId('nav-orders').click();
    await page.getByTestId('order-row-1').waitFor();
    assert.match(await page.getByTestId('order-status-1').innerText(), /cancelled/);
  } finally { await page.close(); await app.stop(); }
});

test('ui: support sees the retention view and can record contact, but gets no subscriber choice controls', async () => {
  const { app, page } = await openApp();
  try {
    await login(page, app.base, 'support');
    await page.getByTestId('retention-view').waitFor();
    assert.equal(await page.locator('input[name="retention-choice"]').count(), 0);
    assert.equal(await page.getByTestId('retention-choice-submit').count(), 0);
    assert.equal(await page.getByTestId('confirm-cancel-checkbox').count(), 0);
    assert.match(await page.getByTestId('retention-view').innerText(), /不能代订户选择/);
    await page.getByTestId('retention-contact-note').fill('电话沟通：介绍暂停与跳过规则');
    await page.getByTestId('retention-contact-submit').click();
    const msg = await page.getByTestId('retention-message').innerText();
    assert.match(msg, /沟通记录已保存/);
    await shot(page, 'ui-retention-support.png');
  } finally { await page.close(); await app.stop(); }
});

test('ui: gift card form rejects 121 characters, keeps the error visible and accepts a 120-character card', async () => {
  const { app, page } = await openApp();
  try {
    await login(page, app.base, 'sub1');
    await page.getByTestId('nav-gifts').click();
    await page.getByTestId('gift-message').waitFor();
    await page.getByTestId('gift-message').fill('花'.repeat(121));
    await page.getByTestId('gift-submit').click();
    assert.match(await page.getByTestId('gift-error').innerText(), /120/);
    assert.equal(await page.locator('[data-testid^="gift-card-"]').count(), 0);
    assert.equal(await page.getByTestId('gift-message').inputValue(), '花'.repeat(121));
    await page.getByTestId('gift-message').fill('祝周末愉快');
    await page.getByTestId('gift-recipient').selectOption('9');
    await page.getByTestId('gift-submit').click();
    await page.getByTestId('gift-success').waitFor();
    assert.match(await page.getByTestId('gift-success').innerText(), /已发出/);
    await page.getByTestId('gift-card-1').waitFor();
    assert.match(await page.getByTestId('gift-card-1').innerText(), /祝周末愉快/);
    await shot(page, 'ui-gift-card.png');
  } finally { await page.close(); await app.stop(); }
});

test('ui: florist pick button posts a pick and refreshes the weekly order status', async () => {
  const { app, page } = await openApp();
  try {
    await login(page, app.base, 'florist1');
    await page.getByTestId('pick-button-1').waitFor();
    await page.getByTestId('pick-button-1').click();
    await page.getByTestId('pick-success').waitFor();
    assert.match(await page.getByTestId('pick-success').innerText(), /已配料/);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="order-status-1"]');
      return el && el.textContent.includes('prepared');
    });
    await shot(page, 'ui-florist-pick.png');
  } finally { await page.close(); await app.stop(); }
});

test('ui: driver route page shows only the assigned route and allows departure', async () => {
  const { app, page } = await openApp();
  try {
    // prepare one order and route it to driver1 before opening the UI
    const loginRes = await fetch(app.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'florist1', password: String(DEMO_PASSWORD) }) });
    const ft = (await loginRes.json()).token;
    const pick = await fetch(app.base + '/api/orders/1/pick', { method: 'POST', headers: { 'X-Qinglan-Session': ft } });
    assert.equal(pick.status, 200);
    const dRes = await fetch(app.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'dispatcher', password: String(DEMO_PASSWORD) }) });
    const dt = (await dRes.json()).token;
    const route = await fetch(app.base + '/api/routes', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Qinglan-Session': dt }, body: JSON.stringify({ week: '2027-W01', driver_id: 6, order_ids: [1] }) });
    assert.equal(route.status, 200);
    await login(page, app.base, 'driver1');
    await page.getByTestId('route-row-1').waitFor();
    assert.equal(await page.locator('[data-testid^="route-row-"]').count(), 1);
    await page.getByTestId('depart-button-1').click();
    await page.getByTestId('route-message').waitFor();
    assert.match(await page.getByTestId('route-message').innerText(), /已出发/);
    await page.getByTestId('deliver-code-1').waitFor();
    await shot(page, 'ui-driver-route.png');
  } finally { await page.close(); await app.stop(); }
});
