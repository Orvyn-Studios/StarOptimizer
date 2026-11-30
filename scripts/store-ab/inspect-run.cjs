'use strict';
// Runs probe.cjs inside the MAIN process of the real, Start-menu-launched app (package identity),
// through the Node inspector the app was started with (--inspect=<port>).
// Usage: node inspect-run.cjs <port> <probe.cjs> <plan.json>
const [port, probe, planFile] = process.argv.slice(2);

(async () => {
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())[0]; }
    catch { await new Promise(r => setTimeout(r, 500)); }
  }
  if (!target) throw Error('Inspector not reachable');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const call = (method, params) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await call('Runtime.enable');
  const expression = `process.mainModule.require(${JSON.stringify(probe)}).run(${JSON.stringify(planFile)}).then(() => 'done')`;
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, includeCommandLineAPI: true });
  console.log(JSON.stringify(r.result?.result ?? r));
  ws.close();
})().catch(e => { console.error(String(e)); process.exit(1); });
