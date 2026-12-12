const { app, BrowserWindow, dialog } = require("electron");
const { spawn, execFileSync } = require("child_process");
const path = require("path");
const net = require("net");
const http = require("http");

let mainWindow = null;
let backendProcess = null;
let backendPort = 8000;
let isQuitting = false;

// Prevent duplicate app instances & duplicate backend processes
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function findFreePort(preferredPort = 8000) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on("error", reject);
      fallback.listen(0, "127.0.0.1", () => {
        const port = fallback.address().port;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferredPort, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function getBackendCommand(port) {
  const storageDir = path.join(app.getPath("appData"), "..", "Local", "KONE Recognition Studio", "storage");
  const env = {
    ...process.env,
    KONE_DESKTOP_MODE: "1",
    KONE_STORAGE_DIR: storageDir,
    HOST: "127.0.0.1",
    PORT: String(port),
  };

  if (app.isPackaged) {
    const exePath = path.join(process.resourcesPath, "backend", "kone-backend.exe");
    return { command: exePath, args: ["--host", "127.0.0.1", "--port", String(port)], env };
  }

  const runServerPath = path.join(__dirname, "..", "backend", "run_server.py");
  return {
    command: process.env.KONE_PYTHON_BIN || "python",
    args: [runServerPath, "--host", "127.0.0.1", "--port", String(port)],
    env,
  };
}

function waitForBackendHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const probe = () => {
      if (!backendProcess || backendProcess.killed) {
        reject(new Error("Backend process exited before becoming ready."));
        return;
      }
      const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (Date.now() < deadline) {
          setTimeout(probe, 300);
        } else {
          reject(new Error(`Backend health check returned status ${res.statusCode}.`));
        }
      });
      req.on("error", () => {
        if (Date.now() < deadline) {
          setTimeout(probe, 300);
        } else {
          reject(new Error("Timed out waiting for local backend service to respond."));
        }
      });
      req.setTimeout(1500, () => req.destroy());
    };
    probe();
  });
}

function stopBackend() {
  if (!backendProcess) return;
  const pid = backendProcess.pid;
  backendProcess = null;
  if (!pid) return;

  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // Process may already have exited
    }
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Process may already have exited
    }
  }
}

async function startBackend() {
  stopBackend();
  backendPort = await findFreePort(8000);
  const { command, args, env } = getBackendCommand(backendPort);

  backendProcess = spawn(command, args, {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  backendProcess.on("exit", (code) => {
    const exitedUnexpectedly = !isQuitting && backendProcess !== null;
    backendProcess = null;
    if (exitedUnexpectedly && mainWindow && !mainWindow.isDestroyed()) {
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: "error",
        title: "Backend Service Stopped",
        message: `The local recognition backend exited unexpectedly (code ${code ?? "unknown"}).`,
        buttons: ["Restart Backend", "Quit"],
        defaultId: 0,
      });
      if (choice === 0) {
        startBackend()
          .then(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.reload();
            }
          })
          .catch((err) => {
            dialog.showErrorBox("Restart Failed", err.message);
            app.quit();
          });
      } else {
        app.quit();
      }
    }
  });

  await waitForBackendHealth(backendPort, 20000);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: "KONE Recognition Studio",
    icon: path.join(__dirname, "..", "build", "icon.ico"),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--kone-api-base=http://127.0.0.1:${backendPort}`],
    },
  });

  if (app.isPackaged) {
    const indexPath = path.join(process.resourcesPath, "frontend", "index.html");
    mainWindow.loadFile(indexPath);
  } else {
    const devUrl = process.env.KONE_DEV_URL || "http://127.0.0.1:5173";
    mainWindow.loadURL(devUrl);
  }

  mainWindow.once("ready-to-show", () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

if (gotLock) {
  app.whenReady().then(async () => {
    try {
      await startBackend();
      createWindow();
    } catch (err) {
      stopBackend();
      dialog.showErrorBox(
        "KONE Recognition Studio — Startup Error",
        `Failed to start local backend service:\n${err.message}`
      );
      app.quit();
    }
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  stopBackend();
});

app.on("window-all-closed", () => {
  isQuitting = true;
  stopBackend();
  app.quit();
});
