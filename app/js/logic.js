// Pure functions: schedule maths, stats, units, formatting, import validation.
// No DOM and no storage here, so everything can be unit-tested in Node.
import { validateRuns, cleanRun, normalizeRunPlan, normalizeRunPrefs } from './run.js';

export const APP_VERSION = 8;
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const SCHEMA_VERSION = 2; // 2 added runs, runPlan and runPrefs
export const KG_PER_LB = 0.45359237;
export const MEAL_TYPES = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'];
export const PRESETS = [
  { label: '13:11', hours: 13 },
  { label: '14:10', hours: 14 },
  { label: '16:8', hours: 16 },
  { label: '18:6', hours: 18 },
  { label: '20:4', hours: 20 },
  { label: 'OMAD', hours: 23 },
];

export const DEFAULT_SETTINGS = Object.freeze({
  fastHours: 16,
  eatWindowStart: '12:00',
  waterGoalMl: 2000,
  glassMl: 250,
  unit: 'kg',
  goalWeightKg: null,
  remindFastEnd: true,
  remindFastStart: false,
});

// ---------- dates ----------
export const pad = (n) => String(n).padStart(2, '0');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function parseLocalDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(dateStr, n) {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + n);
  return localDate(d.getTime());
}
export function parseHM(s) {
  const [h, m] = s.split(':').map(Number);
  return { h, m };
}
/** 'YYYY-MM-DDTHH:mm' for <input type=datetime-local> */
export function toLocalInput(ms) {
  const d = new Date(ms);
  return `${localDate(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(s) {
  if (!s) return NaN;
  const [date, time] = s.split('T');
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = (time || '00:00').split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi).getTime();
}

// ---------- schedule ----------
/** The eating window that opens on local date `dateStr`. Wall-clock maths, so DST-safe. */
export function windowOn(dateStr, s) {
  const { h, m } = parseHM(s.eatWindowStart);
  const d = parseLocalDate(dateStr);
  const Y = d.getFullYear(), M = d.getMonth(), D = d.getDate();
  const open = new Date(Y, M, D, h, m).getTime();
  const close = new Date(Y, M, D, h, m + (24 - s.fastHours) * 60).getTime();
  return { open, close };
}

/**
 * Where `now` sits in the plan, ignoring any running fast.
 *  eating: { phase, open, close }
 *  due:    { phase, lastClose, nextOpen }   (fast should be running)
 */
export function scheduleState(now, s) {
  const today = localDate(now);
  const days = [-2, -1, 0, 1].map((n) => addDays(today, n));
  let lastClose = null, nextOpen = null;
  for (const ds of days) {
    const w = windowOn(ds, s);
    if (now >= w.open && now < w.close) return { phase: 'eating', open: w.open, close: w.close };
    if (w.close <= now && (lastClose === null || w.close > lastClose)) lastClose = w.close;
    if (w.open > now && (nextOpen === null || w.open < nextOpen)) nextOpen = w.open;
  }
  return { phase: 'due', lastClose, nextOpen };
}

/** Eating-window segments on a 0..1 midnight-to-midnight bar. May wrap past midnight. */
export function dayBarSegments(s) {
  const { h, m } = parseHM(s.eatWindowStart);
  const start = h + m / 60;
  const end = start + (24 - s.fastHours);
  if (end <= 24) return [[start / 24, end / 24]];
  return [[start / 24, 1], [0, (end - 24) / 24]];
}

export function planSummary(s, fmtTime) {
  const { h, m } = parseHM(s.eatWindowStart);
  const open = new Date(2000, 0, 1, h, m);
  const close = new Date(2000, 0, 1, h, m + (24 - s.fastHours) * 60);
  const a = fmtTime(open.getTime()), b = fmtTime(close.getTime());
  return `Eat ${a} – ${b}, fast ${b} – ${a} (${s.fastHours}h)`;
}

/** After a slip at `at`: eat until the next scheduled eating-window close, when the next fast is due. */
export function slipEatingUntil(at, s) {
  const st = scheduleState(at, s);
  return st.phase === 'eating' ? st.close : windowOn(localDate(st.nextOpen), s).close;
}

/** The single reminder that should be pending, or null. `slip` is { at, until } after "I slipped". */
export function nextReminder(now, s, active, slip = null) {
  if (!active && slip && slip.until > now) return s.remindFastStart ? { kind: 'fastStart', at: slip.until } : null;
  if (active) {
    if (!s.remindFastEnd) return null;
    return { kind: 'fastEnd', at: active.startAt + active.goalHours * HOUR, goalHours: active.goalHours };
  }
  if (!s.remindFastStart) return null;
  const st = scheduleState(now, s);
  const at = st.phase === 'eating' ? st.close : windowOn(localDate(st.nextOpen), s).close;
  return { kind: 'fastStart', at };
}

export function defaultMealType(ms) {
  const d = new Date(ms);
  const t = d.getHours() + d.getMinutes() / 60;
  if (t >= 4.5 && t < 10.5) return 'Breakfast';
  if (t >= 10.5 && t < 15) return 'Lunch';
  if (t >= 17 && t < 21.5) return 'Dinner';
  return 'Snack';
}

// ---------- fast stats ----------
export const fastDuration = (f) => f.endAt - f.startAt;
export const metGoal = (f) => fastDuration(f) >= f.goalHours * HOUR;

/** Consecutive days ending a goal-met fast, counting today or starting from yesterday. */
export function goalStreak(fasts, now) {
  const met = new Set(fasts.filter(metGoal).map((f) => localDate(f.endAt)));
  let d = localDate(now);
  if (!met.has(d)) d = addDays(d, -1);
  let n = 0;
  while (met.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

export function fastStats(fasts, now) {
  const sorted = [...fasts].sort((a, b) => b.endAt - a.endAt);
  const last7 = sorted.slice(0, 7);
  return {
    count: fasts.length,
    avg7: last7.length ? last7.reduce((t, f) => t + fastDuration(f), 0) / last7.length : null,
    longest: fasts.length ? Math.max(...fasts.map(fastDuration)) : null,
    streak: goalStreak(fasts, now),
  };
}

// ---------- weight ----------
export const kgToUnit = (kg, unit) => (unit === 'lb' ? kg / KG_PER_LB : kg);
export const unitToKg = (v, unit) => (unit === 'lb' ? v * KG_PER_LB : v);
export const round1 = (x) => Math.round(x * 10) / 10;

/** entries: [{localDate, weightKg}] in any order. */
export function weightStats(entries, goalKg) {
  const e = [...entries].sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
  if (!e.length) return { latest: null, change7: null, change30: null, toGoal: null };
  const latest = e[e.length - 1];
  const changeOver = (n) => {
    const cutoff = addDays(latest.localDate, -n);
    let ref = null;
    for (const x of e) if (x.localDate <= cutoff) ref = x;
    return ref ? latest.weightKg - ref.weightKg : null;
  };
  return {
    latest,
    change7: changeOver(7),
    change30: changeOver(30),
    // The change still needed to reach the goal: negative means lose, positive means gain.
    toGoal: goalKg == null ? null : goalKg - latest.weightKg,
  };
}

// ---------- formatting ----------
export function fmtClock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`;
}
export function fmtDur(ms) {
  const m = Math.max(0, Math.round(ms / MIN));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${pad(m % 60)}m` : `${m}m`;
}
export function speakDur(ms) {
  const m = Math.max(0, Math.floor(ms / MIN));
  const h = Math.floor(m / 60), r = m % 60;
  const parts = [];
  if (h) parts.push(`${h} hour${h === 1 ? '' : 's'}`);
  if (r || !h) parts.push(`${r} minute${r === 1 ? '' : 's'}`);
  return parts.join(' ');
}

// ---------- settings + import validation ----------
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isInt = (x) => Number.isInteger(x);

export function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return s;
  if (isInt(raw.fastHours) && raw.fastHours >= 1 && raw.fastHours <= 23) s.fastHours = raw.fastHours;
  if (typeof raw.eatWindowStart === 'string' && HM_RE.test(raw.eatWindowStart)) s.eatWindowStart = raw.eatWindowStart;
  if (isInt(raw.waterGoalMl) && raw.waterGoalMl >= 100 && raw.waterGoalMl <= 10000) s.waterGoalMl = raw.waterGoalMl;
  if (isInt(raw.glassMl) && raw.glassMl >= 50 && raw.glassMl <= 2000) s.glassMl = raw.glassMl;
  if (raw.unit === 'kg' || raw.unit === 'lb') s.unit = raw.unit;
  if (raw.goalWeightKg === null || (isNum(raw.goalWeightKg) && raw.goalWeightKg >= 20 && raw.goalWeightKg <= 400)) s.goalWeightKg = raw.goalWeightKg ?? null;
  if (typeof raw.remindFastEnd === 'boolean') s.remindFastEnd = raw.remindFastEnd;
  if (typeof raw.remindFastStart === 'boolean') s.remindFastStart = raw.remindFastStart;
  return s;
}

/**
 * Validates an export file. Every record must be valid or nothing is imported.
 * Returns { ok, errors, data, counts }.
 */
export function validateImport(obj, now = Date.now()) {
  const errors = [];
  const err = (m) => { if (errors.length < 20) errors.push(m); };
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['Not a Fasting tracker export file.'] };
  if (obj.app !== 'fasting-tracker') err('Missing "app": "fasting-tracker".');
  if (!isInt(obj.schemaVersion) || obj.schemaVersion < 1) err('Missing schema version.');
  else if (obj.schemaVersion > SCHEMA_VERSION) err(`File is from a newer version (schema ${obj.schemaVersion}).`);
  const arr = (k) => (obj[k] === undefined ? [] : Array.isArray(obj[k]) ? obj[k] : (err(`"${k}" must be a list.`), []));
  const fasts = arr('fasts'), meals = arr('meals'), days = arr('days'), runs = arr('runs');
  const slack = 5 * MIN; // tolerate small clock differences between phones

  const fastIds = new Set();
  fasts.forEach((f, i) => {
    const at = `Fast ${i + 1}`;
    if (!f || typeof f.id !== 'string' || !f.id) return err(`${at}: missing id.`);
    if (fastIds.has(f.id)) err(`${at}: duplicate id.`);
    fastIds.add(f.id);
    if (!isInt(f.startAt) || !isInt(f.endAt)) return err(`${at}: bad times.`);
    if (f.endAt <= f.startAt) err(`${at}: end is not after start.`);
    if (f.endAt > now + slack) err(`${at}: end is in the future.`);
    if (!isNum(f.goalHours) || f.goalHours < 1 || f.goalHours > 72) err(`${at}: bad goal hours.`);
  });

  const mealIds = new Set();
  meals.forEach((m, i) => {
    const at = `Meal ${i + 1}`;
    if (!m || typeof m.id !== 'string' || !m.id) return err(`${at}: missing id.`);
    if (mealIds.has(m.id)) err(`${at}: duplicate id.`);
    mealIds.add(m.id);
    if (!isInt(m.eatenAt)) err(`${at}: bad time.`);
    if (typeof m.localDate !== 'string' || !DATE_RE.test(m.localDate)) err(`${at}: bad date.`);
    if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 120) err(`${at}: name must be 1–120 characters.`);
    if (!MEAL_TYPES.includes(m.type)) err(`${at}: unknown meal type.`);
    if (!(m.kcal === null || m.kcal === undefined || (isNum(m.kcal) && m.kcal >= 0 && m.kcal <= 20000))) err(`${at}: bad calories.`);
    if (!(m.note === undefined || (typeof m.note === 'string' && m.note.length <= 200))) err(`${at}: note over 200 characters.`);
  });

  const dates = new Set();
  days.forEach((d, i) => {
    const at = `Day ${i + 1}`;
    if (!d || typeof d.localDate !== 'string' || !DATE_RE.test(d.localDate)) return err(`${at}: bad date.`);
    if (dates.has(d.localDate)) err(`${at}: duplicate date.`);
    dates.add(d.localDate);
    if (!isInt(d.waterMl) || d.waterMl < 0 || d.waterMl > 50000) err(`${at}: bad water amount.`);
    if (!(d.weightKg === null || d.weightKg === undefined || (isNum(d.weightKg) && d.weightKg >= 10 && d.weightKg <= 500))) err(`${at}: bad weight.`);
  });

  let activeFast = null;
  if (obj.activeFast != null) {
    const a = obj.activeFast;
    if (!isInt(a.startAt) || a.startAt > now + slack || !isNum(a.goalHours) || a.goalHours < 1 || a.goalHours > 72) err('Running fast: bad values.');
    else activeFast = { startAt: a.startAt, goalHours: a.goalHours };
  }

  validateRuns(runs, err, now);

  if (errors.length) return { ok: false, errors };
  const data = {
    settings: normalizeSettings(obj.settings),
    activeFast,
    fasts: fasts.map((f) => ({ id: f.id, startAt: f.startAt, endAt: f.endAt, goalHours: f.goalHours })),
    meals: meals.map((m) => ({ id: m.id, eatenAt: m.eatenAt, localDate: m.localDate, name: m.name.trim(), type: m.type, kcal: m.kcal ?? null, note: m.note ?? '' })),
    days: days.map((d) => ({ localDate: d.localDate, waterMl: d.waterMl, weightKg: d.weightKg ?? null })),
    runs: runs.map(cleanRun),
    runPlan: normalizeRunPlan(obj.runPlan),
    runPrefs: normalizeRunPrefs(obj.runPrefs),
  };
  return {
    ok: true,
    errors: [],
    data,
    counts: {
      fasts: data.fasts.length,
      meals: data.meals.length,
      weighIns: data.days.filter((d) => d.weightKg != null).length,
      waterDays: data.days.filter((d) => d.waterMl > 0).length,
      runs: data.runs.length,
    },
  };
}

// ---------- calendar (.ics) ----------
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsLocal = (ms) => { const d = new Date(ms); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`; };

/** A calendar event with an alarm, so the phone's calendar can remind even when the app is closed. */
export function makeIcs({ uid, start, title, body, daily = false, now = Date.now() }) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fasting tracker//EN', 'BEGIN:VEVENT',
    `UID:${uid}`, `DTSTAMP:${icsTime(now)}`,
    daily ? `DTSTART:${icsLocal(start)}` : `DTSTART:${icsTime(start)}`,
    'DURATION:PT5M',
    ...(daily ? ['RRULE:FREQ=DAILY'] : []),
    `SUMMARY:${title}`, `DESCRIPTION:${body}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:PT0M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

// ---------- metabolic stages ----------
// Typical timings for adults without diabetes, counted from the last meal. They vary with what was
// eaten, activity and fasting experience. `evidence` says how firm each one is.
export const EVIDENCE = {
  strong: 'Well established',
  typical: 'Typical, varies a lot',
  weak: 'Uncertain in humans',
};
export const METABOLIC_STAGES = [
  {
    id: 'rising', fromH: 0, name: 'Blood sugar rising', evidence: 'strong',
    detail: 'Your meal is being digested. Blood sugar usually peaks about an hour after eating, and insulin rises to move that sugar into your cells.',
  },
  {
    id: 'falling', fromH: 1, name: 'Blood sugar falling', evidence: 'strong',
    detail: 'Insulin is bringing blood sugar back down. In people without diabetes it is usually back to its starting level within 2–3 hours, sometimes dipping a little below.',
  },
  {
    id: 'steady', fromH: 3, name: 'Blood sugar steady', evidence: 'strong',
    detail: 'Digestion is mostly done and insulin is low. Your liver releases stored sugar (glycogen) to keep blood sugar normal, and your body starts using more fat.',
  },
  {
    id: 'fat', fromH: 10, name: 'Fat burning', evidence: 'typical',
    detail: 'Liver glycogen is running low (estimates range from about 10 to 24 hours), so a growing share of your energy comes from stored fat.',
  },
  {
    id: 'ketosis', fromH: 16, name: 'Ketosis', evidence: 'typical',
    detail: 'Your liver turns fat into ketones for fuel. Small amounts usually appear in the blood after 12–16 hours and keep rising the longer you fast.',
  },
  {
    id: 'autophagy', fromH: 24, name: 'Autophagy (possible)', evidence: 'weak',
    detail: 'Autophagy is how cells break down and recycle their own parts. In animals, fasting for 24–72 hours increases it. In people, it is not known when or whether it rises; some estimates say 2–4 days.',
  },
];

/** Stage for a time since the last meal. Returns { index, stage, next, msToNext } (next is null for the last stage). */
export function metabolicStage(elapsedMs) {
  const h = Math.max(0, elapsedMs) / HOUR;
  let index = 0;
  for (let i = 0; i < METABOLIC_STAGES.length; i++) if (h >= METABOLIC_STAGES[i].fromH) index = i;
  const stage = METABOLIC_STAGES[index];
  const next = METABOLIC_STAGES[index + 1] || null;
  return { index, stage, next, msToNext: next ? next.fromH * HOUR - Math.max(0, elapsedMs) : null };
}

/** Body status is counted from the later of the fast's start and the last meal before now.
 *  Drinks count only if they have calories. Returns epoch ms or null when there is nothing to count from. */
export function metabolicClockStart(now, active, meals, slipAt = null) {
  let last = slipAt !== null && slipAt <= now ? slipAt : null;
  for (const m of meals) {
    if (m.eatenAt > now) continue;
    if (m.type === 'Drink' && !(m.kcal > 0)) continue;
    if (last === null || m.eatenAt > last) last = m.eatenAt;
  }
  if (active) return last !== null && last > active.startAt ? last : active.startAt;
  return last;
}
