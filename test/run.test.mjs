import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../app/js/run.js';
import * as L from '../app/js/logic.js';

const P = R.RUN_PLANS;
const minutes = (sess) => R.activeSecs(R.sessionSegments(sess)) / 60;
const kinds = (sess) => R.sessionSegments(sess).map((x) => `${x.kind}:${x.secs}`);

test('every programme has weeks × runs per week sessions and ends with a race', () => {
  assert.deepEqual(Object.keys(P), ['c25k', 'tenK', 'half', 'marathon']);
  for (const p of Object.values(P)) {
    assert.equal(p.sessions.length, p.weeks * p.perWeek, p.id);
    assert.equal(p.dayOffsets.length, p.perWeek);
    assert.ok(p.sessions.at(-1).race, `${p.id} ends with a race`);
    for (const x of p.sessions) assert.ok(x.parts.length && x.label, p.id);
  }
});

test('Couch to 5K follows the standard 9-week schedule', () => {
  const c = P.c25k.sessions;
  const at = (w, d) => c[(w - 1) * 3 + (d - 1)];
  assert.deepEqual(kinds(at(1, 1)), ['warmup:300', ...Array(8).fill(['run:60', 'walk:90']).flat().slice(0, -1), 'cooldown:300']);
  assert.equal(minutes(at(2, 2)), 9);
  assert.deepEqual(at(3, 1).parts.map((x) => x.secs / 60), [1.5, 1.5, 3, 3, 1.5, 1.5, 3]);
  assert.deepEqual(at(4, 3).parts.map((x) => x.secs / 60), [3, 1.5, 5, 2.5, 3, 1.5, 5]);
  assert.deepEqual([at(5, 1), at(5, 2), at(5, 3)].map(minutes), [15, 16, 20]);
  assert.deepEqual([at(6, 1), at(6, 2), at(6, 3)].map(minutes), [18, 20, 22]);
  assert.deepEqual([7, 8, 9].map((w) => minutes(at(w, 1))), [25, 28, 30]);
});

test('long runs never jump more than 20% above the longest so far', () => {
  for (const id of ['tenK', 'half', 'marathon']) {
    const p = P[id];
    let best = 0;
    for (let w = 0; w < p.weeks - 1; w++) { // the race itself is excluded
      const longest = Math.max(...p.sessions.slice(w * p.perWeek, (w + 1) * p.perWeek).map(minutes));
      if (best) assert.ok(longest <= best * 1.2 + 0.01, `${id} week ${w + 1}: ${best} -> ${longest}`);
      best = Math.max(best, longest);
    }
  }
});

// Couch to 5K is the standard schedule as published (its week 4 is a known big step), so it is checked above instead.
test('weekly running time never jumps more than 30% above the biggest week so far', () => {
  for (const p of [P.tenK, P.half, P.marathon]) {
    let best = 0;
    for (let w = 0; w < p.weeks - 1; w++) {
      const total = p.sessions.slice(w * p.perWeek, (w + 1) * p.perWeek).reduce((t, x) => t + minutes(x), 0);
      if (best) assert.ok(total <= best * 1.3 + 0.01, `${p.id} week ${w + 1}: ${best} -> ${total}`);
      best = Math.max(best, total);
    }
  }
});

test('interval sessions: hard/jog repeats without a trailing jog', () => {
  const q = P.tenK.sessions[1 * 0 + 1]; // week 1, run 2
  assert.equal(q.label, 'Easy 10 min, 5 × (hard 2 min, jog 2 min), easy 10 min');
  assert.deepEqual(q.parts.map((x) => x.kind), ['run', 'hard', 'jog', 'hard', 'jog', 'hard', 'jog', 'hard', 'jog', 'hard', 'run']);
  assert.ok(R.isEffort('hard') && R.isEffort('tempo') && !R.isEffort('jog'));
});

test('schedule: run days and rest days', () => {
  const p = P.c25k;
  assert.deepEqual([0, 1, 2, 3].map((i) => R.sessionDate(p, '2026-12-28', i)), ['2026-12-28', '2026-12-30', '2027-01-01', '2027-01-04']);
  assert.equal(R.sessionOnDate(p, '2026-12-28', '2026-12-30'), 1);
  assert.equal(R.sessionOnDate(p, '2026-12-28', '2026-12-29'), -1);
  assert.equal(R.sessionDate(P.marathon, '2027-01-04', 63), '2027-04-25');
  assert.equal(R.sessionTitle(P.half, 5), 'Week 2 · Run 2');
});

test('custom intervals', () => {
  const segs = R.intervalSegments({ warmup: 0, work: 20, rest: 10, rounds: 8, cooldown: 0 });
  assert.equal(segs.length, 15);
  assert.equal(R.totalSecs(segs), 8 * 20 + 7 * 10);
  assert.equal(segs.at(-1).kind, 'work');
});

test('timer position', () => {
  const segs = [{ kind: 'warmup', secs: 60 }, { kind: 'run', secs: 30 }, { kind: 'walk', secs: 30 }];
  assert.deepEqual(R.timerPosition(segs, 0), { done: false, index: 0, segElapsed: 0, segLeft: 60, totalLeft: 120, total: 120 });
  assert.equal(R.timerPosition(segs, 60).index, 1);
  assert.equal(R.timerPosition(segs, 89.5).segLeft, 0.5);
  assert.equal(R.timerPosition(segs, 120).done, true);
  assert.equal(R.timerPosition(segs, -5).index, 0);
  assert.equal(R.activeSecs(segs, 75), 15);
});

test('paused time is not counted', () => {
  assert.equal(R.workoutElapsed({ startedAt: 0, pausedMs: 10_000, pausedAt: null }, 70_000), 60);
  assert.equal(R.workoutElapsed({ startedAt: 0, pausedMs: 0, pausedAt: 30_000 }, 99_000), 30);
});

test('next session skips completed ones only', () => {
  const runs = [
    { planId: 'c25k', sessionIdx: 0, completed: true },
    { planId: 'c25k', sessionIdx: 1, completed: false },
    { planId: 'tenK', sessionIdx: 1, completed: true },
  ];
  assert.equal(R.nextSessionIndex('c25k', runs), 1);
  assert.equal(R.nextSessionIndex('c25k', Array.from({ length: 27 }, (_, i) => ({ planId: 'c25k', sessionIdx: i, completed: true }))), 27);
});

test('cue track is a valid WAV with beeps at the changes', () => {
  const segs = [{ kind: 'warmup', secs: 20 }, { kind: 'run', secs: 20 }];
  const wav = R.cueWav(segs, 8000);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  assert.equal(wav.length, 44 + 42 * 8000);
  const loud = (t) => Math.max(...wav.slice(44 + t * 8000, 44 + t * 8000 + 800)) > 200;
  assert.ok(loud(20), 'beep when the run starts');
  assert.ok(!loud(10), 'silence in the middle');
  assert.deepEqual(R.cueEvents(segs).map((e) => e.cue), ['start', 'tick', 'tick', 'tick', 'effort', 'tick', 'tick', 'tick', 'finish']);
});

test('run prefs and plan are normalised', () => {
  assert.deepEqual(R.normalizeRunPrefs(null).custom, { warmup: 300, work: 60, rest: 90, rounds: 8, cooldown: 300 });
  assert.equal(R.normalizeRunPrefs({ cueMode: 'audio' }).cueMode, 'audio');
  assert.equal(R.normalizeRunPlan({ planId: 'nope', startDate: '2026-12-28' }), null);
  assert.deepEqual(R.normalizeRunPlan({ planId: 'half', startDate: '2026-12-28', x: 1 }), { planId: 'half', startDate: '2026-12-28' });
});

test('import accepts and validates runs', () => {
  const now = Date.UTC(2026, 11, 23);
  const base = { app: 'fasting-tracker', schemaVersion: 2, runPlan: { planId: 'c25k', startDate: '2026-12-21' } };
  const run = { id: 'r1', startedAt: now - 3600e3, endedAt: now - 1800e3, title: 'Week 1 · Run 1', planId: 'c25k', sessionIdx: 0, completed: true, activeSecs: 480 };
  const ok = L.validateImport({ ...base, runs: [run] }, now);
  assert.equal(ok.ok, true, ok.errors?.join(';'));
  assert.equal(ok.counts.runs, 1);
  assert.deepEqual(ok.data.runPlan, { planId: 'c25k', startDate: '2026-12-21' });
  const bad = L.validateImport({ ...base, runs: [{ ...run, endedAt: run.startedAt - 1 }] }, now);
  assert.equal(bad.ok, false);
  // old files without runs still import
  assert.equal(L.validateImport({ app: 'fasting-tracker', schemaVersion: 1 }, now).ok, true);
});
