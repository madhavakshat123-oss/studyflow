import { EXTRA_SESSION } from './scheduler';
import { isGsocSessionUnit } from './gsoc';
import { addDays, toISO } from './dates';
import { nextRevision, type Derived } from './derive';
import type { Dataset, ISODate, Item, ItemKind, Log, Topic } from './types';

/*
 * Apna College import.
 *
 * The "Copy progress" bookmark runs on apnacollege.in while you are logged in
 * and reads each course's outline from the same data the course player uses.
 * It produces a snapshot with no personal details: section and lecture titles,
 * video lengths, and per lecture whether it is completed, the seconds you spent
 * on it and when you last worked on it. StudyFlow turns that into topics,
 * lectures and logs:
 *   - first import: lectures already completed count as done before StudyFlow
 *     (no time, revisions start at the 7-day review)
 *   - later imports: newly completed lectures are logged on the day you
 *     finished them, with the real minutes you spent
 * Re-importing is safe: records are matched by Apna College ids, nothing is
 * duplicated, and anything you deleted in StudyFlow stays deleted.
 */

export const DEFAULT_APNA_COURSES = ['sigmax', 'aptitude-qs-library', 'sigmax-web-development'];
export const SKIP = 'skip';

export interface ApnaUnit {
  id: string;
  title: string;
  type: string;
  durationSec: number;
  completed: boolean;
  activeSec: number;
  latestAt: number; // unix seconds of last activity
}
export interface ApnaSection {
  id: string;
  title: string;
  units: ApnaUnit[];
}
export interface ApnaCourse {
  id: string;
  title: string;
  sections: ApnaSection[];
}
export interface ApnaSnapshot {
  /** Bookmark version: 2 adds the progress-since-last-copy card, 3 adds copy confirmation. */
  v?: number;
  at: number;
  courses: ApnaCourse[];
}

export function parseSnapshot(text: string): ApnaSnapshot {
  let raw: any;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    throw new Error('That isn’t StudyFlow course data. Click the "StudyFlow: copy progress" bookmark on apnacollege.in first, then paste.');
  }
  if (raw?.app !== 'StudyFlow' || raw?.kind !== 'apna' || !Array.isArray(raw.courses)) {
    throw new Error('That isn’t StudyFlow course data. Click the "StudyFlow: copy progress" bookmark on apnacollege.in first, then paste.');
  }
  const str = (v: unknown, max = 300) => String(v ?? '').slice(0, max);
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    v: num(raw.v) || 1,
    at: num(raw.at),
    courses: raw.courses.map((c: any) => ({
      id: str(c.id, 120),
      title: str(c.title, 200),
      sections: (c.sections ?? []).map((s: any) => ({
        id: str(s.id, 200),
        title: str(s.title).trim(),
        units: (s.units ?? []).map((u: any[]) => ({
          id: str(u[0], 120),
          title: str(u[1]).trim(),
          type: str(u[2], 60),
          durationSec: num(u[3]),
          completed: !!u[4],
          activeSec: num(u[5]),
          latestAt: num(u[6]),
        })),
      })),
    })),
  };
}

export const sectionKey = (courseId: string, sectionId: string) => `${courseId}:${sectionId}`;

/** Sensible starting mapping; you can change every section in the import screen.
 *  Version 2 includes "Live Sessions" (orientation, mentorship and GSoC recordings). */
export const APNA_DEFAULTS_VERSION = 2;
export function defaultTrackFor(course: ApnaCourse, section: ApnaSection, version = APNA_DEFAULTS_VERSION): string {
  const t = section.title.toLowerCase();
  const skipTitle = version < 2 ? /welcome|telegram|live session|certificate|feedback|mentorship|upcoming|installation/ : /welcome|telegram|certificate|feedback|mentorship session|upcoming|installation/;
  if (skipTitle.test(t)) return SKIP;
  const c = `${course.id} ${course.title}`.toLowerCase();
  if (/hinglish|c\+\+|cpp|plus-library|plus library/.test(c)) return SKIP;
  if (/aptitude/.test(c)) return 'aptitude';
  if (/web/.test(c)) return 'web-dev';
  if (/practice session/.test(t)) return 'dsa-practice';
  if (/sigma|dsa|java/.test(c)) return 'java-dsa';
  return SKIP;
}

/**
 * Upgrade a saved mapping to the current defaults: a section whose saved choice is
 * exactly the old default (so you never changed it) takes the new default. Choices
 * you made yourself are kept.
 */
export function migrateMapping(mapping: Record<string, string>, snap: ApnaSnapshot, fromVersion: number) {
  const out = { ...mapping };
  const changed: string[] = [];
  if (fromVersion >= APNA_DEFAULTS_VERSION) return { mapping: out, changed };
  for (const c of snap.courses) {
    for (const s of c.sections) {
      const key = sectionKey(c.id, s.id);
      if (!(key in out)) continue;
      const before = defaultTrackFor(c, s, fromVersion);
      const now = defaultTrackFor(c, s);
      if (out[key] === before && now !== before) {
        out[key] = now;
        changed.push(s.title);
      }
    }
  }
  return { mapping: out, changed };
}

/** Done on Apna College, or a video watched to at least 90% (Apna College sometimes misses those). */
export function unitDone(u: ApnaUnit): boolean {
  return u.completed || (unitKind(u.type) === 'lecture' && u.durationSec > 0 && u.activeSec >= u.durationSec * 0.9);
}

export function unitKind(type: string): ItemKind | null {
  if (type === 'ivideo' || type === 'video') return 'lecture';
  if (/assessment|quiz|exam|code|exercise/i.test(type)) return 'problem';
  return null; // notes (pdf), embeds, certificates aren't study tasks
}

export interface TrackSummary {
  newItems: number;
  updatedItems: number;
  newlyDone: number;
  doneBefore: number;
  minutesLogged: number;
  /** Syllabus-first course: earlier lectures counted as done because you're past them. */
  caughtUp?: number;
  /** Syllabus-first course: lectures ticked in StudyFlow that Apna College hasn't marked done (un-ticked). */
  undone?: number;
  /** Finished topics you re-watched on Apna College, counted as revised. */
  revised?: number;
}

export interface ImportPlan {
  topics: Topic[];
  items: Item[];
  logs: Omit<Log, 'id' | 'createdAt' | 'updatedAt'>[];
  /** Ids of existing logs to remove (lectures Apna College says you haven't done). */
  undo: string[];
  mapping: Record<string, string>;
  since: ISODate;
  perTrack: Record<string, TrackSummary>;
  noDuration: number;
  skippedUnits: number;
}

export function planImport(
  ds: Dataset,
  d: Derived,
  snap: ApnaSnapshot,
  mapping: Record<string, string>,
  todayDate: ISODate,
  newId: () => string,
  opts: { lectureMin?: number; problemMin?: number } = {},
): ImportPlan {
  const lectureMin = opts.lectureMin ?? 30;
  const problemMin = opts.problemMin ?? ds.settings.practiceMinutes ?? 20;
  const since = ds.settings.apnaSince ?? todayDate;
  const validTracks = new Set(ds.tracks.filter((t) => !t.deleted).map((t) => t.id));
  const goalTracks = new Set(ds.tracks.filter((t) => !t.deleted && t.goal).map((t) => t.id));
  // The GSoC goal's "watch the session" task, waiting for its Apna College lecture.
  const gsocWatch = ds.items.find((i) => i.id === 'gsoc-watch' && !i.deleted && !i.extId && goalTracks.has(i.trackId));
  const topicsByExt = new Map(ds.topics.filter((t) => t.extId).map((t) => [t.extId!, t]));
  const itemsByExt = new Map(ds.items.filter((i) => i.extId).map((i) => [i.extId!, i]));
  const outTopics: Topic[] = [];
  const outItems: Item[] = [];
  const logs: ImportPlan['logs'] = [];
  const perTrack: Record<string, TrackSummary> = {};
  const order = new Map<string, number>();
  const fullMapping: Record<string, string> = { ...mapping };
  let topicOrder = 0;
  let noDuration = 0;
  let skippedUnits = 0;
  const sum = (t: string) => (perTrack[t] ??= { newItems: 0, updatedItems: 0, newlyDone: 0, doneBefore: 0, minutesLogged: 0 });
  // Syllabus-first courses continue from your furthest finished lecture: anything
  // before it that isn't marked done (skipped, or watched elsewhere) counts as done.
  const syllabusFirst = new Set(ds.tracks.filter((t) => !t.deleted && t.syllabusFirst).map((t) => t.id));
  const path = new Map<string, { item: Item; topicId: string; done: boolean; apnaDone: boolean }[]>();
  // Every imported topic with its lectures, to spot topics you re-watched after finishing them.
  const sectionsSeen: { trackId: string; topicId: string; units: { item: Item; u: ApnaUnit }[] }[] = [];
  const newDoneOn = new Map<string, ISODate>(); // item id -> completion date logged by this import

  for (const course of snap.courses) {
    for (const section of course.sections) {
      const key = sectionKey(course.id, section.id);
      const trackId = fullMapping[key] ?? defaultTrackFor(course, section);
      fullMapping[key] = trackId;
      if (trackId === SKIP || !validTracks.has(trackId)) {
        skippedUnits += section.units.length;
        continue;
      }
      const studyUnits = section.units.filter((u) => unitKind(u.type));
      skippedUnits += section.units.length - studyUnits.length;
      if (!studyUnits.length) continue;

      const topicExt = `apna:${course.id}:${section.id}`;
      let topic = topicsByExt.get(topicExt);
      topicOrder++;
      if (topic?.deleted) {
        skippedUnits += studyUnits.length;
        continue; // you deleted this topic; leave it deleted
      }
      const moduleName = course.title.replace(/\s*\(.*\)\s*$/, '').trim() || course.title;
      if (!topic) {
        topic = { id: newId(), trackId, module: moduleName, title: section.title, order: topicOrder, problemsTarget: 0, extId: topicExt, updatedAt: 0 };
        outTopics.push(topic);
      } else if (topic.trackId !== trackId || topic.title !== section.title || topic.order !== topicOrder || topic.module !== moduleName) {
        topic = { ...topic, trackId, title: section.title, order: topicOrder, module: moduleName };
        outTopics.push(topic);
      }

      const seen = { trackId, topicId: topic.id, units: [] as { item: Item; u: ApnaUnit }[] };
      sectionsSeen.push(seen);
      for (const u of studyUnits) {
        const kind = unitKind(u.type)!;
        let duration = u.durationSec > 0 ? Math.max(1, Math.round(u.durationSec / 60)) : kind === 'problem' ? problemMin : lectureMin;
        if (kind === 'lecture' && !(u.durationSec > 0)) noDuration++;
        const ext = `apna:${course.id}:${u.id}`;
        const existing = itemsByExt.get(ext);
        // A lecture you moved into a goal (the GSoC recording) keeps its place,
        // title and length there; only its completion comes from Apna College.
        const adopt = !existing && kind === 'lecture' && gsocWatch && isGsocSessionUnit(u.title) ? gsocWatch : undefined;
        const inGoal = !!adopt || (!!existing && !existing.deleted && goalTracks.has(existing.trackId));
        const ord = inGoal ? 0 : (order.get(trackId) ?? 0) + 1;
        if (!inGoal) order.set(trackId, ord);
        if (existing?.deleted) continue;
        if (inGoal) {
          const kept: Item = adopt ? { ...adopt, extId: ext } : existing!;
          if (adopt) {
            outItems.push(kept);
            sum(kept.trackId).updatedItems++;
          }
          if (unitDone(u) && !d.items.get(kept.id)?.done) {
            let when = u.latestAt > 0 ? toISO(new Date(u.latestAt * 1000)) : todayDate;
            if (when > todayDate) when = todayDate;
            const remaining = d.items.get(kept.id)?.remaining ?? kept.durationMin;
            const spent = u.activeSec > 0 ? Math.min(Math.round(u.activeSec / 60), kept.durationMin * 3) : kept.durationMin;
            logs.push({ date: when < since ? since : when, kind: 'item', trackId: kept.trackId, itemId: kept.id, topicId: kept.topicId, progressMin: remaining, complete: true, minutesSpent: when < since ? 0 : spent, backfill: when < since ? true : undefined, notes: when < since ? undefined : 'From Apna College' });
            if (when < since) sum(kept.trackId).doneBefore++;
            else {
              sum(kept.trackId).newlyDone++;
              sum(kept.trackId).minutesLogged += spent;
            }
          }
          continue;
        }
        let item: Item;
        if (!existing) {
          item = { id: newId(), trackId, topicId: topic.id, kind, title: u.title || section.title, order: ord, durationMin: duration, extId: ext, updatedAt: 0 };
          outItems.push(item);
          sum(trackId).newItems++;
        } else {
          // Keep a duration you edited by hand unless Apna College reports a real length.
          if (!(u.durationSec > 0)) duration = existing.durationMin;
          item = existing;
          if (existing.trackId !== trackId || existing.topicId !== topic.id || existing.title !== (u.title || section.title) || existing.order !== ord || existing.durationMin !== duration || existing.kind !== kind) {
            item = { ...existing, trackId, topicId: topic.id, title: u.title || section.title, order: ord, durationMin: duration, kind };
            outItems.push(item);
            sum(trackId).updatedItems++;
          }
        }

        const done = existing ? d.items.get(existing.id)?.done : false;
        if (kind === 'lecture') seen.units.push({ item, u });
        if (syllabusFirst.has(trackId) && !EXTRA_SESSION.test(`${section.title} ${u.title}`)) {
          const list = path.get(trackId) ?? [];
          list.push({ item, topicId: topic.id, done: !!done || unitDone(u), apnaDone: unitDone(u) });
          path.set(trackId, list);
        }
        if (unitDone(u) && !done) {
          let when = u.latestAt > 0 ? toISO(new Date(u.latestAt * 1000)) : todayDate;
          if (when > todayDate) when = todayDate;
          const remaining = existing ? (d.items.get(existing.id)?.remaining ?? item.durationMin) : item.durationMin;
          newDoneOn.set(item.id, when < since ? since : when);
          if (when < since) {
            logs.push({ date: since, kind: 'item', trackId, itemId: item.id, topicId: topic.id, progressMin: remaining, complete: true, minutesSpent: 0, backfill: true });
            sum(trackId).doneBefore++;
          } else {
            const spent = u.activeSec > 0 ? Math.min(Math.round(u.activeSec / 60), item.durationMin * 3) : item.durationMin;
            logs.push({ date: when, kind: 'item', trackId, itemId: item.id, topicId: topic.id, progressMin: remaining, complete: true, minutesSpent: spent, notes: 'From Apna College' });
            sum(trackId).newlyDone++;
            sum(trackId).minutesLogged += spent;
          }
        }
      }
    }
  }

  // Apna College decides where you are in a syllabus-first course: lectures before your
  // furthest finished one there count as done, and lectures after it that StudyFlow has
  // ticked but Apna hasn't are un-ticked, so the plan continues exactly where you left off.
  const undo: string[] = [];
  const itemLogs = new Map<string, string[]>();
  for (const l of ds.logs) if (!l.deleted && l.kind === 'item' && l.itemId) itemLogs.set(l.itemId, [...(itemLogs.get(l.itemId) ?? []), l.id]);
  const undoneItems = new Set<string>();
  for (const [trackId, list] of path) {
    let furthest = -1;
    list.forEach((x, i) => {
      if (x.apnaDone) furthest = i;
    });
    if (furthest < 0) continue; // nothing finished on Apna College yet: leave StudyFlow as it is
    for (let i = 0; i < furthest; i++) {
      const x = list[i];
      if (x.done) continue;
      const remaining = d.items.get(x.item.id)?.remaining ?? x.item.durationMin;
      logs.push({ date: since, kind: 'item', trackId, itemId: x.item.id, topicId: x.topicId, progressMin: remaining, complete: true, minutesSpent: 0, backfill: true, notes: 'Before your latest lecture' });
      newDoneOn.set(x.item.id, since);
      sum(trackId).caughtUp = (sum(trackId).caughtUp ?? 0) + 1;
    }
    for (let i = furthest + 1; i < list.length; i++) {
      const x = list[i];
      if (x.apnaDone) continue;
      const ids = itemLogs.get(x.item.id) ?? [];
      if (!ids.length) continue;
      undo.push(...ids);
      undoneItems.add(x.item.id);
      if (d.items.get(x.item.id)?.done) sum(trackId).undone = (sum(trackId).undone ?? 0) + 1;
    }
  }

  // Re-watching lectures of a topic you have finished counts as revising it, on the day
  // of your latest activity there (Apna College only keeps the latest one per lecture).
  // In a syllabus-first course the 30-day review stays for the final revision, and a
  // review that isn't due yet is not used up early: those re-watches count as a quick
  // extra review instead, so the planner doesn't ask you to recap what you just watched.
  const revisedOnDay = new Map<string, ISODate>();
  for (const l of ds.logs) if (!l.deleted && l.kind === 'revision' && l.topicId && l.date > (revisedOnDay.get(l.topicId) ?? '')) revisedOnDay.set(l.topicId, l.date);
  for (const sec of sectionsSeen) {
    if (!sec.units.length || goalTracks.has(sec.trackId)) continue;
    let rewatched = '';
    let finished = '';
    let allDone = true;
    for (const { item, u } of sec.units) {
      const on = undoneItems.has(item.id) ? undefined : (d.items.get(item.id)?.completedOn ?? newDoneOn.get(item.id));
      if (!on) {
        allDone = false;
        break;
      }
      if (on > finished) finished = on;
      const day = u.latestAt > 0 ? toISO(new Date(u.latestAt * 1000)) : '';
      if (day > on && day > rewatched) rewatched = day;
    }
    if (!allDone || !rewatched || rewatched < since || rewatched > todayDate) continue;
    if ((revisedOnDay.get(sec.topicId) ?? '') >= rewatched) continue;
    const ts = d.topics.get(sec.topicId);
    if (!ts) continue;
    const sf = syllabusFirst.has(sec.trackId);
    // A topic this import finishes has no revision chain yet: start it as the planner would.
    const next = ts.watched ? ts.next : nextRevision(finished, finished <= since, ts.revisionsDone, ts.weak, sf);
    if (!next) continue; // every revision of this topic is already done
    let stage = next.stage === 'D0' ? 'D1' : next.stage;
    const early = next.due > addDays(rewatched, 3);
    if ((sf && stage === 'D30') || (early && !(sf && stage === 'D7'))) stage = 'D1';
    if (stage === 'D1' && ts.revisionsDone.D1) continue;
    logs.push({ date: rewatched, kind: 'revision', trackId: sec.trackId, topicId: sec.topicId, stage, minutesSpent: 0, notes: 'Re-watched on Apna College' });
    sum(sec.trackId).revised = (sum(sec.trackId).revised ?? 0) + 1;
  }

  // Lectures you added by hand go after the imported ones in each course.
  for (const [trackId, max] of order) {
    const manual = ds.items.filter((i) => i.trackId === trackId && !i.extId && !i.deleted).sort((a, b) => a.order - b.order);
    manual.forEach((i, k) => {
      if (i.order !== max + k + 1) outItems.push({ ...i, order: max + k + 1 });
    });
  }

  return { topics: outTopics, items: outItems, logs, undo, mapping: fullMapping, since, perTrack, noDuration, skippedUnits };
}

/** Current bookmark version; the import screen asks you to replace older ones. */
export const BOOKMARK_VERSION = 3;

/** The bookmark's code. It only runs when you click it on apnacollege.in. */
export function bookmarkletSource(courseIds: string[]): string {
  const ids = JSON.stringify(courseIds);
  const code = `(function(){
if(!/(^|\\.)apnacollege\\.in$/.test(location.hostname)){alert('Open apnacollege.in (logged in), then click this bookmark again.');return;}
var ids=${ids};
var box=document.createElement('div');
box.style.cssText='position:fixed;z-index:2147483647;top:16px;right:16px;max-width:min(360px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:#1c1c1e;color:#f5f5f7;font:14px -apple-system,system-ui,sans-serif;padding:16px;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.45)';
box.textContent='StudyFlow: reading your courses…';document.body.appendChild(box);
function one(id){return fetch('/api/course/'+encodeURIComponent(id)+'?contents&path-player',{credentials:'include'}).then(function(r){if(!r.ok)throw new Error(id+': '+r.status);return r.json();}).then(function(j){var c=j.course||{},up=(c.me&&c.me.unitProgress)||{},vids=c.videos||{};return{id:id,title:c.title||id,sections:Object.keys(c.sections||{}).map(function(sid){var s=c.sections[sid];return{id:sid,title:s.title||'',units:(s.learningPath||[]).map(function(u){var p=up[u.id]||{},v=vids[u.id];return[u.id,u.unitTitle||'',u.type||'',v&&v.duration?Math.round(v.duration):0,p.completed?1:0,Math.round(p.active_time||0),p.latest_time||0];})};})};});}
var work=Promise.all(ids.map(one)).then(function(courses){return JSON.stringify({app:'StudyFlow',kind:'apna',v:${BOOKMARK_VERSION},at:Date.now(),courses:courses});});
var copied=false,cp=null;
try{if(window.ClipboardItem&&navigator.clipboard&&navigator.clipboard.write){cp=navigator.clipboard.write([new ClipboardItem({'text/plain':work.then(function(t){return new Blob([t],{type:'text/plain'});})})]);cp.then(function(){copied=true;},function(){});}}catch(e){cp=null;}
work.then(function(text){var d=JSON.parse(text);
var KEY='studyflow-last-copy',prev=null;try{prev=JSON.parse(localStorage.getItem(KEY)||'null');}catch(e){}
function fin(x){return !!x[4]||((x[2]==='ivideo'||x[2]==='video')&&x[3]>0&&x[5]>=x[3]*0.9);}
var now=d.courses.map(function(c){var u=0,k=0;c.sections.forEach(function(s){s.units.forEach(function(x){u++;if(fin(x))k++;});});return{id:c.id,title:c.title,done:k,total:u};});
var base=prev&&prev.at?prev:null;if(base&&d.at-base.at<36e5)base=prev.base||null;
try{localStorage.setItem(KEY,JSON.stringify({at:d.at,courses:now.map(function(c){return{id:c.id,done:c.done,total:c.total};}),base:base?{at:base.at,courses:base.courses}:null}));}catch(e){}
function pc(k,u){return u?k*100/u:0;}
function f1(n){return (Math.round(n*10)/10).toFixed(1);}
function arrow(n){return n>0?'▲ +'+f1(n)+'%':'▼ '+f1(n)+'%';}
function when(t){var a=new Date(t),b=new Date(d.at);var days=Math.round((new Date(b.getFullYear(),b.getMonth(),b.getDate())-new Date(a.getFullYear(),a.getMonth(),a.getDate()))/864e5);if(days<=0)return 'today at '+a.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});return a.toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'})+' ('+(days===1?'yesterday':days+' days ago')+')';}
setTimeout(function(){box.innerHTML='';var h=document.createElement('b');h.textContent=copied?'Copied for StudyFlow ✓':cp?'Copying…':'Ready for StudyFlow';box.appendChild(h);
var pr=document.createElement('div');pr.style.cssText='margin:10px 0 4px';var hd=document.createElement('div');hd.style.cssText='font-weight:600;margin-bottom:4px';hd.textContent=base?'Progress since your last copy on '+when(base.at)+':':'Your progress now:';pr.appendChild(hd);
var pv={};if(base&&base.courses)base.courses.forEach(function(c){pv[c.id]=c;});var nk=0,nu=0,ok=0,ou=0,tk=0,tu=0,cmp=0;
now.forEach(function(c){var o=pv[c.id];tk+=c.done;tu+=c.total;var row=document.createElement('div');row.style.cssText='margin:6px 0';var t=document.createElement('div');t.textContent=c.title+': '+f1(pc(c.done,c.total))+'% ('+c.done+'/'+c.total+')';row.appendChild(t);
if(o){cmp++;nk+=c.done;nu+=c.total;ok+=o.done;ou+=o.total;var dd=c.done-o.done,dp=pc(c.done,c.total)-pc(o.done,o.total),parts=[];if(Math.abs(dp)>=0.05)parts.push(arrow(dp));parts.push(dd>0?dd+' more done':dd<0?(-dd)+' fewer marked done':'no new lectures');if(c.total!==o.total)parts.push('course now has '+c.total+' items (was '+o.total+')');
var g=document.createElement('div');g.style.cssText='font-weight:600;color:'+(dd>0?'#30d158':dd<0?'#ff9f0a':'#a1a1a6');g.textContent=parts.join(' · ');row.appendChild(g);}
pr.appendChild(row);});
if(now.length>1){var all=document.createElement('div');all.style.cssText='margin-top:6px;padding-top:6px;border-top:1px solid #3a3a3c';var od=pc(nk,nu)-pc(ok,ou);all.textContent='All '+now.length+' courses: '+f1(pc(tk,tu))+'%'+(cmp?(Math.abs(od)>=0.05?' ('+arrow(od)+')':' (no change)'):'');pr.appendChild(all);}
if(!base){var fn=document.createElement('div');fn.style.cssText='margin-top:6px;color:#a1a1a6';fn.textContent='Saved as your starting point. Next time, this shows how much you moved since now.';pr.appendChild(fn);}
box.appendChild(pr);
var p=document.createElement('div');p.style.cssText='margin:8px 0;color:#a1a1a6';p.textContent='Now open StudyFlow → Courses → Update from Apna College → Paste.';box.appendChild(p);
var BLUE='background:#0a84ff;color:#fff;border:0;border-radius:9px;padding:8px 14px;font-weight:600;margin-right:8px;cursor:pointer;transition:background .15s';
var b=document.createElement('button');b.textContent=copied?'Copy again':'Copy';b.style.cssText=BLUE;box.appendChild(b);
var x=document.createElement('button');x.textContent='Close';x.style.cssText='background:#3a3a3c;color:#fff;border:0;border-radius:9px;padding:8px 14px;cursor:pointer';x.onclick=function(){box.remove();};box.appendChild(x);
var st=document.createElement('div');st.setAttribute('role','status');st.style.cssText='margin-top:8px;font-size:13px;color:#a1a1a6;min-height:1em';box.appendChild(st);
var ta=document.createElement('textarea');ta.value=text;ta.readOnly=true;ta.style.cssText='display:none;width:100%;height:80px;margin-top:8px;font-size:11px';box.appendChild(ta);
var tm=0;function showCopied(manual){copied=true;h.textContent='Copied for StudyFlow ✓';ta.style.display='none';if(!manual){b.textContent='Copy again';return;}b.textContent='Copied ✓';b.style.background='#248a3d';st.style.color='#30d158';st.textContent='Copied at '+new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit',second:'2-digit'})+'. Now paste it in StudyFlow.';clearTimeout(tm);tm=setTimeout(function(){b.textContent='Copy again';b.style.background='#0a84ff';},2000);}
function copyFailed(){b.textContent='Copy';b.style.background='#0a84ff';st.style.color='#ff9f0a';st.textContent='Couldn’t copy automatically. The text below is selected: press Cmd+C (on iPhone: long-press → Copy).';ta.style.display='block';ta.focus();ta.select();}
b.onclick=function(){b.textContent='Copying…';st.textContent='';try{navigator.clipboard.writeText(text).then(function(){showCopied(true);},copyFailed);}catch(e){copyFailed();}};
if(cp&&!copied)cp.then(function(){showCopied(false);},function(){h.textContent='Ready for StudyFlow';st.textContent='Click Copy to put it on your clipboard.';});
},300);
}).catch(function(e){box.textContent='StudyFlow could not read your courses ('+e.message+'). Make sure you are logged in to apnacollege.in.';setTimeout(function(){box.remove();},8000);});
})();`;
  return code;
}

export function bookmarkletURL(courseIds: string[]): string {
  const min = bookmarkletSource(courseIds)
    .split('\n')
    .map((l) => l.trim())
    .join('');
  return 'javascript:' + encodeURIComponent(min);
}
