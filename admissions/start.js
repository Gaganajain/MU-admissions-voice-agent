// Starts the admissions agent: the server plus the cloudflared tunnel, in one window.
// Prints the tool URL for Sarvam, copies it to the clipboard and saves it to tunnel-url.txt.
// The free tunnel address changes on every start: if it changed, paste the new one into
// Sarvam (admissions_action tool URL), then Commit and deploy.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SAVED = path.join(ROOT, 'tunnel-url.txt');
const env = fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '';
const PORT = Number((env.match(/^PORT=(\d+)/m) || [])[1] || 3720);

if (!env.match(/^ADMISSIONS_TOKEN=\S+/m)) { console.log('Settings are missing. Run this first:  node setup.js'); process.exit(1); }
if (spawnSync('cloudflared', ['--version']).status !== 0) {
  console.log('cloudflared is not installed. Install it once with:  winget install --id Cloudflare.cloudflared');
  process.exit(1);
}

const children = [];
const stopAll = () => { for (const c of children) { try { c.kill(); } catch {} } process.exit(0); };
process.on('SIGINT', stopAll); process.on('SIGTERM', stopAll);

// Saving settings (.env) or server.js restarts just the server; the tunnel address stays.
// knowledge.json, students.csv and opening-lines.json are read live, no restart needed.
let server; let restarting = false;
const startServer = () => {
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'inherit' });
  children.push(server);
  server.on('exit', (code) => {
    if (restarting) { restarting = false; startServer(); return; }
    console.log(`\nThe server stopped (code ${code}). If it says the port is in use, it is already running in another window.`);
    stopAll();
  });
};
startServer();
const read = (f) => (fs.existsSync(path.join(ROOT, f)) ? fs.readFileSync(path.join(ROOT, f), 'utf8') : '');
const last = { '.env': env, 'server.js': read('server.js') };
for (const f of Object.keys(last)) {
  fs.watchFile(path.join(ROOT, f), { interval: 1000 }, () => {
    const now = read(f); if (now === last[f]) return; last[f] = now;
    console.log(`\n${f === '.env' ? 'Settings' : 'Server'} changed, restarting (the tool URL stays the same)...`);
    restarting = true; server.kill();
  });
}

// The tunnel connects Sarvam to this laptop. If it fails (busy Cloudflare, or a network that
// blocks it), the dashboard keeps running and the tunnel retries by itself.
let found = false;
let attempts = 0;
let tunnel = null;
const MAX_ATTEMPTS = 5;
const startTunnel = () => {
  attempts += 1;
  found = false;
  console.log(`\nConnecting to the internet (attempt ${attempts} of ${MAX_ATTEMPTS})...`);
  tunnel = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${PORT}`], { cwd: ROOT });
  children.push(tunnel);
  const errors = [];
  const watch = (chunk) => {
    const text = String(chunk);
    for (const line of text.split(/\r?\n/)) if (/ERR|error|failed|429|too many/i.test(line)) { errors.push(line.trim()); if (errors.length > 6) errors.shift(); }
    // api.trycloudflare.com appears in cloudflared's own error messages: it is never the tunnel address.
    const m = text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
    if (!m || found) return;
    found = true;
    const toolUrl = `${m[0]}/action`;
    const previous = fs.existsSync(SAVED) ? fs.readFileSync(SAVED, 'utf8').trim() : '';
    fs.writeFileSync(SAVED, `${toolUrl}\n`);
    spawnSync('clip', [], { input: toolUrl });
    console.log('\n==============================================================');
    console.log(' Admissions agent is running. Dashboard: http://localhost:' + PORT);
    console.log(' Tool URL for Sarvam (already copied to your clipboard):');
    console.log('   ' + toolUrl);
    if (previous && previous !== toolUrl) {
      console.log(' This address CHANGED since last time. In Sarvam, open the agent >');
      console.log(' Tools > admissions_action, paste it as the URL, then Commit and deploy.');
    }
    console.log(' Keep this window open. Close it to switch the agent off.');
    console.log('==============================================================\n');
  };
  tunnel.stdout.on('data', watch);
  tunnel.stderr.on('data', watch);
  tunnel.on('exit', (code) => {
    if (found) console.log(`\nThe internet connection (tunnel) dropped (code ${code}).`);
    else {
      console.log(`\nCould not connect to the internet (tunnel). Last messages from cloudflared:`);
      for (const e of errors) console.log('   ' + e);
    }
    if (attempts < MAX_ATTEMPTS) {
      const wait = 15 * attempts;
      console.log(` Trying again in ${wait} seconds. The dashboard still works at http://localhost:${PORT}`);
      setTimeout(startTunnel, wait * 1000);
    } else {
      console.log('\n Still no connection after several tries. The dashboard still works on this laptop,');
      console.log(' but Sarvam cannot reach it. Try a phone hotspot (college Wi-Fi often blocks this),');
      console.log(' then close this window and double-click Start-Admissions.bat again.');
    }
  });
};
startTunnel();
setTimeout(() => { if (!found) console.log('Still waiting for the tunnel address... check your internet connection.'); }, 30_000);
