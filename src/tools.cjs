'use strict';
// Real, user-confirmed tools: device detection, battery health, startup apps,
// space cleanup and two reversible registry preferences. Nothing here runs on scan.
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { ps, power } = require('./windows-command.cjs');

const b64 = text => Buffer.from(String(text), 'utf8').toString('base64');
const psString = text => `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}')))`;
const list = value => value == null ? [] : [].concat(value);

/* ---------- Device: desktop or laptop ---------- */
// SMBIOS chassis types: https://www.dmtf.org/standards/smbios
const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32]);
const DESKTOP_CHASSIS = new Set([3, 4, 5, 6, 7, 13, 15, 16, 23, 24, 35, 36]);
function classifyDevice({ chassis = [], hasBattery = false, pcSystemType = null } = {}) {
  const types = list(chassis).map(Number);
  if (types.some(c => LAPTOP_CHASSIS.has(c)) || pcSystemType === 2) return 'laptop';
  if (types.some(c => DESKTOP_CHASSIS.has(c)) || pcSystemType === 1 || pcSystemType === 3) return hasBattery ? 'laptop' : 'desktop';
  return hasBattery ? 'laptop' : null;
}
async function deviceHint(run = ps) {
  const raw = await run('$e = @(Get-CimInstance Win32_SystemEnclosure | ForEach-Object { $_.ChassisTypes } | ForEach-Object { [int]$_ }); $b = @(Get-CimInstance Win32_Battery); $c = $null; if ($b.Count -gt 0) { $c = [int]$b[0].EstimatedChargeRemaining }; [PSCustomObject]@{ chassis = $e; hasBattery = ($b.Count -gt 0); charge = $c; pcSystemType = [int](Get-CimInstance Win32_ComputerSystem).PCSystemType } | ConvertTo-Json -Compress');
  const data = { chassis: list(raw?.chassis), hasBattery: raw?.hasBattery === true, charge: Number.isFinite(raw?.charge) && raw.charge >= 0 && raw.charge <= 100 ? raw.charge : null, pcSystemType: Number.isFinite(raw?.pcSystemType) ? raw.pcSystemType : null };
  return { ...data, suggested: classifyDevice(data) };
}

/* ---------- Battery health (read-only powercfg report) ---------- */
function parseBatteryReport(xml) {
  const batteries = [...String(xml).matchAll(/<Battery>([\s\S]*?)<\/Battery>/g)].map(([, body]) => {
    const tag = name => { const m = body.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`)); return m ? m[1] : null; };
    const design = Number(tag('DesignCapacity')), full = Number(tag('FullChargeCapacity')), cycles = Number(tag('CycleCount'));
    if (!Number.isFinite(design) || design <= 0 || !Number.isFinite(full) || full <= 0) return null;
    return { name: tag('Id') || tag('Manufacturer') || 'Batería', design, full, cycles: Number.isFinite(cycles) && cycles > 0 ? cycles : null, health: Math.min(100, Math.round(full / design * 100)) };
  }).filter(Boolean);
  return batteries;
}
async function batteryReport(runPower = power) {
  const file = path.join(os.tmpdir(), `staroptimizer-battery-${randomUUID()}.xml`);
  try {
    await runPower(['/batteryreport', '/xml', '/output', file]);
    return parseBatteryReport(await fs.readFile(file, 'utf8'));
  } finally { await fs.rm(file, { force: true }); }
}

/* ---------- Startup apps (current user, same mechanism as Task Manager) ---------- */
const RUN = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const APPROVED_FOLDER = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
const APPROVED_KEYS = { run: APPROVED, folder: APPROVED_FOLDER };
// StartupApproved: first byte even = enabled (02, 06), odd = disabled (03, 07). Missing = enabled.
const startupEnabled = flag => flag == null || (Number(flag) & 1) === 0;
// Executable file name from a Run command line or a shortcut target ("C:\x\App.exe" --flag -> App.exe).
function startupExe(command) {
  const text = String(command || '').trim();
  const quoted = text.match(/^"([^"]+)"/);
  const target = quoted ? quoted[1] : (text.match(/^(.*?\.exe)\b/i)?.[1] ?? text.split(/\s+/)[0]);
  return path.win32.basename(target || '');
}
// Conservative advice: only well-known apps are suggested. Security, audio, input devices,
// drivers and file sync always stay; anything unknown is left for the user to decide.
const STARTUP_KEEP = [
  [/securityhealth|defender|avast|\bavg|norton|mcafee|kaspersky|bitdefender|\beset|malwarebytes|sophos|avira|panda/, 'Protege tu equipo. Mejor dejarla.'],
  [/realtek|rtkaud|rthdvcpl|nahimic|dolby|waves|maxxaudio|sonic ?studio|voicemeeter|audio/, 'Controla el sonido. Mejor dejarla.'],
  [/synaptics|\belan|\betd|touchpad|\blogi|lghub|razer|corsair|icue|steelseries|wacom|bluetooth|hotkey|armoury|\basus|lenovo|vantage|\bhp|\bdell|\bmsi\b|acer|nvidia|nvcontainer|\bamd|radeon|\bintel|igfx/, 'Hace funcionar teclado, ratón, pantalla u otro dispositivo. Mejor dejarla.'],
  [/onedrive|dropbox|google ?drive|googledrivefs|icloud|\bmega|nextcloud|syncthing/, 'Sincroniza tus archivos. Mejor dejarla.'],
  [/ctfmon|\bime\b|keyboard|bitwarden|1password|keepass|vgtray|vanguard|faceit|easyanticheat/, 'Lo necesita otra app o un juego. Mejor dejarla.']
];
const STARTUP_OFF = [
  [/spotify/, 'Spotify'], [/discord/, 'Discord'], [/steam/, 'Steam'], [/epicgames|epic games/, 'Epic Games'],
  [/battle\.?net/, 'Battle.net'], [/\borigin\b|eadesktop|ea app|eabackground/, 'EA app'], [/ubisoft|upc\.exe|uplay/, 'Ubisoft Connect'],
  [/galaxyclient|gog galaxy/, 'GOG Galaxy'], [/riotclient|riot client/, 'Riot Client'], [/teams/, 'Teams'], [/skype/, 'Skype'],
  [/zoom/, 'Zoom'], [/slack/, 'Slack'], [/whatsapp/, 'WhatsApp'], [/telegram/, 'Telegram'], [/messenger/, 'Messenger'],
  [/utorrent|bittorrent|qbittorrent/, 'el cliente de torrents'], [/edgeautolaunch|msedge\.exe.*--no-startup-window/, 'Edge'],
  [/chromeautolaunch|chrome\.exe.*--no-startup-window/, 'Chrome'], [/opera/, 'Opera'], [/brave\.exe.*--no-startup-window/, 'Brave'],
  [/ccleaner/, 'CCleaner'], [/overwolf/, 'Overwolf'], [/medal/, 'Medal'], [/creative cloud|adobe desktop service|ccxprocess/, 'Adobe Creative Cloud'],
  [/ituneshelper/, 'iTunes'], [/cortana/, 'Cortana'], [/wallpaper ?engine|wallpaper32|wallpaper64/, 'Wallpaper Engine'], [/obs64/, 'OBS']
];
function adviseStartup({ name = '', command = '' } = {}) {
  // The entry name decides first: a command path can mention another app (Wallpaper Engine lives in steamapps).
  for (const text of [String(name).toLowerCase(), `${name} ${command}`.toLowerCase()]) {
    for (const [re, reason] of STARTUP_KEEP) if (re.test(text)) return { advice: 'keep', reason };
    for (const [re, app] of STARTUP_OFF) if (re.test(text)) return { advice: 'off', reason: `Puedes abrir ${app} cuando lo necesites; no hace falta que arranque con Windows.` };
  }
  return { advice: 'ask', reason: 'No la reconozco: decide tú si la usas nada más encender.' };
}
async function startupApps(run = ps) {
  const rows = await run(`$out = @(); function F($k, $n) { if ($k -and ($k.Property -contains $n)) { $b = $k.GetValue($n); if ($b -and $b.Length) { return [int]$b[0] } }; return $null }; $run = Get-Item -LiteralPath '${RUN}' -ErrorAction SilentlyContinue; $ap = Get-Item -LiteralPath '${APPROVED}' -ErrorAction SilentlyContinue; if ($run) { foreach ($n in $run.Property) { $out += [PSCustomObject]@{ Name = [string]$n; Command = [string]$run.GetValue($n); Flag = (F $ap $n); Source = 'run' } } }; $dir = [Environment]::GetFolderPath('Startup'); $af = Get-Item -LiteralPath '${APPROVED_FOLDER}' -ErrorAction SilentlyContinue; if ($dir -and (Test-Path -LiteralPath $dir)) { $sh = New-Object -ComObject WScript.Shell; Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object { $t = $_.FullName; if ($_.Extension -eq '.lnk') { try { $t = $sh.CreateShortcut($_.FullName).TargetPath } catch {} }; $out += [PSCustomObject]@{ Name = $_.Name; Command = [string]$t; Flag = (F $af $_.Name); Source = 'folder' } } }; @($out) | ConvertTo-Json -Compress`);
  return list(rows).filter(r => r && typeof r.Name === 'string' && r.Name).map(r => {
    const command = typeof r.Command === 'string' ? r.Command : '';
    return { name: r.Name, command, source: r.Source === 'folder' ? 'folder' : 'run', exe: startupExe(command), enabled: startupEnabled(r.Flag), ...adviseStartup({ name: r.Name, command }) };
  });
}
// Memory currently held by each startup app's processes, by executable name. Read-only.
async function startupMemory(apps, run = ps) {
  const names = [...new Set(list(apps).map(a => String(a?.exe || '').replace(/\.exe$/i, '')).filter(n => /^[\w .+-]{1,64}$/.test(n)))];
  if (!names.length) return {};
  const rows = await run(`$n = ${psString(JSON.stringify(names))} | ConvertFrom-Json; @(Get-Process -Name $n -ErrorAction SilentlyContinue | Group-Object ProcessName | ForEach-Object { [PSCustomObject]@{ Name = $_.Name; Bytes = [int64](($_.Group | Measure-Object WorkingSet64 -Sum).Sum) } }) | ConvertTo-Json -Compress`).catch(() => []);
  return Object.fromEntries(list(rows).filter(r => typeof r?.Name === 'string' && Number.isFinite(r.Bytes)).map(r => [r.Name.toLowerCase(), r.Bytes]));
}
async function setStartup(name, enabled, run = ps, source = 'run') {
  if (typeof name !== 'string' || !name || name.length > 260 || typeof enabled !== 'boolean' || !Object.hasOwn(APPROVED_KEYS, source)) throw Error('Entrada de inicio no válida.');
  const key = APPROVED_KEYS[source];
  const current = (await startupApps(run)).find(a => a.name === name && a.source === source);
  if (!current) throw Error('Esa aplicación ya no está en el inicio de Windows.');
  if (current.enabled === enabled) return current;
  const bytes = enabled ? '[byte[]](2,0,0,0,0,0,0,0,0,0,0,0)' : '[byte[]](@(3,0,0,0) + [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()))';
  // Test-Path + New-Item without -Force: -Force would recreate the key and wipe other apps' states.
  await run(`$n = ${psString(name)}; if (-not (Test-Path -LiteralPath '${key}')) { New-Item -Path '${key}' | Out-Null }; Set-ItemProperty -LiteralPath '${key}' -Name $n -Value (${bytes}) -Type Binary; $true | ConvertTo-Json`);
  const after = (await startupApps(run)).find(a => a.name === name && a.source === source);
  if (!after || after.enabled !== enabled) throw Error('Windows no confirmó el cambio de inicio.');
  return after;
}

/* ---------- Reversible registry preferences, merged into the optimizer adapter ---------- */
const TOGGLES = {
  transparency: { key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', name: 'EnableTransparency', missing: null },
  gameMode: { key: 'HKCU:\\Software\\Microsoft\\GameBar', name: 'AutoGameModeEnabled', missing: true }, // Windows 10 1903+ default: on
  // Xbox Game Bar background capture keeps an encoder ready while you play.
  gameCapture: { key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', name: 'AppCaptureEnabled', missing: true },
  // Tips, suggestions and "get even more out of Windows" notifications.
  windowsTips: { key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SubscribedContent-338389Enabled', missing: true },
  // Stored inverted by Windows: GlobalUserDisabled = 1 means background apps are off.
  backgroundApps: { key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications', name: 'GlobalUserDisabled', missing: true, inverted: true }
};
async function readToggles(run = ps) {
  const raw = await run('$r = @{}; ' + Object.entries(TOGGLES).map(([id, t]) => `$v = (Get-ItemProperty -LiteralPath '${t.key}' -ErrorAction SilentlyContinue).'${t.name}'; if ($null -eq $v) { $r['${id}'] = $null } else { $r['${id}'] = ([int]$v ${t.inverted ? '-eq' : '-ne'} 0) }; `).join('') + '$r | ConvertTo-Json -Compress');
  return Object.fromEntries(Object.entries(TOGGLES).map(([id, t]) => [id, typeof raw?.[id] === 'boolean' ? raw[id] : t.missing]));
}
async function setToggle(id, value, run = ps) {
  const t = TOGGLES[id];
  if (!t || typeof value !== 'boolean') throw Error('Ajuste no válido.');
  await run(`if (-not (Test-Path -LiteralPath '${t.key}')) { New-Item -Path '${t.key}' | Out-Null }; Set-ItemProperty -LiteralPath '${t.key}' -Name '${t.name}' -Value ${value !== Boolean(t.inverted) ? 1 : 0} -Type DWord; $true | ConvertTo-Json`);
}
function extendAdapter(base, run = ps) {
  return {
    async snapshot() {
      const [state, toggles] = await Promise.all([base.snapshot(), readToggles(run).catch(() => ({}))]);
      const values = { ...state.values, ...Object.fromEntries(Object.keys(TOGGLES).map(id => [id, toggles[id] ?? null])) };
      return { ...state, values, unavailable: Object.keys(values).filter(k => values[k] === null) };
    },
    set: (key, value) => Object.hasOwn(TOGGLES, key) ? setToggle(key, value, run) : base.set(key, value)
  };
}

/* ---------- Space cleanup: preview, explicit confirmation, report ---------- */
const DAY = 24 * 3600 * 1000;
function cleanupTargets(env = process.env) {
  const local = env.LOCALAPPDATA, roaming = env.APPDATA, temp = env.TEMP || os.tmpdir();
  const browser = (id, label, base, processName) => ({ id, label, detail: `Archivos de caché que ${label.replace('Caché de ', '')} vuelve a descargar cuando los necesita. No borra contraseñas, historial ni marcadores.`, process: processName, roots: base ? [{ base, profiles: true, sub: ['Cache', 'Cache_Data'] }, { base, profiles: true, sub: ['Code Cache'] }, { base, profiles: true, sub: ['GPUCache'] }] : [] });
  return [
    { id: 'temp', label: 'Archivos temporales', detail: 'Archivos temporales de tus aplicaciones con más de 24 horas. Se omiten los que estén en uso.', roots: temp ? [{ base: temp }] : [], olderThan: DAY },
    { id: 'crash', label: 'Informes de errores', detail: 'Volcados que dejan las apps al cerrarse inesperadamente. Solo sirven para depurar.', roots: local ? [{ base: path.join(local, 'CrashDumps') }] : [] },
    browser('chrome', 'Caché de Chrome', local && path.join(local, 'Google', 'Chrome', 'User Data'), 'chrome'),
    browser('edge', 'Caché de Edge', local && path.join(local, 'Microsoft', 'Edge', 'User Data'), 'msedge'),
    browser('brave', 'Caché de Brave', local && path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'), 'brave'),
    browser('vivaldi', 'Caché de Vivaldi', local && path.join(local, 'Vivaldi', 'User Data'), 'vivaldi'),
    { id: 'opera', label: 'Caché de Opera', detail: 'Archivos de caché que Opera vuelve a descargar. No borra contraseñas, historial ni marcadores.', process: 'opera', roots: local ? ['Opera Stable', 'Opera GX Stable'].flatMap(p => [['Cache', 'Cache_Data'], ['Code Cache'], ['GPUCache']].map(sub => ({ base: path.join(local, 'Opera Software', p), sub }))) : [] },
    { id: 'firefox', label: 'Caché de Firefox', detail: 'Archivos de caché que Firefox vuelve a descargar. No borra contraseñas, historial ni marcadores.', process: 'firefox', roots: local ? [{ base: path.join(local, 'Mozilla', 'Firefox', 'Profiles'), profiles: /./, sub: ['cache2'] }] : [] },
    { id: 'spotify', label: 'Caché de Spotify', detail: 'Canciones e imágenes guardadas temporalmente. Spotify las vuelve a descargar al escucharlas.', process: 'spotify', roots: local ? [{ base: path.join(local, 'Spotify'), sub: ['Data'] }, { base: path.join(local, 'Spotify'), sub: ['Browser', 'Cache'] }] : [] },
    { id: 'steam', label: 'Caché web de Steam', detail: 'Páginas de la tienda y la comunidad guardadas por Steam. No toca tus juegos ni tus partidas.', process: 'steam', roots: local ? [{ base: path.join(local, 'Steam', 'htmlcache') }] : [] },
    { id: 'discord', label: 'Caché de Discord', detail: 'Imágenes y datos que Discord vuelve a descargar. No afecta a tus mensajes.', process: 'discord', roots: roaming ? [{ base: path.join(roaming, 'discord'), sub: ['Cache', 'Cache_Data'] }, { base: path.join(roaming, 'discord'), sub: ['Code Cache'] }, { base: path.join(roaming, 'discord'), sub: ['GPUCache'] }] : [] },
    { id: 'wer', label: 'Informes de fallos de Windows', detail: 'Informes que Windows guarda tras un fallo para enviarlos a Microsoft. Borrarlos no afecta a nada.', roots: local ? [{ base: path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportArchive') }, { base: path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportQueue') }] : [] },
    { id: 'thumbs', label: 'Miniaturas de Windows', detail: 'Vistas previas de imágenes del Explorador. Windows las regenera al abrir carpetas.', roots: local ? [{ base: path.join(local, 'Microsoft', 'Windows', 'Explorer'), match: /^thumbcache_.*\.db$/i, shallow: true }] : [] }
  ];
}
async function expandRoots(target) {
  const dirs = [];
  for (const root of target.roots) {
    if (!root.base) continue;
    let bases = [root.base];
    if (root.profiles) {
      try { bases = (await fs.readdir(root.base, { withFileTypes: true })).filter(d => d.isDirectory() && !d.isSymbolicLink() && (root.profiles instanceof RegExp ? root.profiles : /^(Default|Profile \d+|Guest Profile)$/).test(d.name)).map(d => path.join(root.base, d.name)); }
      catch { bases = []; }
    }
    for (const b of bases) dirs.push({ dir: root.sub ? path.join(b, ...root.sub) : b, match: root.match, shallow: root.shallow });
  }
  return dirs;
}
// Never follows links or junctions and stays inside the resolved root.
async function walk(root, { olderThan, match, shallow, now, limit = 300000 }, onFile) {
  let real;
  try { real = await fs.realpath(root); } catch { return; }
  const stack = [real]; let seen = 0;
  while (stack.length) {
    const dir = stack.pop(); let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > limit) return;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (shallow) continue;
        try { const r = await fs.realpath(full); if (r.startsWith(real + path.sep)) stack.push(r); } catch { /* unreadable */ }
        continue;
      }
      if (!e.isFile() || (match && !match.test(e.name))) continue;
      let st; try { st = await fs.lstat(full); } catch { continue; }
      if (!st.isFile() || (olderThan && now - st.mtimeMs < olderThan)) continue;
      await onFile(full, st.size, dir === real ? null : dir);
    }
  }
}
async function runningProcesses(names, run = ps) {
  if (!names.length) return [];
  const rows = await run(`@(Get-Process -Name ${names.map(n => `'${n}'`).join(',')} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName -Unique) | ConvertTo-Json -Compress`).catch(() => []);
  return list(rows).map(n => String(n).toLowerCase());
}
async function recycleBin(run = ps) {
  const r = await run('$s = (New-Object -ComObject Shell.Application).NameSpace(10); $t = [int64]0; $n = 0; foreach ($i in $s.Items()) { $n++; try { $t += [int64]$i.ExtendedProperty("System.Size") } catch {} }; [PSCustomObject]@{ count = $n; bytes = $t } | ConvertTo-Json -Compress');
  return { count: Number(r?.count) || 0, bytes: Number(r?.bytes) || 0 };
}
function createCleanup(directory, { run = ps, env = process.env, now = Date.now } = {}) {
  const tokens = new Map(); const logFile = path.join(directory, 'cleanup-log.json');
  async function log() { try { const v = JSON.parse(await fs.readFile(logFile, 'utf8')); return Array.isArray(v) ? v.filter(e => Number.isFinite(e?.freed)) : []; } catch { return []; } }
  async function measureTarget(target) {
    let bytes = 0, files = 0;
    for (const { dir, match, shallow } of await expandRoots(target)) await walk(dir, { olderThan: target.olderThan, match, shallow, now: now() }, (_f, size) => { bytes += size; files++; });
    return { bytes, files };
  }
  async function preview() {
    const targets = cleanupTargets(env);
    const running = await runningProcesses(targets.filter(t => t.process).map(t => t.process), run);
    const categories = [];
    for (const t of targets) {
      const { bytes, files } = await measureTarget(t);
      if (!files && t.process) continue; // App not installed or nothing cached.
      const busy = t.process && running.includes(t.process);
      categories.push({ id: t.id, label: t.label, detail: t.detail, bytes, files, available: files > 0 && !busy, busy: Boolean(busy), process: t.process || null, reason: busy ? `Cierra ${t.label.replace('Caché de ', '')} para limpiar su caché. Se activará sola en cuanto lo cierres.` : files ? null : 'Nada que limpiar.' });
    }
    try {
      const bin = await recycleBin(run);
      categories.push({ id: 'recycle', label: 'Papelera de reciclaje', detail: 'Vacía la papelera. Lo que hay en ella ya no se podrá recuperar.', bytes: bin.bytes, files: bin.count, available: bin.count > 0, reason: bin.count ? null : 'La papelera está vacía.' });
    } catch { categories.push({ id: 'recycle', label: 'Papelera de reciclaje', detail: 'Windows no permitió consultar la papelera.', bytes: 0, files: 0, available: false, reason: 'No disponible.' }); }
    for (const [k, v] of tokens) if (now() - v > 600000) tokens.delete(k);
    const token = randomUUID(); tokens.set(token, now());
    const history = await log();
    return { token, categories, totalFreed: history.reduce((n, e) => n + e.freed, 0) };
  }
  async function clean(token, ids) {
    const created = tokens.get(token); tokens.delete(token);
    if (!created || now() - created > 600000) throw Error('La revisión ha caducado. Vuelve a calcular el espacio.');
    const targets = cleanupTargets(env);
    if (!Array.isArray(ids) || !ids.length || ids.some(id => id !== 'recycle' && !targets.some(t => t.id === id))) throw Error('Selección no válida.');
    const running = await runningProcesses(targets.filter(t => t.process && ids.includes(t.id)).map(t => t.process), run);
    let freed = 0, removed = 0, skipped = 0; const done = [];
    for (const t of targets.filter(t => ids.includes(t.id))) {
      if (t.process && running.includes(t.process)) { done.push({ id: t.id, label: t.label, freed: 0, skippedReason: 'La aplicación está abierta.' }); continue; }
      let f = 0; const dirs = new Set();
      for (const { dir, match, shallow } of await expandRoots(t)) {
        await walk(dir, { olderThan: t.olderThan, match, shallow, now: now() }, async (file, size, parent) => {
          try { await fs.unlink(file); f += size; removed++; if (parent) dirs.add(parent); } catch { skipped++; }
        });
      }
      // Remove now-empty subfolders (deepest first); rmdir never deletes non-empty folders.
      for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fs.rmdir(d).catch(() => {});
      freed += f; done.push({ id: t.id, label: t.label, freed: f });
    }
    if (ids.includes('recycle')) {
      try {
        const before = await recycleBin(run);
        if (before.count) { await run('Clear-RecycleBin -Force -ErrorAction Stop; $true | ConvertTo-Json'); freed += before.bytes; removed += before.count; }
        done.push({ id: 'recycle', label: 'Papelera de reciclaje', freed: before.bytes });
      } catch { done.push({ id: 'recycle', label: 'Papelera de reciclaje', freed: 0, skippedReason: 'Windows no permitió vaciarla.' }); }
    }
    const history = await log();
    history.unshift({ at: new Date(now()).toISOString(), freed, removed, skipped, categories: done.map(d => d.id) });
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(logFile + '.tmp', JSON.stringify(history.slice(0, 100), null, 2)); await fs.rename(logFile + '.tmp', logFile);
    return { freed, removed, skipped, done, totalFreed: history.reduce((n, e) => n + e.freed, 0) };
  }
  // Cheap check (no file walk) so the view can notice when a browser is closed.
  async function busy() {
    return runningProcesses(cleanupTargets(env).filter(t => t.process).map(t => t.process), run);
  }
  return { preview, clean, log, busy };
}

module.exports = { classifyDevice, deviceHint, parseBatteryReport, batteryReport, startupEnabled, startupExe, adviseStartup, startupApps, startupMemory, setStartup, readToggles, setToggle, extendAdapter, cleanupTargets, walk, createCleanup };
