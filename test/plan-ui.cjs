// Read-only walkthrough of "Optimizar mi PC": opens the plan builder and screenshots every step.
// Never presses "Hacerlo", so nothing on the machine is changed.
const { _electron: electron } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, '..')], env });
  try {
    const page = await app.firstWindow(); const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForSelector('#optimize'); await page.evaluate(() => document.getElementById('device-dialog')?.close());
    await page.screenshot({ path: 'artifacts/plan/0-inicio.png' });
    await page.click('#optimize');
    await page.waitForSelector('.plan-steps', { timeout: 120000 });
    for (let i = 1; i <= 4; i++) {
      await page.screenshot({ path: `artifacts/plan/${i}-paso.png`, fullPage: true });
      if (i < 4) await page.click('.plan-bar .button.primary');
    }
    assert.equal(await page.textContent('.plan-bar .button.primary'), 'Hacerlo');
    assert.deepEqual(errors, []);
    console.log('PASS: plan builder walkthrough, nothing applied.', await page.textContent('.plan-total'));
  } finally { await app.close(); }
})().catch(e => { console.error(e); process.exit(1); });
