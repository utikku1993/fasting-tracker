// Run with: npm test  (runs under TZ=Europe/London so DST cases are real)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../app/js/logic.js';

const S = (o = {}) => ({ ...L.DEFAULT_SETTINGS, ...o });
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const H = L.HOUR;

test('runs in a DST time zone', () => {
  assert.equal(process.env.TZ, 'Europe/London');
});

test('16:8 window opening at 12:00', () => {
  const s = S({ fastHours: 16, eatWindowStart: '12:00' });
  assert.deepEqual(L.scheduleState(at(2026, 6, 10, 13), s), { phase: 'eating', open: at(2026, 6, 10, 12), close: at(2026, 6, 10, 20) });
  const due = L.scheduleState(at(2026, 6, 10, 21), s);
  assert.equal(due.phase, 'due');
  assert.equal(due.lastClose, at(2026, 6, 10, 20));
  assert.equal(due.nextOpen, at(2026, 6, 11, 12));
});

test('window wrapping past midnight (16:8 opening 18:00)', () => {
  const s = S({ fastHours: 16, eatWindowStart: '18:00' });
  // 01:00 is inside the window that opened yesterday
  assert.deepEqual(L.scheduleState(at(2026, 6, 10, 1), s), { phase: 'eating', open: at(2026, 6, 9, 18), close: at(2026, 6, 10, 2) });
  const due = L.scheduleState(at(2026, 6, 10, 3), s);
  assert.equal(due.lastClose, at(2026, 6, 10, 2));
  assert.equal(due.nextOpen, at(2026, 6, 10, 18));
  assert.deepEqual(L.dayBarSegments(s), [[18 / 24, 1], [0, 2 / 24]]);
  const fmt = (ms) => { const d = new Date(ms); return `${L.pad(d.getHours())}:${L.pad(d.getMinutes())}`; };
  assert.equal(L.planSummary(s, fmt), 'Eat 18:00 – 02:00, fast 02:00 – 18:00 (16h)');
  // fast-start reminder fires at the wrapped close
  const r = L.nextReminder(at(2026, 6, 10, 1), S({ fastHours: 16, eatWindowStart: '18:00', remindFastStart: true }), null);
  assert.deepEqual(r, { kind: 'fastStart', at: at(2026, 6, 10, 2) });
});

test('non-wrapping day bar', () => {
  assert.deepEqual(L.dayBarSegments(S({ fastHours: 16, eatWindowStart: '12:00' })), [[0.5, 20 / 24]]);
});

test('window spanning the spring-forward change keeps wall-clock times', () => {
  // UK clocks go forward at 01:00 on 29 Mar 2026. Window 20:00 -> 04:00 is 7 real hours that night.
  const s = S({ fastHours: 16, eatWindowStart: '20:00' });
  const w = L.windowOn('2026-03-28', s);
  assert.equal(new Date(w.close).getHours(), 4);
  assert.equal(w.close - w.open, 7 * H);
});

test('fasts across DST show true elapsed hours', () => {
  // Autumn: clocks go back at 02:00 on 25 Oct 2026; 20:00 -> 12:00 wall clock is 17 real hours.
  const f = { id: 'a', startAt: at(2026, 10, 24, 20), endAt: at(2026, 10, 25, 12), goalHours: 16 };
  assert.equal(L.fastDuration(f), 17 * H);
  assert.equal(L.fmtDur(L.fastDuration(f)), '17h 00m');
  // Spring: 20:00 -> 12:00 is 15 real hours, so a 16h goal is not met.
  const g = { id: 'b', startAt: at(2026, 3, 28, 20), endAt: at(2026, 3, 29, 12), goalHours: 16 };
  assert.equal(L.fastDuration(g), 15 * H);
  assert.equal(L.metGoal(g), false);
});

test('addDays crosses DST without skipping or repeating days', () => {
  assert.equal(L.addDays('2026-03-28', 1), '2026-03-29');
  assert.equal(L.addDays('2026-03-29', 1), '2026-03-30');
  assert.equal(L.addDays('2026-10-25', -1), '2026-10-24');
  assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
});

test('fast-complete reminder uses the running fast’s own goal', () => {
  const s = S({ fastHours: 18 });
  assert.deepEqual(L.nextReminder(0, s, { startAt: 1000, goalHours: 16 }), { kind: 'fastEnd', at: 1000 + 16 * H, goalHours: 16 });
  assert.equal(L.nextReminder(0, S({ remindFastEnd: false }), { startAt: 0, goalHours: 16 }), null);
  assert.equal(L.nextReminder(0, S({ remindFastStart: false }), null), null);
});

const fast = (endDay, hours, goal = 16) => {
  const endAt = at(2026, 12, endDay, 12);
  return { id: `f${endDay}-${hours}`, startAt: endAt - hours * H, endAt, goalHours: goal };
};

test('streak counts today, or from yesterday if today has none', () => {
  const now = at(2026, 12, 15, 18);
  assert.equal(L.goalStreak([fast(13, 16), fast(14, 17), fast(15, 16)], now), 3);
  assert.equal(L.goalStreak([fast(13, 16), fast(14, 17)], now), 2);
  assert.equal(L.goalStreak([fast(12, 16), fast(13, 10), fast(14, 17)], now), 1); // 13th missed goal
  assert.equal(L.goalStreak([fast(13, 16)], now), 0); // gap yesterday
  assert.equal(L.goalStreak([], now), 0);
  // a missed fast today doesn't break a streak if another fast that day met the goal
  assert.equal(L.goalStreak([fast(14, 16), fast(15, 5), { ...fast(15, 16), id: 'x' }], now), 2);
});

test('fast stats', () => {
  const fs = [fast(1, 10), fast(2, 20), ...Array.from({ length: 7 }, (_, i) => fast(3 + i, 16))];
  const st = L.fastStats(fs, at(2026, 12, 9, 18));
  assert.equal(st.count, 9);
  assert.equal(st.avg7, 16 * H);
  assert.equal(st.longest, 20 * H);
});

test('unit conversion round-trips', () => {
  assert.equal(L.round1(L.kgToUnit(100, 'lb')), 220.5);
  assert.ok(Math.abs(L.unitToKg(L.kgToUnit(72.3, 'lb'), 'lb') - 72.3) < 1e-9);
  assert.equal(L.kgToUnit(80, 'kg'), 80);
  assert.equal(L.unitToKg(1, 'lb'), 0.45359237);
});

test('weight stats', () => {
  const e = [
    { localDate: '2026-11-10', weightKg: 85 },
    { localDate: '2026-12-01', weightKg: 83 },
    { localDate: '2026-12-08', weightKg: 82.5 },
    { localDate: '2026-12-15', weightKg: 82 },
  ];
  const st = L.weightStats(e, 78);
  assert.equal(st.latest.weightKg, 82);
  assert.equal(st.change7, -0.5);
  assert.equal(st.change30, -3);
  assert.equal(st.toGoal, -4); // 82 kg with a 78 kg goal: 4 kg still to lose
  assert.equal(L.weightStats(e, 85).toGoal, 3); // goal above current weight: 3 kg to gain
  assert.equal(L.weightStats(e, 82).toGoal, 0);
  assert.equal(L.weightStats(e.slice(-1), null).change7, null);
});

test('formatting', () => {
  assert.equal(L.fmtClock(12 * H + 4 * L.MIN + 5000), '12:04:05');
  assert.equal(L.fmtDur(45 * L.MIN), '45m');
  assert.equal(L.speakDur(12 * H + 4 * L.MIN), '12 hours 4 minutes');
  assert.equal(L.speakDur(H + L.MIN), '1 hour 1 minute');
  assert.equal(L.toLocalInput(at(2026, 3, 5, 7, 9)), '2026-03-05T07:09');
  assert.equal(L.fromLocalInput('2026-03-05T07:09'), at(2026, 3, 5, 7, 9));
});

test('default meal type follows the time of day', () => {
  assert.equal(L.defaultMealType(at(2026, 1, 1, 8)), 'Breakfast');
  assert.equal(L.defaultMealType(at(2026, 1, 1, 13)), 'Lunch');
  assert.equal(L.defaultMealType(at(2026, 1, 1, 19)), 'Dinner');
  assert.equal(L.defaultMealType(at(2026, 1, 1, 16)), 'Snack');
});

// ---------- import validator ----------
const NOW = at(2026, 12, 15, 12);
const good = () => ({
  app: 'fasting-tracker', schemaVersion: 1, exportedAt: NOW,
  settings: { ...L.DEFAULT_SETTINGS, fastHours: 18, unit: 'lb' },
  activeFast: { startAt: NOW - 2 * H, goalHours: 18 },
  fasts: [{ id: 'f1', startAt: NOW - 30 * H, endAt: NOW - 14 * H, goalHours: 16 }],
  meals: [{ id: 'm1', eatenAt: NOW - 14 * H, localDate: '2026-12-14', name: 'Soup', type: 'Dinner', kcal: 400, note: '' }],
  days: [{ localDate: '2026-12-14', waterMl: 1500, weightKg: 80 }, { localDate: '2026-12-13', waterMl: 750, weightKg: null }],
});

test('import validator accepts a good file and counts records', () => {
  const v = L.validateImport(good(), NOW);
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.deepEqual(v.counts, { fasts: 1, meals: 1, weighIns: 1, waterDays: 2, runs: 0 });
  assert.equal(v.data.settings.fastHours, 18);
  assert.equal(v.data.settings.unit, 'lb');
  assert.deepEqual(v.data.activeFast, { startAt: NOW - 2 * H, goalHours: 18 });
});

test('import validator rejects bad records and changes nothing', () => {
  const cases = [
    [(o) => { o.app = 'other'; }, /app/],
    [(o) => { o.schemaVersion = 99; }, /newer version/],
    [(o) => { o.fasts[0].endAt = o.fasts[0].startAt; }, /not after start/],
    [(o) => { o.fasts[0].endAt = NOW + 2 * H; }, /future/],
    [(o) => { o.fasts.push({ ...o.fasts[0] }); }, /duplicate id/],
    [(o) => { o.meals[0].name = 'x'.repeat(121); }, /1–120/],
    [(o) => { o.meals[0].type = 'Brunch'; }, /meal type/],
    [(o) => { o.meals[0].note = 'x'.repeat(201); }, /200/],
    [(o) => { o.meals[0].localDate = '14/12/2026'; }, /bad date/],
    [(o) => { o.days[0].waterMl = -5; }, /water/],
    [(o) => { o.days[0].weightKg = 2000; }, /weight/],
    [(o) => { o.days.push({ ...o.days[0] }); }, /duplicate date/],
    [(o) => { o.activeFast.startAt = NOW + H; }, /Running fast/],
    [(o) => { o.fasts = 'nope'; }, /must be a list/],
  ];
  for (const [mutate, re] of cases) {
    const o = good(); mutate(o);
    const v = L.validateImport(o, NOW);
    assert.equal(v.ok, false, `expected rejection for ${re}`);
    assert.match(v.errors.join(' '), re);
    assert.equal(v.data, undefined);
  }
  assert.equal(L.validateImport(null).ok, false);
  assert.equal(L.validateImport([]).ok, false);
});

test('bad settings in an import fall back to defaults', () => {
  const o = good();
  o.settings = { fastHours: 40, unit: 'stone', eatWindowStart: '25:00', waterGoalMl: 'lots' };
  const v = L.validateImport(o, NOW);
  assert.equal(v.ok, true);
  assert.deepEqual(v.data.settings, { ...L.DEFAULT_SETTINGS });
});

test('calendar file has an alarm and daily repeat', () => {
  const ics = L.makeIcs({ uid: 'u', start: at(2026, 12, 15, 20), title: 'T', body: 'B', daily: true, now: NOW });
  assert.match(ics, /RRULE:FREQ=DAILY/);
  assert.match(ics, /DTSTART:20261215T200000\r\n/);
  assert.match(ics, /BEGIN:VALARM/);
});

test('metabolic stages by hours since last meal', () => {
  const name = (h) => L.metabolicStage(h * H).stage.id;
  assert.equal(name(0), 'rising');
  assert.equal(name(0.5), 'rising');
  assert.equal(name(1), 'falling');
  assert.equal(name(5), 'steady');
  assert.equal(name(12), 'fat');
  assert.equal(name(17), 'ketosis');
  assert.equal(name(30), 'autophagy');
  assert.equal(name(-1), 'rising');
  const s = L.metabolicStage(14.5 * H);
  assert.equal(s.next.id, 'ketosis');
  assert.equal(s.msToNext, 1.5 * H);
  assert.equal(L.metabolicStage(40 * H).next, null);
  // stages are in order and start at zero
  assert.equal(L.METABOLIC_STAGES[0].fromH, 0);
  L.METABOLIC_STAGES.slice(1).forEach((st, i) => assert.ok(st.fromH > L.METABOLIC_STAGES[i].fromH));
});

test('metabolic clock counts from the later of fast start and last caloric meal', () => {
  const now = 100 * H;
  const meal = (t, type = 'Dinner', kcal = null) => ({ eatenAt: t * H, type, kcal });
  assert.equal(L.metabolicClockStart(now, null, []), null);
  assert.equal(L.metabolicClockStart(now, null, [meal(90), meal(95)]), 95 * H);
  assert.equal(L.metabolicClockStart(now, null, [meal(90), meal(120)]), 90 * H); // future meal ignored
  assert.equal(L.metabolicClockStart(now, null, [meal(90), meal(96, 'Drink')]), 90 * H); // zero-calorie drink
  assert.equal(L.metabolicClockStart(now, null, [meal(90), meal(96, 'Drink', 120)]), 96 * H);
  assert.equal(L.metabolicClockStart(now, { startAt: 92 * H, goalHours: 16 }, [meal(90)]), 92 * H);
  assert.equal(L.metabolicClockStart(now, { startAt: 92 * H, goalHours: 16 }, [meal(90), meal(97)]), 97 * H);
});

test('after a slip you eat until the next scheduled window close', () => {
  const s = S({ fastHours: 16, eatWindowStart: '12:00' }); // eat 12:00–20:00
  assert.equal(L.slipEatingUntil(at(2026, 12, 23, 10), s), at(2026, 12, 23, 20)); // morning slip: until 8 pm today
  assert.equal(L.slipEatingUntil(at(2026, 12, 23, 15), s), at(2026, 12, 23, 20)); // inside the window
  assert.equal(L.slipEatingUntil(at(2026, 12, 23, 22), s), at(2026, 12, 24, 20)); // after tonight's close: tomorrow 8 pm
  const wrap = S({ fastHours: 16, eatWindowStart: '18:00' }); // eat 18:00–02:00
  assert.equal(L.slipEatingUntil(at(2026, 12, 23, 10), wrap), at(2026, 12, 24, 2));
});

test('reminder after a slip is the time the next fast is due', () => {
  const s = S({ remindFastStart: true });
  const slip = { at: at(2026, 12, 23, 10), until: at(2026, 12, 23, 20) };
  assert.deepEqual(L.nextReminder(at(2026, 12, 23, 11), s, null, slip), { kind: 'fastStart', at: slip.until });
  assert.equal(L.nextReminder(at(2026, 12, 23, 11), S({ remindFastStart: false }), null, slip), null);
  // a running fast wins over an old slip
  assert.equal(L.nextReminder(at(2026, 12, 23, 11), S(), { startAt: 0, goalHours: 16 }, slip).kind, 'fastEnd');
});

test('body status counts from the slip', () => {
  assert.equal(L.metabolicClockStart(10 * H, null, [{ eatenAt: 2 * H, type: 'Lunch', kcal: null }], 8 * H), 8 * H);
  assert.equal(L.metabolicClockStart(10 * H, null, [{ eatenAt: 9 * H, type: 'Lunch', kcal: null }], 8 * H), 9 * H);
});
