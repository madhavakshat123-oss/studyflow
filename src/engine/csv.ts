import type { Item, ItemKind, Topic, Track } from './types';

export const CSV_HEADER = 'track,module,topic,title,kind,duration_min,problems_target';

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export interface CsvImportResult {
  topics: Topic[];
  items: Item[];
  errors: string[];
  summary: { trackName: string; topics: number; items: number }[];
}

/**
 * Builds new topics/items from CSV rows. Rows are appended after whatever each
 * course already has, in file order. Nothing is invented: a row without a track
 * match or a title is reported as an error and skipped.
 */
export function importCSV(
  text: string,
  tracks: Track[],
  existingTopics: Topic[],
  existingMaxOrder: Map<string, number>,
  newId: () => string,
  now: number,
): CsvImportResult {
  const rows = parseCSV(text.trim());
  const errors: string[] = [];
  if (!rows.length) return { topics: [], items: [], errors: ['The file is empty.'], summary: [] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const required = ['track', 'topic', 'title'];
  for (const r of required) if (col(r) === -1) errors.push(`Missing column "${r}". Expected: ${CSV_HEADER}`);
  if (errors.length) return { topics: [], items: [], errors, summary: [] };

  const findTrack = (name: string) => {
    const n = name.trim().toLowerCase();
    return tracks.find((t) => t.name.toLowerCase() === n || t.short.toLowerCase() === n || t.id === n);
  };
  const topicKey = (trackId: string, module: string, title: string) => `${trackId}|${module.trim().toLowerCase()}|${title.trim().toLowerCase()}`;
  const topicMap = new Map<string, Topic>();
  let topicOrder = existingTopics.reduce((m, t) => Math.max(m, t.order), 0);
  for (const t of existingTopics) if (!t.deleted) topicMap.set(topicKey(t.trackId, t.module, t.title), t);
  const order = new Map(existingMaxOrder);
  const newTopics: Topic[] = [];
  const items: Item[] = [];

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? '').trim() : '');
    const track = findTrack(get('track'));
    if (!track) {
      errors.push(`Line ${line}: no course called "${get('track')}".`);
      return;
    }
    const title = get('title');
    const topicTitle = get('topic');
    if (!title || !topicTitle) {
      errors.push(`Line ${line}: topic and title are required.`);
      return;
    }
    const module = get('module');
    const kindRaw = get('kind').toLowerCase();
    const kind: ItemKind = kindRaw === 'problem' ? 'problem' : kindRaw === 'task' ? 'task' : 'lecture';
    const durRaw = get('duration_min');
    const duration = durRaw ? Number(durRaw) : 30;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 600) {
      errors.push(`Line ${line}: duration "${durRaw}" must be 1–600 minutes.`);
      return;
    }
    const k = topicKey(track.id, module, topicTitle);
    let topic = topicMap.get(k);
    if (!topic) {
      const pt = Number(get('problems_target') || 0);
      topic = {
        id: newId(),
        trackId: track.id,
        module,
        title: topicTitle,
        order: ++topicOrder,
        problemsTarget: Number.isFinite(pt) && pt > 0 ? Math.round(pt) : 0,
        updatedAt: now,
      };
      topicMap.set(k, topic);
      newTopics.push(topic);
    }
    const next = (order.get(track.id) ?? 0) + 1;
    order.set(track.id, next);
    items.push({
      id: newId(),
      trackId: track.id,
      topicId: topic.id,
      kind,
      title,
      order: next,
      durationMin: Math.round(duration),
      updatedAt: now,
    });
  });

  const summary = tracks
    .map((t) => ({
      trackName: t.name,
      topics: newTopics.filter((x) => x.trackId === t.id).length,
      items: items.filter((x) => x.trackId === t.id).length,
    }))
    .filter((s) => s.items > 0);
  return { topics: newTopics, items, errors, summary };
}

export function exportCSV(tracks: Track[], topics: Topic[], items: Item[]): string {
  const esc = (s: string | number) => {
    const v = String(s);
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const tById = new Map(tracks.map((t) => [t.id, t]));
  const tpById = new Map(topics.map((t) => [t.id, t]));
  const lines = [CSV_HEADER];
  const sorted = items
    .filter((i) => !i.deleted)
    .sort((a, b) => {
      const pa = tById.get(a.trackId)?.priority ?? 0;
      const pb = tById.get(b.trackId)?.priority ?? 0;
      return pa === pb ? a.order - b.order : pa - pb;
    });
  for (const it of sorted) {
    const t = tById.get(it.trackId);
    const tp = tpById.get(it.topicId);
    if (!t || !tp) continue;
    lines.push([t.name, tp.module, tp.title, it.title, it.kind, it.durationMin, tp.problemsTarget || ''].map(esc).join(','));
  }
  return lines.join('\n') + '\n';
}
