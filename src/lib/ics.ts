import { fmtMinutes } from '../engine/dates';
import type { DayPlan, Track } from '../engine/types';

const pad = (n: number) => String(n).padStart(2, '0');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

function stamp(date: string, hhmm: string, addMin = 0) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = h * 60 + m + addMin;
  const day = new Date(`${date}T00:00:00`);
  day.setMinutes(total);
  return `${day.getFullYear()}${pad(day.getMonth() + 1)}${pad(day.getDate())}T${pad(day.getHours())}${pad(day.getMinutes())}00`;
}

/**
 * One calendar event per study day, with an alert at the start time. Importing
 * it into Apple Calendar gives reminders on iPhone and Mac without any server.
 * Re-export after the plan changes; events keep stable ids so a re-import
 * replaces them.
 */
export function buildICS(days: DayPlan[], tracks: Track[], startTime: string, alertMinutesBefore = 10): string {
  const name = new Map(tracks.map((t) => [t.id, t.short]));
  const now = new Date();
  const dtstamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}00Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StudyFlow//Study plan//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:StudyFlow'];
  for (const day of days) {
    if (!day.tasks.length) continue;
    const revisions = day.tasks.filter((t) => t.type === 'revision').length;
    const courses = [...new Set(day.tasks.filter((t) => t.type !== 'revision').map((t) => name.get(t.trackId)))].join(', ');
    const summary = `StudyFlow · ${fmtMinutes(day.planned)}${courses ? ` · ${courses}` : ''}${revisions ? ` · ${revisions} revision${revisions > 1 ? 's' : ''}` : ''}`;
    const desc = day.tasks.map((t) => `• ${t.title} (${name.get(t.trackId)}, ${fmtMinutes(t.minutes)})`).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:studyflow-${day.date}@studyflow.app`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${stamp(day.date, startTime)}`,
      `DTEND:${stamp(day.date, startTime, Math.max(15, day.planned))}`,
      `SUMMARY:${esc(summary)}`,
      `DESCRIPTION:${esc(desc)}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(summary)}`,
      `TRIGGER:-PT${alertMinutesBefore}M`,
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
