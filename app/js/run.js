// Running plans, interval segments, timer maths and the cue audio track. Pure: no DOM, no storage.
const pad = (n) => String(n).padStart(2, '0');
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const x = new Date(y, m - 1, d + n);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

const WARMUP_S = 5 * 60;
const COOLDOWN_S = 5 * 60;

// ---------- programmes ----------
// A session is { label, parts: [{ kind, secs }], note?, race? }. Every session is wrapped in a
// 5-minute warm-up walk and a 5-minute cool-down walk when it is loaded into the timer.
const part = (kind) => (min) => ({ kind, secs: Math.round(min * 60) });
const run = part('run'), walk = part('walk'), hard = part('hard'), jog = part('jog'), tempo = part('tempo');
const times = (n, ...ps) => Array.from({ length: n }, () => ps).flat();
const dropTrailingRecovery = (ps) => (ps.length && ['walk', 'jog'].includes(ps.at(-1).kind) ? ps.slice(0, -1) : ps);
const mins = (m) => (m === 1.5 ? '1½' : m === 2.5 ? '2½' : String(m));

const sess = (label, parts, extra = {}) => ({ label, parts: dropTrailingRecovery(parts), ...extra });
const easy = (m) => sess(`Easy run, ${m} min`, [run(m)]);
const long = (m) => sess(`Long run, ${m} min at an easy pace`, [run(m)], { note: 'Slow enough to talk in full sentences.' });
const intervals = (n, h, j) => sess(`Easy 10 min, ${n} × (hard ${mins(h)} min, jog ${mins(j)} min), easy 10 min`, [run(10), ...dropTrailingRecovery(times(n, hard(h), jog(j))), run(10)],
  { note: '"Hard" means a pace you could hold for about 10 minutes, not a sprint.' });
const tempoRun = (m) => sess(`Easy 10 min, tempo ${m} min, easy 10 min`, [run(10), tempo(m), run(10)],
  { note: 'Tempo is comfortably hard: you can speak a few words, not sentences.' });
const race = (dist, guideMin, note) => sess(`Race day: ${dist}`, [run(guideMin)], { race: true, note });

function couchTo5k() {
  const w = (label, parts) => [sess(label, parts), sess(label, parts), sess(label, parts)];
  return [
    ...w('8 × (run 1 min, walk 1½ min)', times(8, run(1), walk(1.5))),
    ...w('6 × (run 1½ min, walk 2 min)', times(6, run(1.5), walk(2))),
    ...w('2 × (run 1½, walk 1½, run 3, walk 3 min)', times(2, run(1.5), walk(1.5), run(3), walk(3))),
    ...w('Run 3, walk 1½, run 5, walk 2½, run 3, walk 1½, run 5 min', [run(3), walk(1.5), run(5), walk(2.5), run(3), walk(1.5), run(5)]),
    sess('Run 5, walk 3, run 5, walk 3, run 5 min', [run(5), walk(3), run(5), walk(3), run(5)]),
    sess('Run 8, walk 5, run 8 min', [run(8), walk(5), run(8)]),
    sess('Run 20 min without stopping', [run(20)], { note: 'Your first long run. Go as slowly as you need to keep running.' }),
    sess('Run 5, walk 3, run 8, walk 3, run 5 min', [run(5), walk(3), run(8), walk(3), run(5)]),
    sess('Run 10, walk 3, run 10 min', [run(10), walk(3), run(10)]),
    sess('Run 22 min', [run(22)]),
    ...w('Run 25 min', [run(25)]),
    ...w('Run 28 min', [run(28)]),
    sess('Run 30 min', [run(30)]), sess('Run 30 min', [run(30)]),
    sess('Run 30 min: graduation run', [run(30)], { race: true, note: 'Many new runners cover about 4–5 km in 30 minutes. If you are short of 5 km, keep running until you get there.' }),
  ];
}

function build(weeks) { return weeks.flat(); }

export const RUN_PLANS = {
  c25k: {
    id: 'c25k', name: 'Couch to 5K', weeks: 9, perWeek: 3, dayOffsets: [0, 2, 4],
    who: 'New to running, or starting again.',
    goal: 'Run for 30 minutes without stopping, about 5 km, in 9 weeks.',
    sessions: couchTo5k(),
  },
  tenK: {
    id: 'tenK', name: '5K to 10K', weeks: 8, perWeek: 3, dayOffsets: [0, 2, 5],
    who: 'You can run 5 km, or 30 minutes, without stopping.',
    goal: 'Run 10 km in 8 weeks.',
    sessions: build([
      [easy(30), intervals(5, 2, 2), long(40)],
      [easy(30), tempoRun(10), long(45)],
      [easy(35), intervals(6, 2, 2), long(50)],
      [easy(30), tempoRun(12), long(45)],
      [easy(35), intervals(5, 3, 2), long(55)],
      [easy(40), tempoRun(15), long(60)],
      [easy(35), intervals(6, 3, 2), long(65)],
      [easy(30), easy(20), race('10 km', 70, 'Most people take 50–75 minutes. Keep going until you reach 10 km.')],
    ]),
  },
  half: {
    id: 'half', name: 'Half marathon', weeks: 12, perWeek: 4, dayOffsets: [0, 2, 4, 6],
    who: 'You can run 10 km and have been running three times a week.',
    goal: 'Run a half marathon (21.1 km) in 12 weeks.',
    sessions: build([
      [easy(30), intervals(5, 3, 2), easy(30), long(60)],
      [easy(30), tempoRun(15), easy(30), long(65)],
      [easy(35), intervals(6, 3, 2), easy(35), long(70)],
      [easy(30), tempoRun(15), easy(30), long(60)],
      [easy(40), intervals(5, 4, 2), easy(35), long(80)],
      [easy(40), tempoRun(20), easy(40), long(85)],
      [easy(40), intervals(6, 4, 2), easy(40), long(90)],
      [easy(45), tempoRun(25), easy(40), long(100)],
      [easy(35), intervals(5, 3, 2), easy(35), long(80)],
      [easy(45), tempoRun(25), easy(45), long(110)],
      [easy(35), intervals(4, 3, 2), easy(35), long(75)],
      [easy(25), tempoRun(10), easy(20), race('half marathon (21.1 km)', 150, 'Most people take 1h 50m to 2h 45m. Start slower than feels necessary.')],
    ]),
  },
  marathon: {
    id: 'marathon', name: 'Marathon', weeks: 16, perWeek: 4, dayOffsets: [0, 2, 4, 6],
    who: 'You can run a half marathon and have run four times a week for a few months.',
    goal: 'Run a marathon (42.2 km) in 16 weeks.',
    sessions: build([
      [easy(35), intervals(5, 4, 2), easy(35), long(75)],
      [easy(40), tempoRun(20), easy(40), long(85)],
      [easy(40), intervals(6, 4, 2), easy(40), long(95)],
      [easy(45), tempoRun(25), easy(45), long(105)],
      [easy(35), intervals(5, 3, 2), easy(35), long(80)],
      [easy(45), tempoRun(25), easy(45), long(115)],
      [easy(50), intervals(6, 5, 2), easy(45), long(125)],
      [easy(50), tempoRun(30), easy(50), long(140)],
      [easy(40), intervals(5, 4, 2), easy(40), long(100)],
      [easy(50), tempoRun(30), easy(50), long(150)],
      [easy(55), intervals(6, 5, 2), easy(50), long(165)],
      [easy(45), tempoRun(25), easy(45), long(120)],
      [easy(55), tempoRun(35), easy(50), long(180)],
      [easy(45), intervals(5, 4, 2), easy(45), long(130)],
      [easy(40), tempoRun(20), easy(35), long(90)],
      [easy(30), tempoRun(10), easy(20), race('marathon (42.2 km)', 300, 'Most people take 4 to 5½ hours. Start slowly, and eat and drink as you practised on long runs.')],
    ]),
  },
};

export const sessionWeek = (plan, i) => Math.floor(i / plan.perWeek) + 1;
export const sessionDay = (plan, i) => (i % plan.perWeek) + 1;
export const sessionTitle = (plan, i) => `Week ${sessionWeek(plan, i)} · Run ${sessionDay(plan, i)}`;
export const sessionDate = (plan, startDate, i) => addDays(startDate, Math.floor(i / plan.perWeek) * 7 + plan.dayOffsets[i % plan.perWeek]);
/** The plan session scheduled on `date`, or -1 for a rest day. */
export function sessionOnDate(plan, startDate, date) {
  for (let i = 0; i < plan.sessions.length; i++) if (sessionDate(plan, startDate, i) === date) return i;
  return -1;
}
export const sessionSummary = (sess) => sess.label;

/** Segments: [{ kind, secs }] with the warm-up and cool-down walks added. */
export function sessionSegments(sess) {
  return [{ kind: 'warmup', secs: WARMUP_S }, ...sess.parts.map((p) => ({ ...p })), { kind: 'cooldown', secs: COOLDOWN_S }];
}

/** Custom intervals. All values in seconds except rounds. Zero-length parts are left out. */
export function intervalSegments({ warmup = 0, work, rest = 0, rounds, cooldown = 0 }) {
  const segs = [];
  if (warmup > 0) segs.push({ kind: 'warmup', secs: warmup });
  for (let r = 0; r < rounds; r++) {
    segs.push({ kind: 'work', secs: work });
    if (rest > 0 && r < rounds - 1) segs.push({ kind: 'rest', secs: rest });
  }
  if (cooldown > 0) segs.push({ kind: 'cooldown', secs: cooldown });
  return segs;
}

export const totalSecs = (segs) => segs.reduce((t, x) => t + x.secs, 0);
export const activeSecs = (segs, upTo = Infinity) => {
  let t = 0, acc = 0;
  for (const x of segs) {
    const take = Math.max(0, Math.min(x.secs, upTo - t));
    if (isEffort(x.kind) || x.kind === 'jog') acc += take;
    t += x.secs;
  }
  return acc;
};

/** Where a workout is after `elapsed` seconds. */
export function timerPosition(segs, elapsed) {
  const total = totalSecs(segs);
  const e = Math.max(0, elapsed);
  if (e >= total) return { done: true, index: segs.length - 1, segLeft: 0, segElapsed: segs.at(-1)?.secs ?? 0, totalLeft: 0, total };
  let t = 0;
  for (let i = 0; i < segs.length; i++) {
    if (e < t + segs[i].secs) return { done: false, index: i, segElapsed: e - t, segLeft: t + segs[i].secs - e, totalLeft: total - e, total };
    t += segs[i].secs;
  }
  return { done: true, index: segs.length - 1, segLeft: 0, segElapsed: 0, totalLeft: 0, total };
}

/** Seconds elapsed in a stored workout { startedAt, pausedAt, pausedMs }. */
export const workoutElapsed = (w, now) => ((w.pausedAt ?? now) - w.startedAt - (w.pausedMs || 0)) / 1000;

/** Index of the first plan session without a completed run, or the session count when all are done. */
export function nextSessionIndex(planId, runs) {
  const done = new Set(runs.filter((r) => r.completed && r.planId === planId).map((r) => r.sessionIdx));
  const n = RUN_PLANS[planId]?.sessions.length ?? 0;
  for (let i = 0; i < n; i++) if (!done.has(i)) return i;
  return n;
}

export const KIND_LABEL = {
  warmup: 'Warm-up walk', run: 'Run', walk: 'Walk', hard: 'Hard', jog: 'Easy jog', tempo: 'Tempo',
  work: 'Work', rest: 'Rest', cooldown: 'Cool-down walk',
};
const EFFORT = new Set(['run', 'hard', 'tempo', 'work']);
export const isEffort = (k) => EFFORT.has(k);

export function fmtSecs(secs) {
  const t = Math.max(0, Math.ceil(secs));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60;
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
}
export function speakSecs(secs) {
  const t = Math.round(secs);
  if (t < 60) return `${t} seconds`;
  const m = Math.floor(t / 60), x = t % 60;
  return `${m} minute${m === 1 ? '' : 's'}${x ? ` ${x} seconds` : ''}`;
}

// ---------- cue audio ----------
// A WAV of the whole workout: silence with beeps at every change. Played as media it keeps sounding
// with the screen off. Rising beeps = start running/working, two low beeps = walk/rest, ticks = 3-2-1.
export const CUE_RATE = 8000;
export function cueEvents(segs) {
  const ev = [];
  let t = 0;
  segs.forEach((seg, i) => {
    if (i > 0) ev.push({ at: t, cue: isEffort(seg.kind) ? 'effort' : 'easy' });
    else ev.push({ at: t, cue: 'start' });
    t += seg.secs;
    if (seg.secs >= 10) for (const k of [3, 2, 1]) ev.push({ at: t - k, cue: 'tick' });
  });
  ev.push({ at: t, cue: 'finish' });
  return ev;
}
export const CUE_TONES = {
  tick: [[1000, 0, 0.06]],
  effort: [[660, 0, 0.14], [880, 0.18, 0.14], [1175, 0.36, 0.22]],
  easy: [[523, 0, 0.3], [392, 0.4, 0.45]],
  start: [[880, 0, 0.2], [880, 0.3, 0.2]],
  finish: [[523, 0, 0.18], [659, 0.2, 0.18], [784, 0.4, 0.18], [1047, 0.6, 0.6]],
};
export function cueWav(segs, rate = CUE_RATE) {
  const secs = totalSecs(segs) + 2;
  const n = Math.ceil(secs * rate);
  const buf = new Uint8Array(44 + n);
  const dv = new DataView(buf.buffer);
  const str = (o, x) => { for (let i = 0; i < x.length; i++) buf[o + i] = x.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  str(36, 'data'); dv.setUint32(40, n, true);
  buf.fill(128, 44);
  for (const e of cueEvents(segs)) {
    for (const [f, off, dur] of CUE_TONES[e.cue]) {
      const s0 = Math.round((e.at + off) * rate), len = Math.round(dur * rate);
      for (let i = 0; i < len && s0 + i < n; i++) {
        const env = Math.min(1, i / (rate * 0.005), (len - i) / (rate * 0.01)); // soft edges, no clicks
        buf[44 + s0 + i] = 128 + Math.round(100 * env * Math.sin((2 * Math.PI * f * i) / rate));
      }
    }
  }
  return buf;
}

// ---------- validation for import ----------
export function validateRuns(runs, err, now) {
  const ids = new Set();
  runs.forEach((r, i) => {
    const at = `Run ${i + 1}`;
    if (!r || typeof r.id !== 'string' || !r.id) return err(`${at}: missing id.`);
    if (ids.has(r.id)) err(`${at}: duplicate id.`);
    ids.add(r.id);
    if (!Number.isInteger(r.startedAt) || !Number.isInteger(r.endedAt) || r.endedAt < r.startedAt) err(`${at}: bad times.`);
    if (r.endedAt > now + 5 * 60_000) err(`${at}: end is in the future.`);
    if (typeof r.title !== 'string' || r.title.length > 120) err(`${at}: bad title.`);
    if (!(r.planId === null || r.planId in RUN_PLANS)) err(`${at}: unknown plan.`);
    if (!(r.sessionIdx === null || (Number.isInteger(r.sessionIdx) && r.sessionIdx >= 0 && r.sessionIdx < 50))) err(`${at}: bad session.`);
    if (typeof r.completed !== 'boolean') err(`${at}: bad completed flag.`);
    if (!(typeof r.activeSecs === 'number' && r.activeSecs >= 0 && r.activeSecs < 86400)) err(`${at}: bad duration.`);
  });
}
export const cleanRun = (r) => ({ id: r.id, startedAt: r.startedAt, endedAt: r.endedAt, title: r.title, planId: r.planId, sessionIdx: r.sessionIdx, completed: r.completed, activeSecs: r.activeSecs });

export function normalizeRunPlan(p) {
  if (!p || !(p.planId in RUN_PLANS) || typeof p.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.startDate)) return null;
  return { planId: p.planId, startDate: p.startDate };
}
export function normalizeRunPrefs(p) {
  return {
    cueMode: p?.cueMode === 'audio' ? 'audio' : 'screen',
    voice: p?.voice !== false,
    custom: {
      warmup: clampInt(p?.custom?.warmup, 0, 1800, 300),
      work: clampInt(p?.custom?.work, 5, 3600, 60),
      rest: clampInt(p?.custom?.rest, 0, 3600, 90),
      rounds: clampInt(p?.custom?.rounds, 1, 50, 8),
      cooldown: clampInt(p?.custom?.cooldown, 0, 1800, 300),
    },
  };
}
function clampInt(v, lo, hi, dflt) {
  return Number.isInteger(v) && v >= lo && v <= hi ? v : dflt;
}
