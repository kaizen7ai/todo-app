// Electron entry point: the main to-do window, a system-tray icon, and the always-on-top timer widget.
// Closing the main window hides it to the tray (alarms and the timer keep running); "Quit" in the tray exits.
const { app, BrowserWindow, Menu, Tray, ipcMain, screen, nativeImage, powerMonitor, Notification, shell } = require("electron");
const path = require("path");
const fs = require("fs");

// ---------- Data folder ----------
// The exe keeps everything it stores (plans, settings, window storage) in a "data" folder next to itself,
// so the app and its data can be moved or backed up together. This must run before the app is ready.
//  - Portable exe: it unpacks itself to a temp folder to run, so the folder it was started from comes
//    from PORTABLE_EXECUTABLE_DIR.
//  - Installed app: keeps Electron's usual %APPDATA% folder. Its uninstaller (also run when installing
//    an update) deletes the whole install folder, which would wipe a data folder kept there.
//  - npm start: Electron's usual folder, so test runs don't touch the exe's data.
function exeDataDir() {
  if (!app.isPackaged) return null;
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  const installed = fs.readdirSync(exeDir).some((f) => /^Uninstall .*\.exe$/i.test(f));
  return installed && !process.env.PORTABLE_EXECUTABLE_DIR ? null : path.join(exeDir, "data");
}

function useExeDataDir() {
  let dir;
  try {
    dir = exeDataDir();
    if (!dir) return;
    const oldDir = app.getPath("userData"); // where earlier versions kept everything
    const firstRun = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    // Make sure the folder is writable (e.g. not on a read-only drive) before switching to it
    const probe = path.join(dir, ".write-test");
    fs.writeFileSync(probe, "");
    fs.unlinkSync(probe);
    // First run with a data folder: bring over the plans saved by earlier versions (copied, the old ones stay)
    const oldPlans = path.join(oldDir, "Local Storage");
    if (firstRun && fs.existsSync(oldPlans)) fs.cpSync(oldPlans, path.join(dir, "Local Storage"), { recursive: true });
    app.setPath("userData", dir);
  } catch (err) {
    // Can't use the folder next to the exe → keep the usual location so the app still works
    console.error(`Data folder ${dir || "(next to the exe)"} isn't usable, keeping the default:`, err);
  }
}
useExeDataDir();

let mainWin = null;
let countdownWin = null;
let countdownPayload = null; // { text, startedAt, deadline }
let tray = null;
let quitting = false;
let trayHintShown = false;

const preload = path.join(__dirname, "preload.js");
// Multi-size .ico on Windows (crisp at every taskbar/title-bar size), PNG elsewhere
const ICON = path.join(__dirname, "assets", process.platform === "win32" ? "icon.ico" : "icon.png");
const TRAY_ICON = path.join(__dirname, "assets", "tray.png"); // tray@2x.png is picked up automatically on HiDPI

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1080,
    height: 800,
    minWidth: 420,
    minHeight: 520,
    title: "To-Do",
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      // Let the alarm chime play even before the user has clicked in the window
      autoplayPolicy: "no-user-gesture-required",
      // Keep alarm checks and the timer on schedule while the window is hidden in the tray
      backgroundThrottling: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWin.loadFile(path.join(__dirname, "index.html"));

  // Close button → hide to tray instead of quitting
  mainWin.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWin.hide();
    if (!trayHintShown && tray) {
      trayHintShown = true;
      tray.displayBalloon({
        iconType: "info",
        title: "To-Do is still running",
        content: "Alarms and the timer keep working. Click the tray icon to open it, or right-click → Quit to exit.",
      });
    }
  });

  mainWin.on("closed", () => {
    mainWin = null;
  });
}

function showMainWindow() {
  if (!mainWin) return createMainWindow();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(TRAY_ICON));
  tray.setToolTip("To-Do");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open To-Do", click: showMainWindow },
      { type: "separator" },
      { label: "Quit", click: quitApp },
    ])
  );
  tray.on("click", showMainWindow);
  tray.on("balloon-click", showMainWindow);
}

// ---------- Timer widget ----------
function openCountdown(payload) {
  countdownPayload = payload;

  if (countdownWin && !countdownWin.isDestroyed()) {
    countdownWin.webContents.send("countdown:set", payload);
    countdownWin.showInactive();
    return;
  }

  const { workArea } = screen.getPrimaryDisplay();
  countdownWin = new BrowserWindow({
    width: 200,
    height: 48,
    x: workArea.x + workArea.width - 220,
    y: workArea.y + 20,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  // "screen-saver" level keeps it above normal and most full-screen windows
  countdownWin.setAlwaysOnTop(true, "screen-saver");
  countdownWin.setVisibleOnAllWorkspaces(true);
  countdownWin.loadFile(path.join(__dirname, "widget.html"));

  countdownWin.webContents.once("did-finish-load", () => {
    countdownWin.webContents.send("countdown:set", countdownPayload);
    countdownWin.showInactive();
  });

  countdownWin.on("closed", () => {
    countdownWin = null;
    countdownPayload = null;
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("countdown:closed");
  });
}

function closeCountdown() {
  if (countdownWin && !countdownWin.isDestroyed()) countdownWin.close();
}

// ---------- IPC ----------
ipcMain.on("countdown:open", (_e, payload) => openCountdown(payload));
ipcMain.on("countdown:close", () => closeCountdown());
ipcMain.on("countdown:resize", (_e, { width, height }) => {
  if (!countdownWin || countdownWin.isDestroyed()) return;
  const [w, h] = countdownWin.getContentSize();
  const nw = Math.ceil(width);
  const nh = Math.ceil(height);
  if (w === nw && h === nh) return;
  // Grow/shrink from the right edge so the pill stays anchored where the user put it
  const [x, y] = countdownWin.getPosition();
  countdownWin.setResizable(true);
  countdownWin.setBounds({ x: x + (w - nw), y, width: nw, height: nh });
  countdownWin.setResizable(false);
});
ipcMain.on("countdown:moveBy", (_e, { dx, dy }) => {
  if (!countdownWin || countdownWin.isDestroyed()) return;
  const [x, y] = countdownWin.getPosition();
  countdownWin.setPosition(Math.round(x + dx), Math.round(y + dy));
});
// Widget buttons → the main window's renderer owns the timer state
ipcMain.on("widget:action", (_e, action) => {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("widget:action", action);
});
ipcMain.on("main:focus", () => showMainWindow());
ipcMain.on("alarm:notify", (_e, { title, body }) => notifyAlarm(String(title || ""), String(body || "")));

// ---------- Alarm notifications (Windows toasts) ----------
const APP_ID = app.isPackaged ? "com.local.todoapp" : "com.local.todoapp.dev";
const NOTIFY_ICON = path.join(__dirname, "assets", "icon.png");
const shownToasts = new Set(); // keep a reference until closed, or the click handler can be garbage-collected

// An alarm rang: a Windows notification that stays until dismissed; clicking it opens the app.
// If Windows won't show it, fall back to a tray balloon (also a Windows notification).
function notifyAlarm(title, body) {
  const balloon = () => tray?.displayBalloon({ iconType: "info", title, content: body || " " });
  if (!Notification.isSupported()) return balloon();
  const n = new Notification({ title, body, icon: NOTIFY_ICON, timeoutType: "never", urgency: "critical", silent: true });
  shownToasts.add(n);
  n.on("click", showMainWindow);
  n.on("close", () => shownToasts.delete(n));
  n.on("failed", (_e, err) => {
    console.error("Alarm notification failed, using a tray balloon:", err);
    shownToasts.delete(n);
    balloon();
  });
  n.show();
}

// Windows only shows an app's toast notifications if a Start-menu shortcut carries its AppUserModelID.
// The installer makes one; the portable exe makes its own ("… (portable)", so it never replaces the
// installer's) and points it at wherever the exe currently is.
function ensureNotifyShortcut() {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (process.platform !== "win32" || !app.isPackaged || !exe) return;
  try {
    const lnk = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", `${app.getName()} (portable).lnk`);
    const want = { target: exe, appUserModelId: APP_ID, icon: exe, iconIndex: 0, description: "Daily and weekly to-do list" };
    let current = null;
    try { current = shell.readShortcutLink(lnk); } catch (_) { /* not there yet */ }
    if (current && current.target === exe && current.appUserModelId === APP_ID) return;
    shell.writeShortcutLink(lnk, current ? "replace" : "create", want);
  } catch (err) {
    console.error("Couldn't create the Start-menu shortcut for notifications:", err);
  }
}

// ---------- Idle detection (auto-pause the timer) ----------
// No keyboard/mouse input anywhere on the PC for IDLE_AFTER seconds, a locked screen, or sleep → "idle".
// Any input → "active". The main window's renderer decides what to do with the timer.
const IDLE_AFTER = 60;
let idle = false;

function setIdle(next) {
  if (next === idle) return;
  idle = next;
  // When going idle, report when the last input happened so the idle stretch isn't counted as work
  const lastInputAt = Date.now() - powerMonitor.getSystemIdleTime() * 1000;
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("idle:change", { idle, lastInputAt });
}

function watchIdle() {
  setInterval(() => setIdle(powerMonitor.getSystemIdleState(IDLE_AFTER) !== "active"), 2000);
  powerMonitor.on("lock-screen", () => setIdle(true));
  powerMonitor.on("suspend", () => setIdle(true));
}

// Required for Windows desktop notifications (alarms) to show up.
// Dev runs get a separate ID: Electron registers a Start-menu "Electron.lnk" under this ID for
// notifications, and if it shared the built app's ID, Windows would show the Electron logo on the exe's taskbar button.
app.setAppUserModelId(APP_ID);

// Only one instance at a time (avoids two windows writing to the same storage)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Launching the app again while it sits in the tray → bring the window back
  app.on("second-instance", showMainWindow);

  app.whenReady().then(() => {
    ensureNotifyShortcut();
    createTray();
    createMainWindow();
    watchIdle();
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  // The main window only really closes when quitting; the tray keeps the app alive otherwise
  app.on("window-all-closed", () => {
    if (quitting) app.quit();
  });
}
