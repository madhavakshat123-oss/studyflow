// Generates the Scriptable (iOS) widget script with your sync details filled in.
// This is a Scriptable widget, not a native WidgetKit widget: it runs inside the
// free Scriptable app, and iOS decides how often it refreshes.

export function scriptableScript(cfg: { supabaseUrl: string; anonKey: string; token: string; appUrl: string }) {
  return SCRIPT.replace('__SUPABASE_URL__', cfg.supabaseUrl)
    .replace('__ANON_KEY__', cfg.anonKey)
    .replace('__WIDGET_TOKEN__', cfg.token)
    .replace('__APP_URL__', cfg.appUrl);
}

export const SCRIPT = String.raw`// StudyFlow widget for Scriptable (https://scriptable.app)
// Shows today's plan on your Home Screen and schedules study + revision reminders.
// Setup: paste into a new Scriptable script named "StudyFlow", run it once
// (allow notifications), then add a Scriptable widget and pick this script.

const SUPABASE_URL = "__SUPABASE_URL__";
const ANON_KEY = "__ANON_KEY__";      // publishable key: safe to keep here
const WIDGET_TOKEN = "__WIDGET_TOKEN__"; // read-only token; regenerate in StudyFlow to revoke
const APP_URL = "__APP_URL__";

const fm = FileManager.local();
const cachePath = fm.joinPath(fm.documentsDirectory(), "studyflow-cache.json");

async function load() {
  try {
    const req = new Request(SUPABASE_URL + "/rest/v1/rpc/sf_widget_feed");
    req.method = "POST";
    req.headers = { apikey: ANON_KEY, Authorization: "Bearer " + ANON_KEY, "Content-Type": "application/json" };
    req.body = JSON.stringify({ widget_token: WIDGET_TOKEN });
    req.timeoutInterval = 10;
    const data = await req.loadJSON();
    if (data && data.date) { fm.writeString(cachePath, JSON.stringify(data)); return { data, stale: false }; }
  } catch (e) {}
  if (fm.fileExists(cachePath)) return { data: JSON.parse(fm.readString(cachePath)), stale: true };
  return { data: null, stale: true };
}

const fmt = (m) => { m = Math.round(m || 0); if (m < 60) return m + "m"; const h = Math.floor(m / 60), r = m % 60; return r ? h + "h " + r + "m" : h + "h"; };
const BG = new Color("#121214"), TEXT = Color.white(), DIM = new Color("#a1a1a6"), ACCENT = new Color("#338ced"), GOOD = new Color("#30d158");

function todayISO() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }

function bar(widthPt, pct, color) {
  const ctx = new DrawContext(); ctx.size = new Size(widthPt, 6); ctx.opaque = false; ctx.respectScreenScale = true;
  const bg = new Path(); bg.addRoundedRect(new Rect(0, 0, widthPt, 6), 3, 3); ctx.addPath(bg); ctx.setFillColor(new Color("#ffffff", 0.12)); ctx.fillPath();
  const w = Math.max(6, widthPt * Math.max(0, Math.min(1, pct)));
  const fg = new Path(); fg.addRoundedRect(new Rect(0, 0, w, 6), 3, 3); ctx.addPath(fg); ctx.setFillColor(color); ctx.fillPath();
  return ctx.getImage();
}

function build(data, stale) {
  const fam = config.widgetFamily || "medium";
  const w = new ListWidget(); w.backgroundColor = BG; w.url = APP_URL; w.setPadding(14, 14, 14, 14);
  if (!data) { const t = w.addText("StudyFlow: open the app once and turn on the widget in Settings."); t.textColor = DIM; t.font = Font.systemFont(12); return w; }
  const isToday = data.date === todayISO();
  const head = w.addStack(); head.centerAlignContent();
  const title = head.addText("StudyFlow"); title.font = Font.boldSystemFont(13); title.textColor = ACCENT;
  head.addSpacer();
  const streak = head.addText("🔥 " + (data.streak || 0)); streak.font = Font.mediumSystemFont(12); streak.textColor = DIM;
  w.addSpacer(6);
  const done = isToday ? data.doneMin : 0;
  const pct = data.targetMin ? done / data.targetMin : 0;
  const big = w.addText(fmt(done) + " / " + fmt(data.targetMin)); big.font = Font.boldSystemFont(fam === "small" ? 18 : 20); big.textColor = TEXT;
  w.addSpacer(4);
  w.addImage(bar(fam === "small" ? 120 : 290, pct, pct >= 1 ? GOOD : ACCENT));
  w.addSpacer(8);
  const tasks = isToday ? (data.tasks || []) : [];
  const max = fam === "small" ? 2 : fam === "medium" ? 3 : 8;
  if (!tasks.length) { const t = w.addText(isToday ? "Nothing left today 🎉" : "Open StudyFlow to refresh today's plan"); t.font = Font.systemFont(12); t.textColor = DIM; }
  for (const task of tasks.slice(0, max)) {
    const row = w.addStack(); row.centerAlignContent(); row.spacing = 6;
    const dot = row.addText("●"); dot.font = Font.systemFont(9); dot.textColor = new Color(task.color || "#888888");
    const tt = row.addText(task.title); tt.font = Font.systemFont(12); tt.textColor = TEXT; tt.lineLimit = 1;
    row.addSpacer();
    const mm = row.addText(fmt(task.minutes)); mm.font = Font.systemFont(11); mm.textColor = DIM;
    w.addSpacer(3);
  }
  if (fam === "large" && data.courses) {
    w.addSpacer(8);
    for (const c of data.courses) {
      const row = w.addStack(); row.centerAlignContent();
      const n = row.addText(c.name); n.font = Font.systemFont(11); n.textColor = DIM; row.addSpacer();
      const p = row.addText(c.pct + "%"); p.font = Font.mediumSystemFont(11); p.textColor = TEXT;
      w.addSpacer(2);
    }
  }
  w.addSpacer();
  const foot = w.addText((stale ? "Offline · " : "") + (tasks.length > max ? "+" + (tasks.length - max) + " more · " : "") + "Backlog " + ((data.backlog?.carriedTasks || 0) + (data.backlog?.overdueRevisions || 0)));
  foot.font = Font.systemFont(10); foot.textColor = DIM;
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  return w;
}

// Local reminders for the next 7 days, from the synced plan. Runs when the
// script is run in the app or from a Shortcuts automation.
async function scheduleReminders(data) {
  if (!data || !data.days) return 0;
  const pending = await Notification.allPending();
  const old = pending.filter((n) => (n.identifier || "").startsWith("studyflow-")).map((n) => n.identifier);
  if (old.length) Notification.removePending(old);
  const [h, m] = (data.reminderTime || "18:30").split(":").map(Number);
  let count = 0;
  for (const day of data.days) {
    if (!day.minutes && !day.revisions) continue;
    const when = new Date(day.date + "T00:00:00"); when.setHours(h, m, 0, 0);
    if (when.getTime() < Date.now()) continue;
    const n = new Notification();
    n.identifier = "studyflow-" + day.date;
    n.title = "StudyFlow · " + fmt(day.minutes) + " planned";
    n.body = (day.first ? "Start with: " + day.first : "") + (day.revisions ? (day.first ? " · " : "") + day.revisions + " revision" + (day.revisions > 1 ? "s" : "") + " due" : "");
    n.openURL = APP_URL;
    n.setTriggerDate(when);
    await n.schedule();
    count++;
  }
  return count;
}

const { data, stale } = await load();
const widget = build(data, stale);
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  const n = await scheduleReminders(data);
  if (config.runsInApp) {
    await widget.presentMedium();
    if (data) {
      const a = new Alert(); a.title = "StudyFlow"; a.message = n + " reminder(s) scheduled for the next 7 days at " + (data.reminderTime || "18:30") + "."; a.addAction("OK"); await a.present();
    }
  }
}
Script.complete();
`;
