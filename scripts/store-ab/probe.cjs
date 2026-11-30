'use strict';
// Runs INSIDE the package and calls the app's real functions, recording what the packaged process sees.
// Two launch modes (see run-ab.ps1):
//  - Activate: required from the main process of the real, Start-menu-launched app through
//    inspect-run.cjs (full package identity, exactly like a user session).
//  - Invoke:   StarOptimizer.exe probe.cjs <plan.json> with ELECTRON_RUN_AS_NODE=1 through
//    Invoke-CommandInDesktopPackage (package container, but no package identity).
const fs = require('node:fs');
const path = require('node:path');

async function run(planFile) {
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8').replace(/^﻿/, ''));
  const out = { startedAt: new Date().toISOString(), pid: process.pid, steps: {}, errors: {} };
  const save = () => fs.writeFileSync(plan.output, JSON.stringify(out, null, 2));
  async function step(name, fn) {
    try { out.steps[name] = await fn(); } catch (e) { out.errors[name] = String(e && e.message || e); }
    save();
  }
  try {
    const src = plan.src || path.join(plan.asar, 'src');
    out.src = src;
    const tools = require(path.join(src, 'tools.cjs'));
    const { ps, power } = require(path.join(src, 'windows-command.cjs'));
    const system = require(path.join(src, 'system.cjs'));

    // Package identity as seen by the PowerShell child processes the app uses for its writes.
    await step('identity', () => ps(`Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class PkgId { [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern int GetCurrentPackageFullName(ref int len, StringBuilder name); }
'@; $len = 0; [PkgId]::GetCurrentPackageFullName([ref]$len, $null) | Out-Null; $sb = New-Object System.Text.StringBuilder ([Math]::Max($len, 1)); $rc = [PkgId]::GetCurrentPackageFullName([ref]$len, $sb); [PSCustomObject]@{ rc = $rc; packageFullName = $sb.ToString() } | ConvertTo-Json -Compress`));

    // 1. The 5 HKCU DWORD preferences, written with the app's own setToggle().
    for (const [id, value] of Object.entries(plan.toggles)) await step(`toggle:${id}`, async () => { await tools.setToggle(id, value); return { requested: value }; });
    await step('toggles:insideView', () => tools.readToggles());

    // 2. StartupApproved\Run flag for the dummy Run entry, with the app's own setStartup().
    await step('startup', () => tools.setStartup(plan.startupName, false));

    // 2b. Control key in no exclusion list, written through the app's own PowerShell runner.
    if (plan.controlKey) await step('controlKey', () => ps(`New-Item -Path 'Registry::${plan.controlKey}' -Force | Out-Null; Set-ItemProperty -LiteralPath 'Registry::${plan.controlKey}' -Name 'Probe' -Value 1 -Type DWord; $true | ConvertTo-Json`));

    // 3. SystemParametersInfo (client-area animations), with the app's own adapter.
    await step('spi', async () => { await system.optimizationAdapter.set('animations', plan.animations); return { requested: plan.animations }; });

    // 4. powercfg /setactive on the plan that is already active (only one plan exists on the test PC).
    await step('powercfg', async () => { await power(['/setactive', plan.powerGuid]); return { setactive: plan.powerGuid, exitCode: 0 }; });

    // 4b. Battery report: powercfg writes an XML into %TEMP%, the app reads and deletes it.
    await step('batteryReport', async () => { const r = await tools.batteryReport(); return { ok: r != null }; });

    // 5. Cleanup with the app's own createCleanup(), pointed at test-only roots inside the real
    //    %TEMP% and %LOCALAPPDATA% (so no real cache or temp file of the user is touched).
    await step('cleanup', async () => {
      const cleanup = tools.createCleanup(plan.cleanupLogDir, { env: plan.cleanupEnv });
      const preview = await cleanup.preview();
      const result = await cleanup.clean(preview.token, plan.cleanupIds);
      const insideExists = Object.fromEntries(plan.fixtures.map(f => [f, fs.existsSync(f)]));
      return { preview: preview.categories.filter(c => plan.cleanupIds.includes(c.id)).map(c => ({ id: c.id, files: c.files, bytes: c.bytes })), result: { freed: result.freed, removed: result.removed, skipped: result.skipped }, insideExists };
    });

    // 6. A new file created by the app under AppData (not something the app does in production;
    //    shows where a package write lands with and without file-system virtualization).
    await step('createInAppData', async () => { fs.mkdirSync(path.dirname(plan.createdFile), { recursive: true }); fs.writeFileSync(plan.createdFile, 'ab-test'); return { insideExists: fs.existsSync(plan.createdFile) }; });
  } catch (e) { out.fatal = String(e && e.stack || e); }
  out.finishedAt = new Date().toISOString();
  save();
  fs.writeFileSync(plan.output + '.done', '');
}

module.exports = { run };
if (require.main === module) run(process.argv[2]);
