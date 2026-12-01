// LIVE: runs the default plan (cleans files, disables suggested startup apps) then undoes it.
const { _electron: electron } = require('@playwright/test');
const path = require('node:path');
(async () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ args: [path.join(__dirname, '..')], env });
  try {
    const page = await app.firstWindow(); const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForSelector('#optimize'); await page.evaluate(() => document.getElementById('device-dialog')?.close());
    await page.click('#optimize'); await page.waitForSelector('.plan-steps', { timeout: 120000 });
    for (let i = 0; i < 3; i++) await page.click('.plan-bar .button.primary');
    console.log('Plan:', await page.textContent('.plan-total'));
    await page.click('.plan-bar .button.primary');
    await page.waitForSelector('.plan-results', { timeout: 180000 });
    await page.screenshot({ path: 'artifacts/plan/5-resultado.png' });
    console.log('Result:', (await page.textContent('.plan-box')).replace(/\s+/g, ' '));
    await page.click('text=Deshacer todo');
    await page.waitForFunction(() => !document.getElementById('toast').hidden, { timeout: 60000 });
    console.log('Undo:', await page.textContent('#toast-message'));
    console.log('Page errors:', errors);
  } finally { await app.close(); }
})().catch(e => { console.error(e); process.exit(1); });
