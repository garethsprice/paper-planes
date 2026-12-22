// Opens the app with its controls on this screen and the hologram fullscreen
// on the attached Looking Glass. Ctrl+C closes both. Needs Looking Glass
// Bridge and Chrome. Extra arguments go to Chrome.
//
// Browsers don't let a page put a second window fullscreen on another display
// by itself, so this uses a separate Chrome profile and places the window over
// a private debugging pipe.
import { execFile, spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromePath = process.env.CHROME_PATH ?? {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
}[process.platform] ?? 'google-chrome';

// Bridge's server stalls on idle keep-alive connections; agent: false closes each one.
const bridge = (endpoint, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = http.request(`http://localhost:33334/${endpoint}`, {
    method: 'PUT', agent: false, timeout: 3000, headers: { 'Content-Length': Buffer.byteLength(data) },
  }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => { try { resolve(JSON.parse(text).payload?.value); } catch (err) { reject(err); } });
  });
  req.on('timeout', () => req.destroy(new Error('timed out')));
  req.on('error', reject);
  req.end(data);
});

let orchestration, device;
try {
  orchestration = await bridge('enter_orchestration', { name: 'default' });
  const devices = await bridge('available_output_devices', { orchestration });
  device = Object.values(devices).map((d) => d.value).find((d) => d.calibration.value);
} catch {
  console.error('Looking Glass Bridge is not running.');
  process.exit(1);
}
if (!device) { console.error('No Looking Glass display is attached.'); process.exit(1); }
const { x, y } = device.windowCoords.value;

// Plain HTTP on localhost still allows the microphone, without the
// certificate warning the LAN setup has.
const server = await createServer({
  root, configFile: false, base: './', server: { host: 'localhost' },
  optimizeDeps: { esbuildOptions: { target: 'esnext' } },
});
await server.listen();
const { port } = server.httpServer.address();

const chrome = spawn(chromePath, [
  `--user-data-dir=${root}.chrome-looking-glass`, '--remote-debugging-pipe',
  '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
  '--disable-popup-blocking', '--window-size=1200,860', '--window-position=80,60',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
  ...process.argv.slice(2),
  `--app=http://localhost:${port}/?lookingglass`,
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  chrome.kill();
  await bridge('show_window', { orchestration, show_window: true, head_index: -1 }).catch(() => {});
  await server.close();
  process.exit(0);
};
process.removeAllListeners('SIGTERM'); // Vite's handler exits before we can clean up
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
chrome.on('error', (err) => { console.error(err.message); stop(); });
chrome.on('exit', stop);

// ----- window placement: null-separated JSON over the debugging pipe -----
const [, , , toChrome, fromChrome] = chrome.stdio;
toChrome.on('error', () => {});
const pending = new Map();
let nextId = 0, buffered = '';
const send = (method, params = {}) => new Promise((resolve, reject) => {
  pending.set(++nextId, { resolve, reject });
  toChrome.write(`${JSON.stringify({ id: nextId, method, params })}\0`);
});
fromChrome.setEncoding('utf8').on('data', (chunk) => {
  const messages = (buffered + chunk).split('\0');
  buffered = messages.pop();
  for (const text of messages) {
    const msg = JSON.parse(text);
    if (msg.id) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method === 'Target.targetCreated' && msg.params.targetInfo.openerId) {
      place(msg.params.targetInfo).catch((err) => {
        if (!stopping) console.warn(`Could not place the hologram window (${err.message}). Drag it to the display and double-click it.`);
      });
    }
  }
});

async function place({ targetId, openerId }) {
  const { windowId } = await send('Browser.getWindowForTarget', { targetId });
  await send('Browser.setWindowBounds', { windowId, bounds: { left: x + 40, top: y + 40, width: 800, height: 800 } });
  await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
  await send('Target.activateTarget', { targetId: openerId }); // keyboard back to the controls
  if (process.platform === 'darwin') execFile('osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${chrome.pid}).activateWithOptions(2);`], () => {});
  console.log('Hologram is on the Looking Glass; choose music in the other window. Ctrl+C to stop.');
}
await send('Target.setDiscoverTargets', { discover: true });
