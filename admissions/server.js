// Admissions voice agent server, built on the ARRC / J kit.
// A Sarvam voice agent talks to students in their own language and calls ONE tool here
// (admissions_action) through the cloudflared tunnel. This server only answers from
// knowledge.json, saves leads and callbacks, and places calls from students.csv.
// Nothing a caller says ever runs as a command.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
for (const line of (fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const env = process.env;
if (!env.TZ) env.TZ = 'Asia/Kolkata'; // calling hours and timestamps in India time, also on cloud servers
const PORT = Number(env.PORT || 3720);
// Where leads, callbacks, call log and the student list are saved. On Railway: a volume at /data.
const DATA_DIR = env.DATA_DIR ? path.resolve(env.DATA_DIR) : ROOT;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
const DASH_PW = env.DASHBOARD_PASSWORD || ''; // set this when the dashboard is on the internet
const TOKEN = env.ADMISSIONS_TOKEN || '';
const GAP_SECONDS = Math.max(20, Number(env.CALL_GAP_SECONDS || 60));
const START_HOUR = Number(env.CALL_START_HOUR || 9);
const END_HOUR = Number(env.CALL_END_HOUR || 20);

const F = (name) => path.join(ROOT, name);       // files that ship with the code
const D = (name) => path.join(DATA_DIR, name);   // files the agent writes
const CODE_FILES = new Set(['knowledge.json', 'opening-lines.json']);
const P = (name) => (CODE_FILES.has(name) ? F(name) : D(name));
const readJson = (name, fallback) => { try { return JSON.parse(fs.readFileSync(P(name), 'utf8')); } catch { return fallback; } };
const writeJson = (name, data) => fs.writeFileSync(P(name), JSON.stringify(data, null, 2));
// First start on a new data folder: copy the starter student list across.
try { if (!fs.existsSync(D('students.csv')) && fs.existsSync(F('students.csv'))) fs.copyFileSync(F('students.csv'), D('students.csv')); } catch {}
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
const norm = (s) => clean(s).toLowerCase().replace(/[.!?]+$/, '');
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const nowText = () => new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// ---------- activity feed ----------
const activity = [];
function record(entry) {
  activity.unshift({ at: new Date().toLocaleTimeString('en-IN'), ...entry });
  activity.length = Math.min(activity.length, 80);
  console.log(`[${activity[0].at}]`, entry.action, JSON.stringify(entry.input || ''), '->', entry.result);
}

// ---------- knowledge (read fresh on every question, so edits apply instantly) ----------
const loadKnowledge = () => readJson('knowledge.json', { college: {}, topics: [] });
const filled = (t) => t && t.answer && !/TO FILL/i.test(t.answer);

function getInfo(input) {
  const k = loadKnowledge();
  const allTopics = k.topics || [];
  const topics = allTopics.filter(filled);
  const q = norm(input);
  const name = k.college?.name || 'the college';
  if (!q || q === 'none' || /^(overview|about|general|about the college|college)$/.test(q)) {
    const about = k.college?.about && !/TO FILL/i.test(k.college.about) ? `${k.college.about} ` : '';
    return `${about}I can help with: ${topics.map((t) => t.title).join(', ') || 'general questions'}.`;
  }
  const words = q.split(/[^a-z0-9ऀ-෿]+/).filter(Boolean);
  const STOP = new Set(['the', 'and', 'for', 'what', 'is', 'are', 'of', 'in', 'to', 'a', 'an', 'my', 'do', 'you', 'have', 'about', 'tell', 'me', 'there', 'any', 'can', 'i', 'how']);
  const scored = allTopics.map((t) => {
    let score = 0;
    for (const kw of (t.keywords?.length ? t.keywords : [t.title || ''])) {
      // A keyword can carry a weight, like "hostel:1" for a word shared by many topics.
      const [k2raw, wRaw] = String(kw).toLowerCase().trim().split(':');
      const k2 = k2raw.trim(); const wt = wRaw ? Number(wRaw) : null;
      if (!k2) continue;
      if (k2.includes(' ')) { if (q.includes(k2)) score += wt ?? 4; continue; }  // phrase
      if (words.includes(k2)) score += wt ?? 3;                                   // whole word
      else if (k2.length >= 4 && words.some((w) => w.length >= 4 && !STOP.has(w) && (w.startsWith(k2) || k2.startsWith(w)))) score += Math.min(1, wt ?? 1); // fee/fees, hostel/hostels
    }
    return { t, score };
  }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  // If the best match is a topic the college hasn't filled in yet (like deadlines), don't answer
  // with a nearby topic: say there's no confirmed info so the agent books a callback.
  if (!scored.length || !filled(scored[0].t)) return `NO_INFO: ${name} has not given me confirmed information about "${clean(input)}". Do not guess. Offer the student a callback from the admissions team.`;
  const best = scored.filter((s) => filled(s.t)).filter((s, i, arr) => i === 0 || (s.score >= 3 && s.score * 2 >= arr[0].score)).slice(0, 2);
  return best.map((s) => s.t.answer).join(' ');
}

// ---------- students, leads, callbacks ----------
function loadStudents() {
  if (!fs.existsSync(D('students.csv'))) return [];
  const rows = fs.readFileSync(D('students.csv'), 'utf8').replace(/^﻿/, '').split(/\r?\n/)
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!rows.length) return [];
  const split = (l) => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim()).slice(0, -1);
  const head = split(rows[0]).map((h) => h.toLowerCase());
  const col = (n) => head.indexOf(n);
  return rows.slice(1).map((l) => {
    const c = split(l);
    return { name: c[col('name')] || '', phone: digits(c[col('phone')]), language: c[col('language')] || 'English', course: c[col('course')] || '' };
  }).filter((s) => s.phone.length >= 10);
}
function saveStudents(list) {
  const esc = (v) => (/[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  fs.writeFileSync(D('students.csv'), ['name,phone,language,course', ...list.map((x) => [x.name, x.phone, x.language, x.course].map(esc).join(','))].join('\n') + '\n');
}
const LANG_NAMES = ['English', 'Kannada', 'Tamil', 'Telugu', 'Malayalam', 'Hindi', 'Marathi', 'Bengali', 'Gujarati'];
function addStudent(b) {
  const name = clean(b.name).slice(0, 60); let phone = digits(b.phone);
  if (phone.length === 10) phone = `91${phone}`;
  if (phone.length === 11 && phone.startsWith('0')) phone = `91${phone.slice(1)}`;
  if (!name) return 'Enter the student name.';
  if (phone.length < 12 || phone.length > 13) return 'Enter a 10-digit mobile number (with or without +91).';
  const language = LANG_NAMES.find((l) => l.toLowerCase() === String(b.language || '').toLowerCase()) || 'English';
  const course = clean(b.course).slice(0, 80);
  const list = loadStudents().filter((x) => x.phone !== phone);
  list.push({ name, phone, language, course });
  saveStudents(list);
  return `Added ${name} to the calling list.`;
}
const findStudentByName = (name) => {
  const n = norm(name);
  if (!n) return null;
  return loadStudents().find((s) => norm(s.name) === n) || loadStudents().find((s) => n.split(/\s+/)[0] && norm(s.name).split(/\s+/)[0] === n.split(/\s+/)[0]) || null;
};

function logLead(input, caller) {
  const [name = '', course = '', interestRaw = '', language = '', ...notes] = clean(input).split('|').map((s) => s.trim());
  if (!name && !course) return 'Tell me the student name and course, like: Priya | BTech CSE | hot | Kannada | wants hostel details.';
  const i = interestRaw.toLowerCase();
  const interest = /hot|high|very|apply|visit/.test(i) ? 'hot' : /cold|low|not|no /.test(i) || i === 'no' ? 'cold' : 'warm';
  const student = findStudentByName(name);
  const leads = readJson('leads.json', []);
  const entry = { at: nowText(), name: name || 'Unknown', course, interest, language: language || student?.language || '', notes: notes.join(' | '), phone: student?.phone || '', caller, ts: Date.now() };
  // The agent sometimes saves the same student twice in one call: update the recent entry instead.
  const dup = leads.find((l) => norm(l.name) === norm(entry.name) && (Date.now() - (l.ts || 0)) < 30 * 60_000);
  if (dup) Object.assign(dup, { ...entry, course: entry.course || dup.course, notes: entry.notes || dup.notes, language: entry.language || dup.language });
  else leads.unshift({ id: crypto.randomUUID().slice(0, 8), ...entry });
  writeJson('leads.json', leads.slice(0, 2000));
  return `Saved. ${name || 'The student'} is marked as ${interest} for ${course || 'admissions'}.`;
}

function bookCallback(input, caller) {
  const [name = '', when = '', phoneRaw = '', language = '', ...topic] = clean(input).split('|').map((s) => s.trim());
  if (!name || !when) return 'I need the student name and a good time to call back, like: Priya | tomorrow 11 am | 9876543210 | Kannada | hostel fees.';
  const student = findStudentByName(name);
  const phone = digits(phoneRaw).length >= 10 ? digits(phoneRaw) : student?.phone || '';
  const list = readJson('callbacks.json', []);
  list.unshift({ id: crypto.randomUUID().slice(0, 8), at: nowText(), name, when, phone, language: language || student?.language || '', topic: topic.join(' | '), done: false, caller, ts: Date.now() });
  writeJson('callbacks.json', list.slice(0, 2000));
  return `Callback booked. Someone from the admissions team will call ${name} ${when}${language ? `, in ${language}` : ''}.`;
}

const ACTIONS = {
  get_info: ({ input }) => getInfo(input),
  log_lead: ({ input, caller }) => logLead(input, caller),
  book_callback: ({ input, caller }) => bookCallback(input, caller),
};
const ALIASES = { info: 'get_info', faq: 'get_info', lookup: 'get_info', lead: 'log_lead', save_lead: 'log_lead', callback: 'book_callback', human: 'book_callback' };

// ---------- call log (Sarvam posts a summary after every call) ----------
// After each call: print the conversation in the black window, keep a text copy in the transcripts folder,
// and make sure a request for a human callback (or the lead itself) is never lost, even if the agent forgot to save it.
const WANTS_HUMAN = /call (me )?back|callback|human|real person|counsell?or|someone from (the )?(team|admission)|talk to (a |some)?(person|one)|speak to (a |some)?(person|one)/i;
const AGENT_PROMISED = /call (you )?back|callback|get in touch with you|reach out to you|contact you (soon|shortly|later)|shared your details with the team/i;
const WHEN_SAID = /\b(tomorrow|today|tonight|this (morning|afternoon|evening)|(in the )?(morning|afternoon|evening)|(at )?\d{1,2}(:\d{2})?\s?(am|pm)|any ?time|after \d{1,2}|before \d{1,2})\b[^.?!]{0,25}/i;
function afterCall(call, p) {
  const who = call.name || (call.phone ? `…${call.phone.slice(-4)}` : 'caller');
  const lines = call.transcript.map((t) => `${t.role}: ${t.indic && t.indic.trim() !== t.en.trim() ? `${t.indic}\n        (${t.en})` : t.en}`);
  console.log(`\n===== Call ended: ${call.direction} call with ${who}, ${call.duration} sec, ${call.languages.join(' / ') || 'language not detected'} =====\n${lines.join('\n')}\nSummary: ${call.summary}\n=====\n`);
  try {
    const dir = D('transcripts');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date(call.ts).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(':', '-');
    const safe = (call.name || who).replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'caller';
    fs.writeFileSync(path.join(dir, `${stamp} ${safe}.txt`), '﻿' + [`${call.direction} call with ${who}`, `When: ${call.at}`, `Length: ${call.duration} sec`, `Language: ${call.languages.join(' / ')}`, `Summary: ${call.summary}`, '', ...lines].join('\r\n'), 'utf8');
  } catch (e) { console.log('Could not save the transcript file:', e.message); }

  const started = p.start_datetime ? new Date(p.start_datetime).getTime() : call.ts - (call.duration + 60) * 1000;
  const since = started - 60_000;
  const userSaid = call.transcript.filter((t) => t.role === 'Caller').map((t) => t.en).join(' ');
  const agentSaid = call.transcript.filter((t) => t.role === 'Agent').map((t) => t.en).join(' ');
  const student = loadStudents().find((st) => call.phone && st.phone.slice(-10) === call.phone.slice(-10));

  // Leads and callbacks saved during this call: add the caller's number if the agent left it blank.
  const leads = readJson('leads.json', []);
  const callbacks = readJson('callbacks.json', []);
  const fromThisCall = (x) => (x.ts || 0) >= since;
  for (const x of [...leads, ...callbacks]) if (fromThisCall(x) && !x.phone && call.phone) x.phone = call.phone;

  // Caller asked for a human (or the agent promised a callback) but nothing was booked: book it now.
  if ((WANTS_HUMAN.test(userSaid) || AGENT_PROMISED.test(agentSaid)) && !callbacks.some(fromThisCall)) {
    const when = (userSaid.match(WHEN_SAID) || [''])[0].trim() || 'as soon as possible';
    callbacks.unshift({ id: crypto.randomUUID().slice(0, 8), at: nowText(), name: call.name || 'Caller', when, phone: call.phone, language: call.languages[0] || student?.language || '', topic: call.summary.slice(0, 240), done: false, caller: '', ts: Date.now(), source: 'call log' });
    record({ action: 'book_callback', input: `${call.name || who} (from the call)`, result: `Callback added: ${when}` });
  }
  // No lead saved during a real conversation: save one from the call so the student isn't lost.
  if (call.duration >= 20 && userSaid.trim() && !leads.some(fromThisCall)) {
    leads.unshift({ id: crypto.randomUUID().slice(0, 8), at: nowText(), name: call.name || 'Unknown caller', course: student?.course || '', interest: 'warm', language: call.languages.join(' / ') || student?.language || '', notes: call.summary.slice(0, 300), phone: call.phone, caller: '', ts: Date.now(), source: 'call log' });
    record({ action: 'log_lead', input: `${call.name || who} (from the call)`, result: 'Lead added from the call' });
  }
  writeJson('leads.json', leads.slice(0, 2000));
  writeJson('callbacks.json', callbacks.slice(0, 2000));
}
const WEBHOOK_KEY = TOKEN ? crypto.createHash('sha256').update(`webhook:${TOKEN}`).digest('hex').slice(0, 24) : '';
const tunnelBase = () => {
  const fixed = env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '');
  if (fixed) return fixed.replace(/\/+$/, '').replace(/\/action$/, '');
  try { return fs.readFileSync(F('tunnel-url.txt'), 'utf8').trim().replace(/\/action\/?$/, ''); } catch { return ''; }
};
const SCRIPTS = [['Kannada', /[ಀ-೿]/], ['Tamil', /[஀-௿]/], ['Telugu', /[ఀ-౿]/], ['Malayalam', /[ഀ-ൿ]/],
  ['Bengali', /[ঀ-৿]/], ['Gujarati', /[઀-૿]/], ['Punjabi', /[਀-੿]/], ['Odia', /[଀-୿]/], ['Hindi', /[ऀ-ॿ]/]];
function detectLanguages(turns) {
  const said = (turns || []).filter((t) => t && t.role === 'user').map((t) => `${t.indic_text || ''} ${t.text || ''}`).join(' ');
  const found = SCRIPTS.filter(([, re]) => re.test(said)).map(([n]) => n);
  const englishOnly = (turns || []).some((t) => t && t.role === 'user' && !t.indic_text && t.en_text);
  if (!found.length && englishOnly) found.push('English');
  return found;
}
function saveCall(p) {
  const turns = Array.isArray(p.interaction_transcript) ? p.interaction_transcript : [];
  const vars = { ...(p.final_agent_variables || {}), ...(p.output_agent_variables || {}) };
  const summaryKey = Object.keys(vars).find((k) => /summary/i.test(k));
  const firstUser = turns.find((t) => t.role === 'user' && (t.en_text || '').trim());
  const meta = (p.webhook_config && p.webhook_config.metadata) || p.metadata || {};
  const phone = digits(p.user_phone_number || meta.student_phone || '');
  const student = loadStudents().find((s) => phone && s.phone.slice(-10) === phone.slice(-10));
  const lead = readJson('leads.json', []).find((l) => (phone && l.phone && l.phone.slice(-10) === phone.slice(-10)));
  const ended = p.end_datetime ? new Date(p.end_datetime) : new Date();
  const call = {
    id: p.interaction_id || p.attempt_id || crypto.randomUUID().slice(0, 8),
    at: ended.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
    ts: ended.getTime(),
    direction: p.deployment_id ? 'Incoming' : 'Outgoing',
    phone, name: meta.student_name || student?.name || lead?.name || '',
    status: p.status || (Number(p.duration) > 0 ? 'connected' : ''),
    duration: Math.round(Number(p.duration) || 0),
    languages: detectLanguages(turns).length ? detectLanguages(turns) : (meta.language ? [meta.language] : []),
    summary: String(summaryKey ? vars[summaryKey] : (firstUser ? `Caller asked: ${firstUser.en_text}` : (p.failure_reason || 'No conversation'))).slice(0, 600),
    transcript: turns.slice(0, 80).map((t) => ({ role: t.role === 'agent' ? 'Agent' : 'Caller', en: String(t.en_text || '').slice(0, 500), indic: String(t.indic_text || '').slice(0, 500) })),
  };
  const calls = readJson('calls.json', []).filter((c) => c.id !== call.id);
  calls.unshift(call);
  writeJson('calls.json', calls.slice(0, 1000));
  record({ action: 'call_ended', input: `${call.direction} call${call.name ? ` with ${call.name}` : ''}`, result: call.summary, caller: call.phone ? `…${call.phone.slice(-4)}` : '' });
  try { afterCall(call, p); } catch (e) { console.log('after-call step failed:', e.message); }
  return call;
}

// ---------- calling list (Sarvam outbound) ----------
const configured = () => Boolean(env.SARVAM_WORKSPACE_KEY && env.SARVAM_ORG_ID && env.SARVAM_WORKSPACE_ID && env.APP_ID && env.CONNECTION_ID && env.AGENT_NUMBER);
const campaign = { running: false, stopRequested: false, current: null };
const loadState = () => readJson('call-status.json', {});

function openingLine(s) {
  const lines = readJson('opening-lines.json', {});
  const k = loadKnowledge();
  const lang = Object.keys(lines).find((l) => l.toLowerCase() === String(s.language).toLowerCase()) || 'English';
  const first = (s.name || '').split(/\s+/)[0] || '';
  return String(lines[lang] || lines.English || 'Hello {name}, this is the admissions team calling about your enquiry. Is this a good time to talk?')
    .replaceAll('{name}', first).replaceAll('{college}', k.college?.short_name || k.college?.name || 'our college').replaceAll('{course}', s.course || 'admission')
    .replace(/\s+/g, ' ').trim();
}

function setStatus(phone, status, note = '') {
  const st = loadState();
  st[phone] = { status, note, at: nowText() };
  writeJson('call-status.json', st);
}

async function callStudent(s) {
  const message = openingLine(s);
  const entry = { action: 'call_student', input: `${s.name} (${s.language})`, caller: `→ …${s.phone.slice(-4)}` };
  if (!configured()) {
    setStatus(s.phone, 'test run', 'Calling not set up yet, nothing was dialled');
    record({ ...entry, result: `TEST RUN (calling not set up): "${message}"` });
    return { ok: true, dryRun: true };
  }
  try {
    const url = `https://apps.sarvam.ai/api/outbounds/v1/orgs/${encodeURIComponent(env.SARVAM_ORG_ID)}/workspaces/${encodeURIComponent(env.SARVAM_WORKSPACE_ID)}/outbounds`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'X-API-Key': env.SARVAM_WORKSPACE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_config: {
          app_id: env.APP_ID,
          app_version: Number(env.APP_VERSION || 1),
          connection_config: { connection_id: env.CONNECTION_ID, agent_phone_number: env.AGENT_NUMBER },
          agent_variables: { opening_line: message },
          app_overrides: { initial_bot_message: message, initial_language_name: s.language || 'English' },
        },
        user_config: { user_phone_number: `+${s.phone}` },
        // Ask Sarvam to post the call summary back to the call log when this call ends.
        ...(tunnelBase() && WEBHOOK_KEY ? { webhook_config: { url: `${tunnelBase()}/webhook/${WEBHOOK_KEY}`, metadata: { hook: WEBHOOK_KEY, student_name: s.name, student_phone: s.phone, language: s.language } } } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.text();
    try { fs.writeFileSync(D('last-outbound.json'), JSON.stringify({ at: new Date().toISOString(), status: res.status, reply: body.slice(0, 2000), keyLength: String(env.SARVAM_WORKSPACE_KEY || '').length, keyStart: String(env.SARVAM_WORKSPACE_KEY || '').slice(0, 3), org: env.SARVAM_ORG_ID, workspace: env.SARVAM_WORKSPACE_ID, app: env.APP_ID, version: env.APP_VERSION, connection: env.CONNECTION_ID, number: env.AGENT_NUMBER }, null, 2)); } catch {}
    if (!res.ok) {
      setStatus(s.phone, 'failed', res.status === 401 || res.status === 403 ? 'Sarvam rejected the API key' : `Sarvam said ${res.status}`);
      record({ ...entry, result: `CALL FAILED ${res.status}: ${body.slice(0, 160)}`, refused: true });
      return { ok: false, status: res.status, body };
    }
    setStatus(s.phone, 'called', message);
    record({ ...entry, result: `Calling in ${s.language}: "${message}"` });
    return { ok: true };
  } catch (e) {
    setStatus(s.phone, 'failed', e.message);
    record({ ...entry, result: `CALL FAILED: ${e.message}`, refused: true });
    return { ok: false, error: e.message };
  }
}

const inHours = () => { const h = new Date().getHours(); return h >= START_HOUR && h < END_HOUR; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runCampaign() {
  if (campaign.running) return 'The calling list is already running.';
  if (!inHours()) return `It is outside calling hours (${START_HOUR}:00 to ${END_HOUR}:00). Use Call now on one student to test.`;
  const st = loadState();
  const queue = loadStudents().filter((s) => !st[s.phone] || st[s.phone].status === 'pending');
  if (!queue.length) return 'Everyone on the list has been called. Press Reset to call them again.';
  campaign.running = true; campaign.stopRequested = false;
  (async () => {
    for (const s of queue) {
      if (campaign.stopRequested || !inHours()) break;
      campaign.current = s.name;
      await callStudent(s);
      for (let i = 0; i < GAP_SECONDS && !campaign.stopRequested; i++) await sleep(1000);
    }
    campaign.running = false; campaign.current = null;
    record({ action: 'calling_list', input: '', result: campaign.stopRequested ? 'Calling list stopped.' : 'Calling list finished.' });
  })();
  return `Calling ${queue.length} student${queue.length > 1 ? 's' : ''}, one every ${GAP_SECONDS} seconds.`;
}

// ---------- auth: Sarvam must send the password ----------
function authorised(req, body) {
  const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || body.token || '';
  return Boolean(TOKEN) && given.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(TOKEN));
}

// ---------- dashboard login (cloud only) ----------
const SESSION = DASH_PW ? crypto.createHmac('sha256', `${TOKEN}:${DASH_PW}`).update('dashboard-session').digest('hex') : '';
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const loggedIn = (req) => !DASH_PW || (cookies(req).adm_session || '') === SESSION;
const loginPage = (error = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F5;font:16px/1.5 "Segoe UI",system-ui,sans-serif;color:#000}
form{background:#fff;border:1px solid #E4E4E4;border-radius:8px;padding:32px;width:min(360px,90vw)}h1{margin:0 0 4px;font-size:22px}p{margin:0 0 20px;color:#5C5C5C;font-size:14px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #CFCFCF;border-radius:8px;font:inherit}button{margin-top:14px;width:100%;padding:10px;border:0;border-radius:99px;background:#000;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.err{color:#B4233C;font-size:14px;margin-top:10px}</style></head><body><form method="post" action="/login"><h1>Admissions voice agent</h1><p>Enter the dashboard password.</p>
<input type="password" name="password" autofocus required aria-label="Password"><button>Sign in</button>${error ? `<div class="err">${error}</div>` : ''}</form></body></html>`;

// ---------- http ----------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const csv = (res, name, rows) => {
  const cols = rows.length ? Object.keys(rows[0]).filter((c) => !['caller', 'id', 'ts'].includes(c)) : ['name'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
  res.end('﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n'));
};
const readBody = async (req, max = 20000) => {
  let raw = ''; for await (const c of req) { raw += c; if (raw.length > max) break; }
  req.rawBody = raw;
  try { const j = raw ? JSON.parse(raw) : {}; return j && typeof j === 'object' && !Array.isArray(j) ? j : { input: j }; }
  catch {
    // form-encoded bodies: action=get_info&input=hostel+fees
    if (/^[\w.-]+=/.test(raw)) { const o = {}; for (const [k, v] of new URLSearchParams(raw)) o[k] = v; return o; }
    return { input: raw };
  }
};
// Saves the last request from Sarvam (without the password) so a wrong format can be diagnosed.
const saveLastRequest = (req, url, body) => {
  try {
    const headers = { ...req.headers }; delete headers.authorization; delete headers.cookie;
    fs.writeFileSync(D('last-request.json'), JSON.stringify({ at: new Date().toISOString(), method: req.method, path: url.pathname, query: url.search, headers, raw: String(req.rawBody || '').slice(0, 4000), parsed: body }, null, 2));
  } catch {}
};
const recent = new Map();
// On start, save the last call Sarvam sent if it never made it into the call log.
try {
  const last = JSON.parse(fs.readFileSync(D('last-webhook.json'), 'utf8'));
  const id = last && (last.interaction_id || last.attempt_id);
  if (id && !readJson('calls.json', []).some((c) => c.id === id)) saveCall(last);
} catch {}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Through the tunnel only POST /action exists. The dashboard is for this laptop only.
  const viaTunnel = Boolean(req.headers['cf-connecting-ip']);

  const hookMatch = url.pathname.replace(/\/+$/, '').match(/^\/webhook(?:\/([\w-]+))?$/);
  if (hookMatch && req.method === 'POST') {
    const body = await readBody(req, 400000);
    try { fs.writeFileSync(D('last-webhook.json'), String(req.rawBody || '').slice(0, 20000)); } catch {}
    // A call is ours if the link carries the key (in the path or ?key=), the key comes back in the metadata, or it's our agent.
    const key = hookMatch[1] || url.searchParams.get('key') || '';
    const meta = (body.webhook_config && body.webhook_config.metadata) || body.metadata || {};
    const ours = Boolean(WEBHOOK_KEY) && (key === WEBHOOK_KEY || meta.hook === WEBHOOK_KEY || (env.APP_ID && body.app_id === env.APP_ID));
    if (!ours) { record({ action: 'call_ended', input: 'webhook', result: 'REFUSED (wrong webhook link)', refused: true }); return json(res, 401, { ok: false }); }
    try { saveCall(body); return json(res, 200, { ok: true }); } catch (e) { record({ action: 'call_ended', input: 'webhook', result: `ERROR ${e.message}`, refused: true }); return json(res, 200, { ok: false }); }
  }
  // Accept /action, /action/, or the bare tunnel address (a URL pasted without /action).
  const isAction = /^\/(action\/?)*$/.test(url.pathname) && (req.method === 'POST' || (req.method === 'GET' && url.searchParams.has('action')));
  if (isAction) {
    const body = req.method === 'POST' ? await readBody(req) : {};
    // Sarvam may send fields in the body, the query string, or nested under a key: accept all three.
    for (const [k, v] of url.searchParams) if (body[k] === undefined) body[k] = v;
    saveLastRequest(req, url, body);
    // Field names typed in Sarvam can carry stray tabs/spaces ("action\t"): clean names and values.
    for (const k of Object.keys(body)) {
      const ck = k.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
      const v = typeof body[k] === 'string' ? body[k].trim() : body[k];
      if (ck !== k) { if (body[ck] === undefined) body[ck] = v; delete body[k]; } else body[k] = v;
    }
    for (const nest of ['parameters', 'params', 'arguments', 'data', 'body', 'args', 'input_params', 'tool_input']) {
      let n = body[nest];
      if (typeof n === 'string' && n.trim().startsWith('{')) { try { n = JSON.parse(n); } catch {} }
      if (n && typeof n === 'object') for (const [k, v] of Object.entries(n)) if (body[k] === undefined || (k === 'input' && typeof body[k] === 'object')) body[k] = v;
    }
    let actionRaw = String(body.action || '').trim().toLowerCase();
    // Safety net: if the action arrives empty, work it out from the input's shape.
    // log_lead = name | course | hot/warm/cold | language | notes ; book_callback = name | when | phone | language | topic
    if (!actionRaw && String(body.input ?? '').trim()) {
      const parts = String(body.input).split('|').map((x) => x.trim());
      if (parts.length < 3) actionRaw = 'get_info';
      else if (/^(hot|warm|cold|high|medium|low)\b/i.test(parts[2] || '')) actionRaw = 'log_lead';
      else actionRaw = 'book_callback';
    }
    const name = ALIASES[actionRaw] || actionRaw;
    const inputRaw = body.input ?? body.query ?? body.text ?? '';
    const callerRaw = String(req.headers['x-caller'] || body.caller || body.user_identifier || '');
    const caller = callerRaw ? callerRaw.slice(0, 10) : '';
    if (!authorised(req, body)) { record({ action: name || '?', input: inputRaw, result: 'REFUSED (wrong password)', refused: true }); return json(res, 401, { result: 'Not authorised.' }); }
    let fn = ACTIONS[name];
    let input = inputRaw;
    // A topic typed into the action box ("scholarships"): treat it as a question.
    if (!fn && name) { fn = ACTIONS.get_info; input = String(inputRaw ?? '').trim() ? inputRaw : (body.action || name); }
    if (!fn) { record({ action: name || '(empty)', input: inputRaw, result: 'Test reached the laptop, but no action was given', caller: 'test' }); return json(res, 200, { ok: true, result: `Connected. Use action get_info, log_lead or book_callback.` }); }
    // Voice agents sometimes fire the same call twice in a burst; answer repeats once.
    const key = `${name}|${norm(input)}`;
    const prev = recent.get(key);
    if (prev && Date.now() - prev.at < 10_000) return json(res, 200, { ok: true, result: prev.result });
    try {
      const result = await fn({ input, caller });
      recent.set(key, { at: Date.now(), result });
      if (recent.size > 300) recent.clear();
      record({ action: name, input, result, caller: caller ? `id ${caller.slice(0, 6)}…` : 'no caller id' });
      return json(res, 200, { ok: true, result });
    } catch (e) {
      record({ action: name, input, result: `ERROR ${e.message}`, refused: true });
      return json(res, 500, { ok: false, result: 'Something went wrong, offer the student a callback.' });
    }
  }
  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
  if (DASH_PW) {
    if (url.pathname === '/login' && req.method === 'POST') {
      const b = await readBody(req, 2000);
      const pw = String(b.password || '');
      const ok = pw.length === DASH_PW.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(DASH_PW));
      if (!ok) { res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(loginPage('That password is not right.')); }
      const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
      res.writeHead(303, { Location: '/', 'Set-Cookie': `adm_session=${SESSION}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}` });
      return res.end();
    }
    if (url.pathname === '/login') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(loginPage()); }
    if (url.pathname === '/logout') { res.writeHead(303, { Location: '/login', 'Set-Cookie': 'adm_session=; Path=/; Max-Age=0' }); return res.end(); }
    if (!loggedIn(req)) {
      if (req.method === 'GET' && url.pathname === '/') { res.writeHead(303, { Location: '/login' }); return res.end(); }
      return json(res, 401, { result: 'Sign in first.' });
    }
  } else if (env.RAILWAY_ENVIRONMENT || env.PUBLIC_URL) {
    // On the internet without a dashboard password: never show student data.
    return json(res, 503, { result: 'Dashboard locked: set DASHBOARD_PASSWORD in the host settings.' });
  } else if (viaTunnel) { record({ action: 'wrong address', input: `${req.method} ${url.pathname}`, result: 'Sarvam called an address that is not /action, check the tool URL', refused: true }); return json(res, 404, { result: 'Not found' }); }

  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/logo') {
    const names = ['logo.svg', 'logo.png', 'logo.jpg', 'logo.jpeg', 'logo.webp'];
    const f = names.map(D).concat(names.map(F)).find((x) => fs.existsSync(x));
    if (!f) return json(res, 404, { result: 'No logo' });
    const type = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[f.split('.').pop()];
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(f));
  }
  if (req.method === 'GET' && url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(F('dashboard.html'), 'utf8')); }
  if (req.method === 'GET' && url.pathname === '/data') {
    const st = loadState();
    const leads = readJson('leads.json', []);
    const callbacks = readJson('callbacks.json', []);
    const k = loadKnowledge();
    return json(res, 200, {
      college: k.college?.name || 'Your college',
      knowledgeReady: (k.topics || []).filter(filled).length,
      configured: configured(), inHours: inHours(), hours: `${START_HOUR}:00–${END_HOUR}:00`,
      campaign: { running: campaign.running, current: campaign.current },
      students: loadStudents().map((s) => ({ ...s, ...(st[s.phone] || { status: 'pending' }), opening: openingLine(s) })),
      leads, callbacks, activity,
      calls: readJson('calls.json', []).slice(0, 200),
      hasLogo: ['logo.svg', 'logo.png', 'logo.jpg', 'logo.jpeg', 'logo.webp'].some((n) => fs.existsSync(D(n)) || fs.existsSync(F(n))),
      cloud: Boolean(DASH_PW),
      webhookUrl: tunnelBase() && WEBHOOK_KEY ? `${tunnelBase()}/webhook/${WEBHOOK_KEY}` : '',
    });
  }
  if (req.method === 'GET' && url.pathname === '/export/leads.csv') return csv(res, 'leads.csv', readJson('leads.json', []));
  if (req.method === 'GET' && url.pathname === '/export/calls.csv') return csv(res, 'calls.csv', readJson('calls.json', []).map(({ transcript, languages, ...c }) => ({ ...c, languages: (languages || []).join(' / ') })));
  if (req.method === 'GET' && url.pathname === '/export/callbacks.csv') return csv(res, 'callbacks.csv', readJson('callbacks.json', []));
  if (req.method === 'POST') {
    // Only the dashboard (which sends JSON) may use these; stops other web pages poking localhost.
    if (!String(req.headers['content-type'] || '').includes('application/json')) return json(res, 415, { result: 'JSON only' });
    const b = await readBody(req, 5000);
    if (url.pathname === '/campaign/start') return json(res, 200, { result: await runCampaign() });
    if (url.pathname === '/campaign/stop') { campaign.stopRequested = true; return json(res, 200, { result: 'Stopping after the current call.' }); }
    if (url.pathname === '/campaign/reset') { writeJson('call-status.json', {}); return json(res, 200, { result: 'Everyone is back to pending.' }); }
    if (url.pathname === '/campaign/call') {
      const s = loadStudents().find((x) => x.phone === digits(b.phone));
      if (!s) return json(res, 404, { result: 'That number is not on the calling list.' });
      const r = await callStudent(s);
      return json(res, 200, { result: r.dryRun ? `Test run only: calling isn't set up yet. ${s.name} would hear: "${openingLine(s)}"` : r.ok ? `Calling ${s.name} now.` : 'The call failed, see the activity feed.' });
    }
    if (url.pathname === '/students/add') return json(res, 200, { result: addStudent(b) });
    if (url.pathname === '/students/remove') { saveStudents(loadStudents().filter((x) => x.phone !== digits(b.phone))); return json(res, 200, { result: 'Removed from the calling list.' }); }
    if (url.pathname === '/callbacks/done') {
      const list = readJson('callbacks.json', []);
      const c = list.find((x) => x.id === b.id); if (c) c.done = !c.done;
      writeJson('callbacks.json', list); return json(res, 200, { result: 'ok' });
    }
    if (url.pathname === '/test/action') { // dashboard "try a question" box, no password needed on this laptop
      const name = ALIASES[b.action] || b.action;
      const fn = ACTIONS[name]; if (!fn) return json(res, 400, { result: 'Unknown action' });
      const result = await fn({ input: b.input, caller: 'dashboard' });
      record({ action: name, input: b.input, result, caller: 'dashboard test' });
      return json(res, 200, { result });
    }
  }
  return json(res, 404, { result: 'Not found' });
}).listen(PORT, () => {
  console.log(`Admissions server on port ${PORT}  data=${DATA_DIR}  login=${DASH_PW ? 'on' : 'off (laptop mode)'}  password=${TOKEN ? 'set' : 'MISSING'}  calling=${configured() ? 'ready' : 'test run (not set up)'}  knowledge topics=${(loadKnowledge().topics || []).filter(filled).length}`);
});
