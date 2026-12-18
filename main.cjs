const { app, BrowserWindow, ipcMain, globalShortcut, screen, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");

let panel = null;
let overlay = null;
let lastPayload = null;
let editing = false;
let autoProcess = null;
let autoPauseFile = null;

// В упакованном приложении extraResources находятся в process.resourcesPath/app.
 // При разработке собранная страница лежит в ../dist/index.html.
const indexFile = () => {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, "app", "index.html"),
        path.join(app.getAppPath(), "dist", "index.html"),
      ]
    : [path.join(__dirname, "..", "dist", "index.html")];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
};
const preload = path.join(__dirname, "preload.cjs");

function createOverlay() {
  const b = screen.getPrimaryDisplay().bounds;
  overlay = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.setIgnoreMouseEvents(true, { forward: true });
  const overlayPath = indexFile();
  console.log("[Gartic Assistant] Overlay HTML:", overlayPath, fs.existsSync(overlayPath));
  overlay.loadFile(overlayPath, { hash: "overlay" }).catch((err) => {
    console.error("[Gartic Assistant] Overlay load failed:", err);
  });
  overlay.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error("[Gartic Assistant] Overlay did-fail-load:", code, description, url);
  });
  overlay.webContents.on("did-finish-load", () => {
    if (lastPayload) overlay.webContents.send("overlay:update", lastPayload);
  });
  overlay.once("ready-to-show", () => overlay.showInactive());
  overlay.on("closed", () => (overlay = null));
}

function createPanel() {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = 470;
  panel = new BrowserWindow({
    width,
    height: Math.min(900, wa.height),
    x: wa.x + wa.width - width,
    y: wa.y,
    minWidth: 400,
    minHeight: 520,
    title: "Gartic Assistant",
    backgroundColor: "#0b0b14",
    autoHideMenuBar: true,
    alwaysOnTop: true,
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  panel.setMenu(null);
  const panelPath = indexFile();
  console.log("[Gartic Assistant] Panel HTML:", panelPath, fs.existsSync(panelPath));
  panel.loadFile(panelPath).catch((err) => {
    console.error("[Gartic Assistant] Panel load failed:", err);
    const { dialog } = require("electron");
    dialog.showErrorBox(
      "Gartic Assistant — ошибка загрузки",
      `Не удалось загрузить интерфейс.\\nФайл: ${panelPath}\\n\\n${String(err)}`
    );
  });
  panel.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error("[Gartic Assistant] Panel did-fail-load:", code, description, url);
  });
  panel.webContents.on("render-process-gone", (_event, details) => {
    console.error("[Gartic Assistant] Renderer crashed:", details);
  });
  panel.on("closed", () => {
    panel = null;
    app.quit();
  });
}

function sendHotkey(name) {
  if (panel && !panel.isDestroyed()) panel.webContents.send("hotkey", name);
}

function registerHotkeys() {
  const map = {
    "Alt+Z": "prev",
    "Alt+X": "next",
    "Alt+C": "view",
    "Alt+H": "toggle",
    "Alt+A": "align",
    "Alt+Up": "opacity+",
    "Alt+Down": "opacity-",
  };
  for (const [acc, name] of Object.entries(map)) {
    try {
      globalShortcut.register(acc, () => sendHotkey(name));
    } catch (e) {}
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createOverlay();
  createPanel();
  registerHotkeys();
});

app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => app.quit());

ipcMain.on("overlay:update", (_e, payload) => {
  lastPayload = payload;
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send("overlay:update", payload);
});

ipcMain.on("overlay:edit", (_e, value) => {
  editing = !!value;
  if (!overlay || overlay.isDestroyed()) return;
  if (editing) {
    overlay.setFocusable(true);
    overlay.setIgnoreMouseEvents(false);
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.focus();
  } else {
    overlay.setIgnoreMouseEvents(true, { forward: true });
    overlay.setFocusable(false);
  }
});

ipcMain.on("overlay:edit-done", () => {
  if (panel && !panel.isDestroyed()) panel.webContents.send("edit-done");
});

ipcMain.on("panel:always-on-top", (_e, v) => {
  if (panel && !panel.isDestroyed()) panel.setAlwaysOnTop(!!v, "floating");
});

ipcMain.on("app:quit", () => app.quit());


// Windows mouse automation for Gartic Phone. Coordinates are supplied by the UI.
ipcMain.handle("autodraw:start", async (_event, payload) => {
  if (process.platform !== "win32") throw new Error("Автоматическое рисование доступно только в Windows.");
  if (autoProcess) throw new Error("Автоматическое рисование уже запущено.");
  const { strokes, coords, delay, brush } = payload || {};
  if (!Array.isArray(strokes) || !strokes.length || !coords) throw new Error("Нет данных для рисования.");
  const pauseFile = path.join(os.tmpdir(), `gartic-autodraw-${process.pid}.pause`);
  autoPauseFile = pauseFile;
  try { fs.unlinkSync(pauseFile); } catch {}
  const ps = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class GarticMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(payload)).toString("base64")}')) | ConvertFrom-Json
$pauseFile = '${pauseFile.replace(/'/g, "''")}'
$leftDown = 0x0002; $leftUp = 0x0004
function Move($x,$y) { [GarticMouse]::SetCursorPos([int][Math]::Round($x),[int][Math]::Round($y)) | Out-Null }
function Click($x,$y) { Move $x $y; Start-Sleep -Milliseconds 45; [GarticMouse]::mouse_event(0x0002,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 35; [GarticMouse]::mouse_event(0x0004,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 45 }
$c=$payload.coords
$paletteX=[double]$c.paletteLeft; $paletteY=[double]$c.paletteTop
$dx=[double]$c.paletteDx; $dy=[double]$c.paletteDy
$brushXs=@(261,323,386,448,511)
# Brush and palette positions are based on the provided Gartic Phone screenshot.
$selectedBrushX = $brushXs[[int]$payload.brush]
Click $selectedBrushX ([double]$c.brushY)
$lastColor=-1
foreach($s in $payload.strokes) {
  while(Test-Path $pauseFile) { Start-Sleep -Milliseconds 100 }
  $color=[int]$s.color
  if($color -ne $lastColor) {
    $col=$color % 3; $row=[Math]::Floor($color / 3)
    Click ($paletteX + $col*$dx) ($paletteY + $row*$dy)
    $lastColor=$color
  }
  $x1=[double]$c.left + [double]$s.x1*[double]$c.width
  $y1=[double]$c.top + [double]$s.y1*[double]$c.height
  $x2=[double]$c.left + [double]$s.x2*[double]$c.width
  $y2=[double]$c.top + [double]$s.y2*[double]$c.height
  Move $x1 $y1
  [GarticMouse]::mouse_event($leftDown,0,0,0,[UIntPtr]::Zero)
  $steps=[Math]::Max(1,[Math]::Ceiling([Math]::Abs($x2-$x1)/5))
  for($i=1;$i -le $steps;$i++) { while(Test-Path $pauseFile) { Start-Sleep -Milliseconds 100 }; $t=$i/$steps; Move ($x1+($x2-$x1)*$t) ($y1+($y2-$y1)*$t); }
  [GarticMouse]::mouse_event($leftUp,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds ([int]$payload.delay)
}
`;
  const encoded = Buffer.from(ps, "utf16le").toString("base64");
  return await new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    autoProcess = child;
    let stderr = "";
    child.stderr.on("data", d => stderr += d.toString());
    child.on("error", err => { autoProcess = null; reject(err); });
    child.on("close", code => {
      autoProcess = null;
      try { fs.unlinkSync(pauseFile); } catch {}
      autoPauseFile = null;
      if (code === 0) resolve({ ok: true }); else reject(new Error(stderr || `PowerShell завершился с кодом ${code}`));
    });
  });
});
ipcMain.on("autodraw:pause", (_event, paused) => {
  if (!autoPauseFile) return;
  if (paused) fs.writeFileSync(autoPauseFile, "pause");
  else { try { fs.unlinkSync(autoPauseFile); } catch {} }
});
ipcMain.on("autodraw:stop", () => {
  if (autoProcess) { autoProcess.kill(); autoProcess = null; }
  if (autoPauseFile) { try { fs.unlinkSync(autoPauseFile); } catch {} autoPauseFile = null; }
});
