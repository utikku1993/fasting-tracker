import * as L from './logic.js';
import * as DB from './db.js';

const { HOUR, MIN } = L;
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- formatting (system locale, system 12/24h) ----------
const tf = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const hf = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
const df = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const dfy = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const nf0 = new Intl.NumberFormat();
const nf1 = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtTime = (ms) => tf.format(ms);
const fmtDay = (ds) => {
  const today = L.localDate(Date.now());
  if (ds === today) return 'Today';
  if (ds === L.addDays(today, -1)) return 'Yesterday';
  return df.format(L.parseLocalDate(ds));
};
const fmtWhen = (ms) => `${fmtDay(L.localDate(ms))} ${fmtTime(ms)}`;
const unit = () => S.settings.unit;
const fmtW = (kg) => `${nf1.format(L.round1(L.kgToUnit(kg, unit())))} ${unit()}`;
const fmtWDelta = (kg) => {
  if (kg == null) return '—';
  const v = L.round1(L.kgToUnit(kg, unit()));
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${nf1.format(Math.abs(v))} ${unit()}`;
};
const wInputValue = (kg) => (kg == null ? '' : String(L.round1(L.kgToUnit(kg, unit()))));

// ---------- state ----------
const S = {
  tab: 'today',
  settings: { ...L.DEFAULT_SETTINGS },
  active: null,
  fasts: [],
  meals: [],
  days: new Map(),
  lastExportAt: null,
  dayLogDate: L.localDate(Date.now()),
  histLimit: 50,
  renderedDay: null,
};

async function load() {
  const d = await DB.loadAll();
  S.settings = L.normalizeSettings(d.settings);
  S.active = d.activeFast;
  S.fasts = d.fasts;
  S.meals = d.meals;
  S.days = new Map(d.days.map((x) => [x.localDate, x]));
  S.lastExportAt = d.lastExportAt;
}

const dayRec = (ds) => S.days.get(ds) || { localDate: ds, waterMl: 0, weightKg: null };
const weighIns = () => [...S.days.values()].filter((d) => d.weightKg != null).sort((a, b) => (a.localDate < b.localDate ? -1 : 1));
const mealsOn = (ds) => S.meals.filter((m) => m.localDate === ds).sort((a, b) => a.eatenAt - b.eatenAt);

// ---------- writes (each one a single IndexedDB transaction) ----------
// Memory is updated before the write so quick repeated taps build on each other.
// IndexedDB commits transactions on the same store in the order they were created.
async function persistDay(day) {
  if (!day.waterMl && day.weightKg == null) {
    S.days.delete(day.localDate);
    await DB.write(['days'], (s) => s.days.delete(day.localDate));
  } else {
    S.days.set(day.localDate, day);
    await DB.write(['days'], (s) => s.days.put(day));
  }
}
const setWater = (ds, ml) => persistDay({ ...dayRec(ds), waterMl: Math.max(0, Math.round(ml)) });
const setWeight = (ds, kg) => persistDay({ ...dayRec(ds), weightKg: kg == null ? null : Math.round(kg * 1000) / 1000 });

async function saveFast(f) {
  await DB.write(['fasts'], (s) => s.fasts.put(f));
  S.fasts = S.fasts.filter((x) => x.id !== f.id).concat(f);
}
async function deleteFast(id) {
  await DB.write(['fasts'], (s) => s.fasts.delete(id));
  S.fasts = S.fasts.filter((x) => x.id !== id);
}
async function deleteMeal(id) {
  await DB.write(['meals'], (s) => s.meals.delete(id));
  S.meals = S.meals.filter((x) => x.id !== id);
}
async function saveSettings(patch) {
  S.settings = L.normalizeSettings({ ...S.settings, ...patch });
  await DB.kvSet('settings', S.settings);
  armReminder();
}

/** Parses a goal typed in the display unit. Returns kg, null for blank, or NaN if out of range. */
function parseGoalKg(raw) {
  raw = String(raw ?? '').trim();
  if (raw === '') return null;
  const kg = L.unitToKg(Number(raw), unit());
  return kg >= 20 && kg <= 400 ? Math.round(kg * 1000) / 1000 : NaN;
}
async function setGoalWeight(kg) {
  await saveSettings({ goalWeightKg: kg });
  changed(kg == null ? 'Goal weight cleared' : `Goal weight set to ${fmtW(kg)}`);
}

async function startFast(at) {
  if (at > Date.now()) return toast("A fast can't start in the future.");
  S.active = await DB.startFast(at, S.settings.fastHours);
  requestPersistence();
  changed('Fast started');
}
async function endFast(at = Date.now()) {
  const f = await DB.endActiveFast(at);
  S.active = null;
  if (f) S.fasts.push(f);
  changed(f ? `Saved ${L.fmtDur(L.fastDuration(f))} fast${L.metGoal(f) ? ' · goal met' : ''}` : null);
}

function changed(msg) {
  armReminder();
  render();
  if (msg) toast(msg);
}

let persistAsked = false;
function requestPersistence() {
  // Stops the browser evicting data under storage pressure. Chrome grants this silently for installed apps.
  if (persistAsked) return;
  persistAsked = true;
  navigator.storage?.persist?.().catch(() => {});
}

// ---------- toast ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

// ---------- two-tap confirm ----------
function confirmTap(btn) {
  if (btn.classList.contains('armed')) return true;
  const html = btn.innerHTML;
  btn.classList.add('armed');
  btn.textContent = 'Tap again to confirm';
  setTimeout(() => {
    if (btn.isConnected && btn.classList.contains('armed')) { btn.classList.remove('armed'); btn.innerHTML = html; }
  }, 3500);
  return false;
}

// ---------- ring timer ----------
const RING_SW = 100 / 15;
const RING_R = 50 - RING_SW / 2;
const RING_C = 2 * Math.PI * RING_R;

function timerView(now) {
  const a = S.active;
  if (a) {
    const el = now - a.startAt, goal = a.goalHours * HOUR, done = el >= goal;
    return {
      key: 'fasting', p: Math.min(el / goal, 1), color: '#FF5A36',
      label: done ? 'Goal reached' : 'Fasting',
      clock: L.fmtClock(el),
      detail: done ? `+${L.fmtDur(el - goal)} over ${a.goalHours}h goal` : `Goal ${a.goalHours}h · ends ${fmtTime(a.startAt + goal)}`,
      aria: `Fasting, ${L.speakDur(el)} of ${a.goalHours}${done ? ', goal reached' : ''}`,
    };
  }
  const st = L.scheduleState(now, S.settings);
  if (st.phase === 'eating') {
    return {
      key: 'eating', p: (now - st.open) / (st.close - st.open), color: '#FFB199',
      label: 'Eating window', clock: L.fmtClock(st.close - now), detail: `Closes ${fmtTime(st.close)}`,
      aria: `Eating window, ${L.speakDur(st.close - now)} left`,
    };
  }
  const showFrom = now - st.lastClose <= 20 * HOUR;
  return {
    key: `due:${showFrom ? st.lastClose : ''}`, p: (now - st.lastClose) / (st.nextOpen - st.lastClose), color: 'rgba(255,255,255,.7)',
    label: 'Fast due', clock: L.fmtClock(st.nextOpen - now), detail: `Window opens ${fmtTime(st.nextOpen)}`,
    aria: `Fast due. Eating window opens in ${L.speakDur(st.nextOpen - now)}`,
    startFrom: showFrom ? st.lastClose : null,
  };
}

function heroActions(v) {
  if (v.key === 'fasting') {
    return `<button class="primary" data-act="end-fast">End fast</button><button data-act="edit-fast">Edit fast</button>`;
  }
  return `<button class="primary" data-act="start-fast">Start fast</button>` +
    (v.startFrom ? `<button data-act="start-from" data-at="${v.startFrom}">Start from ${fmtTime(v.startFrom)}</button>` : '');
}

let lastActionsKey = null, lastAria = null, lastMetabKey = null;
function tick() {
  const now = Date.now();
  if (L.localDate(now) !== S.renderedDay) return render();
  const v = timerView(now);
  const prog = $('#ring-prog');
  if (!prog) return;
  prog.setAttribute('stroke-dashoffset', String(RING_C * (1 - Math.max(0, Math.min(1, v.p)))));
  prog.setAttribute('stroke', v.color);
  prog.setAttribute('stroke-opacity', v.p > 0.002 ? '1' : '0');
  $('#ring-label').textContent = v.label;
  $('#ring-clock').textContent = v.clock;
  $('#ring-detail').textContent = v.detail;
  if (v.aria !== lastAria) { $('#ring').setAttribute('aria-label', v.aria); lastAria = v.aria; }
  if (v.key !== lastActionsKey) { $('#hero-actions').innerHTML = heroActions(v); lastActionsKey = v.key; }
  updateMetab(now);
  const nowMark = $('#daybar-now');
  if (nowMark) nowMark.setAttribute('x', String(dayFrac(now) * 1000 - 3));
}

let tickTimer = null;
function startTick() {
  clearInterval(tickTimer);
  tickTimer = null;
  if (S.tab !== 'today' || document.hidden) return;
  lastActionsKey = lastAria = lastMetabKey = null;
  tick();
  tickTimer = setInterval(tick, 1000);
}

const dayFrac = (ms) => { const d = new Date(ms); return (d.getHours() * 60 + d.getMinutes()) / 1440; };

// ---------- body status (metabolic stages) ----------
function metabHtml(now) {
  const from = L.metabolicClockStart(now, S.active, S.meals);
  if (from === null) return '<p class="empty">Log a meal or start a fast to see what your body is likely doing.</p>';
  const el = now - from;
  const m = L.metabolicStage(el);
  const n = L.METABOLIC_STAGES.length;
  const seg = 1000 / n;
  const bars = L.METABOLIC_STAGES.map((st, i) => {
    const x = i * seg + 2, w = seg - 4;
    let p = i < m.index ? 1 : i > m.index ? 0 : m.next ? (el / HOUR - st.fromH) / (m.next.fromH - st.fromH) : 1;
    p = Math.max(0, Math.min(1, p));
    return `<rect class="seg" x="${x}" y="0" width="${w}" height="10" rx="5"/>` +
      (p > 0 ? `<rect class="seg-fill ${i === m.index ? 'now' : ''}" x="${x}" y="0" width="${Math.max(10, w * p)}" height="10" rx="5"/>` : '');
  }).join('');
  const marks = L.METABOLIC_STAGES.map((st) => `<span>${st.fromH}h</span>`).join('');
  return `
    <div class="stage-now">
      <div class="grow"><div class="stage-name">${esc(m.stage.name)}</div>
        <div class="small muted">${L.fmtDur(el)} since ${S.active && from === S.active.startAt ? 'your fast started' : 'you last ate'}</div></div>
      <span class="badge ev-${m.stage.evidence}">${esc(L.EVIDENCE[m.stage.evidence])}</span>
    </div>
    <svg class="chart stage-track" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
    <div class="stage-marks" aria-hidden="true">${marks}</div>
    <p>${esc(m.stage.detail)}</p>
    <p class="small muted" id="metab-next">${m.next ? `Next: ${esc(m.next.name)} in about ${L.fmtDur(m.msToNext)}` : 'This is the last stage shown.'}</p>`;
}

function updateMetab(now) {
  const box = $('#metab');
  if (!box) return;
  const from = L.metabolicClockStart(now, S.active, S.meals);
  const key = from === null ? 'none' : `${from}:${L.metabolicStage(now - from).index}:${Math.floor((now - from) / MIN)}`;
  if (key !== lastMetabKey) { box.innerHTML = metabHtml(now); lastMetabKey = key; }
}

function openMetabInfo() {
  openSheet(`<form>${sheetHead('About the stages')}
    <p class="muted small">General information, not medical advice. Times are typical for adults without diabetes, counted from your
      last meal or the start of your fast, whichever is later. Drinks only count if they have calories. Real timings vary with what
      you ate, how active you are and how used to fasting you are.</p>
    <ol class="stages">${L.METABOLIC_STAGES.map((st, i) => {
      const next = L.METABOLIC_STAGES[i + 1];
      return `<li><div class="row"><strong>${esc(st.name)}</strong><span class="muted small">${st.fromH}h${next ? `–${next.fromH}h` : '+'}</span>
        <span class="badge ev-${st.evidence}">${esc(L.EVIDENCE[st.evidence])}</span></div><p class="small">${esc(st.detail)}</p></li>`;
    }).join('')}</ol>
    <h3>Sources</h3>
    <ul class="small muted sources">
      <li>Blood sugar after meals: reviews of continuous glucose monitoring in people without diabetes (e.g. Jarvis et al.) report a peak about 1 hour after eating and a return to baseline within 2–3 hours; Wyatt et al., Nature Metabolism 2021, on dips 2–3 hours after meals.</li>
      <li>Glycogen and ketones: estimates of liver glycogen use vary from about 10 to 24 hours; blood ketones (beta-hydroxybutyrate) rise gradually over 12–36 hour fasts in human studies.</li>
      <li>Autophagy: Bagherniya et al., Ageing Research Reviews 2018 (mostly animal and cell evidence); a 2025 review in Biochemical Society Transactions found no definitive human evidence of whether or when prolonged fasting increases autophagy.</li>
    </ul>
    <div class="actions"><button type="button" class="primary" data-act="close-sheet">Close</button></div>
  </form>`, null);
}

// ---------- views ----------
function viewToday() {
  const now = Date.now(), today = L.localDate(now), s = S.settings;
  const day = dayRec(today);
  const meals = mealsOn(today);
  const segs = L.dayBarSegments(s);
  const w = L.windowOn(today, s);
  const last = weighIns().filter((d) => d.localDate !== today).pop();
  const scale = [0, 6, 12, 18].map((h) => `<span>${hf.format(new Date(2000, 0, 1, h))}</span>`).join('') + `<span>${hf.format(new Date(2000, 0, 1, 0))}</span>`;
  return `
  <section class="hero"><div class="wrap">
    <h1 class="sr-only">Today</h1>
    <div class="ring" id="ring" role="img" aria-label="">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="track" cx="50" cy="50" r="${RING_R}" fill="none" stroke-width="${RING_SW}"/>
        <circle class="prog" id="ring-prog" cx="50" cy="50" r="${RING_R}" fill="none" stroke-width="${RING_SW}" stroke-linecap="round" stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}"/>
      </svg>
      <div class="centre" aria-hidden="true"><div class="label" id="ring-label"></div><div class="clock" id="ring-clock"></div><div class="detail" id="ring-detail"></div></div>
    </div>
    <div class="row" id="hero-actions"></div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Body status</h2><button class="ghost" data-act="metab-info">About the stages</button></div>
    <div id="metab"></div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Schedule</h2><span class="muted small">${esc(L.planSummary(s, fmtTime))}</span></div>
    <svg class="chart daybar-svg" viewBox="0 0 1000 32" preserveAspectRatio="none" role="img"
      aria-label="Eating window ${fmtTime(w.open)} to ${fmtTime(w.close)}">
      <rect class="db-bg" x="0" y="2" width="1000" height="28" rx="8"/>
      ${segs.map(([a, b]) => `<rect class="db-eat" x="${a * 1000}" y="2" width="${(b - a) * 1000}" height="28"/>`).join('')}
      <rect id="daybar-now" class="db-now" x="${dayFrac(now) * 1000 - 3}" y="0" width="6" height="32" rx="3"/>
    </svg>
    <div class="daybar-scale" aria-hidden="true">${scale}</div>
  </div></section>

  <section class="section alt"><div class="wrap">
    <div class="head"><h2>Water</h2></div>
    <div class="water">
      ${glassSvg(day.waterMl, s.waterGoalMl)}
      <div class="grow"><div class="amount" id="water-amount">${nf0.format(day.waterMl)} ml</div><div class="muted">of ${nf0.format(s.waterGoalMl)} ml goal</div></div>
    </div>
    <div class="row">
      <button class="primary" data-act="water" data-d="${s.glassMl}">+ 1 glass</button>
      <button data-act="water" data-d="500">+ 500 ml</button>
      <button data-act="water" data-d="${-s.glassMl}" ${day.waterMl ? '' : 'disabled'}>− 1 glass</button>
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Meals today</h2><button class="primary" data-act="log-meal">Log meal</button></div>
    ${meals.length ? `<ul class="list">${meals.map(mealItem).join('')}</ul>` : '<p class="empty">No meals logged today.</p>'}
  </div></section>

  <section class="section alt"><div class="wrap">
    <div class="head"><h2>Weight</h2></div>
    <form class="row bottom" data-form="today-weight">
      <div class="grow"><label for="tw">Today's weight (${unit()})</label>
        <input id="tw" name="w" type="number" inputmode="decimal" step="0.1" min="1" value="${wInputValue(day.weightKg)}"></div>
      <button class="primary" type="submit">Save</button>
    </form>
    <p class="muted small">${last ? `Last weigh-in: ${fmtW(last.weightKg)} · ${fmtDay(last.localDate)}` : 'No earlier weigh-ins.'}</p>
  </div></section>`;
}

function glassSvg(ml, goal) {
  const p = Math.max(0, Math.min(1, ml / goal));
  const H = 80;
  return `<svg class="glass" id="glass" viewBox="0 0 64 88" role="img" aria-label="${Math.round(p * 100)}% of water goal">
    <defs><clipPath id="glass-clip"><path d="M8 4 H56 L50 84 H14 Z"/></clipPath></defs>
    <rect class="fill" id="glass-fill" clip-path="url(#glass-clip)" x="0" y="${4 + H * (1 - p)}" width="64" height="${H * p}"/>
    <path class="outline" d="M8 4 H56 L50 84 H14 Z"/>
  </svg>`;
}

function mealItem(m) {
  const bits = [fmtTime(m.eatenAt), m.type];
  if (m.kcal != null) bits.push(`${nf0.format(m.kcal)} kcal`);
  return `<li>
    <div class="grow"><div><strong>${esc(m.name)}</strong></div>
      <div class="meta">${esc(bits.join(' · '))}${m.note ? ` · ${esc(m.note)}` : ''}</div></div>
    <button class="ghost" data-act="edit-meal" data-id="${esc(m.id)}">Edit<span class="sr-only"> ${esc(m.name)}</span></button>
    <button class="ghost danger" data-act="del-meal" data-id="${esc(m.id)}">Delete<span class="sr-only"> ${esc(m.name)}</span></button>
  </li>`;
}

function viewHistory() {
  const now = Date.now();
  const st = L.fastStats(S.fasts, now);
  const list = [...S.fasts].sort((a, b) => b.endAt - a.endAt);
  const ds = S.dayLogDate, day = dayRec(ds), meals = mealsOn(ds), today = L.localDate(now);
  return `
  <div class="wrap title"><h1>History</h1></div>
  <section class="section"><div class="wrap">
    <div class="tiles">
      ${tile('Goal streak', `${st.streak} day${st.streak === 1 ? '' : 's'}`)}
      ${tile('Fasts logged', nf0.format(st.count))}
      ${tile('Average, last 7', st.avg7 == null ? '—' : L.fmtDur(st.avg7))}
      ${tile('Longest', st.longest == null ? '—' : L.fmtDur(st.longest))}
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Last 14 fasts</h2></div>
    ${barsSvg(list.slice(0, 14).reverse())}
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Fasts</h2><button data-act="add-fast">Add past fast</button></div>
    ${list.length ? `<ul class="list">${list.slice(0, S.histLimit).map(fastItem).join('')}</ul>` : '<p class="empty">No fasts yet. Start one on Today.</p>'}
    ${list.length > S.histLimit ? '<button data-act="more-fasts">Show more</button>' : ''}
  </div></section>

  <section class="section alt"><div class="wrap">
    <div class="head"><h2>Day log</h2></div>
    <div class="field"><label for="dl-date">Date</label><input id="dl-date" type="date" max="${today}" value="${ds}"></div>
    <form class="row bottom" data-form="day-water">
      <div class="grow"><label for="dl-water">Water (ml)</label><input id="dl-water" name="ml" type="number" inputmode="numeric" min="0" step="1" value="${day.waterMl}"></div>
      <button type="submit">Save</button>
    </form>
    <form class="row bottom" data-form="day-weight">
      <div class="grow"><label for="dl-weight">Weight (${unit()}), blank for none</label><input id="dl-weight" name="w" type="number" inputmode="decimal" step="0.1" min="1" value="${wInputValue(day.weightKg)}"></div>
      <button type="submit">Save</button>
    </form>
    <div class="head"><h3>Meals, ${esc(fmtDay(ds))}</h3><button class="primary" data-act="log-meal-day">Log meal</button></div>
    ${meals.length ? `<ul class="list">${meals.map(mealItem).join('')}</ul>` : '<p class="empty">No meals logged.</p>'}
  </div></section>`;
}

const tile = (k, v) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`;

function fastItem(f) {
  const d = L.fastDuration(f), goal = f.goalHours * HOUR, met = d >= goal;
  return `<li>
    <div class="grow">
      <div class="row"><strong class="num">${L.fmtDur(d)}</strong>
        <span class="badge ${met ? 'met' : ''}">${met ? `${f.goalHours}h goal met` : `${L.fmtDur(goal - d)} short of ${f.goalHours}h`}</span></div>
      <div class="meta">${esc(fmtWhen(f.startAt))} → ${esc(fmtWhen(f.endAt))} · reached ${esc(L.metabolicStage(d).stage.name)}</div>
    </div>
    <button class="ghost" data-act="edit-past" data-id="${esc(f.id)}">Edit<span class="sr-only"> fast ending ${esc(fmtWhen(f.endAt))}</span></button>
    <button class="ghost danger" data-act="del-fast" data-id="${esc(f.id)}">Delete<span class="sr-only"> fast ending ${esc(fmtWhen(f.endAt))}</span></button>
  </li>`;
}

function barsSvg(fasts) {
  if (!fasts.length) return '<p class="empty">Your fasts will show here.</p>';
  const W = 340, H = 150, base = H - 20, top = 8, slot = W / 14;
  const max = Math.max(...fasts.map((f) => Math.max(L.fastDuration(f) / HOUR, f.goalHours))) * 1.08;
  const y = (h) => base - (h / max) * (base - top);
  const met = fasts.filter(L.metGoal).length;
  const bars = fasts.map((f, i) => {
    const h = L.fastDuration(f) / HOUR, x = i * slot + slot * 0.18, w = slot * 0.64;
    return `<rect class="bar ${L.metGoal(f) ? 'met' : ''}" x="${x}" y="${y(h)}" width="${w}" height="${base - y(h)}" rx="3"/>
      <line class="goal" x1="${x - 2}" x2="${x + w + 2}" y1="${y(f.goalHours)}" y2="${y(f.goalHours)}"/>`;
  }).join('');
  const first = fasts[0], last = fasts[fasts.length - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Last ${fasts.length} fasts. ${met} met their goal.">
    <line class="axis" x1="0" x2="${W}" y1="${base}" y2="${base}"/>${bars}
    <text x="0" y="${H - 4}">${esc(fmtDay(L.localDate(first.endAt)))}</text>
    <text x="${(fasts.length - 1) * slot + slot}" y="${H - 4}" text-anchor="end">${esc(fmtDay(L.localDate(last.endAt)))}</text>
  </svg>`;
}

function viewWeight() {
  const today = L.localDate(Date.now());
  const entries = weighIns();
  const st = L.weightStats(entries, S.settings.goalWeightKg);
  const recent = entries.slice(-30).reverse();
  return `
  <div class="wrap title"><h1>Weight</h1></div>
  <section class="section"><div class="wrap">
    <form data-form="add-weight">
      <div class="field-row">
        <div class="field"><label for="aw-date">Date</label><input id="aw-date" name="date" type="date" max="${today}" value="${today}" required></div>
        <div class="field"><label for="aw-w">Weight (${unit()})</label><input id="aw-w" name="w" type="number" inputmode="decimal" step="0.1" min="1" required></div>
      </div>
      <button class="primary" type="submit">Save weigh-in</button>
      <p class="muted small">One weigh-in per day. Saving again replaces it.</p>
    </form>
  </div></section>
  <section class="section"><div class="wrap">
    <div class="tiles">
      ${tile('Latest', st.latest ? fmtW(st.latest.weightKg) : '—')}
      ${tile('7-day change', fmtWDelta(st.change7))}
      ${tile('30-day change', fmtWDelta(st.change30))}
      ${tile('To goal', st.toGoal == null ? (S.settings.goalWeightKg == null ? 'Not set' : '—') : fmtWDelta(st.toGoal))}
    </div>
  </div></section>
  <section class="section"><div class="wrap">
    <div class="head"><h2>Goal weight</h2>${S.settings.goalWeightKg != null ? `<span class="muted">${fmtW(S.settings.goalWeightKg)}</span>` : ''}</div>
    <form class="row bottom" data-form="goal-weight">
      <div class="grow"><label for="gw">Goal weight (${unit()})</label>
        <input id="gw" name="w" type="number" inputmode="decimal" step="0.1" min="1" value="${wInputValue(S.settings.goalWeightKg)}"></div>
      <button class="primary" type="submit">${S.settings.goalWeightKg == null ? 'Set goal' : 'Update goal'}</button>
      ${S.settings.goalWeightKg != null ? '<button type="button" data-act="clear-goal">Clear</button>' : ''}
    </form>
  </div></section>
  <section class="section"><div class="wrap">
    <div class="head"><h2>Trend</h2></div>
    ${weightChart(entries.slice(-90))}
  </div></section>
  <section class="section"><div class="wrap">
    <div class="head"><h2>Weigh-ins</h2></div>
    ${recent.length ? `<ul class="list">${recent.map((d) => `<li>
      <div class="grow"><strong class="num">${fmtW(d.weightKg)}</strong><div class="meta">${esc(fmtDay(d.localDate))}</div></div>
      <button class="ghost danger" data-act="del-weight" data-date="${d.localDate}">Delete<span class="sr-only"> weigh-in ${esc(fmtDay(d.localDate))}</span></button>
    </li>`).join('')}</ul>` : '<p class="empty">No weigh-ins yet.</p>'}
  </div></section>`;
}

function weightChart(pts) {
  if (pts.length < 2) return '<p class="empty">Add two weigh-ins to see a chart.</p>';
  const u = unit(), W = 340, H = 180, l = 40, r = 8, t = 10, b = 24;
  const vals = pts.map((p) => L.kgToUnit(p.weightKg, u));
  const goal = S.settings.goalWeightKg == null ? null : L.kgToUnit(S.settings.goalWeightKg, u);
  let lo = Math.min(...vals, goal ?? Infinity), hi = Math.max(...vals, goal ?? -Infinity);
  const padv = Math.max((hi - lo) * 0.1, 0.5); lo -= padv; hi += padv;
  const t0 = L.parseLocalDate(pts[0].localDate).getTime(), t1 = L.parseLocalDate(pts[pts.length - 1].localDate).getTime();
  const x = (ds) => l + ((L.parseLocalDate(ds).getTime() - t0) / (t1 - t0 || 1)) * (W - l - r);
  const y = (v) => t + (1 - (v - lo) / (hi - lo)) * (H - t - b);
  const line = pts.map((p, i) => `${x(p.localDate).toFixed(1)},${y(vals[i]).toFixed(1)}`).join(' ');
  const first = pts[0], last = pts[pts.length - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img"
    aria-label="Weight from ${fmtW(first.weightKg)} on ${fmtDay(first.localDate)} to ${fmtW(last.weightKg)} on ${fmtDay(last.localDate)}${goal != null ? `, goal ${fmtW(S.settings.goalWeightKg)}` : ''}">
    <line class="axis" x1="${l}" x2="${W - r}" y1="${H - b}" y2="${H - b}"/>
    <text x="${l - 6}" y="${y(hi - padv) + 4}" text-anchor="end">${nf1.format(hi - padv)}</text>
    <text x="${l - 6}" y="${y(lo + padv) + 4}" text-anchor="end">${nf1.format(lo + padv)}</text>
    ${goal != null ? `<line class="gline" x1="${l}" x2="${W - r}" y1="${y(goal)}" y2="${y(goal)}"/>` : ''}
    <polyline class="wline" points="${line}"/>
    <text x="${l}" y="${H - 6}">${esc(dfy.format(L.parseLocalDate(first.localDate)))}</text>
    <text x="${W - r}" y="${H - 6}" text-anchor="end">${esc(dfy.format(L.parseLocalDate(last.localDate)))}</text>
  </svg>`;
}

function viewPlan() {
  const s = S.settings;
  const isPreset = L.PRESETS.some((p) => p.hours === s.fastHours);
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const on = (v) => (v && perm === 'granted' ? 'checked' : '');
  const exportAge = S.lastExportAt ? Date.now() - S.lastExportAt : Infinity;
  return `
  <div class="wrap title"><h1>Plan</h1></div>
  <section class="section"><div class="wrap">
    <div class="head"><h2>Fasting schedule</h2></div>
    <div class="row" role="group" aria-label="Preset">
      ${L.PRESETS.map((p) => `<button class="chip" data-act="preset" data-h="${p.hours}" aria-pressed="${p.hours === s.fastHours}">${p.label}</button>`).join('')}
    </div>
    <div class="field-row">
      <div class="field"><label for="p-custom">Custom fast length (1–23 h)${isPreset ? '' : ' · in use'}</label>
        <input id="p-custom" data-set="fastHours" type="number" inputmode="numeric" min="1" max="23" step="1" value="${s.fastHours}"></div>
      <div class="field"><label for="p-open">Eating window opens</label>
        <input id="p-open" data-set="eatWindowStart" type="time" value="${s.eatWindowStart}"></div>
    </div>
    <p class="note" id="plan-summary">${esc(L.planSummary(s, fmtTime))}</p>
    <p class="muted small">A running fast keeps its own goal. Changes apply to fasts you start afterwards.</p>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Water and weight</h2></div>
    <div class="field-row">
      <div class="field"><label for="p-wgoal">Daily water goal (ml)</label><input id="p-wgoal" data-set="waterGoalMl" type="number" inputmode="numeric" min="100" max="10000" step="50" value="${s.waterGoalMl}"></div>
      <div class="field"><label for="p-glass">Glass size (ml)</label><input id="p-glass" data-set="glassMl" type="number" inputmode="numeric" min="50" max="2000" step="10" value="${s.glassMl}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="p-unit">Weight unit</label><select id="p-unit" data-set="unit">
        <option value="kg" ${s.unit === 'kg' ? 'selected' : ''}>kg</option><option value="lb" ${s.unit === 'lb' ? 'selected' : ''}>lb</option></select></div>
      <div class="field"><label for="p-goalw">Goal weight (${s.unit}, optional)</label><input id="p-goalw" data-set="goalWeight" type="number" inputmode="decimal" step="0.1" min="1" value="${wInputValue(s.goalWeightKg)}"></div>
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Reminders</h2></div>
    <label class="switch"><span>Fast complete</span><input type="checkbox" id="r-end" data-remind="remindFastEnd" ${on(s.remindFastEnd)}></label>
    <label class="switch"><span>Time to start fasting</span><input type="checkbox" id="r-start" data-remind="remindFastStart" ${on(s.remindFastStart)}></label>
    ${perm === 'denied' ? '<p class="note warn">Notifications are blocked for this app. Allow them in your phone or browser settings to use reminders.</p>' : ''}
    ${perm === 'unsupported' ? '<p class="note warn">This browser cannot show notifications. Install the app to the home screen first.</p>' : ''}
    <p class="muted small">Android can pause web apps that are closed, so a reminder may only appear once you open the app. For a reminder that always fires, add it to your phone's calendar:</p>
    <div class="row">
      <button data-act="ics-end" ${S.active ? '' : 'disabled'}>Calendar: this fast's end</button>
      <button data-act="ics-daily">Calendar: daily window close</button>
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="head"><h2>Your data</h2></div>
    <p class="note ${exportAge > 30 * 24 * HOUR ? 'warn' : ''}">Last export: ${S.lastExportAt ? esc(dfy.format(S.lastExportAt)) : 'never'}</p>
    <div class="row">
      <button class="primary" data-act="export">Export</button>
      <button data-act="export-csv">Export CSV</button>
      <button data-act="import">Import</button>
      <button class="danger" data-act="delete-all">Delete all data</button>
    </div>
    <input type="file" id="import-file" accept="application/json,.json" class="sr-only" tabindex="-1" aria-hidden="true">
    <p class="muted">Your data never leaves this phone unless you export it.</p>
    <p class="muted small">Version ${L.APP_VERSION}</p>
  </div></section>`;
}

const VIEWS = { today: viewToday, history: viewHistory, weight: viewWeight, plan: viewPlan };

function render(opts = {}) {
  const screen = $('#screen');
  const focusId = opts.newTab ? null : document.activeElement?.id;
  const y = window.scrollY;
  S.renderedDay = L.localDate(Date.now());
  screen.innerHTML = VIEWS[S.tab]();
  document.querySelectorAll('.tabbar [data-tab]').forEach((b) => {
    if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (opts.newTab) { window.scrollTo(0, 0); screen.focus({ preventScroll: true }); }
  else {
    window.scrollTo(0, y);
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  }
  startTick();
}

function go(tab) {
  if (!VIEWS[tab]) tab = 'today';
  if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
  const newTab = tab !== S.tab;
  S.tab = tab;
  render({ newTab });
}

// ---------- sheets ----------
const sheet = () => $('#sheet');
let sheetSubmit = null;

function openSheet(html, onSubmit) {
  const d = sheet();
  d.innerHTML = html;
  sheetSubmit = onSubmit;
  if (!d.open) d.showModal();
  d.querySelector('input:not([type=hidden]), select, textarea')?.focus();
}
function closeSheet() {
  const d = sheet();
  if (d.open) d.close();
  d.innerHTML = '';
  sheetSubmit = null;
}
const sheetError = (msg) => { const e = $('#sheet-error'); if (e) e.textContent = msg; };
const sheetHead = (title) => `<div class="head"><h2 id="sheet-title">${esc(title)}</h2><button type="button" class="ghost" data-act="close-sheet">Close</button></div>`;

function openMealSheet({ meal = null, date = null } = {}) {
  const now = Date.now();
  let at = now;
  if (meal) at = meal.eatenAt;
  else if (date && date !== L.localDate(now)) {
    const d = L.parseLocalDate(date), n = new Date(now);
    at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), n.getHours(), n.getMinutes()).getTime();
  }
  const type = meal ? meal.type : L.defaultMealType(at);
  const showEnd = !meal && S.active;
  let typeTouched = !!meal;
  openSheet(`<form id="meal-form" novalidate>
    ${sheetHead(meal ? 'Edit meal' : 'Log meal')}
    <div class="field"><label for="m-name">What</label><input id="m-name" name="name" maxlength="120" required autocomplete="off" value="${esc(meal?.name)}"></div>
    <div class="field-row">
      <div class="field"><label for="m-type">Meal type</label><select id="m-type" name="type">
        ${L.MEAL_TYPES.map((t) => `<option ${t === type ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="field"><label for="m-at">Date and time</label><input id="m-at" name="at" type="datetime-local" required value="${L.toLocalInput(at)}"></div>
    </div>
    <div class="field"><label for="m-kcal">Calories (optional)</label><input id="m-kcal" name="kcal" type="number" inputmode="numeric" min="0" max="20000" step="1" value="${meal?.kcal ?? ''}"></div>
    <div class="field"><label for="m-note">Notes (optional)</label><textarea id="m-note" name="note" maxlength="200">${esc(meal?.note)}</textarea></div>
    ${showEnd ? '<label class="check"><input type="checkbox" name="endFast" checked> End my current fast at this time</label>' : ''}
    <p class="error" id="sheet-error" role="alert"></p>
    <div class="actions"><button type="button" data-act="close-sheet">Cancel</button><button class="primary" type="submit">Save</button></div>
  </form>`, async (fd) => {
    const name = String(fd.get('name') || '').trim();
    const eatenAt = L.fromLocalInput(fd.get('at'));
    const kcalRaw = String(fd.get('kcal') || '').trim();
    const kcal = kcalRaw === '' ? null : Number(kcalRaw);
    if (!name) return sheetError('Say what you ate.');
    if (!Number.isFinite(eatenAt)) return sheetError('Pick a date and time.');
    if (eatenAt > Date.now() + MIN) return sheetError("The time can't be in the future.");
    if (kcal !== null && (!Number.isFinite(kcal) || kcal < 0 || kcal > 20000)) return sheetError('Calories must be a number from 0 to 20,000.');
    const rec = {
      id: meal?.id ?? DB.newId(), eatenAt, localDate: L.localDate(eatenAt), name: name.slice(0, 120),
      type: String(fd.get('type')), kcal: kcal === null ? null : Math.round(kcal), note: String(fd.get('note') || '').trim().slice(0, 200),
    };
    const endIt = showEnd && fd.get('endFast') && S.active && eatenAt > S.active.startAt;
    let ended = null;
    if (endIt) {
      const a = S.active;
      ended = { id: DB.newId(), startAt: a.startAt, endAt: eatenAt, goalHours: a.goalHours };
      await DB.write(['meals', 'fasts', 'kv'], (s) => { s.meals.put(rec); s.fasts.put(ended); s.kv.delete('activeFast'); });
      S.active = null;
      S.fasts.push(ended);
    } else {
      await DB.write(['meals'], (s) => s.meals.put(rec));
    }
    S.meals = S.meals.filter((m) => m.id !== rec.id).concat(rec);
    requestPersistence();
    closeSheet();
    let msg = meal ? 'Meal updated' : 'Meal logged';
    if (ended) msg += ` · ${L.fmtDur(L.fastDuration(ended))} fast saved`;
    else if (showEnd && fd.get('endFast')) msg += ' · fast kept running (meal is before it started)';
    changed(msg);
  });
  $('#m-at').addEventListener('input', (e) => {
    if (typeTouched) return;
    const t = L.fromLocalInput(e.target.value);
    if (Number.isFinite(t)) $('#m-type').value = L.defaultMealType(t);
  });
  $('#m-type').addEventListener('change', () => { typeTouched = true; });
}

function openActiveFastSheet() {
  const a = S.active;
  if (!a) return;
  openSheet(`<form novalidate>
    ${sheetHead('Edit fast')}
    <div class="field-row">
      <div class="field"><label for="f-start">Started</label><input id="f-start" name="start" type="datetime-local" required value="${L.toLocalInput(a.startAt)}"></div>
      <div class="field"><label for="f-goal">Goal (hours)</label><input id="f-goal" name="goal" type="number" inputmode="numeric" min="1" max="72" step="1" value="${a.goalHours}"></div>
    </div>
    <p class="error" id="sheet-error" role="alert"></p>
    <div class="actions">
      <button type="button" class="danger" data-act="discard-fast">Discard fast</button>
      <span class="grow"></span>
      <button type="button" data-act="close-sheet">Cancel</button><button class="primary" type="submit">Save</button>
    </div>
  </form>`, async (fd) => {
    const startAt = L.fromLocalInput(fd.get('start'));
    const goalHours = Number(fd.get('goal'));
    if (!Number.isFinite(startAt)) return sheetError('Pick a start time.');
    if (startAt > Date.now()) return sheetError("The start time can't be in the future.");
    if (!Number.isInteger(goalHours) || goalHours < 1 || goalHours > 72) return sheetError('Goal must be 1 to 72 whole hours.');
    S.active = await DB.startFast(startAt, goalHours);
    closeSheet();
    changed('Fast updated');
  });
}

function openPastFastSheet(fast = null) {
  const now = Date.now();
  const endAt = fast ? fast.endAt : Math.floor(now / MIN) * MIN;
  const startAt = fast ? fast.startAt : endAt - S.settings.fastHours * HOUR;
  const goal = fast ? fast.goalHours : S.settings.fastHours;
  openSheet(`<form novalidate>
    ${sheetHead(fast ? 'Edit fast' : 'Add past fast')}
    <div class="field-row">
      <div class="field"><label for="pf-start">Start</label><input id="pf-start" name="start" type="datetime-local" required value="${L.toLocalInput(startAt)}"></div>
      <div class="field"><label for="pf-end">End</label><input id="pf-end" name="end" type="datetime-local" required value="${L.toLocalInput(endAt)}"></div>
    </div>
    <div class="field"><label for="pf-goal">Goal (hours)</label><input id="pf-goal" name="goal" type="number" inputmode="numeric" min="1" max="72" step="1" value="${goal}"></div>
    <p class="error" id="sheet-error" role="alert"></p>
    <div class="actions">
      ${fast ? `<button type="button" class="danger" data-act="del-fast" data-id="${esc(fast.id)}" data-in-sheet="1">Delete</button><span class="grow"></span>` : ''}
      <button type="button" data-act="close-sheet">Cancel</button><button class="primary" type="submit">Save</button>
    </div>
  </form>`, async (fd) => {
    const s = L.fromLocalInput(fd.get('start')), e = L.fromLocalInput(fd.get('end')), g = Number(fd.get('goal'));
    if (!Number.isFinite(s) || !Number.isFinite(e)) return sheetError('Pick a start and an end.');
    if (e <= s) return sheetError('The end must be after the start.');
    if (e > Date.now() + MIN) return sheetError("The end can't be in the future.");
    if (!Number.isInteger(g) || g < 1 || g > 72) return sheetError('Goal must be 1 to 72 whole hours.');
    await saveFast({ id: fast?.id ?? DB.newId(), startAt: s, endAt: e, goalHours: g });
    closeSheet();
    changed(fast ? 'Fast updated' : 'Fast added');
  });
}

// ---------- export / import ----------
function exportPayload() {
  return {
    app: 'fasting-tracker',
    schemaVersion: L.SCHEMA_VERSION,
    exportedAt: Date.now(),
    settings: S.settings,
    activeFast: S.active,
    fasts: [...S.fasts].sort((a, b) => a.startAt - b.startAt),
    meals: [...S.meals].sort((a, b) => a.eatenAt - b.eatenAt),
    days: [...S.days.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : 1)),
  };
}

async function saveFile(name, text, mime) {
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: name, accept: { [mime]: [`.${name.split('.').pop()}`] } }] });
      const w = await h.createWritable();
      await w.write(text);
      await w.close();
      return true;
    } catch (e) {
      if (e?.name === 'AbortError') return false;
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

async function doExport() {
  const ok = await saveFile(`fasting-tracker-${L.localDate(Date.now())}.json`, JSON.stringify(exportPayload(), null, 1), 'application/json');
  if (!ok) return;
  S.lastExportAt = Date.now();
  await DB.kvSet('lastExportAt', S.lastExportAt);
  changed('Export saved');
}

async function doExportCsv() {
  const q = (v) => (v == null ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const iso = (ms) => L.toLocalInput(ms).replace('T', ' ');
  const rows = [['record', 'date', 'start', 'end', 'hours', 'goal_hours', 'name', 'type', 'kcal', 'note', 'weight_kg', 'water_ml']];
  for (const f of [...S.fasts].sort((a, b) => a.startAt - b.startAt))
    rows.push(['fast', L.localDate(f.endAt), iso(f.startAt), iso(f.endAt), (L.fastDuration(f) / HOUR).toFixed(2), f.goalHours, '', '', '', '', '', '']);
  for (const m of [...S.meals].sort((a, b) => a.eatenAt - b.eatenAt))
    rows.push(['meal', m.localDate, iso(m.eatenAt), '', '', '', m.name, m.type, m.kcal, m.note, '', '']);
  for (const d of [...S.days.values()].sort((a, b) => (a.localDate < b.localDate ? -1 : 1)))
    rows.push(['day', d.localDate, '', '', '', '', '', '', '', '', d.weightKg, d.waterMl]);
  await saveFile(`fasting-tracker-${L.localDate(Date.now())}.csv`, rows.map((r) => r.map(q).join(',')).join('\r\n'), 'text/csv');
}

async function onImportFile(file) {
  let obj;
  try { obj = JSON.parse(await file.text()); } catch { obj = null; }
  const v = obj ? L.validateImport(obj) : { ok: false, errors: ["This file isn't valid JSON."] };
  if (!v.ok) {
    openSheet(`<form>${sheetHead('Import failed')}
      <p>Nothing was changed. The file has these problems:</p>
      <ul>${v.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
      <div class="actions"><button type="button" class="primary" data-act="close-sheet">OK</button></div></form>`, null);
    return;
  }
  const c = v.counts;
  openSheet(`<form>${sheetHead('Import data')}
    <p>The file contains:</p>
    <div class="tiles">${tile('Fasts', nf0.format(c.fasts))}${tile('Meals', nf0.format(c.meals))}${tile('Weigh-ins', nf0.format(c.weighIns))}${tile('Days with water', nf0.format(c.waterDays))}</div>
    <p class="muted small"><strong>Replace all</strong> deletes what's on this phone and uses the file, settings included.
      <strong>Merge</strong> adds records from the file that aren't here yet and keeps your settings.</p>
    <div class="actions">
      <button type="button" data-act="close-sheet">Cancel</button>
      <button type="button" data-act="import-merge">Merge</button>
      <button type="button" class="primary" data-act="import-replace">Replace all</button>
    </div></form>`, null);
  pendingImport = v.data;
}
let pendingImport = null;

async function applyImport(mode) {
  const data = pendingImport;
  if (!data) return;
  pendingImport = null;
  let added = 0;
  if (mode === 'replace') {
    await DB.write(['fasts', 'meals', 'days', 'kv'], (s) => {
      s.fasts.clear(); s.meals.clear(); s.days.clear();
      data.fasts.forEach((f) => s.fasts.put(f));
      data.meals.forEach((m) => s.meals.put(m));
      data.days.forEach((d) => s.days.put(d));
      s.kv.put(data.settings, 'settings');
      if (data.activeFast) s.kv.put(data.activeFast, 'activeFast'); else s.kv.delete('activeFast');
    });
  } else {
    const fids = new Set(S.fasts.map((f) => f.id)), mids = new Set(S.meals.map((m) => m.id));
    const nf = data.fasts.filter((f) => !fids.has(f.id));
    const nm = data.meals.filter((m) => !mids.has(m.id));
    const nd = data.days.filter((d) => !S.days.has(d.localDate));
    added = nf.length + nm.length + nd.length;
    await DB.write(['fasts', 'meals', 'days'], (s) => {
      nf.forEach((f) => s.fasts.put(f)); nm.forEach((m) => s.meals.put(m)); nd.forEach((d) => s.days.put(d));
    });
  }
  await load();
  requestPersistence();
  closeSheet();
  changed(mode === 'replace' ? 'Data replaced from file' : `Merged ${nf0.format(added)} new records`);
}

function openDeleteAll() {
  openSheet(`<form novalidate>${sheetHead('Delete all data')}
    <p>This deletes every fast, meal, water and weight entry and your settings on this phone. It can't be undone.
      Export first if you want a copy.</p>
    <div class="field"><label for="del-confirm">Type DELETE to confirm</label><input id="del-confirm" name="c" autocomplete="off" autocapitalize="characters"></div>
    <p class="error" id="sheet-error" role="alert"></p>
    <div class="actions"><button type="button" data-act="close-sheet">Cancel</button><button class="primary" type="submit" id="del-go" disabled>Delete everything</button></div>
  </form>`, async (fd) => {
    if (String(fd.get('c')).trim() !== 'DELETE') return sheetError('Type DELETE in capitals.');
    await DB.write(['fasts', 'meals', 'days', 'kv'], (s) => { s.fasts.clear(); s.meals.clear(); s.days.clear(); s.kv.clear(); });
    await cancelNotifications();
    await load();
    closeSheet();
    changed('All data deleted');
  });
  $('#del-confirm').addEventListener('input', (e) => { $('#del-go').disabled = e.target.value.trim() !== 'DELETE'; });
}

// ---------- reminders ----------
let remTimer = null;
const canNotify = () => 'Notification' in window && Notification.permission === 'granted' && 'serviceWorker' in navigator;

function armReminder() {
  clearTimeout(remTimer);
  remTimer = null;
  if (!canNotify()) return;
  const r = L.nextReminder(Date.now(), S.settings, S.active);
  if (!r) return;
  const delay = r.at - Date.now();
  if (delay < -10 * MIN) return; // too late to be useful
  remTimer = setTimeout(() => fireReminder(r), Math.max(0, Math.min(delay, 2 ** 31 - 1)));
}

async function fireReminder(r) {
  const key = `${r.kind}:${r.at}`;
  if ((await DB.kvGet('lastNotified')) !== key && canNotify()) {
    await DB.kvSet('lastNotified', key);
    const reg = await navigator.serviceWorker.ready;
    const common = { icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', data: { tab: 'today' } };
    if (r.kind === 'fastEnd') {
      await reg.showNotification('Fasting tracker', { ...common, tag: 'fast-complete', body: `${r.goalHours}h fast complete. End it now or keep going.`, actions: [{ action: 'end-fast', title: 'End fast' }] });
    } else {
      await reg.showNotification('Fasting tracker', { ...common, tag: 'fasting-schedule', body: 'Your eating window has closed.', actions: [{ action: 'start-fast', title: 'Start fast' }] });
    }
  }
  setTimeout(armReminder, 1500); // queue the next one (e.g. tomorrow's window close)
}

async function cancelNotifications() {
  clearTimeout(remTimer);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    (await reg?.getNotifications())?.forEach((n) => n.close());
  } catch { /* ignore */ }
}

async function toggleReminder(input) {
  const keyName = input.dataset.remind;
  if (input.checked && 'Notification' in window && Notification.permission !== 'granted') {
    const res = await Notification.requestPermission();
    if (res !== 'granted') {
      input.checked = false;
      toast('Notifications are off, so reminders cannot show.');
      render();
      return;
    }
  }
  if (input.checked && !('Notification' in window)) { input.checked = false; return toast('This browser cannot show notifications.'); }
  await saveSettings({ [keyName]: input.checked });
  render();
}

function downloadIcs(kind) {
  const now = Date.now();
  if (kind === 'end') {
    if (!S.active) return;
    const at = S.active.startAt + S.active.goalHours * HOUR;
    saveFile('fast-complete.ics', L.makeIcs({ uid: `fast-${S.active.startAt}@fasting-tracker`, start: at, title: `${S.active.goalHours}h fast complete`, body: 'End it now or keep going.', now }), 'text/calendar');
  } else {
    const today = L.localDate(now);
    const at = L.windowOn(today, S.settings).close;
    saveFile('start-fasting.ics', L.makeIcs({ uid: 'daily-window-close@fasting-tracker', start: at, title: 'Time to start fasting', body: 'Your eating window has closed.', daily: true, now }), 'text/calendar');
  }
}

// ---------- events ----------
const ACTIONS = {
  'start-fast': () => startFast(Date.now()),
  'start-from': (b) => startFast(Number(b.dataset.at)),
  'end-fast': () => endFast(),
  'edit-fast': () => openActiveFastSheet(),
  'discard-fast': async (b) => {
    if (!confirmTap(b)) return;
    await DB.kvSet('activeFast', null);
    S.active = null;
    closeSheet();
    changed('Fast discarded');
  },
  water: async (b) => {
    const today = L.localDate(Date.now());
    await setWater(today, dayRec(today).waterMl + Number(b.dataset.d));
    requestPersistence();
    updateWater();
  },
  'log-meal': () => openMealSheet(),
  'log-meal-day': () => openMealSheet({ date: S.dayLogDate }),
  'edit-meal': (b) => { const m = S.meals.find((x) => x.id === b.dataset.id); if (m) openMealSheet({ meal: m }); },
  'del-meal': async (b) => { if (!confirmTap(b)) return; await deleteMeal(b.dataset.id); changed('Meal deleted'); },
  'add-fast': () => openPastFastSheet(),
  'edit-past': (b) => { const f = S.fasts.find((x) => x.id === b.dataset.id); if (f) openPastFastSheet(f); },
  'del-fast': async (b) => {
    if (!confirmTap(b)) return;
    await deleteFast(b.dataset.id);
    if (b.dataset.inSheet) closeSheet();
    changed('Fast deleted');
  },
  'more-fasts': () => { S.histLimit += 100; render(); },
  'clear-goal': () => setGoalWeight(null),
  'del-weight': async (b) => { if (!confirmTap(b)) return; await setWeight(b.dataset.date, null); changed('Weigh-in deleted'); },
  preset: async (b) => { await saveSettings({ fastHours: Number(b.dataset.h) }); render(); },
  'ics-end': () => downloadIcs('end'),
  'ics-daily': () => downloadIcs('daily'),
  export: () => doExport(),
  'export-csv': () => doExportCsv(),
  import: () => $('#import-file')?.click(),
  'import-merge': () => applyImport('merge'),
  'import-replace': (b) => { if (confirmTap(b)) applyImport('replace'); },
  'delete-all': () => openDeleteAll(),
  'close-sheet': () => closeSheet(),
  'metab-info': () => openMetabInfo(),
};

function updateWater() {
  if (S.tab !== 'today') return render();
  const today = L.localDate(Date.now()), ml = dayRec(today).waterMl, goal = S.settings.waterGoalMl;
  const p = Math.max(0, Math.min(1, ml / goal));
  const fill = $('#glass-fill');
  if (!fill) return render();
  fill.setAttribute('y', String(4 + 80 * (1 - p)));
  fill.setAttribute('height', String(80 * p));
  $('#glass').setAttribute('aria-label', `${Math.round(p * 100)}% of water goal`);
  $('#water-amount').textContent = `${nf0.format(ml)} ml`;
  const minus = document.querySelector('[data-act="water"][data-d^="-"]');
  if (minus) minus.disabled = ml <= 0;
}

async function run(fn, ...args) {
  try { await fn(...args); } catch (err) {
    console.error(err?.name || 'Error'); // never log user data
    toast('Could not save. Please try again.');
  }
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) { closeSheet(); go(tab.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const fn = ACTIONS[b.dataset.act];
  if (fn) { e.preventDefault(); run(fn, b, e); }
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  e.preventDefault();
  if (form.closest('#sheet')) {
    if (sheetSubmit) run(sheetSubmit, new FormData(form));
    return;
  }
  const fd = new FormData(form);
  const kind = form.dataset.form;
  const readKg = (name) => {
    const raw = String(fd.get(name) || '').trim();
    if (raw === '') return null;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return NaN;
    const kg = L.unitToKg(v, unit());
    return kg >= 10 && kg <= 500 ? kg : NaN;
  };
  run(async () => {
    if (kind === 'today-weight' || kind === 'day-weight' || kind === 'add-weight') {
      const kg = readKg('w');
      const ds = kind === 'today-weight' ? L.localDate(Date.now()) : kind === 'day-weight' ? S.dayLogDate : String(fd.get('date'));
      if (Number.isNaN(kg)) return toast('Enter a realistic weight.');
      if (kg === null && kind !== 'day-weight') return toast('Enter a weight first.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || ds > L.localDate(Date.now())) return toast('Pick a date that is not in the future.');
      await setWeight(ds, kg);
      requestPersistence();
      changed(kg === null ? 'Weight cleared' : 'Weight saved');
    } else if (kind === 'goal-weight') {
      const kg = parseGoalKg(fd.get('w'));
      if (kg === null) return toast('Enter a goal weight first.');
      if (Number.isNaN(kg)) return toast('Enter a realistic goal weight.');
      await setGoalWeight(kg);
    } else if (kind === 'day-water') {
      const ml = Number(fd.get('ml'));
      if (!Number.isFinite(ml) || ml < 0 || ml > 50000) return toast('Enter water in ml.');
      await setWater(S.dayLogDate, ml);
      changed('Water saved');
    }
  });
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'dl-date') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(t.value)) { S.dayLogDate = t.value; render(); }
    return;
  }
  if (t.id === 'import-file') {
    const f = t.files?.[0];
    t.value = '';
    if (f) run(onImportFile, f);
    return;
  }
  if (t.dataset.remind) { run(toggleReminder, t); return; }
  const key = t.dataset.set;
  if (!key) return;
  run(async () => {
    if (key === 'goalWeight') {
      const kg = parseGoalKg(t.value);
      if (Number.isNaN(kg)) { toast('Enter a realistic goal weight.'); return render(); }
      if (kg !== S.settings.goalWeightKg) await setGoalWeight(kg);
      return;
    } else if (key === 'unit' || key === 'eatWindowStart') {
      await saveSettings({ [key]: t.value });
    } else {
      const n = Number(t.value);
      const before = S.settings[key];
      await saveSettings({ [key]: Number.isInteger(n) ? n : NaN });
      if (S.settings[key] === before && n !== before) toast('That value is out of range.');
    }
    render();
  });
});

// Live plan summary while typing.
document.addEventListener('input', (e) => {
  const t = e.target;
  if (S.tab !== 'plan' || !(t.dataset.set === 'fastHours' || t.dataset.set === 'eatWindowStart')) return;
  const draft = L.normalizeSettings({
    ...S.settings,
    fastHours: Number($('#p-custom').value),
    eatWindowStart: $('#p-open').value,
  });
  $('#plan-summary').textContent = L.planSummary(draft, fmtTime);
});

sheet().addEventListener('close', () => { sheet().innerHTML = ''; sheetSubmit = null; });
window.addEventListener('hashchange', () => go(location.hash.slice(1)));
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { clearInterval(tickTimer); return; }
  // The service worker may have ended or started a fast from a notification while we were away.
  await load();
  armReminder();
  if (!sheet().open) render(); else startTick();
});

// ---------- boot ----------
async function boot() {
  try {
    await load();
  } catch {
    $('#screen').innerHTML = '<div class="wrap title"><h1>Storage unavailable</h1><p>This browser blocked local storage, so the app cannot save anything. Private browsing modes often do this.</p></div>';
    return;
  }
  go(location.hash.slice(1) || 'today');
  armReminder();
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloadPending = false;
    const reloadNow = () => { if (!sheet().open) location.reload(); else reloadPending = true; };
    // A new version took over: reload so the page runs the new code. Waits if a sheet is open.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadNow(); });
    sheet().addEventListener('close', () => { if (reloadPending) location.reload(); });
    navigator.serviceWorker.register('sw.js', { type: 'module', updateViaCache: 'none' })
      .then((reg) => {
        // Check for a new version whenever the app comes back to the foreground.
        document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
      })
      .catch(() => {});
    navigator.serviceWorker.addEventListener('message', async (e) => {
      if (e.data?.type === 'data-changed') { await load(); armReminder(); render(); }
      if (e.data?.type === 'go') go(e.data.tab);
    });
  }
}
boot();
