import { describe, expect, it, vi } from 'vitest';
import { bookmarkletSource, bookmarkletURL, migrateMapping, parseSnapshot, planImport, SKIP, sectionKey } from '../apna';
import { derive } from '../derive';
import { defaultSettings, defaultTracks } from '../defaults';
import { schedule } from '../scheduler';
import type { Dataset, Log } from '../types';

// Synthetic fixture in the bookmark's format (not real course data).
const ts = (iso: string) => Math.floor(new Date(`${iso}T12:00:00`).getTime() / 1000);
function snapshot(extra: { doneLate?: boolean; newUnit?: boolean } = {}) {
  const sigma = {
    id: 'sigmax',
    title: 'SigmaX',
    sections: [
      { id: 'welcome', title: 'Welcome to the course!', units: [['w1', 'Fill your details', 'ivideo', 60, 1, 30, ts('2026-08-01')]] },
      { id: 'practice', title: 'Practice Session Recordings', units: [['p1', 'Practice 1', 'ivideo', 5400, 1, 5000, ts('2026-09-01')], ['p2', 'Practice 2', 'ivideo', 5400, 0, 0, 0]] },
      {
        id: 'sorting',
        title: 'Basic Sorting Algorithms',
        units: [
          ['s1', 'Bubble Sort', 'ivideo', 1500, 1, 1600, ts('2026-10-01')],
          ['s2', 'Sorting notes', 'pdf', 0, 1, 0, ts('2026-10-01')],
          ['s3', 'Merge Sort', 'ivideo', 2700, extra.doneLate ? 1 : 0, extra.doneLate ? 3000 : 0, extra.doneLate ? ts('2026-12-18') : 0],
          ...(extra.newUnit ? [['s4', 'Quick Sort', 'ivideo', 2400, 0, 0, 0]] : []),
        ],
      },
    ],
  };
  const plus = { id: 'plus-library', title: 'Plus Library', sections: [{ id: 'pyq', title: 'Google', units: [['g1', 'Q1', 'assessmentV2', 0, 0, 0, 0]] }] };
  const apt = { id: 'aptitude-qs-library', title: 'Aptitude Preparation (English)', sections: [{ id: 'quant', title: 'Quantitative Aptitude', units: [['q1', 'Percentages', 'ivideo', 0, 0, 0, 0], ['q2', 'Percentages test', 'assessmentV2', 0, 0, 0, 0]] }] };
  const cpp = { id: 'sigmax-cpp-dsa', title: 'SigmaX (C++ DSA)', sections: [{ id: 'c1', title: 'Intro', units: [['x1', 'Intro', 'ivideo', 600, 0, 0, 0]] }] };
  return JSON.stringify({ app: 'StudyFlow', kind: 'apna', v: 1, at: Date.now(), courses: [sigma, apt, cpp, plus] });
}

function emptyDs(): Dataset {
  return { tracks: defaultTracks(1), topics: [], items: [], logs: [], commitments: [], pins: [], settings: defaultSettings(1), planHistory: [] };
}
let n = 0;
const id = () => `n${++n}`;
function apply(ds: Dataset, plan: ReturnType<typeof planImport>) {
  const up = <T extends { id: string }>(list: T[], rows: T[]) => {
    for (const r of rows) {
      const i = list.findIndex((x) => x.id === r.id);
      if (i >= 0) list[i] = r;
      else list.push(r);
    }
  };
  up(ds.topics, plan.topics);
  up(ds.items, plan.items);
  ds.logs.push(...plan.logs.map((l) => ({ ...l, id: id(), createdAt: ++n, updatedAt: n }) as Log));
  ds.settings = { ...ds.settings, apnaMapping: plan.mapping, apnaSince: plan.since };
}

describe('Apna College import', () => {
  it('rejects anything that is not bookmark data', () => {
    expect(() => parseSnapshot('{"hello":1}')).toThrow(/bookmark/);
    expect(() => parseSnapshot('not json')).toThrow(/bookmark/);
  });

  it('first import: builds courses, maps sections, skips notes, counts earlier work as done before StudyFlow', () => {
    const ds = emptyDs();
    const snap = parseSnapshot(snapshot());
    const plan = planImport(ds, derive(ds), snap, {}, '2026-12-17', id);
    expect(plan.mapping[sectionKey('sigmax', 'welcome')]).toBe(SKIP);
    expect(plan.mapping[sectionKey('sigmax', 'practice')]).toBe('dsa-practice');
    expect(plan.mapping[sectionKey('sigmax', 'sorting')]).toBe('java-dsa');
    expect(plan.mapping[sectionKey('aptitude-qs-library', 'quant')]).toBe('aptitude');
    expect(plan.mapping[sectionKey('sigmax-cpp-dsa', 'c1')]).toBe(SKIP);
    expect(plan.mapping[sectionKey('plus-library', 'pyq')]).toBe(SKIP);
    // pdf skipped, video duration from seconds, missing duration defaults, assessments become problems
    const titles = plan.items.map((i) => i.title);
    expect(titles).not.toContain('Sorting notes');
    expect(titles).not.toContain('Intro');
    expect(plan.items.find((i) => i.title === 'Merge Sort')!.durationMin).toBe(45);
    expect(plan.items.find((i) => i.title === 'Percentages')!.durationMin).toBe(30);
    expect(plan.items.find((i) => i.title === 'Percentages test')!.kind).toBe('problem');
    expect(plan.noDuration).toBe(1);
    // earlier completions are back-filled on the first import day
    expect(plan.logs.every((l) => l.backfill && l.date === '2026-12-17')).toBe(true);
    expect(plan.perTrack['java-dsa'].doneBefore).toBe(1);
    expect(plan.perTrack['dsa-practice'].doneBefore).toBe(1);
    apply(ds, plan);
    const d = derive(ds);
    expect(d.tracks.get('java-dsa')!.itemsDone).toBe(1);
    expect(d.tracks.get('java-dsa')!.itemsTotal).toBe(2);
    expect(schedule(ds, d, '2026-12-17').eta.get('java-dsa')).not.toBeNull();
  });

  it('later imports: no duplicates; new completions are logged on their day with real minutes', () => {
    const ds = emptyDs();
    apply(ds, planImport(ds, derive(ds), parseSnapshot(snapshot()), {}, '2026-12-17', id));
    const before = ds.items.length;
    const again = planImport(ds, derive(ds), parseSnapshot(snapshot()), ds.settings.apnaMapping!, '2026-12-17', id);
    expect(again.items).toHaveLength(0);
    expect(again.topics).toHaveLength(0);
    expect(again.logs).toHaveLength(0);

    const later = planImport(ds, derive(ds), parseSnapshot(snapshot({ doneLate: true, newUnit: true })), ds.settings.apnaMapping!, '2026-12-19', id);
    apply(ds, later);
    expect(ds.items.length).toBe(before + 1);
    const log = ds.logs.find((l) => l.itemId === ds.items.find((i) => i.title === 'Merge Sort')!.id)!;
    expect(log.backfill).toBeFalsy();
    expect(log.date).toBe('2026-12-18');
    expect(log.minutesSpent).toBe(50); // 3000 s spent on Apna College
    const d = derive(ds);
    expect(d.items.get(ds.items.find((i) => i.title === 'Quick Sort')!.id)!.done).toBe(false);
    expect(ds.items.find((i) => i.title === 'Quick Sort')!.order).toBe(3);
  });

  it('respects your changes: remapping moves a section, deleted items stay deleted, StudyFlow ticks are kept', () => {
    const ds = emptyDs();
    apply(ds, planImport(ds, derive(ds), parseSnapshot(snapshot()), {}, '2026-12-17', id));
    const p2 = ds.items.find((i) => i.title === 'Practice 2')!;
    ds.items = ds.items.map((i) => (i.id === p2.id ? { ...i, deleted: true } : i));
    const merge = ds.items.find((i) => i.title === 'Merge Sort')!;
    ds.logs.push({ id: 'mine', date: '2026-12-18', createdAt: 1, updatedAt: 1, kind: 'item', trackId: 'java-dsa', itemId: merge.id, complete: true, progressMin: 45, minutesSpent: 40 });
    const mapping = { ...ds.settings.apnaMapping!, [sectionKey('sigmax', 'practice')]: 'java-dsa' };
    const plan = planImport(ds, derive(ds), parseSnapshot(snapshot({ doneLate: true })), mapping, '2026-12-19', id);
    expect(plan.items.find((i) => i.id === p2.id)).toBeUndefined();
    expect(plan.items.find((i) => i.title === 'Practice 1')!.trackId).toBe('java-dsa');
    expect(plan.logs.find((l) => l.itemId === merge.id)).toBeUndefined(); // already done in StudyFlow
  });

  it('counts a video watched to 90% as done even if Apna College did not mark it', () => {
    const ds = emptyDs();
    const raw = JSON.parse(snapshot());
    raw.courses[0].sections[2].units[2] = ['s2', 'Merge Sort', 'ivideo', 2700, 0, 2600, ts('2026-12-18')];
    const plan = planImport(ds, derive(ds), parseSnapshot(JSON.stringify(raw)), {}, '2026-12-19', id);
    const merge = plan.items.find((i) => i.title === 'Merge Sort')!;
    expect(plan.logs.some((l) => l.itemId === merge.id && l.complete)).toBe(true);
  });

  it('includes Live Sessions (GSoC recording) by default and upgrades an untouched old Skip', () => {
    const raw = JSON.parse(snapshot());
    raw.courses[0].sections.splice(1, 0, { id: 'live', title: 'Live Sessions', units: [['g1', 'GSoC Mentorship Session (Recording)', 'ivideo', 10260, 0, 0, 0], ['g2', 'Feedback form for GSoC Session', 'pdf', 0, 0, 0, 0]] });
    const snap = parseSnapshot(JSON.stringify(raw));
    const ds = emptyDs();
    const fresh = planImport(ds, derive(ds), snap, {}, '2026-12-22', id);
    expect(fresh.mapping[sectionKey('sigmax', 'live')]).toBe('java-dsa');
    expect(fresh.items.find((i) => i.title.startsWith('GSoC'))!.durationMin).toBe(171);
    const old = { [sectionKey('sigmax', 'live')]: SKIP, [sectionKey('sigmax', 'welcome')]: SKIP, [sectionKey('sigmax', 'practice')]: SKIP };
    const m = migrateMapping(old, snap, 1);
    expect(m.mapping[sectionKey('sigmax', 'live')]).toBe('java-dsa');
    expect(m.mapping[sectionKey('sigmax', 'welcome')]).toBe(SKIP);
    expect(m.mapping[sectionKey('sigmax', 'practice')]).toBe(SKIP); // your own choice is kept
    expect(m.changed).toEqual(['Live Sessions']);
    expect(migrateMapping(old, snap, 2).changed).toHaveLength(0);
  });

  it('builds a bookmark that only runs on apnacollege.in and carries no personal fields', () => {
    const src = bookmarkletSource(['sigmax']);
    expect(src).toContain('apnacollege');
    expect(src).not.toMatch(/\.(email|username|first_?name|full_?name|phone|mobile)\b/i);
    expect(src).toContain('me.unitProgress'); // the only field read from your profile
    expect(() => new Function(src)).not.toThrow();
    const url = bookmarkletURL(['sigmax', 'aptitude-qs-library']);
    expect(url.startsWith('javascript:')).toBe(true);
    expect(() => new Function(decodeURIComponent(url.slice('javascript:'.length)))).not.toThrow();
  });

  it('bookmark shows progress since the last copy, and a quick re-click keeps the same starting point', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const store = new Map<string, string>();
      const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
      let progress: Record<string, any> = {};
      const fetch = async () => ({
        ok: true,
        json: async () => ({
          course: {
            title: 'Test Course',
            sections: { s1: { title: 'Basics', learningPath: ['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'ivideo', unitTitle: 'L ' + id })) } },
            videos: { a: { duration: 600 }, b: { duration: 600 }, c: { duration: 600 }, d: { duration: 600 } },
            me: { unitProgress: progress },
          },
        }),
      });
      const el = (): any => {
        const e: any = { children: [] as any[], style: { cssText: '' }, _t: '', appendChild: (c: any) => e.children.push(c), remove() {}, select() {}, focus() {}, setAttribute() {} };
        Object.defineProperty(e, 'textContent', { get: () => e._t + e.children.map((c: any) => '\n' + c.textContent).join(''), set: (v: string) => { e._t = v; e.children = []; } });
        Object.defineProperty(e, 'innerHTML', { set: () => { e._t = ''; e.children = []; } });
        return e;
      };
      const run = async () => {
        const body = el();
        const document = { body, createElement: el };
        new Function('location', 'document', 'fetch', 'navigator', 'window', 'alert', 'localStorage', 'setTimeout', bookmarkletSource(['test']))(
          { hostname: 'www.apnacollege.in' }, document, fetch, {}, {}, () => {}, localStorage, (f: () => void) => f(),
        );
        for (let i = 0; i < 10; i++) await Promise.resolve();
        await new Promise((r) => globalThis.setTimeout(r, 0));
        return body.children[0].textContent as string;
      };

      vi.setSystemTime(new Date(2026, 11, 20, 9, 0));
      progress = { a: { completed: true } };
      const first = await run();
      expect(first).toContain('Your progress now');
      expect(first).toContain('Test Course: 25.0% (1/4)');
      expect(first).toContain('Saved as your starting point');

      vi.setSystemTime(new Date(2026, 11, 22, 21, 0));
      progress = { a: { completed: true }, b: { completed: true }, c: { active_time: 560 } }; // c watched past 90%
      const second = await run();
      expect(second).toContain('Progress since your last copy');
      expect(second).toContain('(2 days ago)');
      expect(second).toContain('Test Course: 75.0% (3/4)');
      expect(second).toContain('▲ +50.0% · 2 more done');

      vi.setSystemTime(new Date(2026, 11, 22, 21, 10)); // clicked again 10 minutes later
      const third = await run();
      expect(third).toContain('(2 days ago)');
      expect(third).toContain('▲ +50.0% · 2 more done');

      vi.setSystemTime(new Date(2026, 11, 23, 8, 0)); // next day, nothing new
      const fourth = await run();
      expect(fourth).toContain('(yesterday)');
      expect(fourth).toContain('no new lectures');

      const saved = JSON.parse(store.get('studyflow-last-copy')!);
      expect(Object.keys(saved.courses[0]).sort()).toEqual(['done', 'id', 'total']); // counts only
    } finally {
      vi.useRealTimers();
    }
  });

  it('bookmark Copy button says clearly whether it copied', async () => {
    const fetch = async () => ({ ok: true, json: async () => ({ course: { title: 'T', sections: { s: { title: 'S', learningPath: [{ id: 'a', type: 'ivideo', unitTitle: 'A' }] } }, videos: {}, me: { unitProgress: {} } } }) });
    const el = (): any => {
      const e: any = { children: [] as any[], style: { cssText: '' }, _t: '', appendChild: (c: any) => e.children.push(c), remove() {}, select() {}, focus() {}, setAttribute() {} };
      Object.defineProperty(e, 'textContent', { get: () => e._t + e.children.map((c: any) => '\n' + c.textContent).join(''), set: (v: string) => { e._t = v; e.children = []; } });
      Object.defineProperty(e, 'innerHTML', { set: () => { e._t = ''; e.children = []; } });
      return e;
    };
    const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => globalThis.setTimeout(r, 0)); };
    const open = async (navigator: any) => {
      const body = el();
      new Function('location', 'document', 'fetch', 'navigator', 'window', 'alert', 'localStorage', 'setTimeout', 'clearTimeout', bookmarkletSource(['t']))(
        { hostname: 'apnacollege.in' }, { body, createElement: el }, fetch, navigator, {}, () => {}, { getItem: () => null, setItem() {} }, (f: () => void, ms?: number) => (ms === 300 ? f() : 0), () => {},
      );
      await tick();
      const box = body.children[0];
      const button = box.children.find((c: any) => c._t === 'Copy' || c._t === 'Copy again');
      return { box, button };
    };

    let copiedText = '';
    const good = await open({ clipboard: { writeText: async (t: string) => { copiedText = t; } } });
    good.button.onclick();
    await tick();
    expect(good.button.textContent).toBe('Copied ✓');
    expect(good.box.textContent).toContain('Now paste it in StudyFlow.');
    expect(JSON.parse(copiedText).app).toBe('StudyFlow');

    const failing = await open({ clipboard: { writeText: async () => { throw new Error('denied'); } } });
    failing.button.onclick();
    await tick();
    expect(failing.box.textContent).toContain('Couldn’t copy automatically');
  });
});
