// Always-on-top timer widget.
// Compact pill: counts up from 0 (pause-aware). Hover → details panel with Pause / Done / Stop / Pin / Open.
// Pin keeps the details panel open all the time (remembered).
// Click the pill → pause/resume. Drag the pill → move the window.
// State comes from the main window: { text, deadline, accum, segStart, autoPaused, committedTotal }.
const $ = (id) => document.getElementById(id);
const root = $("root");
const pill = $("pill");
const timeEl = $("time");
const mouth = $("mouth");
const statusEl = $("status");
const titleEl = $("title");
const dueEl = $("due");
const totalEl = $("total");
const nudgeEl = $("nudge");
const pauseBtn = $("pauseBtn");

const BREAK_AFTER = 50 * 60 * 1000; // suggest a break after 50 min without pausing
const MOUTH = { happy: "M7 14 Q12 19 17 14", flat: "M7.5 15.5 L16.5 15.5", sad: "M7 17 Q12 12 17 17" };
const PAUSE_ICON = '<svg viewBox="0 0 24 24"><rect x="7" y="5.5" width="3.6" height="13" rx="1" class="fill"/><rect x="13.4" y="5.5" width="3.6" height="13" rx="1" class="fill"/></svg>';
const PLAY_ICON = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" class="fill"/></svg>';

let state = null;

const pad = (n) => String(n).padStart(2, "0");
function fmtDur(ms) {
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "<1m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${pad(m)}m` : `${m}m`;
}
function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function span(cls, text) {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

function tick() {
  if (!state) return;
  const now = Date.now();
  const running = !!state.segStart;
  const segMs = running ? now - state.segStart : 0;
  const elapsed = state.accum + segMs;

  // Pill: HH • MM • SS (days prefix after 24h)
  let s = Math.floor(elapsed / 1000);
  const days = Math.floor(s / 86400);
  s %= 86400;
  const sep = '<span class="sep">•</span>';
  timeEl.innerHTML =
    (days ? `<span class="days">${days}d</span>` : "") +
    `${pad(Math.floor(s / 3600))}${sep}${pad(Math.floor((s % 3600) / 60))}${sep}${pad(s % 60)}`;

  // Face follows the deadline; gray with pause bars when paused
  const left = state.deadline == null ? Infinity : state.deadline - now;
  const over = left < 0;
  const soon = !over && left <= 3600 * 1000;
  const nudge = running && segMs >= BREAK_AFTER;
  pill.classList.toggle("paused", !running);
  pill.classList.toggle("over", over);
  pill.classList.toggle("soon", soon);
  pill.classList.toggle("nudge", nudge);
  mouth.setAttribute("d", over ? MOUTH.sad : soon ? MOUTH.flat : MOUTH.happy);

  // Panel
  statusEl.textContent = running ? "Working on" : state.autoPaused ? "Paused · idle" : "Paused";
  statusEl.classList.toggle("paused", !running);
  dueEl.replaceChildren();
  if (state.deadline != null) {
    if (over) dueEl.append("Due ", fmtTime(state.deadline), " · ", span("over", `overdue by ${fmtDur(-left)}`));
    else dueEl.append("Due ", fmtTime(state.deadline), " · ", span(soon ? "soon" : "", `${fmtDur(left)} left`));
  } else {
    dueEl.textContent = "No deadline";
  }
  totalEl.replaceChildren("Total on this task: ", Object.assign(document.createElement("b"), { textContent: fmtDur(state.committedTotal + segMs) }));
  nudgeEl.textContent = nudge ? `${Math.floor(segMs / 60000)} min without a pause — time for a short break?` : "";

  const label = running ? "Pause" : "Resume";
  if (pauseBtn.dataset.label !== label) {
    pauseBtn.dataset.label = label;
    pauseBtn.innerHTML = (running ? PAUSE_ICON : PLAY_ICON) + label;
    pauseBtn.title = running ? "Pause the timer" : "Resume the timer";
  }
}

// ---------- Fit the window to the content ----------
let lastSize = "";
new ResizeObserver(() => {
  const w = Math.ceil(root.offsetWidth);
  const h = Math.ceil(root.offsetHeight);
  const key = `${w}x${h}`;
  if (key === lastSize) return;
  lastSize = key;
  window.desktop.resizeCountdown(w, h);
}).observe(root);

// ---------- Hover → expand (or pinned: always expanded) ----------
// The pin choice is remembered (this window's storage), so the timer opens the same way next time.
const PIN_KEY = "todo-widget-pinned";
const pinBtn = $("pinBtn");
let pinned = false;
try { pinned = localStorage.getItem(PIN_KEY) === "1"; } catch (_) { /* default: hover only */ }
let collapseTimer;
let dragging = false;

function showPin() {
  pinBtn.classList.toggle("on", pinned);
  pinBtn.setAttribute("aria-pressed", String(pinned));
  pinBtn.title = pinned ? "Details always shown · click to show them only on hover" : "Keep the details open";
  if (pinned) root.classList.add("expanded");
}
showPin();

root.addEventListener("mouseenter", () => {
  clearTimeout(collapseTimer);
  root.classList.add("expanded");
});
root.addEventListener("mouseleave", () => {
  if (dragging || pinned) return;
  clearTimeout(collapseTimer);
  collapseTimer = setTimeout(() => root.classList.remove("expanded"), 450);
});
pinBtn.addEventListener("click", () => {
  pinned = !pinned;
  try { localStorage.setItem(PIN_KEY, pinned ? "1" : "0"); } catch (_) { /* not remembered */ }
  showPin(); // unpinning keeps it open while the mouse is still on it; it folds when the mouse leaves
});

// ---------- Drag to move, click to pause/resume ----------
let last = null;
let moved = 0;
pill.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  pill.setPointerCapture(e.pointerId);
  last = { x: e.screenX, y: e.screenY };
  moved = 0;
});
pill.addEventListener("pointermove", (e) => {
  if (!last) return;
  const dx = e.screenX - last.x;
  const dy = e.screenY - last.y;
  if (!dx && !dy) return;
  moved += Math.abs(dx) + Math.abs(dy);
  if (moved > 4) {
    dragging = true;
    pill.classList.add("dragging");
    window.desktop.moveCountdownBy(dx, dy);
  }
  last = { x: e.screenX, y: e.screenY };
});
pill.addEventListener("pointerup", () => {
  const wasDrag = dragging;
  last = null;
  dragging = false;
  pill.classList.remove("dragging");
  if (!wasDrag) window.desktop.widgetAction("toggle");
});

// ---------- Buttons ----------
pauseBtn.addEventListener("click", () => window.desktop.widgetAction(state && state.segStart ? "pause" : "resume"));
$("doneBtn").addEventListener("click", () => window.desktop.widgetAction("done"));
$("stopBtn").addEventListener("click", () => window.desktop.widgetAction("stop"));
$("openBtn").addEventListener("click", () => window.desktop.focusMain());

// ---------- State from the main window ----------
window.desktop.onCountdown((p) => {
  state = p;
  titleEl.textContent = p.text;
  tick();
});

setInterval(tick, 250);
