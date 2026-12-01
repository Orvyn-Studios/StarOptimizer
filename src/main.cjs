const { app, BrowserWindow, ipcMain, shell, dialog, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { scan, optimizationAdapter, telemetry } = require('./system.cjs');
const { createOptimizer } = require('./optimizer.cjs');
const { createMeasurements } = require('./measurements.cjs');
const tools = require('./tools.cjs');
let window, lastScan, scanning, sampling, mutation = false, measuring = false;
app.setName('StarOptimizer');
// Store package: write virtualization is disabled, so %APPDATA% would outlive an uninstall.
// Keep our own data in the package's LocalState folder, which Windows deletes on uninstall.
if (process.windowsStore && process.env.LOCALAPPDATA) {
  const packages = path.join(process.env.LOCALAPPDATA, 'Packages');
  try {
    const own = require('node:fs').readdirSync(packages).find(name => /^Snow099\.StarOptimizer_[a-z0-9]{13}$/i.test(name));
    if (own) app.setPath('userData', path.join(packages, own, 'LocalState'));
  } catch { /* Fall back to the default folder. */ }
}
const page = pathToFileURL(path.join(__dirname, 'index.html')).href;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.restore(); window?.focus(); });
  app.whenReady().then(() => {
    const optimizer = createOptimizer(app.getPath('userData'), tools.extendAdapter(optimizationAdapter));
    const cleanup = tools.createCleanup(app.getPath('userData'));
    const measurements = createMeasurements(app.getPath('userData'), telemetry, async () => ({ onBattery: powerMonitor.isOnBatteryPower(), configuration: await optimizer.state(), cpu: require('node:os').cpus()[0]?.model || 'No disponible' }));
    const handle = (name, fn) => ipcMain.handle(name, async (event, ...args) => {
      if (event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== page) throw new Error('Origen no permitido.');
      try { return { ok: true, data: await fn(...args) }; }
      catch (e) { return { ok: false, error: e.message }; }
    });
    handle('scan', async () => {
      if (measuring) throw Error('Espera a que termine la medición.');
      if (!scanning) scanning = Promise.all([scan(), optimizer.state()]).then(([data, state]) => {
        if (Object.values(state.values).some(value => value === null)) data.errors.push('configuration');
        return lastScan = { ...data, configuration: state, onBattery: powerMonitor.isOnBatteryPower() };
      }).finally(() => scanning = null);
      return scanning;
    });
    handle('history', () => optimizer.history());
    handle('measurements', () => measurements.history());
    handle('measure', async kind => {
      if (measuring || mutation || scanning || sampling) throw Error('Espera a que termine la operación actual.');
      measuring = true;
      try { return await measurements.measure(kind); } finally { measuring = false; }
    });
    handle('preview', selection => optimizer.preview(selection));
    const mutate = async fn => {
      if (mutation || measuring) throw Error('Ya hay una operación o medición en curso.');
      mutation = true;
      try { return await fn(); } finally { mutation = false; }
    };
    handle('apply', token => mutate(() => optimizer.apply(token)));
    handle('device', () => tools.deviceHint());
    handle('battery', () => tools.batteryReport());
    handle('startupApps', () => tools.startupApps());
    handle('setStartup', (name, enabled, source = 'run') => mutate(() => tools.setStartup(name, enabled, undefined, source)));
    handle('startupMemory', async () => tools.startupMemory(await tools.startupApps()));
    handle('cleanupPreview', () => cleanup.preview());
    handle('cleanupBusy', () => cleanup.busy());
    handle('cleanupRun', (token, ids) => mutate(() => cleanup.clean(token, ids)));
    handle('undo', id => mutate(() => optimizer.undo(id)));
    handle('telemetry', async () => {
      if (measuring) throw Error('Medición en curso.');
      if (!sampling) sampling = telemetry().finally(() => sampling = null);
      return sampling;
    });
    const settings = { startup: 'ms-settings:startupapps', storage: 'ms-settings:storagesense', gaming: 'ms-settings:gaming-gamemode', update: 'ms-settings:windowsupdate', energy: 'ms-settings:powersleep', display: 'ms-settings:display-advancedgraphics', visual: 'ms-settings:easeofaccess-visualeffects', apps: 'ms-settings:appsfeatures' };
    handle('settings', async key => { if (!Object.hasOwn(settings, key)) throw Error('Acción no permitida.'); await shell.openExternal(settings[key]); });
    handle('export', async () => {
      if (!lastScan) throw Error('Analiza tu PC primero.');
      const choice = await dialog.showSaveDialog(window, { title: 'Guardar diagnóstico', defaultPath: 'StarOptimizer-diagnostico.json', filters: [{ name: 'Diagnóstico JSON', extensions: ['json'] }] });
      if (choice.canceled) return false;
      await fs.writeFile(choice.filePath, JSON.stringify({ ...lastScan, history: await optimizer.history(), measurements: await measurements.history() }, null, 2));
      return true;
    });
    window = new BrowserWindow({ width: 1280, height: 840, minWidth: 760, minHeight: 560, icon: path.join(__dirname, 'assets/icon.png'), backgroundColor: '#0a0c13', title: 'StarOptimizer', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    window.on('close', event => {
      if (mutation) { event.preventDefault(); window.webContents.send('operation-running'); }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', e => e.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_w, _p, callback) => callback(false));
    window.loadURL(page);
  });
}
app.on('window-all-closed', () => app.quit());
