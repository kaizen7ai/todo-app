// Daily / Weekly To-Do — all data lives in localStorage.
// Data shape: {
//   daily:   { "YYYY-MM-DD": Task[] },
//   weekly:  { "YYYY-MM-DD" (Monday): Task[] },
// }
// Saves from versions with a Monthly page may also hold "monthly" and "monthWeeks"; they're kept as-is
// (still in backups) but no longer shown.
// A weekly plan can also show on the Daily page: on every day from startDate to endDate ("YYYY-MM-DD",
//   both set or neither). Checked off there for one day only → that day is in its daysDone list;
//   checked off everywhere → done. On the Daily page it's a group: daily tasks with parentId = its id are
//   its sub-items (on the days it covers; otherwise, or if parentId points elsewhere, they're in "Others").
//   A weekly plan can be timed (timeSpent/sessions) on any of its days, sub-items or not.
// Task: { id, text, done, priority: "high" | "normal" | "low", due, dueTime, dueDate, doneOn, alarms, timeSpent, createdAt }
//   Daily tasks use dueTime ("HH:MM") and optionally dueDate ("YYYY-MM-DD", a later day).
//     A task is stored in the list of the day it was added (its "home" day). With a dueDate it also
//     shows on every day up to the deadline day — or up to doneOn, the day it was checked off.
//   Weekly goals use due ("YYYY-MM-DD").
//   alarms = [{ id, at: "YYYY-MM-DDTHH:MM" (local time), note, fired }] — each rings once at its own time,
//     independent of the deadline.
//   timeSpent = total ms tracked with the timer.
//   sessions  = [[startMs, endMs], …] — each timer session (used by the Stats page).
//     Time tracked before sessions were recorded only counts toward "All time".

const STORAGE_KEY = "todo-app-v1";
const SORT_KEY = "todo-app-sort";
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MISSED_ALARM_GRACE = 12 * 3600000; // an alarm missed while the app was closed still rings within 12h
const KIND_LABEL = { daily: "Daily task", weekly: "Weekly goal" };
const PERIOD_WORD = { daily: "day", weekly: "week" };
const KINDS = ["daily", "weekly"]; // the plan lists in data

let dailyIndex = null; // "YYYY-MM-DD" → daily tasks visible that day (see dailyOn; reset on save)
let data = loadData();
let view = "daily";                    // "daily" | "weekly" | "stats" | "all"
let cursor = startOfDay(new Date());   // selected day; the weekly view uses the week containing it
let sortMode = localStorage.getItem(SORT_KEY) === "deadline" ? "deadline" : "importance";
let composerPriority = "normal";
let doneOpen = false;                  // "Completed" section expanded?

// ---------- Icons (inline SVG, stroke = currentColor) ----------
const ICON = {
  play: '<path d="M8 5.5v13l10.5-6.5z" class="fill"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" class="fill"/>',
  pause: '<rect x="7" y="5.5" width="3.6" height="13" rx="1" class="fill"/><rect x="13.4" y="5.5" width="3.6" height="13" rx="1" class="fill"/>',
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
  next: '<path d="M5 12h12M13 7l5 5-5 5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  range: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M8 15h8M13.5 12.5L16 15l-2.5 2.5"/>',
  chevron: '<path d="M9.5 6l6 6-6 6"/>',
};

// ---------- Collapsed sections (remembered in this browser/app) ----------
// groups: "YYYY-MM-DD|groupId" → collapsed on that day only. others / alarms / agenda: one setting for every day.
// agendaDays: "YYYY-MM-DD" → that day's tasks folded in the Weekly "Day by day" list.
const COLLAPSE_KEY = "todo-app-collapsed";
const collapsed = { groups: {}, agendaDays: {}, others: false, alarms: false, agenda: false };
try {
  const saved = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || "{}");
  for (const k of ["others", "alarms", "agenda"]) collapsed[k] = saved[k] === true;
  // Forget days older than 60 days so the lists don't grow forever
  const oldest = (() => { const d = new Date(); d.setDate(d.getDate() - 60); return d.toISOString().slice(0, 10); })();
  for (const [k, v] of Object.entries(saved.groups || {})) if (v === true && k.slice(0, 10) >= oldest) collapsed.groups[k] = true;
  for (const [k, v] of Object.entries(saved.agendaDays || {})) if (v === true && k >= oldest) collapsed.agendaDays[k] = true;
} catch (_) { /* start with everything open */ }
function saveCollapsed() {
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed)); } catch (_) { /* not remembered */ }
}
function groupFolded(dayKey, id) {
  return !!collapsed.groups[`${dayKey}|${id}`];
}
function setGroupFolded(dayKey, id, folded) {
  if (folded) collapsed.groups[`${dayKey}|${id}`] = true;
  else delete collapsed.groups[`${dayKey}|${id}`];
}
// The arrow button that folds/unfolds something; points down when open
function foldButton(open, what, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "fold" + (open ? " open" : "");
  b.innerHTML = icon("chevron");
  b.title = (open ? "Collapse " : "Expand ") + what;
  b.setAttribute("aria-label", b.title);
  b.setAttribute("aria-expanded", String(open));
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}
function icon(name) {
  return `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
}

// ---------- Date helpers ----------
function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function startOfWeek(d) {
  // Weeks start on Monday
  const x = startOfDay(d);
  const day = (x.getDay() + 6) % 7; // Mon=0 … Sun=6
  return addDays(x, -day);
}
function toKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function fromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function sameDay(a, b) {
  return toKey(a) === toKey(b);
}
function fmt(d, opts) {
  return d.toLocaleDateString(undefined, opts);
}
function fmtTime(time) {
  const [h, m] = time.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
function fmtDuration(ms) {
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "<1m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function fmtLeft(ms) {
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d) return `${d}d ${h}h left`;
  if (h) return `${h}h ${m}m left`;
  return `${m}m left`;
}

// ---------- Storage ----------
function loadData() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (isValidData(parsed)) return normalize(parsed);
  } catch (_) { /* fall through */ }
  return { daily: {}, weekly: {} };
}
function isValidData(d) {
  return !!(d && d.daily && d.weekly);
}
function normalize(d) {
  // Daily tasks use a time-only deadline; drop date deadlines from older versions.
  for (const tasks of Object.values(d.daily)) for (const t of tasks) delete t.due;
  const out = { daily: d.daily, weekly: d.weekly };
  // Old "N minutes before the deadline" alarms → one alarm at that exact time (if still ahead)
  for (const [kind, bucket] of Object.entries(out)) {
    for (const [key, tasks] of Object.entries(bucket)) {
      for (const t of tasks) {
        if (t.remind != null) {
          let anchor = null;
          if (kind === "daily") anchor = dailyDeadline(key, t);
          else if (t.due) (anchor = fromKey(t.due)).setHours(9, 0, 0, 0);
          const at = anchor && new Date(anchor.getTime() - t.remind * 60000);
          if (at && at > new Date()) (t.alarms ||= []).push({ id: newId(), at: toLocalDT(at), note: "" });
        }
        delete t.remind;
        delete t.alarmFired;
      }
    }
  }
  // Left over from the removed Monthly page: kept untouched, not shown
  if (d.monthly) out.monthly = d.monthly;
  if (d.monthWeeks) out.monthWeeks = d.monthWeeks;
  return out;
}
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
// Date → "YYYY-MM-DDTHH:MM" in local time (the datetime-local input format)
function toLocalDT(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${toKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function save() {
  dailyIndex = null; // multi-day spans may have changed
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// ---------- Multi-day daily tasks ----------
// Last day a daily task shows on: its deadline day (if later than home), cut short on the day it was done
function spanEndKey(homeKey, task) {
  let end = task.dueDate && task.dueDate > homeKey ? task.dueDate : homeKey;
  if (task.done && task.doneOn && task.doneOn < end) end = task.doneOn > homeKey ? task.doneOn : homeKey;
  return end;
}
function isMultiDay(homeKey, task) {
  return !!task.dueDate && task.dueDate > homeKey;
}
function dailyOn(dayKey) {
  if (!dailyIndex) {
    dailyIndex = new Map();
    for (const [home, tasks] of Object.entries(data.daily)) {
      for (const t of tasks) {
        const end = spanEndKey(home, t);
        let d = fromKey(home);
        for (let k = home, n = 0; k <= end && n < 400; n++) {
          if (!dailyIndex.has(k)) dailyIndex.set(k, []);
          dailyIndex.get(k).push(t);
          d = addDays(d, 1);
          k = toKey(d);
        }
      }
    }
  }
  return dailyIndex.get(dayKey) || [];
}
// Weekly plans whose days include dayKey, as shown on the Daily page: copies marked weekly: true,
// done if the whole plan is done or that day was checked off. Changes go to the stored plan by id.
function weeklyOn(dayKey) {
  const out = [];
  for (const tasks of Object.values(data.weekly)) {
    for (const t of tasks) {
      if (!t.startDate || t.startDate > dayKey || t.endDate < dayKey) continue;
      const dayDone = (t.daysDone || []).includes(dayKey);
      out.push({ ...t, weekly: true, dayKey, wholeDone: !!t.done, done: !!t.done || dayDone });
    }
  }
  return out;
}
// A week's weekly plans: the ones added that week, plus ones from other weeks whose days reach into it
function weeklyIn(weekKey) {
  const end = toKey(addDays(fromKey(weekKey), 6));
  const visiting = Object.entries(data.weekly)
    .filter(([k]) => k !== weekKey)
    .flatMap(([, tasks]) => tasks)
    .filter((t) => t.startDate && t.startDate <= end && t.endDate >= weekKey);
  return [...(data.weekly[weekKey] || []), ...visiting];
}
// ---------- Groups on the Daily page ----------
// A weekly plan shown on a day is a group there; daily tasks with its id as parentId are its sub-items
// on the days the plan covers. Every other daily task is in "Others".
function groupOf(task) {
  const found = task.parentId && findTask(task.parentId);
  return found && found.kind === "weekly" ? found.task : null;
}
// Sub-items of a weekly plan on one day
function childrenOn(groupId, dayKey) {
  return dailyOn(dayKey).filter((t) => t.parentId === groupId);
}
// "Group › item" for sub-items, the plain name otherwise
function fullName(task) {
  const g = groupOf(task);
  return g ? `${g.text} › ${task.text}` : task.text;
}
// Does a weekly plan show on the Daily page on dayKey?
function coversDay(plan, dayKey) {
  return !!plan?.startDate && plan.startDate <= dayKey && plan.endDate >= dayKey;
}
// A day's daily list split into groups (weekly plans) with their sub-items, and Others
function splitDay(tasks) {
  const groups = tasks.filter((t) => t.weekly);
  const kids = new Map(groups.map((g) => [g.id, []]));
  const others = [];
  for (const t of tasks) {
    if (t.weekly) continue;
    if (kids.has(t.parentId)) kids.get(t.parentId).push(t);
    else others.push(t);
  }
  return { groups, kids, others };
}

// Tasks shown in a period's list (daily lists include multi-day tasks from earlier days and weekly plans set for that day)
function tasksFor(kind, key) {
  return kind === "daily" ? [...dailyOn(key), ...weeklyOn(key)] : weeklyIn(key);
}
// startDate/endDate from two date boxes: both or neither, in order (one date alone = that single day)
function cleanRange(a, b) {
  if (!a && !b) return { startDate: null, endDate: null };
  a ||= b;
  b ||= a;
  return a <= b ? { startDate: a, endDate: b } : { startDate: b, endDate: a };
}
// "Mon, Dec 1 – Fri, Dec 5" (or one day)
function fmtRange(start, end) {
  const f = (k) => fmt(fromKey(k), { weekday: "short", month: "short", day: "numeric" });
  return start === end ? f(start) : `${f(start)} – ${f(end)}`;
}
// The day a daily task gets checked off on: today, kept inside its home..deadline range
function doneOnFor(task) {
  const found = findTask(task.id);
  if (!found || found.kind !== "daily") return undefined;
  const today = toKey(new Date());
  const end = task.dueDate && task.dueDate > found.key ? task.dueDate : found.key;
  return today < found.key ? found.key : today > end ? end : today;
}
function daysBetween(fromK, toK) {
  return Math.round((fromKey(toK) - fromKey(fromK)) / 86400000);
}

// ---------- Current list ----------
function keyFor(kind, date) {
  if (kind === "daily") return toKey(date);
  return toKey(startOfWeek(date));
}
function currentBucket() {
  return data[view];
}
function currentKey() {
  return keyFor(view, cursor);
}
function stepPeriod(dir) {
  return addDays(cursor, view === "daily" ? dir : dir * 7);
}
function currentTasks() {
  return tasksFor(view, currentKey());
}

// Does the task have a deadline (in the current view's terms)?
function hasDeadline(task) {
  return view === "daily" && !task.weekly ? !!(task.dueTime || task.dueDate) : !!task.due;
}

function newTask(text, priority = "normal", deadline = {}) {
  const task = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    text,
    done: false,
    priority,
    createdAt: new Date().toISOString(),
  };
  if (deadline.due) task.due = deadline.due;
  if (deadline.dueTime) task.dueTime = deadline.dueTime;
  if (deadline.dueDate) task.dueDate = deadline.dueDate;
  return task;
}

// ---------- Sorting ----------
const PRIORITY_ORDER = { high: 0, normal: 1, low: 2 };
function dueStamp(t, dayKey = currentKey()) {
  if (t.due) return fromKey(t.due).getTime();
  const d = dailyDeadline(dayKey, t);
  return d ? d.getTime() : null;
}
function compareDue(a, b, dayKey) {
  // Earliest deadline first; tasks without a deadline last
  const ad = dueStamp(a, dayKey);
  const bd = dueStamp(b, dayKey);
  if (ad === bd) return 0;
  if (ad == null) return 1;
  if (bd == null) return -1;
  return ad - bd;
}
// For day previews (week agenda): open first, then by deadline
function sortDayTasks(tasks, dayKey) {
  return [...tasks].sort((a, b) => (a.done !== b.done ? (a.done ? 1 : -1) : compareDue(a, b, dayKey)));
}
function comparePriority(a, b) {
  return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
}
function sortTasks(tasks) {
  // "importance" = priority → deadline; "deadline" = deadline → priority. Stable otherwise.
  const [first, second] = sortMode === "deadline" ? [compareDue, comparePriority] : [comparePriority, compareDue];
  return [...tasks].sort((a, b) => first(a, b) || second(a, b));
}

// ---------- Deadlines ----------
// The exact moment a task is due; null if it has no deadline.
// Daily = that day at dueTime; weekly = end of the due date.
function deadlineOf(kind, key, task) {
  if (kind === "daily") {
    return dailyDeadline(key, task);
  }
  return task.due ? addDays(fromKey(task.due), 1) : null;
}

// A daily task's deadline: on its dueDate (or the list's day) at dueTime; date only = end of that day
function dailyDeadline(key, task) {
  if (!task.dueTime && !task.dueDate) return null;
  const d = fromKey(task.dueDate || key);
  if (!task.dueTime) return addDays(d, 1);
  const [h, m] = task.dueTime.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return d;
}

// "Today" / "Tomorrow" / "Thu, Nov 26"
function relDay(key) {
  const diff = daysBetween(toKey(new Date()), key);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return fmt(fromKey(key), { weekday: "short", month: "short", day: "numeric" });
}

// When a daily task is due, as seen from the list of dayKey: "10:00 AM", or "Thu, Nov 26 · 10:00 AM" when it's another day
function fmtDailyWhen(task, dayKey) {
  const dueDay = task.dueDate || dayKey;
  const time = task.dueTime ? fmtTime(task.dueTime) : "";
  if (dueDay === dayKey) return time || "End of day";
  return time ? `${relDay(dueDay)} · ${time}` : relDay(dueDay);
}

// Compact form for day previews: "10:00 AM" on the deadline day, "→ Thu" on the days before it
function shortWhen(task, dayKey) {
  if (task.dueDate && task.dueDate !== dayKey) return "→ " + fmt(fromKey(task.dueDate), { weekday: "short" });
  if (task.dueTime) return fmtTime(task.dueTime);
  return task.dueDate ? "End of day" : "";
}

// Label + style for a daily deadline, as seen from the list of dayKey, relative to now
function dailyDueInfo(task, dayKey, now = new Date()) {
  const deadline = dailyDeadline(dayKey, task);
  if (!deadline) return null;
  const when = fmtDailyWhen(task, dayKey);
  const mins = Math.ceil((deadline - now) / 60000);
  if (task.done) return { text: `By ${when}`, cls: "" };
  if (mins < 0) return { text: `Overdue · ${when}`, cls: "overdue" };
  if (mins === 0) return { text: `Due now · ${when}`, cls: "soon" };
  if (mins <= 60) return { text: `Due in ${mins} min`, cls: "soon" };
  return { text: `By ${when}`, cls: "" };
}

// Label + style for a date deadline (weekly) relative to today
function dueInfo(due, today, done) {
  const d = fromKey(due);
  const days = Math.round((d - today) / 86400000);
  const short = fmt(d, { month: "short", day: "numeric" });
  if (done) return { text: `Due ${short}`, cls: "" };
  if (days < 0) return { text: `Overdue · ${short}`, cls: "overdue" };
  if (days === 0) return { text: "Due today", cls: "soon" };
  if (days === 1) return { text: "Due tomorrow", cls: "soon" };
  if (days < 7) return { text: `Due in ${days} days`, cls: "" };
  return { text: `Due ${short}`, cls: "" };
}

function deadlineLabel(task, today) {
  if (!hasDeadline(task)) return null;
  return view === "daily" && !task.weekly ? dailyDueInfo(task, currentKey()) : dueInfo(task.due, today, task.done);
}

// Map of "YYYY-MM-DD" → unfinished goals and multi-day daily tasks whose deadline is that day
function deadlineIndex() {
  const idx = {};
  for (const kind of KINDS) {
    const bucket = data[kind];
    for (const tasks of Object.values(bucket)) {
      for (const t of tasks) {
        if (t.done) continue;
        const day = kind === "daily" ? t.dueDate : t.due;
        if (day) (idx[day] ||= []).push(`${t.text} (${KIND_LABEL[kind].toLowerCase()})`);
      }
    }
  }
  return idx;
}

function findTask(id) {
  if (!id) return null;
  for (const kind of KINDS) {
    for (const [key, tasks] of Object.entries(data[kind])) {
      const task = tasks.find((t) => t.id === id);
      if (task) return { kind, key, task };
    }
  }
  return null;
}

// ---------- Alarms ----------
// Alarms not yet rung, earliest first
function pendingAlarms(task) {
  return (task.alarms || []).filter((a) => !a.fired).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
// "Today · 3:00 PM" / "Thu, Nov 26 · 3:00 PM"
function fmtAlarmWhen(at) {
  const d = new Date(at);
  return `${relDay(toKey(d))} · ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
// Short form for chips: "3:00 PM" today, "Thu 3:00 PM" otherwise
function fmtAlarmShort(at) {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return sameDay(d, new Date()) ? time : `${fmt(d, { weekday: "short" })} ${time}`;
}

// Ring every alarm whose time has come. Each rings once.
// An alarm missed while the app was closed still rings on the next start, if it's less than 12h late.
// Alarms of finished plans are marked as rung without ringing.
function checkAlarms() {
  const now = Date.now();
  let changed = false;
  for (const kind of KINDS) {
    for (const [key, tasks] of Object.entries(data[kind])) {
      for (const task of tasks) {
        for (const a of task.alarms || []) {
          if (a.fired) continue;
          const t = Date.parse(a.at);
          if (Number.isNaN(t) || t > now) continue;
          a.fired = true;
          changed = true;
          if (!task.done && now - t < MISSED_ALARM_GRACE) ringAlarm(kind, key, task, a);
        }
      }
    }
  }
  if (changed) {
    save();
    if (alarmDialogTaskId) renderAlarmDialog();
    if (view === "daily" && !els.dayAlarms.contains(document.activeElement)) renderDayAlarms();
  }
}

function ringAlarm(kind, key, task, alarm) {
  const kindLine = `${KIND_LABEL[kind]} · alarm for ${fmtAlarmShort(alarm.at)}`;

  playChime();
  showAlarmPopup(task, alarm, kindLine);

  const title = `⏰ ${fullName(task)}`;
  const body = alarm.note ? `${alarm.note}\n${kindLine}` : kindLine;
  if (window.desktop?.notify) {
    // Desktop app: a Windows notification from the main process (shows even while the window is in the tray)
    window.desktop.notify(title, body);
  } else if ("Notification" in window && Notification.permission === "granted") {
    const n = new Notification(title, { body, requireInteraction: true });
    n.onclick = () => {
      // The window may be hidden in the tray — ask the desktop app to bring it back
      if (window.desktop) window.desktop.focusMain();
      else window.focus();
      n.close();
    };
  }
}

const SNOOZE_MIN = 10;
function showAlarmPopup(task, alarm, sub) {
  const id = task.id;
  const box = document.createElement("div");
  box.className = "alarm";
  box.setAttribute("role", "alert");
  box.innerHTML = `
    <div class="alarm-icon">${icon("bell")}</div>
    <div class="alarm-body">
      <div class="alarm-title"></div>
      <div class="alarm-note"></div>
      <div class="alarm-sub"></div>
      <div class="alarm-actions">
        <button class="btn btn-ghost" data-act="snooze" title="Ring again in ${SNOOZE_MIN} minutes">Snooze ${SNOOZE_MIN}m</button>
        <button class="btn btn-ghost" data-act="dismiss">Dismiss</button>
        <button class="btn btn-primary" data-act="done">${icon("check")} Done</button>
      </div>
    </div>`;
  box.querySelector(".alarm-title").textContent = task.text;
  box.querySelector(".alarm-note").textContent = alarm.note || "";
  box.querySelector(".alarm-sub").textContent = sub;
  box.querySelector('[data-act="dismiss"]').addEventListener("click", () => box.remove());
  box.querySelector('[data-act="snooze"]').addEventListener("click", () => {
    const found = findTask(id);
    const a = found && (found.task.alarms || []).find((x) => x.id === alarm.id);
    if (a) {
      a.at = toLocalDT(new Date(Date.now() + SNOOZE_MIN * 60000));
      a.fired = false;
      save();
      render();
      toast(`Snoozed until ${fmtAlarmShort(a.at)}`);
    }
    box.remove();
  });
  box.querySelector('[data-act="done"]').addEventListener("click", () => {
    const found = findTask(id);
    if (found && !found.task.done) toggleDone(found.task);
    box.remove();
  });
  els.alarmStack.appendChild(box);
}

// ---------- Alarms dialog (several alarms per plan, each with a note) ----------
let alarmDialogTaskId = null;

function openAlarms(taskId) {
  alarmDialogTaskId = taskId;
  els.alarmAt.value = defaultAlarmAt(taskId);
  els.alarmNote.value = "";
  els.alarmError.textContent = "";
  renderAlarmDialog();
  if (!els.alarmDialog.open) els.alarmDialog.showModal();
  els.alarmAt.focus();
  requestNotifyPermission();
}

// A sensible starting time: the next quarter hour from now, or 9:00 AM on the plan's day if that's in the future
function defaultAlarmAt(taskId) {
  const found = findTask(taskId);
  if (found && found.kind === "daily" && found.key > toKey(new Date())) return `${found.key}T09:00`;
  const d = new Date(Date.now() + 15 * 60000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  return toLocalDT(d);
}

function renderAlarmDialog() {
  const found = findTask(alarmDialogTaskId);
  if (!found) {
    els.alarmDialog.close();
    return;
  }
  const task = found.task;
  els.alarmTaskText.textContent = task.text;
  const list = [...(task.alarms || [])].sort((a, b) => (a.fired !== b.fired ? (a.fired ? 1 : -1) : a.at < b.at ? -1 : 1));
  els.alarmList.innerHTML = "";
  els.alarmEmpty.classList.toggle("hidden", list.length > 0);

  for (const a of list) {
    const li = document.createElement("li");
    li.className = "alarm-row" + (a.fired ? " fired" : "");

    const when = document.createElement("div");
    when.className = "alarm-when";
    when.innerHTML = icon("bell");
    const whenText = document.createElement("span");
    whenText.textContent = fmtAlarmWhen(a.at);
    const status = document.createElement("span");
    status.className = "alarm-status";
    const ms = Date.parse(a.at) - Date.now();
    status.textContent = a.fired ? "Rang" : ms > 0 ? "in " + fmtLeft(ms).replace(" left", "") : "now";
    when.append(whenText, status);

    const note = document.createElement("input");
    note.type = "text";
    note.className = "alarm-note-input";
    note.placeholder = "Add a note…";
    note.maxLength = 200;
    note.value = a.note || "";
    note.setAttribute("aria-label", "Alarm note");
    note.addEventListener("change", () => {
      a.note = note.value.trim();
      save();
      render();
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "act danger";
    del.innerHTML = icon("trash");
    del.title = "Delete this alarm";
    del.setAttribute("aria-label", del.title);
    del.addEventListener("click", () => {
      task.alarms = (task.alarms || []).filter((x) => x.id !== a.id);
      if (!task.alarms.length) delete task.alarms;
      save();
      renderAlarmDialog();
      render();
    });

    li.append(when, note, del);
    els.alarmList.append(li);
  }
}

function addAlarmFromDialog() {
  const found = findTask(alarmDialogTaskId);
  if (!found) return;
  const at = els.alarmAt.value;
  if (!at) {
    els.alarmError.textContent = "Pick a date and time.";
    return;
  }
  if (Date.parse(at) <= Date.now()) {
    els.alarmError.textContent = "That time has already passed.";
    return;
  }
  if ((found.task.alarms || []).some((a) => a.at === at && !a.fired)) {
    els.alarmError.textContent = "There's already an alarm at that time.";
    return;
  }
  (found.task.alarms ||= []).push({ id: newId(), at, note: els.alarmNote.value.trim() });
  save();
  els.alarmError.textContent = "";
  els.alarmNote.value = "";
  renderAlarmDialog();
  render();
}

// ---------- The day's alarms (Daily page) ----------
// Every alarm set for the shown day, from any plan (daily task, sub-item or weekly plan), by time.
// Upcoming ones by default; the ones that already rang on request.
const RUNG_KEY = "todo-app-show-rung";
let showRung = false;
try { showRung = localStorage.getItem(RUNG_KEY) === "1"; } catch (_) { /* default */ }

function alarmsOn(dayKey) {
  const out = [];
  for (const kind of KINDS) {
    for (const tasks of Object.values(data[kind])) {
      for (const task of tasks) {
        for (const a of task.alarms || []) if (a.at?.slice(0, 10) === dayKey) out.push({ kind, task, a });
      }
    }
  }
  return out.sort((x, y) => (x.a.at < y.a.at ? -1 : x.a.at > y.a.at ? 1 : 0));
}

function renderDayAlarms() {
  const box = els.dayAlarms;
  const all = view === "daily" ? alarmsOn(currentKey()) : [];
  box.classList.toggle("hidden", !all.length);
  box.innerHTML = "";
  if (!all.length) return;
  const rung = all.filter((x) => x.a.fired).length;
  const shown = showRung ? all : all.filter((x) => !x.a.fired);

  const head = document.createElement("div");
  head.className = "day-alarms-head";
  const folded = collapsed.alarms;
  box.classList.toggle("collapsed", folded);
  const h = document.createElement("h2");
  h.append(foldButton(!folded, "alarms", () => {
    collapsed.alarms = !folded;
    saveCollapsed();
    renderDayAlarms();
  }));
  h.insertAdjacentHTML("beforeend", icon("bell"));
  h.append(`Alarms · ${all.length - rung} upcoming`);
  head.append(h);
  if (folded) {
    box.append(head);
    return;
  }
  if (rung) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "link-btn";
    toggle.textContent = showRung ? "Hide rung" : `Show rung (${rung})`;
    toggle.addEventListener("click", () => {
      showRung = !showRung;
      try { localStorage.setItem(RUNG_KEY, showRung ? "1" : "0"); } catch (_) { /* not remembered */ }
      renderDayAlarms();
    });
    head.append(toggle);
  }
  box.append(head);

  const list = document.createElement("ul");
  list.className = "day-alarms-list";
  for (const x of shown) list.append(dayAlarmRow(x));
  if (!shown.length) {
    const li = document.createElement("li");
    li.className = "day-alarms-empty";
    li.textContent = "No more alarms this day.";
    list.append(li);
  }
  box.append(list);
}

function dayAlarmRow({ kind, task, a }) {
  const li = document.createElement("li");
  li.className = "day-alarm" + (a.fired ? " fired" : "");

  // Time (click to change)
  const time = document.createElement("input");
  time.type = "datetime-local";
  time.className = "day-alarm-time";
  time.value = a.at;
  time.title = "Alarm time · change it here";
  time.setAttribute("aria-label", "Alarm time");
  time.addEventListener("change", () => {
    const at = time.value;
    if (!at || at === a.at) return;
    if (Date.parse(at) <= Date.now()) {
      toast("That time has already passed. Pick a later time.");
      time.value = a.at;
      return;
    }
    const otherDay = at.slice(0, 10) !== a.at.slice(0, 10);
    a.at = at;
    a.fired = false; // a new future time rings again
    save();
    render();
    if (otherDay) toast(`Alarm moved to ${relDay(at.slice(0, 10))}`);
  });

  // Status: "in 2h 5m" / "Rang"
  const status = document.createElement("span");
  status.className = "alarm-status";
  const ms = Date.parse(a.at) - Date.now();
  status.textContent = a.fired ? "Rang" : ms > 0 ? "in " + fmtLeft(ms).replace(" left", "") : "now";

  // Plan it belongs to (click to open it)
  const main = document.createElement("div");
  main.className = "day-alarm-main";
  const name = document.createElement("button");
  name.type = "button";
  name.className = "day-alarm-task" + (task.done ? " done" : "");
  name.textContent = fullName(task);
  name.title = `${kind === "weekly" ? "Weekly plan" : "Daily task"}${task.done ? " (done)" : ""}\nClick to show it`;
  name.addEventListener("click", () => openTask(task.id));
  const note = document.createElement("input");
  note.type = "text";
  note.className = "alarm-note-input";
  note.placeholder = "Add a note…";
  note.maxLength = 200;
  note.value = a.note || "";
  note.setAttribute("aria-label", "Alarm note");
  note.addEventListener("change", () => {
    a.note = note.value.trim();
    save();
  });
  main.append(name, note);

  const del = document.createElement("button");
  del.type = "button";
  del.className = "act danger";
  del.innerHTML = icon("trash");
  del.title = "Delete this alarm";
  del.setAttribute("aria-label", del.title);
  del.addEventListener("click", () => {
    const found = findTask(task.id);
    if (!found) return;
    const t = found.task;
    const index = (t.alarms || []).findIndex((x) => x.id === a.id);
    t.alarms = (t.alarms || []).filter((x) => x.id !== a.id);
    if (!t.alarms.length) delete t.alarms;
    save();
    render();
    toast("Alarm deleted", {
      label: "Undo",
      run: () => {
        const back = findTask(task.id)?.task;
        if (!back) return;
        (back.alarms ||= []).splice(Math.max(0, index), 0, a);
        save();
        render();
      },
    });
  });

  li.append(time, status, main, del);
  return li;
}

// Show a plan in its list and flash it: on this day if it's here, else its own day (or week)
function openTask(id) {
  const found = findTask(id);
  if (!found) return;
  const here = view === "daily" && currentTasks().some((t) => t.id === id);
  if (!here) {
    if (found.kind === "daily") {
      view = "daily";
      cursor = fromKey(found.key);
    } else if (found.task.startDate) {
      const t = toKey(new Date());
      const { startDate: s, endDate: e } = found.task;
      view = "daily";
      cursor = fromKey(t < s ? s : t > e ? e : t);
    } else {
      view = "weekly";
      cursor = fromKey(found.key);
    }
    render();
  }
  if (found.task.done && found.kind === "daily" && !found.task.parentId) {
    doneOpen = true;
    els.doneGroup.open = true;
  }
  if (view === "daily" && found.kind === "daily" && unfoldFor(found.task)) render();
  const row = document.querySelector(`.task[data-id="${CSS.escape(id)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("flash");
  void row.offsetWidth; // restart the animation
  row.classList.add("flash");
}

// Small bell (with count) for compact lists; null if no pending alarms
function bellMark(task) {
  const pending = pendingAlarms(task);
  if (!pending.length || task.done) return null;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "bell-mark";
  b.innerHTML = icon("bell");
  if (pending.length > 1) b.append(String(pending.length));
  b.title = pending.map((a) => `${fmtAlarmWhen(a.at)}${a.note ? " — " + a.note : ""}`).join("\n") + "\nClick to manage alarms";
  b.setAttribute("aria-label", `${pending.length} alarm${pending.length > 1 ? "s" : ""}`);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    openAlarms(task.id);
  });
  return b;
}

// Bell chip for task cards: next alarm (+N more); null if none pending
function alarmChip(task) {
  const pending = pendingAlarms(task);
  if (!pending.length || task.done) return null;
  const first = pending[0];
  const label = fmtAlarmShort(first.at) + (pending.length > 1 ? ` +${pending.length - 1}` : "");
  const title =
    "Alarms:\n" + pending.map((a) => `• ${fmtAlarmWhen(a.at)}${a.note ? " — " + a.note : ""}`).join("\n") + "\nClick to manage";
  const c = chip("alarm-chip", "bell", label, title, true);
  c.addEventListener("click", () => openAlarms(task.id));
  return c;
}

let audioCtx;
function playChime() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const t0 = audioCtx.currentTime;
    // Two rounds of a three-note chime
    [0, 0.2, 0.4, 1.0, 1.2, 1.4].forEach((offset, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = [880, 1109, 1319][i % 3];
      gain.gain.setValueAtTime(0.0001, t0 + offset);
      gain.gain.exponentialRampToValueAtTime(0.3, t0 + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.35);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + 0.4);
    });
  } catch (_) { /* audio not available */ }
}

function requestNotifyPermission() {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
}

// ---------- Timer (time tracking) ----------
// The task being timed (see "A timer session can be paused" below for its shape)
let tracking = null;
let pickPlans = [];

// Time tracking is for daily tasks only.
const PICK_DAYS = 7; // today + the next 6 days
// Unfinished daily tasks from today through the next days — grouped by day,
// earliest deadline first within a day, no deadline last
function candidatePlans() {
  const today = startOfDay(new Date());
  const list = [];
  const seen = new Set(); // multi-day tasks show on several days — list them once, on the first
  for (let i = 0; i < PICK_DAYS; i++) {
    const dayKey = toKey(addDays(today, i));
    const day = [];
    for (const task of dailyOn(dayKey)) {
      if (task.done || seen.has(task.id)) continue;
      seen.add(task.id);
      const key = findTask(task.id).key; // home day
      day.push({ kind: "daily", key, dayKey, task, deadline: deadlineOf("daily", key, task) });
    }
    // Groups (weekly plans) can be timed themselves, with or without sub-items
    for (const task of weeklyOn(dayKey)) {
      if (task.done || seen.has(task.id)) continue;
      seen.add(task.id);
      const key = findTask(task.id).key;
      day.push({ kind: "weekly", key, dayKey, task, deadline: deadlineOf("weekly", key, task) });
    }
    day.sort((a, b) => {
      if (a.deadline && b.deadline) return a.deadline - b.deadline;
      return a.deadline ? -1 : b.deadline ? 1 : 0;
    });
    list.push(...day);
  }
  return list;
}

// The plan to suggest: the earliest deadline that hasn't passed yet, else the first one
function suggestedPlan(plans) {
  const now = Date.now();
  return plans.find((p) => p.deadline && p.deadline > now) || plans.find((p) => p.deadline) || plans[0] || null;
}

function dayHeading(key) {
  const d = fromKey(key);
  const diff = Math.round((d - startOfDay(new Date())) / 86400000);
  const date = fmt(d, { weekday: "long", month: "short", day: "numeric" });
  return diff === 0 ? `Today · ${date}` : diff === 1 ? `Tomorrow · ${date}` : date;
}

function openPicker() {
  pickPlans = candidatePlans();
  els.pickList.innerHTML = "";
  els.pickStart.disabled = pickPlans.length === 0;
  els.pickHint.textContent = pickPlans.length
    ? "Tasks and groups for today and the next 6 days. The nearest deadline is suggested."
    : "No unfinished daily tasks or groups for today or the next 6 days. Add one first.";

  const suggested = suggestedPlan(pickPlans);
  const preselect =
    tracking && pickPlans.some((p) => p.task.id === tracking.id) ? tracking.id : suggested?.task.id;

  let lastKey = null;
  pickPlans.forEach((plan) => {
    if (plan.dayKey !== lastKey) {
      lastKey = plan.dayKey;
      const head = document.createElement("div");
      head.className = "pick-day";
      head.textContent = dayHeading(plan.dayKey);
      els.pickList.append(head);
    }
    const row = document.createElement("label");
    row.className = "pick-option";

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "plan";
    radio.value = plan.task.id;
    radio.checked = plan.task.id === preselect;

    const main = document.createElement("div");
    main.className = "pick-main";
    const text = document.createElement("div");
    text.className = "pick-text";
    text.textContent = fullName(plan.task);
    if (plan.kind === "weekly") {
      const chip = document.createElement("span");
      chip.className = "suggest-chip group-tag";
      chip.textContent = "Group";
      text.append(chip);
    }
    if (plan === suggested && plan.deadline) {
      const chip = document.createElement("span");
      chip.className = "suggest-chip";
      chip.textContent = "Suggested";
      text.append(chip);
    }
    const meta = document.createElement("div");
    meta.className = "pick-meta";
    meta.textContent =
      [plan.deadline ? "by " + (plan.kind === "weekly" ? fmt(fromKey(plan.task.due), { weekday: "short", month: "short", day: "numeric" }) : fmtDailyWhen(plan.task, plan.dayKey)).replace(/^(End of day|Today|Tomorrow)/, (m) => m.toLowerCase()) : "", plan.task.timeSpent ? `spent ${fmtDuration(plan.task.timeSpent)}` : ""]
        .filter(Boolean)
        .join(" · ") || "No deadline set";
    main.append(text, meta);

    const left = document.createElement("div");
    const msLeft = plan.deadline ? plan.deadline - Date.now() : null;
    left.className = "pick-left" + (msLeft == null ? "" : msLeft <= 0 ? " overdue" : msLeft <= 3600000 ? " soon" : "");
    left.textContent = msLeft == null ? "No deadline" : msLeft > 0 ? fmtLeft(msLeft) : "Overdue";

    row.append(radio, main, left);
    els.pickList.append(row);
  });

  els.pickDialog.returnValue = "";
  els.pickDialog.showModal();
}

// A timer session can be paused and resumed. Each running stretch ("segment") is saved to the
// task as [start, end, sessionId] the moment it ends, so pausing never loses time.
//   tracking = { id, text, deadline, sid, accum (ms in finished segments), segStart (ms | null when paused) }

function elapsedMs() {
  if (!tracking) return 0;
  return tracking.accum + (tracking.segStart ? Date.now() - tracking.segStart : 0);
}

// Start timing a task from 0. Switching from another task saves that one's time first.
function startTracking(kind, key, task) {
  if (tracking && tracking.id === task.id) {
    if (!tracking.segStart) resumeTracking();
    return;
  }
  if (tracking) finishTracking();
  const now = Date.now();
  tracking = { id: task.id, sid: now, accum: 0, segStart: now };
  if (task.weekly) tracking.dayKey = task.dayKey; // a group is timed for one of its days
  sendTracking(kind, key, task);
  render();
}

// Push the timer state to the floating widget (desktop app only)
function sendTracking(kind, key, task) {
  const deadline = deadlineOf(kind, key, task);
  tracking.text = fullName(task);
  tracking.deadline = deadline ? deadline.getTime() : null;
  if (window.desktop) {
    window.desktop.openCountdown({
      text: tracking.text,
      deadline: tracking.deadline,
      accum: tracking.accum,
      segStart: tracking.segStart,
      autoPaused: !!tracking.autoPaused,
      committedTotal: task.timeSpent || 0, // everything saved on the task so far (incl. this session's finished segments)
    });
  }
}
function resendTracking() {
  const found = tracking && findTask(tracking.id);
  if (found) sendTracking(found.kind, found.key, found.task);
}

// Save the running segment (if any) to the task. endAt lets an idle auto-pause end it at the last input.
function commitSegment(endAt = Date.now()) {
  if (!tracking || !tracking.segStart) return;
  const end = Math.max(tracking.segStart, Math.min(endAt, Date.now()));
  const ms = end - tracking.segStart;
  const found = findTask(tracking.id);
  if (found && ms > 0) {
    found.task.timeSpent = (found.task.timeSpent || 0) + ms;
    (found.task.sessions ||= []).push([tracking.segStart, end, tracking.sid]);
    save();
  }
  tracking.accum += ms;
  tracking.segStart = null;
}

function pauseTracking() {
  if (!tracking || !tracking.segStart) return;
  commitSegment();
  tracking.autoPaused = false; // paused by hand → stays paused until resumed by hand
  resendTracking();
  render();
}

function resumeTracking() {
  if (!tracking || tracking.segStart) return;
  tracking.segStart = Date.now();
  tracking.autoPaused = false;
  resendTracking();
  render();
}

// No input for a minute (or screen locked / PC asleep) → pause, ending the segment at the last input.
// Input again → resume, but only if the pause was automatic.
function handleIdleChange({ idle, lastInputAt }) {
  if (!tracking) return;
  if (idle && tracking.segStart) {
    commitSegment(lastInputAt);
    tracking.autoPaused = true;
  } else if (!idle && tracking.autoPaused && !tracking.segStart) {
    tracking.segStart = Date.now();
    tracking.autoPaused = false;
  } else return;
  resendTracking();
  render();
}

function togglePause() {
  if (!tracking) return;
  tracking.segStart ? pauseTracking() : resumeTracking();
}

// End the session: save the running segment and clear the timer
function finishTracking() {
  commitSegment();
  tracking = null;
}

function stopTracking() {
  const text = tracking?.text;
  const elapsed = elapsedMs();
  finishTracking();
  if (window.desktop) window.desktop.closeCountdown();
  render();
  if (text) toast(`Logged ${fmtDuration(elapsed)} on “${text}”`);
}

// "Done" from the widget or the timer card: check the task off (the timer stops with it)
function completeTracked() {
  if (!tracking) return;
  const found = findTask(tracking.id);
  const text = tracking.text;
  const elapsed = elapsedMs();
  if (found?.kind === "weekly") {
    markGroupDone(found.task, tracking.dayKey || toKey(new Date()), false); // done for the day it was timed
  } else if (found) {
    found.task.doneOn = doneOnFor(found.task);
    found.task.done = true;
    save();
  }
  render(); // syncTracking() sees it's done → saves the time and closes the widget
  toast(`Done: “${text}” · ${fmtDuration(elapsed)}`);
}

// Keep the timer in step with the data: stop when the task is done or deleted,
// update it when the task's name or deadline changes.
function syncTracking() {
  if (!tracking) return;
  const found = findTask(tracking.id);
  const dayDone = found?.kind === "weekly" && (found.task.daysDone || []).includes(tracking.dayKey);
  if (!found || found.task.done || dayDone) {
    finishTracking();
    if (window.desktop) window.desktop.closeCountdown();
    return;
  }
  const deadline = deadlineOf(found.kind, found.key, found.task);
  if (fullName(found.task) !== tracking.text || (deadline ? deadline.getTime() : null) !== tracking.deadline) {
    sendTracking(found.kind, found.key, found.task);
  }
}

function renderTimerCard() {
  els.timerCard.classList.toggle("running", !!tracking);
  els.timerCard.classList.toggle("paused", !!tracking && !tracking.segStart);
  if (tracking) {
    els.timerTask.textContent = tracking.text;
    els.timerElapsed.textContent = fmtClock(elapsedMs());
    els.timerHeadLabel.textContent = tracking.segStart ? "Working on" : tracking.autoPaused ? "Paused · idle" : "Paused";
    els.timerPauseBtn.innerHTML = icon(tracking.segStart ? "pause" : "play") + (tracking.segStart ? "Pause" : "Resume");
  }
}

// ---------- Stats ----------
const STATS_RANGE_KEY = "todo-app-stats-range";
const RANGES = ["today", "week", "month", "all"];
let statsRange = RANGES.includes(localStorage.getItem(STATS_RANGE_KEY)) ? localStorage.getItem(STATS_RANGE_KEY) : "week";
let chartDaysCache = [];

// [from, to) for a range; null bounds = unbounded ("All time")
function rangeBounds(range) {
  const today = startOfDay(new Date());
  if (range === "today") return { from: today, to: addDays(today, 1) };
  if (range === "week") {
    const s = startOfWeek(today);
    return { from: s, to: addDays(s, 7) };
  }
  if (range === "month") {
    return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: new Date(today.getFullYear(), today.getMonth() + 1, 1) };
  }
  return { from: null, to: null };
}

// Every recorded timer segment on a daily task (plus the one running now).
// sid groups segments of one session (pause/resume); older entries without one count as their own session.
// Groups (weekly plans) timed on the Daily page count too.
function collectSessions() {
  const out = [];
  for (const kind of KINDS) {
    for (const [key, tasks] of Object.entries(data[kind])) {
      for (const task of tasks) {
        for (const [start, end, sid] of task.sessions || []) {
          out.push({ kind, key, task, start, end, sid: `${task.id}:${sid ?? start}`, live: false });
        }
        if (tracking && tracking.id === task.id && tracking.segStart) {
          out.push({ kind, key, task, start: tracking.segStart, end: Date.now(), sid: `${task.id}:${tracking.sid}`, live: true });
        }
      }
    }
  }
  return out;
}

// How much of [start, end] falls inside [from, to)
function overlapMs(start, end, from, to) {
  const s = from ? Math.max(start, from.getTime()) : start;
  const e = to ? Math.min(end, to.getTime()) : end;
  return Math.max(0, e - s);
}

function computeStats(range) {
  const { from, to } = rangeBounds(range);
  const sessions = collectSessions();
  const plans = new Map();
  const allSids = new Set();
  let total = 0;
  let sessionTime = 0;
  const newPlan = (s) => ({ kind: s.kind, key: s.key, task: s.task, ms: 0, sids: new Set(), live: tracking?.id === s.task.id });

  for (const s of sessions) {
    const ms = overlapMs(s.start, s.end, from, to);
    if (ms <= 0) continue;
    total += ms;
    sessionTime += ms;
    allSids.add(s.sid);
    const p = plans.get(s.task.id) || newPlan(s);
    p.ms += ms;
    p.sids.add(s.sid);
    plans.set(s.task.id, p);
  }
  for (const p of plans.values()) p.sessions = p.sids.size;
  const sessionCount = allSids.size;

  // Time tracked before session history existed has no dates → counts only in "All time"
  if (range === "all") {
    for (const [key, tasks] of Object.entries(data.daily)) {
      for (const task of tasks) {
        const logged = (task.sessions || []).reduce((sum, [s, e]) => sum + (e - s), 0);
        const legacy = (task.timeSpent || 0) - logged;
        if (legacy < 1000) continue;
        const p = plans.get(task.id) || { ...newPlan({ kind: "daily", key, task }), sessions: 0 };
        p.ms += legacy;
        plans.set(task.id, p);
        total += legacy;
      }
    }
  }

  return {
    total,
    sessionCount,
    avg: sessionCount ? sessionTime / sessionCount : 0,
    plans: [...plans.values()].sort((a, b) => b.ms - a.ms),
    sessions,
  };
}

// The days the bar chart covers for a range (none for "Today")
function chartDays(range) {
  const today = startOfDay(new Date());
  let start, count;
  if (range === "today") return [];
  if (range === "week") {
    start = startOfWeek(today);
    count = 7;
  } else if (range === "month") {
    start = new Date(today.getFullYear(), today.getMonth(), 1);
    count = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  } else {
    start = addDays(today, -29); // last 30 days
    count = 30;
  }
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}

function renderStats() {
  const today = startOfDay(new Date());
  const stats = computeStats(statsRange);

  // Header
  const { from, to } = rangeBounds(statsRange);
  els.periodTitle.textContent = "Time tracked";
  els.periodSub.textContent =
    statsRange === "today" ? fmt(today, { weekday: "long", month: "long", day: "numeric" })
    : statsRange === "week" ? `${fmt(from, { month: "short", day: "numeric" })} – ${fmt(addDays(to, -1), { month: "short", day: "numeric" })}`
    : statsRange === "month" ? fmt(from, { month: "long", year: "numeric" })
    : "All time";
  els.rangeButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.range === statsRange)));

  // KPI tiles
  els.kpiTotal.textContent = stats.total ? fmtDuration(stats.total) : "0m";
  els.kpiPlans.textContent = stats.plans.length;
  els.kpiSessions.textContent = stats.sessionCount;
  els.kpiAvg.textContent = stats.sessionCount ? fmtDuration(stats.avg) : "–";

  // Bar chart: time per day
  const days = chartDays(statsRange);
  els.chartCard.classList.toggle("hidden", days.length === 0);
  if (days.length) {
    els.chartTitle.textContent =
      statsRange === "all" ? "Time per day · last 30 days" : statsRange === "week" ? "Time per day · this week" : "Time per day · " + fmt(today, { month: "long" });
    chartDaysCache = days.map((d) => {
      const dayEnd = addDays(d, 1);
      let ms = 0;
      const sids = new Set();
      let live = false;
      for (const s of stats.sessions) {
        const o = overlapMs(s.start, s.end, d, dayEnd);
        if (o > 0) {
          ms += o;
          sids.add(s.sid);
          live ||= s.live;
        }
      }
      return { date: d, ms, count: sids.size, live };
    });
    renderChart(chartDaysCache, today);
  }

  // Task colors: the 7 tasks with the most time in this range get their own color, the rest share "other".
  // The timeline and the table below use the same colors.
  const colors = new Map();
  stats.plans.filter((p) => p.sessions > 0).forEach((p, i) => colors.set(p.task.id, i < 7 ? `var(--series-${i + 1})` : "var(--series-other)"));

  renderTimeline(stats, today, colors);

  // Per-plan table
  els.planTableBody.innerHTML = "";
  const max = stats.plans[0]?.ms || 1;
  for (const p of stats.plans) els.planTableBody.append(planRow(p, max, colors.get(p.task.id)));
  els.planTable.classList.toggle("hidden", stats.plans.length === 0);
  els.statsEmpty.classList.toggle("hidden", stats.plans.length > 0);
  els.planTableSub.textContent = stats.plans.length ? "Longest first · click a task to open its day" : "";
}

function fmtAxis(mins) {
  if (mins === 0) return "0";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h${m}` : `${h}h`;
}

// Bar with a 4px rounded top, anchored square on the baseline
function barPath(x, yTop, w, h, r) {
  const b = yTop + h;
  r = Math.min(r, w / 2, h);
  return `M${x},${b}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${b}Z`;
}

function renderChart(days, today) {
  const W = Math.max(320, Math.round(els.chart.clientWidth || 700));
  const H = 220;
  const pad = { l: 40, r: 6, t: 10, b: 26 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  const maxMin = Math.max(0, ...days.map((d) => d.ms / 60000));
  const step = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720].find((s) => maxMin / s <= 4) || 720;
  const top = Math.max(step, Math.ceil(maxMin / step) * step);
  const y = (min) => pad.t + ih - (min / top) * ih;

  let svg = "";
  // Recessive grid + y labels
  for (let v = 0; v <= top; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    svg += `<line class="${v === 0 ? "baseline" : "grid"}" x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="tick" x="${pad.l - 8}" y="${yy + 4}" text-anchor="end">${fmtAxis(v)}</text>`;
  }

  const n = days.length;
  const slot = iw / n;
  const bw = Math.max(4, Math.min(36, slot - Math.max(2, slot * 0.35)));
  const labelEvery = n <= 7 ? 1 : n <= 31 && statsRange === "month" ? 5 : 6;
  const todayIdx = days.findIndex((d) => sameDay(d.date, today));

  days.forEach((d, i) => {
    const x0 = pad.l + i * slot;
    const bx = x0 + (slot - bw) / 2;
    const mins = d.ms / 60000;
    let h = (mins / top) * ih;
    if (d.ms > 0 && h < 3) h = 3;
    const isToday = sameDay(d.date, today);

    svg += `<g class="col" data-i="${i}">`;
    svg += `<rect class="hit" x="${x0}" y="${pad.t}" width="${slot}" height="${ih}" rx="4"/>`;
    svg += d.ms > 0
      ? `<path class="bar${d.live ? " live" : ""}" d="${barPath(bx, pad.t + ih - h, bw, h, 4)}"/>`
      : `<rect class="empty-mark" x="${bx}" y="${pad.t + ih - 2}" width="${bw}" height="2" rx="1"/>`;
    svg += `</g>`;

    // X labels: every day for a week; sparser for a month / 30 days (always label today)
    const dayNum = d.date.getDate();
    const nearToday = todayIdx >= 0 && Math.abs(i - todayIdx) === 1; // keep today's label from colliding
    const show =
      n <= 7 || isToday ||
      (!nearToday && (statsRange === "month" ? dayNum === 1 || dayNum % 5 === 0 : (n - 1 - i) % labelEvery === 0));
    if (show) {
      const label = n <= 7 ? DAY_NAMES[i] : statsRange === "month" ? String(dayNum) : fmt(d.date, { month: "short", day: "numeric" });
      svg += `<text class="tick${isToday ? " today" : ""}" x="${x0 + slot / 2}" y="${H - 6}" text-anchor="middle">${label}</text>`;
    }
  });

  els.chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${els.chartTitle.textContent}">${svg}</svg>`;
  els.chartTip.classList.add("hidden");
}

function showChartTip(col) {
  const d = chartDaysCache[Number(col.dataset.i)];
  if (!d) return;
  const mark = col.querySelector(".bar, .empty-mark");
  const r = mark.getBoundingClientRect();
  const card = els.chartCard.getBoundingClientRect();
  els.chartTip.innerHTML = "";
  const date = document.createElement("div");
  date.className = "tip-sub";
  date.textContent = fmt(d.date, { weekday: "short", month: "short", day: "numeric" }) + (d.live ? " · timing now" : "");
  const val = document.createElement("b");
  val.textContent = d.ms ? fmtDuration(d.ms) : "No time tracked";
  const sub = document.createElement("div");
  sub.className = "tip-sub";
  sub.textContent = d.count ? `${d.count} session${d.count === 1 ? "" : "s"}` : "";
  els.chartTip.append(date, val, sub);
  els.chartTip.style.left = r.left + r.width / 2 - card.left + "px";
  els.chartTip.style.top = r.top - card.top + "px";
  els.chartTip.classList.remove("hidden");
}

// ---------- Day timeline: when each session happened ----------
const HOUR = 3600000;
let timelineSegs = [];

// The days the timeline shows: up to today. Week/today show every day; month/all only days with work (+ today).
function timelineDays(range, today) {
  const { from } = rangeBounds(range);
  const start = from || addDays(today, -29); // "All time" → last 30 days
  const days = [];
  for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
  return days;
}

function hourLabel(h) {
  const d = new Date(2000, 0, 1, h % 24);
  return h === 24 ? "12 AM" : d.toLocaleTimeString(undefined, { hour: "numeric" });
}

function fmtClockTime(ms) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function renderTimeline(stats, today, colors) {
  // Cut every session into per-day pieces (a session past midnight continues on the next row)
  const rows = timelineDays(statsRange, today).map((d) => {
    const dayStart = d.getTime();
    const dayEnd = addDays(d, 1).getTime();
    const segs = [];
    for (const s of stats.sessions) {
      const a = Math.max(s.start, dayStart);
      const b = Math.min(s.end, dayEnd);
      if (b - a < 1000) continue;
      segs.push({ s, a, b, h0: (a - dayStart) / HOUR, h1: (b - dayStart) / HOUR });
    }
    return { date: d, dayStart, segs, ms: segs.reduce((sum, g) => sum + g.b - g.a, 0) };
  });
  const keepEmpty = statsRange === "today" || statsRange === "week";
  const shown = rows.filter((r) => r.segs.length || keepEmpty || sameDay(r.date, today));
  const any = shown.some((r) => r.segs.length);
  els.timelineCard.classList.toggle("hidden", !any);
  els.timelineTip.classList.add("hidden");
  if (!any) return;

  // Hour axis: fit to when work happened (at least 6 hours wide), on whole hours
  const all = shown.flatMap((r) => r.segs);
  let lo = Math.floor(Math.min(...all.map((g) => g.h0)));
  let hi = Math.ceil(Math.max(...all.map((g) => g.h1)));
  while (hi - lo < 6) {
    if (lo > 0) lo--;
    if (hi - lo < 6 && hi < 24) hi++;
  }
  const span = hi - lo;
  const step = span <= 8 ? 1 : span <= 14 ? 2 : 3;
  const pct = (h) => `${(((h - lo) / span) * 100).toFixed(3)}%`;
  const ticks = [];
  for (let h = Math.ceil(lo / step) * step; h <= hi; h += step) ticks.push(h);

  const frag = document.createDocumentFragment();
  const add = (tag, cls, parent = frag) => parent.appendChild(Object.assign(document.createElement(tag), { className: cls }));

  // Axis row
  add("div", "");
  const axis = add("div", "tl-axis");
  for (const h of ticks) {
    const t = add("span", "", axis);
    t.textContent = hourLabel(h);
    t.style.left = pct(h);
  }

  timelineSegs = [];
  const nowH = (Date.now() - today.getTime()) / HOUR;
  for (const r of shown) {
    const isToday = sameDay(r.date, today);
    const label = add("div", "tl-day" + (isToday ? " today" : ""));
    label.append(statsRange === "today" ? "Today" : `${fmt(r.date, { weekday: "short" })} ${r.date.getDate()}`);
    const total = add("small", "", label);
    total.textContent = r.ms ? fmtDuration(r.ms) : "–";

    const track = add("div", "tl-track");
    track.setAttribute("aria-label", `${fmt(r.date, { weekday: "long", month: "long", day: "numeric" })}: ${r.ms ? fmtDuration(r.ms) : "no time tracked"}`);
    for (const h of ticks) if (h > lo && h < hi) add("i", "tl-grid", track).style.left = pct(h);
    for (const g of r.segs) {
      const seg = add("div", "tl-seg" + (g.s.live ? " live" : ""), track);
      seg.style.left = pct(g.h0);
      seg.style.width = `${((g.h1 - g.h0) / span) * 100}%`;
      seg.style.setProperty("--seg", colors.get(g.s.task.id) || "var(--series-other)");
      seg.dataset.i = timelineSegs.push(g) - 1;
    }
    if (isToday && nowH > lo && nowH < hi) {
      const now = add("i", "tl-now", track);
      now.style.left = pct(nowH);
      now.title = "Now";
    }
  }
  els.timeline.replaceChildren(frag);

  // Legend: every task on the timeline, in the table's order
  const onTimeline = new Set(all.map((g) => g.s.task.id));
  els.timelineLegend.replaceChildren();
  let others = 0;
  for (const p of stats.plans) {
    if (!onTimeline.has(p.task.id)) continue;
    const c = colors.get(p.task.id);
    if (c === "var(--series-other)") {
      others++;
      continue;
    }
    const item = add("span", "", els.timelineLegend);
    add("i", "", item).style.setProperty("--seg", c);
    add("b", "", item).textContent = fullName(p.task);
    item.title = fullName(p.task);
  }
  if (others) {
    const item = add("span", "", els.timelineLegend);
    add("i", "", item).style.setProperty("--seg", "var(--series-other)");
    add("b", "", item).textContent = `${others} other task${others === 1 ? "" : "s"}`;
  }
}

function showTimelineTip(seg) {
  const g = timelineSegs[Number(seg.dataset.i)];
  if (!g) return;
  const r = seg.getBoundingClientRect();
  const card = els.timelineCard.getBoundingClientRect();
  const name = document.createElement("b");
  name.textContent = fullName(g.s.task);
  const when = document.createElement("div");
  when.className = "tip-sub";
  when.textContent = `${fmtClockTime(g.a)} – ${g.s.live ? "now" : fmtClockTime(g.b)}`;
  const dur = document.createElement("div");
  dur.className = "tip-sub";
  dur.textContent = fmtDuration(g.b - g.a) + (g.s.live ? " · timing now" : "");
  els.timelineTip.replaceChildren(name, when, dur);
  els.timelineTip.style.left = Math.min(Math.max(r.left + r.width / 2 - card.left, 90), card.width - 90) + "px";
  els.timelineTip.style.top = r.top - card.top + "px";
  els.timelineTip.classList.remove("hidden");
}

function planRow(p, max, color) {
  const tr = document.createElement("tr");
  tr.title = "Open this task's day";

  const nameTd = document.createElement("td");
  const name = document.createElement("div");
  name.className = "plan-name";
  if (color) {
    const sw = document.createElement("i");
    sw.className = "plan-swatch";
    sw.style.setProperty("--seg", color);
    name.append(sw);
  }
  name.append(fullName(p.task));
  const weekly = p.kind === "weekly";
  const sub = document.createElement("div");
  sub.className = "plan-sub";
  if (p.live) {
    const t = document.createElement("span");
    t.className = "tag live";
    t.innerHTML = icon("timer");
    t.append(tracking?.segStart ? "Timing now" : "Paused");
    sub.append(t);
  } else if (p.task.done) {
    const t = document.createElement("span");
    t.className = "tag done";
    t.innerHTML = icon("check");
    t.append("Done");
    sub.append(t);
  }
  const when = document.createElement("span");
  when.textContent = weekly
    ? "Group" + (p.task.startDate ? " · " + fmtRange(p.task.startDate, p.task.endDate) : "")
    : fmt(fromKey(p.key), { weekday: "short", month: "short", day: "numeric" });
  sub.append(when);
  nameTd.append(name, sub);

  const sessTd = document.createElement("td");
  sessTd.className = "num";
  sessTd.textContent = p.sessions || "–";

  const timeTd = document.createElement("td");
  timeTd.className = "num time";
  timeTd.textContent = fmtDuration(p.ms);

  const shareTd = document.createElement("td");
  shareTd.className = "share-cell";
  const bar = document.createElement("div");
  bar.className = "share";
  const fill = document.createElement("i");
  fill.style.width = Math.max(2, Math.round((p.ms / max) * 100)) + "%";
  bar.append(fill);
  shareTd.append(bar);

  tr.append(nameTd, sessTd, timeTd, shareTd);
  tr.title = weekly ? "Open this group on the Daily page" : "Open this task's day";
  tr.addEventListener("click", () => {
    view = "daily";
    cursor = fromKey(p.key);
    if (weekly) {
      // A day the group shows on: today if it's in range, else its nearest end
      const t = toKey(new Date());
      const s = p.task.startDate;
      if (s) cursor = fromKey(t < s ? s : t > p.task.endDate ? p.task.endDate : t);
      else view = "weekly";
    }
    render();
  });
  return tr;
}

// ---------- Toasts & confirm ----------
function toast(message, action) {
  const el = document.createElement("div");
  el.className = "toast";
  const span = document.createElement("span");
  span.textContent = message;
  el.append(span);
  let timer;
  const close = () => {
    clearTimeout(timer);
    el.remove();
  };
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.addEventListener("click", () => {
      action.run();
      close();
    });
    el.append(b);
  }
  els.toastStack.append(el);
  timer = setTimeout(close, action ? 6000 : 3500);
}

function confirmAsk(title, text, okLabel = "OK") {
  els.confirmTitle.textContent = title;
  els.confirmText.textContent = text;
  els.confirmOk.textContent = okLabel;
  els.confirmDialog.returnValue = "";
  els.confirmDialog.showModal();
  return new Promise((resolve) => {
    els.confirmDialog.addEventListener("close", () => resolve(els.confirmDialog.returnValue === "ok"), { once: true });
  });
}

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const els = {
  navItems: document.querySelectorAll(".nav-item"),
  navCounts: document.querySelectorAll("[data-count]"),
  periodTitle: $("periodTitle"),
  periodSub: $("periodSub"),
  prevBtn: $("prevBtn"),
  nextBtn: $("nextBtn"),
  todayBtn: $("todayBtn"),
  ringFill: $("ringFill"),
  ringPct: $("ringPct"),
  progressText: $("progressText"),
  nextUp: $("nextUp"),
  sortButtons: document.querySelectorAll("[data-sort]"),
  sortPicker: $("sortPicker"),
  collapseAllBtn: $("collapseAllBtn"),
  weekStrip: $("weekStrip"),
  weekAgenda: $("weekAgenda"),
  rangeOpt: $("rangeOpt"),
  groupOpt: $("groupOpt"),
  dayAlarms: $("dayAlarms"),
  groupSelect: $("groupSelect"),
  startInput: $("startInput"),
  endInput: $("endInput"),
  checkDialog: $("checkDialog"),
  checkText: $("checkText"),
  addForm: $("addForm"),
  taskInput: $("taskInput"),
  addBtn: $("addBtn"),
  dueOpt: $("dueOpt"),
  dueDateOpt: $("dueDateOpt"),
  dueDateInput: $("dueDateInput"),
  dueInput: $("dueInput"),
  alarmOpt: $("alarmOpt"),
  composerAlarm: $("composerAlarm"),
  alarmDialog: $("alarmDialog"),
  alarmTaskText: $("alarmTaskText"),
  alarmList: $("alarmList"),
  alarmEmpty: $("alarmEmpty"),
  alarmAddForm: $("alarmAddForm"),
  alarmAt: $("alarmAt"),
  alarmNote: $("alarmNote"),
  alarmError: $("alarmError"),
  prioButtons: document.querySelectorAll("[data-prio]"),
  taskList: $("taskList"),
  doneList: $("doneList"),
  doneGroup: $("doneGroup"),
  doneSummary: $("doneSummary"),
  clearDoneBtn: $("clearDoneBtn"),
  emptyState: $("emptyState"),
  emptyTitle: $("emptyTitle"),
  emptySub: $("emptySub"),
  carryBtn: $("carryBtn"),
  carryLabel: $("carryLabel"),
  timerCard: $("timerCard"),
  timerTask: $("timerTask"),
  timerElapsed: $("timerElapsed"),
  timerStartBtn: $("timerStartBtn"),
  timerSwitchBtn: $("timerSwitchBtn"),
  timerStopBtn: $("timerStopBtn"),
  timerPauseBtn: $("timerPauseBtn"),
  timerHeadLabel: $("timerHeadLabel"),
  pickDialog: $("pickDialog"),
  pickList: $("pickList"),
  pickHint: $("pickHint"),
  pickStart: $("pickStart"),
  confirmDialog: $("confirmDialog"),
  confirmTitle: $("confirmTitle"),
  confirmText: $("confirmText"),
  confirmOk: $("confirmOk"),
  shortcutsDialog: $("shortcutsDialog"),
  shortcutsBtn: $("shortcutsBtn"),
  exportBtn: $("exportBtn"),
  importInput: $("importInput"),
  alarmStack: $("alarmStack"),
  toastStack: $("toastStack"),
  plannerView: $("plannerView"),
  statsView: $("statsView"),
  periodNav: $("periodNav"),
  statsRange: $("statsRange"),
  rangeButtons: document.querySelectorAll("[data-range]"),
  kpiTotal: $("kpiTotal"),
  kpiPlans: $("kpiPlans"),
  kpiSessions: $("kpiSessions"),
  kpiAvg: $("kpiAvg"),
  chartCard: $("chartCard"),
  chartTitle: $("chartTitle"),
  chart: $("chart"),
  chartTip: $("chartTip"),
  timelineCard: $("timelineCard"),
  timeline: $("timeline"),
  timelineLegend: $("timelineLegend"),
  timelineTip: $("timelineTip"),
  planTable: $("planTable"),
  planTableBody: $("planTableBody"),
  planTableSub: $("planTableSub"),
  statsEmpty: $("statsEmpty"),
  allView: $("allView"),
  allSearch: $("allSearch"),
  allStatus: document.querySelectorAll("[data-status]"),
  allSort: $("allSort"),
  allWhen: $("allWhen"),
  allPrio: $("allPrio"),
  allBody: $("allBody"),
  allEmpty: $("allEmpty"),
  allEmptyTitle: $("allEmptyTitle"),
  allEmptySub: $("allEmptySub"),
  allFoot: $("allFoot"),
};

// ---------- All daily plans (table page) ----------
const ALL_KEY = "todo-app-all";
const allOpts = { status: "all", sort: "added", when: "all", prio: "any", q: "" };
try {
  const saved = JSON.parse(localStorage.getItem(ALL_KEY) || "{}");
  for (const k of ["status", "sort", "when", "prio"]) if (typeof saved[k] === "string") allOpts[k] = saved[k];
} catch (_) { /* ignore a bad saved value */ }
function saveAllOpts() {
  const { q, ...rest } = allOpts; // the search text isn't remembered
  localStorage.setItem(ALL_KEY, JSON.stringify(rest));
}

function allRows() {
  const rows = [];
  for (const [home, tasks] of Object.entries(data.daily)) {
    for (const t of tasks) {
      const deadline = dailyDeadline(home, t);
      rows.push({
        t,
        home,
        end: isMultiDay(home, t) ? t.dueDate : home,
        deadline: deadline ? deadline.getTime() : null,
        added: Date.parse(t.createdAt) || fromKey(home).getTime(),
      });
    }
  }
  return rows;
}

function renderAll() {
  const today = startOfDay(new Date());
  const todayKey = toKey(today);
  const rows = allRows();
  const doneTotal = rows.filter((r) => r.t.done).length;

  els.periodTitle.textContent = "All daily plans";
  els.periodSub.textContent = rows.length ? `${rows.length} plans · ${doneTotal} completed` : "Every daily plan";
  els.allStatus.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.status === allOpts.status)));
  els.allSort.value = allOpts.sort;
  els.allWhen.value = allOpts.when;
  els.allPrio.value = allOpts.prio;
  if (els.allSearch.value !== allOpts.q) els.allSearch.value = allOpts.q;

  // Filters
  const weekStart = startOfWeek(today);
  const ranges = {
    today: [todayKey, todayKey],
    week: [toKey(weekStart), toKey(addDays(weekStart, 6))],
    month: [toKey(new Date(today.getFullYear(), today.getMonth(), 1)), toKey(new Date(today.getFullYear(), today.getMonth() + 1, 0))],
  };
  const q = allOpts.q.trim().toLowerCase();
  const shown = rows.filter((r) => {
    if (allOpts.status === "open" && r.t.done) return false;
    if (allOpts.status === "done" && !r.t.done) return false;
    if (allOpts.prio !== "any" && r.t.priority !== allOpts.prio) return false;
    if (q && !fullName(r.t).toLowerCase().includes(q)) return false;
    if (allOpts.when === "upcoming") return r.home > todayKey;
    if (allOpts.when === "past") return r.end < todayKey;
    const range = ranges[allOpts.when];
    return !range || (r.home <= range[1] && r.end >= range[0]); // multi-day plans count on every day they cover
  });

  // Sort
  const byDeadline = (a, b) => (a.deadline === b.deadline ? 0 : a.deadline == null ? 1 : b.deadline == null ? -1 : a.deadline - b.deadline);
  const byAdded = (a, b) => b.added - a.added;
  const byPrio = (a, b) => PRIORITY_ORDER[a.t.priority] - PRIORITY_ORDER[b.t.priority];
  const cmp = {
    added: (a, b) => byAdded(a, b),
    deadline: (a, b) => byDeadline(a, b) || byPrio(a, b) || byAdded(a, b),
    importance: (a, b) => byPrio(a, b) || byDeadline(a, b) || byAdded(a, b),
  }[allOpts.sort] || byAdded;
  shown.sort(cmp);

  els.allBody.innerHTML = "";
  for (const r of shown) els.allBody.append(allRow(r, todayKey));

  els.allEmpty.classList.toggle("hidden", shown.length > 0);
  els.allEmptyTitle.textContent = rows.length ? "No plans match" : "No daily plans yet";
  els.allEmptySub.textContent = rows.length ? "Try a different filter." : "Add tasks in the Daily view and they'll all be listed here.";
  els.allFoot.textContent = rows.length ? `Showing ${shown.length} of ${rows.length}` : "";
}

function allRow(r, todayKey) {
  const { t, home, end } = r;
  const isTiming = tracking && tracking.id === t.id;
  const tr = document.createElement("tr");
  tr.className = "all-row" + (t.done ? " done" : "");
  tr.dataset.prio = t.priority;

  const openDay = () => {
    // Open the plan's day — for multi-day plans, today if it's inside the span
    const target = end > home && todayKey >= home && todayKey <= end ? todayKey : home;
    cursor = fromKey(target);
    setView("daily");
  };

  // Done
  const tdCheck = document.createElement("td");
  tdCheck.className = "col-check";
  const check = document.createElement("button");
  check.type = "button";
  check.className = "check mini";
  check.innerHTML = `<svg viewBox="0 0 24 24">${ICON.check}</svg>`;
  check.title = t.done ? "Mark as not done" : "Mark as done";
  check.setAttribute("aria-label", check.title);
  check.addEventListener("click", () => toggleDone(t));
  tdCheck.append(check);

  // Plan text (opens its day)
  const tdText = document.createElement("td");
  tdText.className = "col-text";
  const link = document.createElement("button");
  link.type = "button";
  link.className = "all-link";
  const group = groupOf(t);
  if (group) {
    const g = document.createElement("span");
    g.className = "group-prefix";
    g.textContent = `${group.text} › `;
    link.append(g);
  }
  link.append(t.text);
  link.title = `${fullName(t)}\nClick to open this day`;
  link.addEventListener("click", openDay);
  tdText.append(link);
  const bell = bellMark(t);
  if (bell) tdText.append(bell);
  if (isTiming) {
    const live = document.createElement("span");
    live.className = "agenda-live";
    live.textContent = tracking.segStart ? " Timing" : " Paused";
    tdText.append(live);
  }

  // Day (or span)
  const tdDay = document.createElement("td");
  tdDay.className = "col-day";
  const short = (k) => fmt(fromKey(k), { month: "short", day: "numeric" });
  if (end > home) {
    tdDay.textContent = `${short(home)} – ${short(end)}`;
    tdDay.title = "Multi-day plan";
  } else {
    tdDay.textContent = relDay(home);
  }
  if (home <= todayKey && end >= todayKey) tdDay.classList.add("is-today");

  // Deadline
  const tdDue = document.createElement("td");
  tdDue.className = "col-due";
  const info = dailyDueInfo(t, home);
  if (info) {
    tdDue.textContent = end > home ? fmtDailyWhen(t, home) : t.dueTime ? fmtTime(t.dueTime) : "End of day";
    if (info.cls) tdDue.classList.add(info.cls);
    tdDue.title = info.text;
  } else {
    tdDue.textContent = "—";
    tdDue.classList.add("muted");
  }

  // Priority
  const tdPrio = document.createElement("td");
  tdPrio.className = "col-prio";
  const dot = document.createElement("span");
  dot.className = "dot " + t.priority;
  tdPrio.append(dot, " " + t.priority[0].toUpperCase() + t.priority.slice(1));

  // Tracked time
  const tdTime = document.createElement("td");
  tdTime.className = "num";
  tdTime.textContent = t.timeSpent >= 60000 ? fmtDuration(t.timeSpent) : "—";
  if (!(t.timeSpent >= 60000)) tdTime.classList.add("muted");

  // Added
  const tdAdded = document.createElement("td");
  tdAdded.className = "col-added";
  const addedAt = new Date(r.added);
  tdAdded.textContent = fmt(addedAt, { month: "short", day: "numeric" });
  tdAdded.title = "Added " + fmt(addedAt, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

  tr.append(tdCheck, tdText, tdDay, tdDue, tdPrio, tdTime, tdAdded);
  return tr;
}

els.allSearch.addEventListener("input", () => {
  allOpts.q = els.allSearch.value;
  renderAll();
});
els.allStatus.forEach((b) =>
  b.addEventListener("click", () => {
    allOpts.status = b.dataset.status;
    saveAllOpts();
    renderAll();
  })
);
for (const [el, key] of [[els.allSort, "sort"], [els.allWhen, "when"], [els.allPrio, "prio"]]) {
  el.addEventListener("change", () => {
    allOpts[key] = el.value;
    saveAllOpts();
    renderAll();
  });
}

// ---------- Render ----------
const RING_C = 2 * Math.PI * 18;

function render() {
  syncTracking();
  renderTimerCard();

  const today = startOfDay(new Date());
  const deadlines = deadlineIndex();

  // Sidebar: active view + open-item counts for the period being viewed
  els.navItems.forEach((n) => n.classList.toggle("active", n.dataset.view === view));
  els.navCounts.forEach((c) => {
    const kind = c.dataset.count;
    const open = tasksFor(kind, keyFor(kind, cursor)).filter((t) => !t.done).length;
    c.textContent = open || "";
  });

  // Stats page vs. planner
  const stats = view === "stats";
  const all = view === "all";
  els.statsView.classList.toggle("hidden", !stats);
  els.allView.classList.toggle("hidden", !all);
  els.plannerView.classList.toggle("hidden", stats || all);
  els.periodNav.classList.toggle("hidden", stats || all);
  if (all) {
    els.statsRange.classList.add("hidden");
    renderAll();
    return;
  }
  els.statsRange.classList.toggle("hidden", !stats);
  if (stats) {
    renderStats();
    return;
  }

  renderHeader(today);
  renderComposerMode();
  renderDayAlarms();

  els.weekStrip.classList.toggle("hidden", view !== "weekly");
  els.weekAgenda.classList.toggle("hidden", view !== "weekly");
  if (view === "weekly") {
    renderWeekStrip(startOfWeek(cursor), today, deadlines);
    renderWeekAgenda(startOfWeek(cursor), today);
  }

  const tasks = currentTasks();
  const open = sortTasks(tasks.filter((t) => !t.done));
  const done = sortTasks(tasks.filter((t) => t.done));
  renderSummary(tasks, open, done, today);

  els.taskList.innerHTML = "";
  // Daily page: the day's weekly plans as groups (with their sub-items), then Others.
  // Completed holds only finished Others; finished sub-items stay in their group.
  let listed = open;
  let completed = done;
  if (view === "daily") {
    // In the order the user dragged them (no automatic sorting on the Daily page)
    const { groups, kids, others } = splitDay(tasks);
    for (const g of sortByOrder(groups)) els.taskList.append(renderGroup(g, kids.get(g.id), today));
    listed = sortByOrder(others.filter((t) => !t.done));
    completed = sortTasks(others.filter((t) => t.done));
    const othersFolded = groups.length > 0 && collapsed.others && listed.length > 0;
    els.taskList.classList.toggle("others-collapsed", othersFolded);
    if (groups.length) {
      // Shown when Others has tasks — or while dragging, as a drop spot to move a sub-item out of its group
      const label = document.createElement("li");
      label.className = "others-label" + (listed.length ? "" : " empty");
      if (listed.length) {
        label.append(foldButton(!othersFolded, "Others", () => {
          collapsed.others = !othersFolded;
          saveCollapsed();
          render();
        }));
      }
      label.append(listed.length ? `Others · ${listed.length}` : "Others");
      els.taskList.append(label);
    }
    renderCollapseAll(groups, kids, listed);
  } else {
    els.taskList.classList.remove("others-collapsed");
    els.collapseAllBtn.classList.add("hidden");
  }
  listed.forEach((t) => {
    const row = renderTask(t, today);
    if (view === "daily") {
      makeDraggable(row, "task", t.id);
      row.classList.add("other-row");
    }
    els.taskList.append(row);
  });

  els.doneGroup.classList.toggle("hidden", completed.length === 0);
  els.doneGroup.open = doneOpen;
  els.doneSummary.textContent = `Completed · ${completed.length}`;
  els.doneList.innerHTML = "";
  completed.forEach((t) => els.doneList.append(renderTask(t, today)));

  els.emptyState.classList.toggle("hidden", open.length > 0 || els.taskList.children.length > 0);
  if (!open.length) {
    els.emptyTitle.textContent = tasks.length ? "All done!" : { daily: "Nothing planned for this day", weekly: "No goals for this week" }[view];
    els.emptySub.textContent = tasks.length ? `Everything for this ${PERIOD_WORD[view]} is checked off.` : "Add one above, or press N.";
  }

  els.carryLabel.textContent = `Carry over unfinished from last ${PERIOD_WORD[view]}`;
}

function renderHeader(today) {
  if (view === "daily") {
    els.periodTitle.textContent = fmt(cursor, { weekday: "long", month: "long", day: "numeric" });
    const diff = Math.round((cursor - today) / 86400000);
    els.periodSub.textContent =
      diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : fmt(cursor, { year: "numeric" });
  } else {
    const start = startOfWeek(cursor);
    const end = addDays(start, 6);
    els.periodTitle.textContent = `${fmt(start, { month: "short", day: "numeric" })} – ${fmt(end, { month: "short", day: "numeric" })}`;
    els.periodSub.textContent = sameDay(start, startOfWeek(today)) ? "This week" : fmt(start, { year: "numeric" });
  }
  // "Today" button only matters when not already on the current period
  els.todayBtn.classList.toggle("hidden", currentKey() === keyFor(view, today));
}

function renderSummary(tasks, open, done, today) {
  const pct = tasks.length ? done.length / tasks.length : 0;
  els.ringFill.style.strokeDasharray = RING_C;
  els.ringFill.style.strokeDashoffset = RING_C * (1 - pct);
  els.ringPct.textContent = Math.round(pct * 100) + "%";
  els.progressText.textContent = tasks.length ? `${done.length} of ${tasks.length} done` : "No plans yet";

  // Next deadline among open tasks
  const next = [...open].filter(hasDeadline).sort((a, b) => compareDue(a, b))[0];
  els.nextUp.innerHTML = "";
  if (next) {
    const info = deadlineLabel(next, today);
    els.nextUp.append("Next: ");
    const b = document.createElement("b");
    b.textContent = next.text;
    const s = document.createElement("span");
    s.className = info.cls;
    s.textContent = info.text;
    els.nextUp.append(b, " · ", s);
  } else {
    els.nextUp.textContent = open.length ? `${open.length} open · no deadlines` : tasks.length ? "Nice work 🎉" : "Plan something for this " + PERIOD_WORD[view];
  }

  els.sortButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.sort === sortMode)));
  // The Daily page keeps the order you drag things into, so there's nothing to sort by there
  els.sortPicker.classList.toggle("hidden", view === "daily");
}

function renderComposerMode() {
  // Daily deadline = time of day; weekly deadline = date
  const dueType = view === "daily" ? "time" : "date";
  if (els.dueInput.type !== dueType) {
    els.dueInput.type = dueType;
    els.dueInput.value = "";
    els.dueOpt.querySelector("svg").innerHTML = ICON[view === "daily" ? "clock" : "calendar"];
    els.dueOpt.title = view === "daily" ? "Deadline time (optional)" : "Deadline date (optional)";
  }
  // Daily: optional deadline day (this day or later)
  els.dueDateOpt.classList.toggle("hidden", view !== "daily");
  if (view === "daily") {
    els.dueDateInput.min = currentKey();
    if (els.dueDateInput.value && els.dueDateInput.value < currentKey()) els.dueDateInput.value = "";
  } else {
    els.dueDateInput.value = "";
  }
  // Weekly: optional days to also show on the Daily page
  els.rangeOpt.classList.toggle("hidden", view !== "weekly");
  if (view !== "weekly") els.startInput.value = els.endInput.value = "";
  renderComposerGroups();
  updateComposerState();
}

// Daily: which group a new task goes in — Others, or one of the day's weekly plans (sub-item)
function renderComposerGroups() {
  const groups = view === "daily" ? sortByOrder(weeklyOn(currentKey()).filter((g) => !g.wholeDone)) : [];
  const keep = els.groupSelect.value;
  els.groupSelect.innerHTML = "";
  els.groupSelect.append(new Option("Others", ""));
  for (const g of groups) els.groupSelect.append(new Option(g.text, g.id));
  els.groupSelect.value = groups.some((g) => g.id === keep) ? keep : "";
  els.groupOpt.classList.toggle("hidden", !groups.length);
}

function updateComposerState() {
  els.dueOpt.classList.toggle("set", !!els.dueInput.value);
  els.dueDateOpt.classList.toggle("set", !!els.dueDateInput.value);
  els.alarmOpt.classList.toggle("set", !!els.composerAlarm.value);
  els.rangeOpt.classList.toggle("set", !!(els.startInput.value || els.endInput.value));
  const group = view === "daily" && els.groupSelect.value ? els.groupSelect.selectedOptions[0]?.text : "";
  els.groupOpt.classList.toggle("set", !!group);
  els.taskInput.placeholder = group
    ? `Add a sub-item to “${group}”…`
    : { daily: "Add a task for this day…", weekly: "Add a goal for this week…" }[view];
  els.prioButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.prio === composerPriority)));
  els.addBtn.disabled = !els.taskInput.value.trim();
}

// A clickable day button that opens that day's daily list
function dayCell(d, today, deadlines, inner) {
  const tasks = dailyOn(toKey(d));
  const done = tasks.filter((t) => t.done).length;
  const dueHere = deadlines[toKey(d)] || [];

  const cell = document.createElement("button");
  cell.type = "button";
  cell.className = "day-cell";
  if (sameDay(d, today)) cell.classList.add("today");
  if (tasks.length) cell.classList.add("has-tasks");
  if (tasks.length && done === tasks.length) cell.classList.add("all-done");
  if (dueHere.length) cell.classList.add("has-deadline");
  cell.title =
    fmt(d, { weekday: "long", month: "long", day: "numeric" }) +
    (tasks.length ? ` · ${done}/${tasks.length} done` : "") +
    (dueHere.length ? "\nDeadlines:\n• " + dueHere.join("\n• ") : "") +
    "\nClick to open this day";
  cell.innerHTML = inner(tasks.length, done);
  cell.addEventListener("click", () => {
    view = "daily";
    cursor = d;
    render();
  });
  return cell;
}

function renderWeekStrip(start, today, deadlines) {
  els.weekStrip.innerHTML = "";
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    let pct = 0;
    const cell = dayCell(d, today, deadlines, (total, done) => {
      pct = total ? Math.round((done / total) * 100) : 0;
      return `
        <div class="dname">${DAY_NAMES[i]}</div>
        <div class="dnum">${d.getDate()}</div>
        <div class="dbar"><i></i></div>
        <div class="dcount">${total ? `${done}/${total}` : "–"}</div>`;
    });
    // Set via CSSOM (inline style attributes are blocked by the page's CSP)
    cell.querySelector(".dbar i").style.width = pct + "%";
    els.weekStrip.append(cell);
  }
}

// Weekly view: a compact list of each day's daily plans (timed first, then untimed, done last)
function renderWeekAgenda(start, today) {
  const box = els.weekAgenda;
  box.innerHTML = "";
  const now = new Date();

  let total = 0;
  let doneCount = 0;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    const key = toKey(d);
    const tasks = sortDayTasks(dailyOn(key), key);
    total += tasks.length;
    doneCount += tasks.filter((t) => t.done).length;
    days.push({ d, key, tasks });
  }

  const head = document.createElement("div");
  head.className = "agenda-head";
  const folded = collapsed.agenda;
  box.classList.toggle("collapsed", folded);
  const h = document.createElement("h2");
  h.append(foldButton(!folded, "Day by day", () => {
    collapsed.agenda = !folded;
    saveCollapsed();
    renderWeekAgenda(start, today);
  }), "Day by day");
  const sub = document.createElement("span");
  sub.className = "agenda-sub";
  sub.textContent = total ? `${doneCount} of ${total} daily tasks done` : "No daily tasks this week yet";
  head.append(h, sub);
  box.append(head);
  if (folded) return;

  const openDay = (d) => {
    view = "daily";
    cursor = d;
    render();
  };

  for (const { d, key, tasks } of days) {
    const isToday = sameDay(d, today);
    const row = document.createElement("div");
    const dayFolded = !!collapsed.agendaDays[key];
    row.className = "agenda-day" + (isToday ? " today" : "") + (d < today ? " past" : "") + (dayFolded ? " folded" : "");
    // Arrow to hide/show this day's tasks (remembered per day)
    const dayName = fmt(d, { weekday: "long", month: "short", day: "numeric" });
    const fold = foldButton(!dayFolded, dayName, () => {
      if (dayFolded) delete collapsed.agendaDays[key];
      else collapsed.agendaDays[key] = true;
      saveCollapsed();
      renderWeekAgenda(start, today);
    });
    fold.classList.add("agenda-fold");

    const date = document.createElement("button");
    date.type = "button";
    date.className = "agenda-date";
    date.title = `Open ${fmt(d, { weekday: "long", month: "long", day: "numeric" })}`;
    date.innerHTML = `<span class="dname">${isToday ? "Today" : DAY_NAMES[(d.getDay() + 6) % 7]}</span><span class="dnum">${d.getDate()}</span>`;
    date.addEventListener("click", () => openDay(d));

    const list = document.createElement("ul");
    list.className = "agenda-tasks";
    if (!tasks.length) {
      const li = document.createElement("li");
      const add = document.createElement("button");
      add.type = "button";
      add.className = "agenda-empty";
      add.innerHTML = icon("plus");
      add.append(d < today ? "Nothing planned" : "Add a plan");
      add.disabled = d < today;
      add.addEventListener("click", () => {
        openDay(d);
        els.taskInput.focus();
      });
      li.append(add);
      list.append(li);
    }
    if (dayFolded) {
      // Folded: one summary line instead of the tasks
      list.replaceChildren();
      const li = document.createElement("li");
      li.className = "agenda-folded";
      const open = tasks.filter((t) => !t.done).length;
      li.textContent = tasks.length ? `${tasks.length} task${tasks.length > 1 ? "s" : ""} · ${open} open` : "Nothing planned";
      li.title = `Expand ${dayName}`;
      li.addEventListener("click", () => fold.click());
      list.append(li);
    } else {
      for (const task of tasks) list.append(agendaTask(task, key, d, now));
    }

    row.append(fold, date, list);
    box.append(row);
  }
}

function agendaTask(task, key, day, now) {
  const isTiming = tracking && tracking.id === task.id;
  const li = document.createElement("li");
  li.className = "agenda-task" + (task.done ? " done" : "") + (isTiming ? " timing" : "");
  li.dataset.prio = task.priority;

  const check = document.createElement("button");
  check.type = "button";
  check.className = "check mini";
  check.innerHTML = `<svg viewBox="0 0 24 24">${ICON.check}</svg>`;
  check.title = task.done ? "Mark as not done" : "Mark as done";
  check.setAttribute("aria-label", check.title);
  check.addEventListener("click", () => toggleDone(task));

  const time = document.createElement("span");
  time.className = "agenda-time";
  const info = dailyDueInfo(task, key, now);
  if (info) {
    time.textContent = shortWhen(task, key);
    if (info.cls) time.classList.add(info.cls);
    time.title = info.text;
  }

  const text = document.createElement("span");
  text.className = "agenda-text";
  text.textContent = fullName(task);
  text.title = fullName(task);

  li.append(check, time, text);
  const bell = bellMark(task);
  if (bell) li.append(bell);

  if (isTiming) {
    const live = document.createElement("span");
    live.className = "agenda-live";
    live.textContent = tracking.segStart ? "Timing" : "Paused";
    li.append(live);
  } else if (task.timeSpent >= 60000) {
    const spent = document.createElement("span");
    spent.className = "agenda-spent";
    spent.textContent = fmtDuration(task.timeSpent);
    spent.title = "Time tracked";
    li.append(spent);
  }

  if (!task.done) {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play mini" + (isTiming ? " stop" : "");
    play.innerHTML = icon(isTiming ? "stop" : "play");
    play.title = isTiming ? "Stop timer" : "Start timer for this plan";
    play.setAttribute("aria-label", play.title);
    play.addEventListener("click", () => (isTiming ? stopTracking() : startTracking("daily", key, task)));
    li.append(play);
  }
  return li;
}


// A weekly plan as a group on the Daily page: its row, then its sub-items for that day (open first)
function renderGroup(group, kids, today) {
  const li = document.createElement("li");
  li.className = "group" + (group.done ? " group-done" : "");
  li.dataset.id = group.id;
  const list = document.createElement("ul");
  list.className = "group-list";
  const head = renderTask(group, today);
  makeDraggable(head, "group", group.id); // dragging the group's row moves the whole group
  // Arrow to hide/show the sub-items (on this day only); groups without sub-items get a spacer to line up
  const folded = kids.length > 0 && groupFolded(group.dayKey, group.id);
  li.classList.toggle("collapsed", folded);
  if (kids.length) {
    head.prepend(foldButton(!folded, `“${group.text}” sub-items`, () => {
      setGroupFolded(group.dayKey, group.id, !folded);
      saveCollapsed();
      render();
    }));
  } else {
    const spacer = document.createElement("span");
    spacer.className = "fold-spacer";
    head.prepend(spacer);
  }
  list.append(head);
  for (const t of sortByOrder(kids)) {
    const row = renderTask(t, today);
    row.classList.add("sub");
    makeDraggable(row, "task", t.id);
    list.append(row);
  }
  li.append(list);
  return li;
}

// ---------- Drag and drop on the Daily page ----------
// Groups reorder among groups (one order, used on every day). Tasks reorder inside a group or Others,
// and can be dropped into another group (onto its row) or into Others (onto the "Others" heading).
// Order is kept in each task's `order` field; tasks without one (new ones) go to the bottom.
let drag = null; // { type: "group" | "task", id }
let dropAt = null; // { el, cls, apply() }

function sortByOrder(tasks) {
  const created = (t) => t.createdAt || "";
  return [...tasks].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (created(a) < created(b) ? -1 : created(a) > created(b) ? 1 : 0));
}

function makeDraggable(row, type, id) {
  row.draggable = true;
  row.dataset.id = id;
  row.addEventListener("dragstart", (e) => {
    // Not while editing text or a date in this row
    if (row.contains(document.activeElement) && document.activeElement.matches("input, select")) {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    drag = { type, id };
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
    (type === "group" ? row.closest(".group") : row).classList.add("dragging");
    els.taskList.classList.add("drag-active");
  });
  row.addEventListener("dragend", endDrag);
}

function endDrag() {
  drag = null;
  showDrop(null);
  els.taskList.classList.remove("drag-active");
  els.taskList.querySelectorAll(".dragging").forEach((el) => el.classList.remove("dragging"));
}

function showDrop(target) {
  if (dropAt && (!target || dropAt.el !== target.el || dropAt.cls !== target.cls)) dropAt.el.classList.remove(dropAt.cls);
  dropAt = target;
  if (target) target.el.classList.add(target.cls);
}

// Where a drop at this mouse position would go (null = nowhere)
function findDrop(e) {
  if (!drag) return null;
  const id = drag.id; // captured: the drag state is cleared before the drop is applied
  const below = (el) => {
    const r = el.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  if (drag.type === "group") {
    const g = e.target.closest(".group");
    if (!g || g.dataset.id === drag.id) return null;
    const after = below(g);
    return { el: g, cls: after ? "drop-after" : "drop-before", apply: () => reorderGroup(id, g.dataset.id, after) };
  }
  const row = e.target.closest(".task");
  if (row && row.dataset.id === drag.id) return null;
  if (row && row.classList.contains("group-head")) {
    const gid = row.closest(".group").dataset.id;
    return { el: row.closest(".group"), cls: "drop-into", apply: () => moveTask(id, gid, { end: true }) };
  }
  if (row && row.dataset.id) {
    const gid = row.closest(".group")?.dataset.id || "";
    const after = below(row);
    return { el: row, cls: after ? "drop-after" : "drop-before", apply: () => moveTask(id, gid, { ref: row.dataset.id, after }) };
  }
  const label = e.target.closest(".others-label");
  if (label) return { el: label, cls: "drop-into", apply: () => moveTask(id, "", { start: true }) };
  const g = e.target.closest(".group");
  if (g) return { el: g, cls: "drop-into", apply: () => moveTask(id, g.dataset.id, { end: true }) };
  return null;
}

els.taskList.addEventListener("dragover", (e) => {
  const target = findDrop(e);
  showDrop(target);
  if (target) {
    e.preventDefault(); // allow the drop
    e.dataTransfer.dropEffect = "move";
  }
});
els.taskList.addEventListener("drop", (e) => {
  const target = findDrop(e);
  e.preventDefault();
  endDrag();
  target?.apply();
});

// Put a group before/after another one; every weekly plan gets a fresh order number
function reorderGroup(id, refId, after) {
  const moving = findTask(id)?.task;
  if (!moving) return;
  const all = sortByOrder(Object.values(data.weekly).flat()).filter((t) => t.id !== id);
  const i = all.findIndex((t) => t.id === refId);
  all.splice(i < 0 ? all.length : i + (after ? 1 : 0), 0, moving);
  all.forEach((t, n) => (t.order = n));
  save();
  render();
}

// Move a daily task into a group ("" = Others) on this day, at { ref, after } / { start } / { end }
function moveTask(id, groupId, pos) {
  const moving = findTask(id)?.task;
  if (!moving) return;
  const before = groupOf(moving)?.id || "";
  const { kids, others } = splitDay(currentTasks());
  const seq = sortByOrder(groupId ? kids.get(groupId) || [] : others.filter((t) => !t.done)).filter((t) => t.id !== id);
  const ref = pos.ref ? seq.findIndex((t) => t.id === pos.ref) : -1;
  const i = pos.start ? 0 : ref >= 0 ? ref + (pos.after ? 1 : 0) : seq.length;
  seq.splice(i, 0, moving);
  seq.forEach((t, n) => (t.order = n));
  if (groupId) moving.parentId = groupId;
  else delete moving.parentId;
  unfoldFor(moving); // open the group (or Others) it was dropped into
  save();
  render();
  if (groupId !== before) toast(groupId ? `Moved into “${findTask(groupId)?.task.text}”` : "Moved to Others");
}

// Open whatever hides a daily task on the shown day: its group, or Others. Returns true if something opened.
function unfoldFor(task) {
  const dayKey = currentKey();
  const group = groupOf(task);
  if (group && coversDay(group, dayKey)) {
    if (!groupFolded(dayKey, group.id)) return false;
    setGroupFolded(dayKey, group.id, false);
  } else {
    if (!collapsed.others || task.done) return false;
    collapsed.others = false;
  }
  saveCollapsed();
  return true;
}

// "Collapse all" / "Expand all" for the day's groups (with sub-items) and Others
function renderCollapseAll(groups, kids, others) {
  const dayKey = currentKey();
  const foldable = groups.filter((g) => kids.get(g.id).length);
  const hasOthers = others.length > 0;
  const btn = els.collapseAllBtn;
  btn.classList.toggle("hidden", !foldable.length && !(groups.length && hasOthers));
  const anyOpen = foldable.some((g) => !groupFolded(dayKey, g.id)) || (hasOthers && !collapsed.others);
  btn.innerHTML = icon("chevron");
  btn.classList.toggle("all-open", anyOpen);
  btn.append(anyOpen ? "Collapse all" : "Expand all");
  btn.title = anyOpen ? "Hide every group's sub-items and Others on this day" : "Show everything again";
  btn.onclick = () => {
    for (const g of foldable) setGroupFolded(dayKey, g.id, anyOpen);
    if (hasOthers) collapsed.others = anyOpen;
    saveCollapsed();
    render();
  };
}

// Pick a group in the composer and focus it, ready to type a sub-item
function addToGroup(groupId) {
  // Adding a sub-item opens the group, so the new item is visible
  if (groupFolded(currentKey(), groupId)) {
    setGroupFolded(currentKey(), groupId, false);
    saveCollapsed();
    render();
  }
  renderComposerGroups();
  els.groupSelect.value = groupId;
  updateComposerState();
  els.taskInput.focus();
}

function renderTask(task, today) {
  const kind = view;
  const viewKey = currentKey();
  // A daily task (not a weekly plan shown on the Daily page)?
  const asDaily = view === "daily" && !task.weekly;
  // Multi-day daily tasks are stored on their first ("home") day; weekly plans can come from other weeks
  const key = findTask(task.id)?.key || viewKey;
  const multi = asDaily && isMultiDay(key, task);
  const isTiming = tracking && tracking.id === task.id;
  // A weekly plan on the Daily page is a group; these are its sub-items that day
  const kids = task.weekly ? childrenOn(task.id, task.dayKey) : null;

  const li = document.createElement("li");
  li.className = "task" + (task.done ? " done" : "") + (isTiming ? " timing" : "") + (task.weekly ? " group-head" : "");
  li.dataset.id = task.id;
  li.dataset.prio = task.priority;

  // Round checkbox
  const check = document.createElement("button");
  check.type = "button";
  check.className = "check";
  check.innerHTML = `<svg viewBox="0 0 24 24">${ICON.check}</svg>`;
  check.title = task.done ? "Mark as not done" : "Mark as done";
  if (task.weekly && task.done && !task.wholeDone) check.title = "Done for this day only · click to undo";
  check.setAttribute("aria-label", check.title);
  check.addEventListener("click", () => toggleDone(task));

  // Title + meta chips
  const body = document.createElement("div");
  body.className = "body";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = task.text;
  title.title = "Double-click to edit";
  title.addEventListener("dblclick", () => startEdit(title, task));

  const meta = document.createElement("div");
  meta.className = "meta";

  if (isTiming) {
    meta.append(
      tracking.segStart
        ? chip("timing", "timer", "Timing now", "The timer is running for this task")
        : chip("", "pause", "Paused", "The timer is paused for this task")
    );
  }
  // Weekly plan on the Daily page: say so, and which of its days this is
  if (task.weekly) {
    const n = daysBetween(task.startDate, task.endDate) + 1;
    const i = daysBetween(task.startDate, task.dayKey) + 1;
    meta.append(chip("weekly-chip", "range", n > 1 ? `Weekly plan · Day ${i} of ${n}` : "Weekly plan",
      `Weekly plan, shows on the Daily page ${fmtRange(task.startDate, task.endDate)}` +
      (task.done ? (task.wholeDone ? "\nDone everywhere" : "\nDone for this day only") : "")));
    if (kids.length) {
      const doneKids = kids.filter((k) => k.done).length;
      meta.append(chip("", "check", `${doneKids}/${kids.length} sub-items`, "Sub-items done for this day"));
    }
  }
  const info = deadlineLabel(task, today);
  if (info) {
    const full = asDaily
      ? fmt(fromKey(task.dueDate || viewKey), { weekday: "long", month: "long", day: "numeric" }) + (task.dueTime ? ", " + fmtTime(task.dueTime) : " (end of day)")
      : fmt(fromKey(task.due), { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    const due = chip(info.cls, asDaily && !multi ? "clock" : "calendar", info.text, `Deadline: ${full}\nClick to change`, true);
    due.classList.add("due-chip");
    due.addEventListener("click", () => startDueEdit(meta, task));
    meta.append(due);
  }
  const bell = alarmChip(task);
  if (bell) meta.append(bell);
  if (multi && !task.done) {
    const n = daysBetween(key, task.dueDate) + 1;
    const i = Math.min(n, daysBetween(key, viewKey) + 1);
    meta.append(chip("span-chip", "calendar", `Day ${i} of ${n}`,
      `Multi-day task: ${fmt(fromKey(key), { month: "short", day: "numeric" })} – ${fmt(fromKey(task.dueDate), { month: "short", day: "numeric" })}\nShows on every day until it's done`));
  }
  // Weekly page: the days the plan shows on the Daily page (click to change)
  if (view === "weekly" && task.startDate) {
    const n = daysBetween(task.startDate, task.endDate) + 1;
    const doneDays = (task.daysDone || []).filter((k) => k >= task.startDate && k <= task.endDate).length;
    const r = chip("range-chip", "range", fmtRange(task.startDate, task.endDate) + (doneDays && !task.done ? ` · ${doneDays}/${n} days done` : ""),
      "Shows on the Daily page on these days\nClick to change", true);
    r.addEventListener("click", () => startRangeEdit(meta, task));
    meta.append(r);
  }
  if ((asDaily || task.weekly) && task.timeSpent >= 1000) {
    meta.append(chip("", "timer", fmtDuration(task.timeSpent), "Total time tracked on this task"));
  }
  if (task.priority === "high" && !task.done) {
    meta.append(chip("prio-high", "flag", "High", "High priority"));
  }
  body.append(title, meta);

  // Hover actions
  const actions = document.createElement("div");
  actions.className = "actions";
  actions.append(
    actButton("flag", `Priority: ${task.priority} (click to change)`, () => {
      const next = { normal: "high", high: "low", low: "normal" }[task.priority];
      updateTask(task.id, { priority: next });
    }),
    actButton("edit", "Edit text", () => startEdit(title, task)),
    actButton(asDaily ? "clock" : "calendar", hasDeadline(task) ? "Change deadline" : "Add deadline", () => startDueEdit(meta, task)),
    actButton("bell", "Alarms", () => openAlarms(task.id))
  );
  if (view === "weekly") {
    actions.append(actButton("range", task.startDate ? "Change the days it shows on the Daily page" : "Show on the Daily page on some days", () => startRangeEdit(meta, task)));
  }
  if (asDaily && !task.done && !multi) {
    actions.append(actButton("next", "Move to next day", () => moveToNextDay(task.id)));
  }
  if (task.weekly && !task.done) {
    actions.prepend(actButton("plus", "Add a sub-item for this day", () => addToGroup(task.id)));
  }
  const del = actButton("trash", task.weekly ? "Delete this weekly plan (from every day; its sub-items move to Others)" : "Delete", () => deleteTask(task.id));
  del.classList.add("danger");
  actions.append(del);

  li.append(check, body, actions);

  // Timer button — daily tasks and groups (with or without sub-items); always visible while open
  if (task.weekly && !task.done) {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play" + (isTiming ? " stop" : "");
    play.innerHTML = icon(isTiming ? "stop" : "play");
    play.title = isTiming ? "Stop timer" : "Start timer for this group";
    play.setAttribute("aria-label", play.title);
    play.addEventListener("click", () => (isTiming ? stopTracking() : startTracking("weekly", key, task)));
    li.append(play);
  }
  if (asDaily && !task.done) {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play" + (isTiming ? " stop" : "");
    play.innerHTML = icon(isTiming ? "stop" : "play");
    play.title = isTiming ? "Stop timer" : "Start timer for this plan";
    play.setAttribute("aria-label", play.title);
    play.addEventListener("click", () => (isTiming ? stopTracking() : startTracking(kind, key, task)));
    li.append(play);
  }
  return li;
}

function chip(cls, iconName, text, title, clickable = false) {
  const el = document.createElement(clickable ? "button" : "span");
  if (clickable) el.type = "button";
  el.className = "chip" + (cls ? " " + cls : "");
  el.innerHTML = icon(iconName);
  el.append(text);
  if (title) el.title = title;
  return el;
}

function actButton(iconName, title, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "act";
  b.innerHTML = icon(iconName);
  b.title = title;
  b.setAttribute("aria-label", title);
  b.addEventListener("click", onClick);
  return b;
}

// Inline editor for a task's deadline (time or date) and alarm, shown in the meta row.
// Enter or clicking outside saves, Escape cancels, ✕ removes the deadline and alarm.
function startDueEdit(meta, task) {
  const daily = view === "daily" && !task.weekly;
  const home = daily ? findTask(task.id)?.key || currentKey() : null;
  const wrap = document.createElement("span");
  wrap.className = "due-edit";

  // Daily: optional later deadline day + time. Weekly: a date.
  const dateInput = document.createElement("input");
  dateInput.type = "date";
  dateInput.value = (daily ? task.dueDate : task.due) || "";
  dateInput.setAttribute("aria-label", daily ? "Deadline day" : "Deadline");
  if (daily) {
    dateInput.min = home;
    dateInput.title = "Deadline day — pick a later day to show this task on every day until then";
  }
  const timeInput = document.createElement("input");
  timeInput.type = "time";
  timeInput.value = task.dueTime || "";
  timeInput.setAttribute("aria-label", "Deadline time");
  const input = daily ? timeInput : dateInput; // the one to focus first

  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "act danger";
  clear.innerHTML = icon("x");
  clear.title = "Remove deadline";

  if (daily) wrap.append(dateInput, timeInput, clear);
  else wrap.append(dateInput, clear);
  meta.querySelectorAll(".due-chip, .span-chip").forEach((c) => c.remove());
  meta.prepend(wrap);

  const NONE = daily ? { dueTime: null, dueDate: null } : { due: null };
  let finished = false;
  const finish = (changes) => {
    if (finished) return;
    finished = true;
    const changed = changes && Object.keys(changes).some((k) => changes[k] !== (task[k] ?? null));
    if (changed) {
      // null → drop the field
      const clean = {};
      for (const [k, v] of Object.entries(changes)) clean[k] = v == null ? undefined : v;
      updateTask(task.id, clean);
    } else render();
  };
  const commit = () => {
    let changes;
    if (daily) {
      let dueTime = timeInput.value || null;
      const day = dateInput.value || null;
      const dueDate = day && day > home ? day : null;
      if (day && day <= home && !dueTime) dueTime = "23:59"; // this day, no time → end of day
      changes = { dueTime, dueDate };
    } else {
      changes = { due: dateInput.value || null };
    }
    finish(changes);
  };

  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") finish(null);
  });
  // Save when focus leaves the editor (moving between the boxes doesn't count)
  wrap.addEventListener("focusout", (e) => {
    if (!wrap.contains(e.relatedTarget)) commit();
  });
  // pointerdown + preventDefault keeps focus in the editor so focusout doesn't save first
  clear.addEventListener("pointerdown", (e) => e.preventDefault());
  clear.addEventListener("click", () => finish({ ...NONE }));

  input.focus();
  try { input.showPicker(); } catch (_) { /* not supported — user can type it */ }
}

// Inline editor for the days a weekly plan shows on the Daily page (two dates).
// Enter or clicking outside saves, Escape cancels, ✕ stops showing it on the Daily page.
function startRangeEdit(meta, task) {
  const wrap = document.createElement("span");
  wrap.className = "due-edit";
  const dateBox = (value, label) => {
    const input = document.createElement("input");
    input.type = "date";
    input.value = value || "";
    input.setAttribute("aria-label", label);
    return input;
  };
  const from = dateBox(task.startDate, "Show on the Daily page from");
  const to = dateBox(task.endDate, "Show on the Daily page until");
  const dash = document.createElement("span");
  dash.className = "opt-sep";
  dash.textContent = "–";
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "act danger";
  clear.innerHTML = icon("x");
  clear.title = "Don't show on the Daily page";
  wrap.append(from, dash, to, clear);
  meta.querySelectorAll(".range-chip").forEach((c) => c.remove());
  meta.prepend(wrap);

  let finished = false;
  const finish = (range) => {
    if (finished) return;
    finished = true;
    if (range && (range.startDate !== (task.startDate ?? null) || range.endDate !== (task.endDate ?? null))) {
      updateTask(task.id, { startDate: range.startDate ?? undefined, endDate: range.endDate ?? undefined });
    } else render();
  };
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(cleanRange(from.value, to.value));
    if (e.key === "Escape") finish(null);
  });
  wrap.addEventListener("focusout", (e) => {
    if (!wrap.contains(e.relatedTarget)) finish(cleanRange(from.value, to.value));
  });
  clear.addEventListener("pointerdown", (e) => e.preventDefault());
  clear.addEventListener("click", () => finish(cleanRange("", "")));

  from.focus();
  try { from.showPicker(); } catch (_) { /* not supported — user can type it */ }
}

function startEdit(titleEl, task) {
  const row = titleEl.closest(".task");
  if (row) row.draggable = false; // so selecting text in the box doesn't start a drag
  const input = document.createElement("input");
  input.className = "edit-input";
  input.value = task.text;
  input.maxLength = 200;
  titleEl.replaceWith(input);
  input.focus();
  input.select();

  let finished = false;
  const finish = (commit) => {
    if (finished) return;
    finished = true;
    const value = input.value.trim();
    if (commit && value && value !== task.text) updateTask(task.id, { text: value });
    else render();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

// ---------- Actions ----------
// Append tasks to a period's stored list
function addToBucket(kind, key, tasks) {
  data[kind][key] = [...(data[kind][key] || []), ...tasks];
  save();
}
// Remove a task from wherever it's stored; returns { kind, key, index, task } or null
function removeStored(id) {
  const found = findTask(id);
  if (!found) return null;
  const list = data[found.kind][found.key];
  const index = list.indexOf(found.task);
  list.splice(index, 1);
  if (!list.length) delete data[found.kind][found.key];
  return { ...found, index };
}

function addTask(text, priority, deadline, alarmAt, range) {
  const task = newTask(text, priority, deadline);
  if (range?.startDate) Object.assign(task, range);
  if (view === "daily" && els.groupSelect.value) task.parentId = els.groupSelect.value;
  if (view === "daily") unfoldFor(task); // show where the new task went
  if (alarmAt) {
    task.alarms = [{ id: newId(), at: alarmAt, note: "" }];
    requestNotifyPermission();
  }
  addToBucket(view, currentKey(), [task]);
  render();
  checkAlarms();
}

// Changes apply to the stored task (its home day for multi-day tasks). undefined/null values remove the field.
function updateTask(id, changes) {
  const found = findTask(id);
  if (!found) return;
  const list = data[found.kind][found.key];
  const next = { ...found.task, ...changes };
  for (const [k, v] of Object.entries(changes)) if (v === undefined) delete next[k];
  list[list.indexOf(found.task)] = next;
  save();
  render();
}

function toggleDone(task) {
  if (task.weekly) return toggleWeeklyDay(task);
  updateTask(task.id, task.done ? { done: false, doneOn: undefined } : { done: true, doneOn: doneOnFor(task) });
}

// A weekly plan checked on the Daily page: ask whether it's done for that day only or everywhere.
// Unchecking undoes whichever it was (and that day).
async function toggleWeeklyDay(task) {
  const stored = findTask(task.id)?.task;
  if (!stored) return;
  const days = (stored.daysDone || []).filter((k) => k !== task.dayKey);
  const daysDone = days.length ? days : undefined;
  if (task.done) {
    updateTask(task.id, task.wholeDone ? { done: false, daysDone } : { daysDone });
    return;
  }
  const choice = await askCheckWeekly(task);
  if (choice === "day" || choice === "all") markGroupDone(stored, task.dayKey, choice === "all");
}

// Check off a group (weekly plan) for one day or everywhere, and its sub-items with it:
// that day's sub-items, or every sub-item on every day. (Unchecking the group leaves sub-items as they are.)
function markGroupDone(plan, dayKey, everywhere) {
  const stored = findTask(plan.id)?.task; // the current stored copy (the list may have changed while asking)
  if (!stored) return;
  const kids = everywhere
    ? Object.entries(data.daily).flatMap(([home, tasks]) => tasks.filter((t) => t.parentId === stored.id).map((t) => [home, t]))
    : childrenOn(stored.id, dayKey).map((t) => [findTask(t.id).key, t]);
  for (const [home, t] of kids) {
    if (t.done) continue;
    t.done = true;
    // The day it counts as done: this day, kept inside the task's own days
    const end = t.dueDate && t.dueDate > home ? t.dueDate : home;
    t.doneOn = dayKey < home ? home : dayKey > end ? end : dayKey;
  }
  if (everywhere) stored.done = true;
  else stored.daysDone = [...(stored.daysDone || []).filter((k) => k !== dayKey), dayKey].sort();
  save();
  render();
}
function askCheckWeekly(task) {
  const day = fmt(fromKey(task.dayKey), { weekday: "long", month: "short", day: "numeric" });
  els.checkText.textContent =
    `“${task.text}” shows on ${fmtRange(task.startDate, task.endDate)}. ` +
    `Mark it done only for ${day}, or done everywhere (every day and the Weekly page)? ` +
    `Its sub-items are checked off too: that day's, or all of them.`;
  els.checkDialog.returnValue = "";
  els.checkDialog.showModal();
  return new Promise((resolve) => {
    els.checkDialog.addEventListener("close", () => resolve(els.checkDialog.returnValue), { once: true });
  });
}

function deleteTask(id) {
  const removed0 = removeStored(id);
  if (!removed0) return;
  const { kind, key, index, task: removed } = removed0;
  save();
  render();
  toast(`Deleted “${removed.text}”`, {
    label: "Undo",
    run: () => {
      const list = [...(data[kind][key] || [])];
      list.splice(Math.min(index, list.length), 0, removed);
      data[kind][key] = list;
      save();
      render();
    },
  });
}

function moveToNextDay(id) {
  const removed = removeStored(id);
  if (!removed) return;
  addToBucket("daily", toKey(addDays(cursor, 1)), [removed.task]);
  render();
  toast(`Moved to ${fmt(addDays(cursor, 1), { weekday: "long" })}`);
}

function carryOver() {
  // Copy unfinished tasks from the previous day/week into the current one (skipping duplicates by text)
  const prevKey = view === "daily" ? toKey(addDays(cursor, -1)) : toKey(addDays(startOfWeek(cursor), -7));
  // Multi-day tasks that already reach this day don't need carrying
  const prevTasks = (currentBucket()[prevKey] || []).filter(
    (t) => !t.done && (view !== "daily" || spanEndKey(prevKey, t) < currentKey())
  );
  const existing = new Set(currentTasks().map((t) => t.text.toLowerCase()));
  const toAdd = prevTasks
    .filter((t) => !existing.has(t.text.toLowerCase()))
    .map((t) => {
      const copy = newTask(t.text, t.priority, { ...t, dueDate: null }); // a passed deadline day doesn't carry
      // A sub-item stays in its group if the group also shows on this day
      if (view === "daily" && coversDay(groupOf(t), currentKey())) copy.parentId = t.parentId;
      return copy;
    });

  if (!toAdd.length) {
    toast(`Nothing unfinished to carry over from last ${PERIOD_WORD[view]}`);
    return;
  }
  addToBucket(view, currentKey(), toAdd);
  render();
  toast(`Carried over ${toAdd.length} ${toAdd.length === 1 ? "item" : "items"}`);
}

async function clearCompleted() {
  // Weekly plans shown on the Daily page aren't removed from there (they belong to the Weekly page)
  const clearable = () => currentTasks().filter((t) => t.done && !t.weekly);
  const n = clearable().length;
  if (!n) {
    toast("Weekly plans can be cleared from the Weekly page");
    return;
  }
  const ok = await confirmAsk("Clear completed?", `Remove ${n} completed ${n === 1 ? "item" : "items"} from this ${PERIOD_WORD[view]}.`, "Clear");
  if (!ok) return;
  for (const t of clearable()) removeStored(t.id);
  save();
  render();
}

function exportData() {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `todo-backup-${toKey(new Date())}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Backup exported");
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    let parsed;
    try {
      parsed = JSON.parse(reader.result);
      if (!isValidData(parsed)) throw new Error("bad format");
    } catch (_) {
      toast("That file isn't a valid to-do backup");
      return;
    }
    const ok = await confirmAsk("Import backup?", "This replaces all your current plans with the ones in the file.", "Replace");
    if (!ok) return;
    finishTracking();
    if (window.desktop) window.desktop.closeCountdown();
    data = normalize(parsed);
    save();
    render();
    toast("Backup imported");
  };
  reader.readAsText(file);
}

function setView(v) {
  view = v;
  render();
}

// ---------- Events ----------
els.navItems.forEach((n) => n.addEventListener("click", () => setView(n.dataset.view)));

els.prevBtn.addEventListener("click", () => {
  cursor = stepPeriod(-1);
  render();
});
els.nextBtn.addEventListener("click", () => {
  cursor = stepPeriod(1);
  render();
});
els.todayBtn.addEventListener("click", () => {
  cursor = startOfDay(new Date());
  render();
});

els.sortButtons.forEach((b) =>
  b.addEventListener("click", () => {
    sortMode = b.dataset.sort;
    localStorage.setItem(SORT_KEY, sortMode);
    render();
  })
);

// Composer
els.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = els.taskInput.value.trim();
  if (!text) return;
  const alarmAt = els.composerAlarm.value;
  if (alarmAt && Date.parse(alarmAt) <= Date.now()) {
    toast("The alarm time has already passed. Pick a later time.");
    els.composerAlarm.focus();
    return;
  }
  const deadline =
    view === "daily"
      ? { dueTime: els.dueInput.value || null, dueDate: els.dueDateInput.value > currentKey() ? els.dueDateInput.value : null }
      : { due: els.dueInput.value || null };
  // A deadline day equal to this day is just a same-day deadline: end of day unless a time is set
  if (view === "daily" && els.dueDateInput.value === currentKey() && !deadline.dueTime) deadline.dueTime = "23:59";
  const range = view === "weekly" ? cleanRange(els.startInput.value, els.endInput.value) : null;
  addTask(text, composerPriority, deadline, alarmAt || null, range);
  els.taskInput.value = "";
  els.dueInput.value = "";
  els.startInput.value = "";
  els.endInput.value = "";
  els.dueDateInput.value = "";
  els.composerAlarm.value = "";
  composerPriority = "normal";
  updateComposerState();
  els.taskInput.focus();
});
els.taskInput.addEventListener("input", updateComposerState);
els.dueInput.addEventListener("input", updateComposerState);
els.dueDateInput.addEventListener("input", updateComposerState);
els.composerAlarm.addEventListener("input", updateComposerState);
els.startInput.addEventListener("input", updateComposerState);
els.groupSelect.addEventListener("change", updateComposerState);
els.endInput.addEventListener("input", updateComposerState);

// Alarms dialog
els.alarmAddForm.addEventListener("submit", (e) => {
  e.preventDefault();
  addAlarmFromDialog();
});
els.alarmDialog.addEventListener("close", () => {
  alarmDialogTaskId = null;
  render();
});
els.prioButtons.forEach((b) =>
  b.addEventListener("click", () => {
    composerPriority = b.dataset.prio;
    updateComposerState();
  })
);

// Completed section
els.doneGroup.addEventListener("toggle", () => (doneOpen = els.doneGroup.open));
els.clearDoneBtn.addEventListener("click", (e) => {
  e.preventDefault(); // don't toggle the <details>
  clearCompleted();
});
els.carryBtn.addEventListener("click", carryOver);

// Timer
els.timerStartBtn.addEventListener("click", openPicker);
els.timerSwitchBtn.addEventListener("click", openPicker);
els.timerStopBtn.addEventListener("click", stopTracking);
els.timerPauseBtn.addEventListener("click", togglePause);
els.pickDialog.addEventListener("close", () => {
  if (els.pickDialog.returnValue !== "start") return;
  const id = els.pickList.querySelector("input[name=plan]:checked")?.value;
  const plan = pickPlans.find((p) => p.task.id === id);
  if (plan) startTracking(plan.kind, plan.key, plan.task);
});
if (window.desktop) {
  // The floating widget was closed some other way → treat as Stop
  window.desktop.onCountdownClosed(() => {
    if (tracking) stopTracking();
  });
  // Buttons on the floating widget
  window.desktop.onWidgetAction((action) => {
    if (action === "pause") pauseTracking();
    else if (action === "resume") resumeTracking();
    else if (action === "toggle") togglePause();
    else if (action === "stop") stopTracking();
    else if (action === "done") completeTracked();
  });
  // Auto-pause when away from the PC, auto-resume on return
  window.desktop.onIdleChange?.(handleIdleChange);
}
// Save the running session if the app quits while timing
window.addEventListener("beforeunload", finishTracking);

// Backup + shortcuts
els.exportBtn.addEventListener("click", exportData);
els.importInput.addEventListener("change", (e) => {
  if (e.target.files[0]) importData(e.target.files[0]);
  e.target.value = "";
});
els.shortcutsBtn.addEventListener("click", () => els.shortcutsDialog.showModal());

// Stats: range switch, chart hover, live refresh, resize
els.rangeButtons.forEach((b) =>
  b.addEventListener("click", () => {
    statsRange = b.dataset.range;
    localStorage.setItem(STATS_RANGE_KEY, statsRange);
    render();
  })
);
els.chart.addEventListener("mouseover", (e) => {
  const col = e.target.closest(".col");
  if (col) showChartTip(col);
});
els.chart.addEventListener("mouseleave", () => els.chartTip.classList.add("hidden"));
els.timeline.addEventListener("mouseover", (e) => {
  const seg = e.target.closest(".tl-seg");
  if (seg) showTimelineTip(seg);
  else els.timelineTip.classList.add("hidden");
});
els.timeline.addEventListener("mouseleave", () => els.timelineTip.classList.add("hidden"));
setInterval(() => {
  // Keep the numbers moving while a timer runs (not while the user is reading a tooltip)
  const reading = !els.chartTip.classList.contains("hidden") || !els.timelineTip.classList.contains("hidden");
  if (view === "stats" && tracking && !reading) renderStats();
}, 5000);
let resizeFrame;
window.addEventListener("resize", () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (view === "stats") renderStats();
  });
});

// Keyboard shortcuts (ignored while typing or when a dialog is open)
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (document.querySelector("dialog[open]")) return;
  const k = e.key.toLowerCase();
  const stats = view === "stats" || view === "all"; // pages without a planner
  if (k === "n") {
    e.preventDefault();
    if (stats) setView("daily");
    els.taskInput.focus();
  } else if (k === "1") setView("daily");
  else if (k === "2") setView("weekly");
  else if (k === "3") setView("stats");
  else if (k === "4") setView("all");
  else if (k === "/" && view === "all") {
    e.preventDefault();
    els.allSearch.focus();
  }
  else if (k === "s") openPicker();
  else if (stats) return; // period navigation doesn't apply to Stats / All plans
  else if (k === "t") els.todayBtn.click();
  else if (e.key === "ArrowLeft") els.prevBtn.click();
  else if (e.key === "ArrowRight") els.nextBtn.click();
});

// Live timer in the sidebar
setInterval(() => {
  if (tracking) els.timerElapsed.textContent = fmtClock(elapsedMs());
}, 1000);

// Refresh every minute so "Due in X min" / "Overdue" labels stay current
// (skipped while editing a task so the edit isn't interrupted)
setInterval(() => {
  const editing = els.taskList.contains(document.activeElement) || els.doneList.contains(document.activeElement);
  if (!editing) render();
}, 60000);

// Check for alarms to ring every 15 seconds
setInterval(checkAlarms, 15000);

render();
checkAlarms();
