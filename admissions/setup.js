// One-time setup: creates admissions\.env with a fresh password for the agent's tool.
//   node setup.js               make the settings file
//   node setup.js --show-token  print the password again
// Safe to run twice: an existing .env is never overwritten.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ENV = path.join(ROOT, '.env');
const readToken = () => (fs.readFileSync(ENV, 'utf8').match(/^ADMISSIONS_TOKEN=(.*)$/m) || [])[1]?.trim() || '';

if (process.argv.includes('--show-token')) {
  if (!fs.existsSync(ENV)) { console.log('No settings yet. Run: node setup.js'); process.exit(1); }
  console.log(readToken() || 'ADMISSIONS_TOKEN is empty in .env');
  process.exit(0);
}
if (fs.existsSync(ENV)) {
  console.log('Settings already exist, leaving them as they are.');
  process.exit(0);
}
const token = crypto.randomBytes(24).toString('hex');
fs.writeFileSync(ENV, fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').replace(/^ADMISSIONS_TOKEN=.*$/m, `ADMISSIONS_TOKEN=${token}`));
console.log('Done. Settings saved in admissions\\.env (never share that file).');
