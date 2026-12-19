// DevHub PC app: one window for the dashboard, the runner and web started (and stopped) with it,
// living in the tray. If a runner is already running on this PC, the app only connects to it.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, Notification, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const HOME = process.env.DEVHUB_HOME || "D:\\Projects\\Portfolio\\BaekDiscord";
const PORT = Number(process.env.RUNNER_PORT || 7331);
const BASE = `http://127.0.0.1:${PORT}`;
const ICON = path.join(__dirname, "icon.png");

let win = null;
let tray = null;
let child = null; // the runner + web we started (null when we joined a running one)
let quitting = false;
let waiting = 0; // how many things the badge said last

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => show());
}

function health() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE}/runner/health`, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode !== undefined && res.statusCode < 500);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

function token() {
  try {
    return fs.readFileSync(path.join(HOME, "runner", ".runner-token"), "utf8").trim();
  } catch {
    return "";
  }
}

const dashboard = () => `${BASE}/control#rt=${token()}`;

const trayIcon = () => nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });

/** Small PNG from the dashboard, or null for anything else. */
function picture(url) {
  if (typeof url !== "string" || url.length > 100_000 || !url.startsWith("data:image/png;base64,")) return null;
  const img = nativeImage.createFromDataURL(url);
  return img.isEmpty() ? null : img;
}

/** Taskbar and tray icon say how much waits; the taskbar button blinks when there is more than before. */
function showBadge(b) {
  if (!win || win.isDestroyed()) return;
  const count = Math.max(0, Math.min(9999, Math.floor(Number(b && b.count)) || 0));
  const fresh = Boolean(b && b.fresh);
  const overlay = count || fresh ? picture(b.overlay) : null;
  const says = count ? `기다리는 것 ${count}개` : fresh ? "새 소식" : "";
  win.setOverlayIcon(overlay, overlay ? says : "");
  if (tray) {
    const img = count || fresh ? picture(b.tray) : null;
    tray.setImage(img ? img.resize({ width: 16, height: 16, quality: "best" }) : trayIcon());
    tray.setToolTip(says ? `DevHub · ${says}` : "DevHub");
  }
  if (count > waiting && !(win.isFocused() && win.isVisible())) win.flashFrame(true);
  waiting = count;
}

ipcMain.on("badge", (e, b) => {
  if (!win || e.sender !== win.webContents || !e.senderFrame || !e.senderFrame.url.startsWith(`${BASE}/`)) return;
  showBadge(b);
});

function status(text) {
  if (!win) return;
  showBadge(null); // the dashboard that counted is gone
  const html = `<html><body style="margin:0;background:#0b0d10;color:#c9d1d9;font:15px system-ui,'Malgun Gothic';display:flex;align-items:center;justify-content:center;height:100vh"><div style="text-align:center"><div style="font-size:20px;margin-bottom:8px">DevHub</div><div style="opacity:.7">${text}</div></div></body></html>`;
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function startRunner() {
  const script = path.join(HOME, "scripts", "start.mjs");
  if (!fs.existsSync(script)) {
    status(`DevHub 폴더를 찾지 못했습니다: ${HOME}<br>DEVHUB_HOME 환경 변수로 위치를 알려 주세요.`);
    return;
  }
  const args = [script, "--no-open"];
  if (process.env.DEVHUB_LOCAL === "1") args.push("--local");
  child = spawn("node", args, { cwd: HOME, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const log = fs.createWriteStream(path.join(app.getPath("userData"), "devhub.log"), { flags: "w" });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    if (/웹 화면을 빌드합니다/.test(d)) status("웹 화면을 빌드하는 중입니다 (바뀐 것이 있을 때만, 1~2분)…");
  });
  child.on("exit", (code) => {
    child = null;
    if (!quitting) status(`DevHub가 멈췄습니다 (코드 ${code ?? "?"}). 기록: ${path.join(app.getPath("userData"), "devhub.log")}<br>트레이 메뉴의 '다시 시작'을 누르세요.`);
  });
}

async function boot() {
  if (await health()) {
    void win.loadURL(dashboard());
    return;
  }
  status("러너와 웹을 켜는 중…");
  startRunner();
  for (let i = 0; i < 300 && child; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await health()) {
      // the web server may come up a moment after the runner
      await new Promise((r) => setTimeout(r, 800));
      void win.loadURL(dashboard());
      return;
    }
  }
}

function stopRunner() {
  if (!child || !child.pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
  else child.kill("SIGTERM");
  child = null;
}

function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 500,
    title: "DevHub",
    icon: ICON,
    backgroundColor: "#0b0d10",
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.removeMenu();
  // links outside the dashboard open in the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(BASE)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(BASE) && !url.startsWith("data:")) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  // the dashboard asks for notifications; the app grants them
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === "notifications" || perm === "clipboard-sanitized-write" || perm === "clipboard-read"));
  win.on("focus", () => win.flashFrame(false));
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!app.__toldTray && Notification.isSupported()) {
      app.__toldTray = true;
      new Notification({ title: "DevHub", body: "트레이에서 계속 돕니다. 끄려면 트레이 아이콘 → 끝내기", icon: ICON }).show();
    }
  });
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("DevHub");
  const menu = Menu.buildFromTemplate([
    { label: "열기", click: show },
    { label: "브라우저로 열기", click: () => void shell.openExternal(dashboard()) },
    { type: "separator" },
    {
      label: "다시 시작",
      click: async () => {
        stopRunner();
        show();
        status("다시 켜는 중…");
        await new Promise((r) => setTimeout(r, 1500));
        void boot();
      },
    },
    { label: "기록 폴더", click: () => void shell.openPath(app.getPath("userData")) },
    { type: "separator" },
    {
      label: "끝내기",
      click: () => {
        quitting = true;
        stopRunner();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", show);
}

app.whenReady().then(() => {
  app.setAppUserModelId("dev.devhub.desktop");
  createWindow();
  createTray();
  void boot();
});

app.on("before-quit", () => {
  quitting = true;
  stopRunner();
});
app.on("window-all-closed", () => {
  /* stays in the tray */
});
