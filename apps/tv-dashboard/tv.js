/* global io */

const el = (id) => document.getElementById(id);

const ui = {
  conn: el("conn"),
  clock: el("clock"),
  note: el("note"),
  gpuName: el("gpuName"),
  styleBtn: el("styleBtn"),
  cpuTemp: el("cpuTemp"),
  cpuLoadGraph: el("cpuLoadGraph"),
  cpuLoadLabel: el("cpuLoadLabel"),
  gpuTemp: el("gpuTemp"),
  gpuLoadGraph: el("gpuLoadGraph"),
  gpuLoadLabel: el("gpuLoadLabel"),
  ramUsed: el("ramUsed"),
  ramUsedBar: el("ramUsedBar"),
  vramUsed: el("vramUsed"),
  vramUsedBar: el("vramUsedBar")
};

let lastPayload = null;
let selectedGpuIndex = 0;

const THEME_KEY = "tvTheme";
const THEMES = [
  "terminal",
  "grid",
  "scope",
  "brutal",
  "matrix",
  "decoder",
  "snow",
  "starfield",
  "midgray",
  "paper"
];
const THEME_LABEL = {
  terminal: "TEMA: TERM",
  grid: "TEMA: GRID",
  scope: "TEMA: SCOPE",
  brutal: "TEMA: BRUT",
  matrix: "TEMA: MAT",
  decoder: "TEMA: DEC",
  snow: "TEMA: SNOW",
  starfield: "TEMA: STAR",
  midgray: "TEMA: MID",
  paper: "TEMA: PAPER"
};

function applyTheme(theme) {
  const root = document.documentElement;
  for (const t of THEMES) {
    root.classList.remove(`theme-${t}`);
  }
  const next = THEMES.includes(theme) ? theme : "terminal";
  root.classList.add(`theme-${next}`);
  if (ui.styleBtn) ui.styleBtn.textContent = THEME_LABEL[next] || "TEMA";
  return next;
}

function getSavedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return THEMES.includes(saved) ? saved : "terminal";
  } catch {
    return "terminal";
  }
}

function saveTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

let currentTheme = applyTheme(getSavedTheme());

function fmtNumber(value, decimals) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  return value.toFixed(decimals);
}

function fmtInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  return String(Math.round(value));
}

function fmtTempC(value) {
  const v = fmtNumber(value, 0);
  return v === "--" ? "--" : `${v}°C`;
}

function fmtPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  const rounded = Math.round(value);
  if (rounded >= 100) return "100%";
  const s = String(Math.max(0, rounded)).padStart(2, "0");
  return `${s}%`;
}

function clamp01(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function setBar(elm, value01) {
  if (!elm) return;
  const v = clamp01(value01);
  if (v === null) {
    elm.style.width = "0%";
    elm.dataset.ok = "0";
    return;
  }
  elm.style.width = `${Math.round(v * 100)}%`;
  elm.dataset.ok = "1";
}

const HISTORY_SECONDS = 60;
const cpuLoadHistory = [];
const gpuLoadHistory = [];
let lastHistoryTickMs = 0;
let graphTipEl = null;

function ensureGraphTip() {
  if (graphTipEl) return graphTipEl;
  const el = document.createElement("div");
  el.className = "graphTip";
  el.style.display = "none";
  document.body.appendChild(el);
  graphTipEl = el;
  return el;
}

function hideGraphTip() {
  if (!graphTipEl) return;
  graphTipEl.style.display = "none";
}

function pickHistoryValueAtCanvasX(canvas, history, clientX) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  if (x < 0 || x > rect.width) return null;

  const n = HISTORY_SECONDS;
  const barGap = 3;
  const innerPad = 10;
  const innerW = rect.width - innerPad * 2;
  if (innerW <= 0) return null;
  const barW = Math.max(2, Math.floor((innerW - barGap * (n - 1)) / n));

  const rel = x - innerPad;
  if (rel < 0) return null;
  const step = barW + barGap;
  const i = Math.floor(rel / step);
  if (i < 0 || i >= n) return null;
  const within = rel - i * step;
  if (within > barW) return null; // gap area

  const idx = Math.max(0, history.length - n + i);
  const v = history[idx];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return { index: i, value: v };
}

function pushHistory(history, value) {
  if (typeof value !== "number" || !Number.isFinite(value)) value = 0;
  history.push(Math.max(0, Math.min(100, value)));
  while (history.length > HISTORY_SECONDS) history.shift();
}

function resizeCanvasToDisplaySize(canvas) {
  if (!canvas) return false;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}

function drawBarHistory(canvas, history, labelText) {
  if (!canvas) return;
  resizeCanvasToDisplaySize(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const styles = getComputedStyle(document.documentElement);
  const border = styles.getPropertyValue("--border").trim() || "#666";
  const fg = styles.getPropertyValue("--fg").trim() || "#999";
  const bg = styles.getPropertyValue("--graphBg").trim() || "transparent";

  // background (allow transparency)
  if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)" && bg !== "rgba(0,0,0,0)") {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }

  // frame
  ctx.strokeStyle = border;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  const n = HISTORY_SECONDS;
  const barGap = 3;
  const innerPad = 10;
  const innerW = w - innerPad * 2;
  const innerH = h - innerPad * 2;
  const barW = Math.max(2, Math.floor((innerW - barGap * (n - 1)) / n));

  ctx.fillStyle = fg;
  for (let i = 0; i < n; i += 1) {
    const v = history[Math.max(0, history.length - n + i)] ?? 0;
    const bh = Math.max(0, Math.round((v / 100) * innerH));
    const x = innerPad + i * (barW + barGap);
    const y = innerPad + (innerH - bh);
    ctx.fillRect(x, y, barW, bh);
  }

  if (labelText) {
    ctx.fillStyle = fg;
    ctx.font = "900 22px ui-monospace, Menlo, Consolas, monospace";
    ctx.textBaseline = "top";
    ctx.fillText(labelText, innerPad, 8);
  }
}

let bgCanvas = null;
let bgCtx = null;
let bgRaf = 0;
let bgMode = null;
let lastBgTs = 0;
let bgCleanup = null;

function ensureBgCanvas() {
  if (bgCanvas) return;
  bgCanvas = document.createElement("canvas");
  bgCanvas.id = "animatedBg";
  bgCanvas.style.position = "fixed";
  bgCanvas.style.inset = "0";
  bgCanvas.style.zIndex = "-1";
  bgCanvas.style.pointerEvents = "none";
  document.body.appendChild(bgCanvas);
  bgCtx = bgCanvas.getContext("2d");
}

function stopAnimatedBg() {
  if (bgRaf) cancelAnimationFrame(bgRaf);
  bgRaf = 0;
  lastBgTs = 0;
  bgMode = null;
  if (typeof bgCleanup === "function") bgCleanup();
  bgCleanup = null;
  if (bgCanvas) {
    bgCanvas.remove();
    bgCanvas = null;
    bgCtx = null;
  }
}

function startAnimatedBg(mode) {
  ensureBgCanvas();
  if (!bgCtx || bgRaf) return;

  bgMode = mode;
  const ctx = bgCtx;
  const dpr = window.devicePixelRatio || 1;
  const resize = () => {
    if (!bgCanvas || !bgCtx) return;
    bgCanvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    bgCanvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener("resize", resize, { passive: true });
  bgCleanup = () => window.removeEventListener("resize", resize);

  // Mode state
  const state = {};
  if (mode === "decoder") {
    state.chars = "01#$%&*+-=<>[]{}()";
    state.fontSize = 22;
    const rebuild = () => {
      state.cols = Math.max(1, Math.floor(window.innerWidth / state.fontSize));
      state.drops = Array.from({ length: state.cols }, () => Math.random() * (window.innerHeight / state.fontSize));
      ctx.font = `700 ${state.fontSize}px ui-monospace, Menlo, Consolas, monospace`;
    };
    rebuild();
    window.addEventListener("resize", rebuild, { passive: true });
    const prev = bgCleanup;
    bgCleanup = () => {
      window.removeEventListener("resize", rebuild);
      if (prev) prev();
    };
  }

  if (mode === "starfield") {
    const count = 220;
    const resetStar = (s) => {
      s.x = (Math.random() * 2 - 1) * window.innerWidth;
      s.y = (Math.random() * 2 - 1) * window.innerHeight;
      s.z = Math.random() * 1 + 0.05;
      s.v = 0.12 + Math.random() * 0.28;
    };
    state.stars = Array.from({ length: count }, () => {
      const s = {};
      resetStar(s);
      return s;
    });
    state.resetStar = resetStar;
  }

  const step = (ts) => {
    if (!bgCtx || !bgCanvas) return;
    const dt = Math.min(50, ts - (lastBgTs || ts));
    lastBgTs = ts;

    if (mode === "decoder") {
      ctx.fillStyle = "rgba(0,0,0,0.16)";
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.fillStyle = "#222222";
      for (let i = 0; i < state.cols; i += 1) {
        const text = state.chars[Math.floor(Math.random() * state.chars.length)];
        const x = i * state.fontSize;
        const y = state.drops[i] * state.fontSize;
        ctx.fillText(text, x, y);
        state.drops[i] += dt * 0.015;
        if (y > window.innerHeight && Math.random() > 0.975) state.drops[i] = 0;
      }
    } else if (mode === "snow") {
      // CRT static snow: dense noise + scanlines + rolling band
      if (state.rollY == null) state.rollY = Math.random() * window.innerHeight;
      state.rollY += (dt * 0.22);
      if (state.rollY > window.innerHeight + 140) state.rollY = -140;

      // base fade to keep motion blur
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);

      // noise blocks
      const blocks = Math.floor((window.innerWidth * window.innerHeight) / 1800);
      for (let i = 0; i < blocks; i += 1) {
        const x = Math.random() * window.innerWidth;
        const y = Math.random() * window.innerHeight;
        const w = 1 + Math.random() * 3;
        const h = 1 + Math.random() * 3;
        const a = 0.08 + Math.random() * 0.32;
        const shade = Math.random() > 0.5 ? 255 : 210;
        ctx.fillStyle = `rgba(${shade},${shade},${shade},${a.toFixed(3)})`;
        ctx.fillRect(x, y, w, h);
      }

      // scanlines (subtle)
      ctx.fillStyle = "rgba(255,255,255,0.04)";
      for (let y = 0; y < window.innerHeight; y += 3) {
        ctx.fillRect(0, y, window.innerWidth, 1);
      }

      // rolling band
      const bandH = 110;
      const grad = ctx.createLinearGradient(0, state.rollY, 0, state.rollY + bandH);
      grad.addColorStop(0, "rgba(255,255,255,0)");
      grad.addColorStop(0.5, "rgba(255,255,255,0.10)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, state.rollY, window.innerWidth, bandH);
    } else if (mode === "starfield") {
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.fillStyle = "#ffffff";
      for (const s of state.stars) {
        s.z += s.v * (dt / 16);
        const px = window.innerWidth / 2 + s.x / s.z;
        const py = window.innerHeight / 2 + s.y / s.z;
        const size = Math.max(1, Math.min(3, 3 / s.z));
        if (px < -10 || px > window.innerWidth + 10 || py < -10 || py > window.innerHeight + 10 || s.z > 8) {
          state.resetStar(s);
          continue;
        }
        ctx.globalAlpha = Math.max(0.08, Math.min(0.85, 1 / s.z));
        ctx.fillRect(px, py, size, size);
      }
      ctx.globalAlpha = 1;
    }

    bgRaf = requestAnimationFrame(step);
  };

  bgRaf = requestAnimationFrame(step);
}

function syncBgForTheme(theme) {
  if (theme === "decoder") {
    if (bgMode !== "decoder") {
      stopAnimatedBg();
      startAnimatedBg("decoder");
    }
    return;
  }
  if (theme === "snow") {
    if (bgMode !== "snow") {
      stopAnimatedBg();
      startAnimatedBg("snow");
    }
    return;
  }
  if (theme === "starfield") {
    if (bgMode !== "starfield") {
      stopAnimatedBg();
      startAnimatedBg("starfield");
    }
    return;
  }
  stopAnimatedBg();
}

function updateClock() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  ui.clock.textContent = `${hh}:${mm}:${ss}`;
}

function setConn(online) {
  ui.conn.textContent = online ? "ONLINE" : "OFFLINE";
}

function normalizeGpus(payload) {
  const gpus = payload && Array.isArray(payload.gpus) ? payload.gpus : [];
  const list = gpus.filter((gpu) => gpu && typeof gpu === "object");
  const score = (gpu) => {
    const name = typeof gpu.hardwareName === "string" ? gpu.hardwareName : "";
    const type = typeof gpu.hardwareType === "string" ? gpu.hardwareType : "";
    const isNvidia = /nvidia/i.test(name) || /GpuNvidia/i.test(type);
    const isAmd = /amd|radeon/i.test(name) || /GpuAmd/i.test(type);
    const isIntel = /intel|arc/i.test(name) || /GpuIntel/i.test(type);
    return (isNvidia ? 300 : 0) + (isAmd ? 200 : 0) + (isIntel ? 100 : 0) + name.length / 1000;
  };

  return [...list].sort((a, b) => score(b) - score(a));
}

function pickGpu(payload) {
  const gpus = normalizeGpus(payload);
  if (gpus.length === 0) return null;
  if (selectedGpuIndex >= gpus.length) selectedGpuIndex = 0;
  return gpus[selectedGpuIndex] || null;
}

function updateGpuName(payload) {
  const gpus = normalizeGpus(payload);
  if (gpus.length === 0) {
    ui.gpuName.textContent = "GPU: --";
    ui.gpuName.disabled = true;
    return;
  }

  ui.gpuName.disabled = false;
  const gpu = pickGpu(payload);
  const name = gpu && gpu.hardwareName ? gpu.hardwareName : "GPU";
  ui.gpuName.textContent = `GPU: ${name}`;
}

function applyStats(payload) {
  lastPayload = payload;
  updateGpuName(payload);

  const selectedGpu = pickGpu(payload);
  const gpuTemp = selectedGpu ? selectedGpu.temperatureC : payload.gpuTemperatureC;
  const gpuLoad = selectedGpu ? selectedGpu.loadPercent : payload.gpuLoadPercent;
  const vramUsedPercent =
    selectedGpu && typeof selectedGpu.memoryUsedPercent === "number" ? selectedGpu.memoryUsedPercent : null;
  const vramUsedMb = selectedGpu && typeof selectedGpu.memoryUsedMb === "number" ? selectedGpu.memoryUsedMb : null;
  const vramTotalMb = selectedGpu && typeof selectedGpu.memoryTotalMb === "number" ? selectedGpu.memoryTotalMb : null;
  const memUsedPercent = payload && typeof payload.memoryUsedPercent === "number" ? payload.memoryUsedPercent : null;

  ui.cpuTemp.textContent = fmtTempC(payload.cpuTemperatureC);
  ui.gpuTemp.textContent = fmtTempC(gpuTemp);
  ui.note.textContent = payload.note || "";
  if (ui.ramUsed) ui.ramUsed.textContent = fmtPercent(memUsedPercent);
  if (ui.vramUsed) {
    ui.vramUsed.textContent =
      typeof vramUsedMb === "number" && typeof vramTotalMb === "number" && vramTotalMb > 0
        ? `${Math.round(vramUsedMb)}/${Math.round(vramTotalMb)} MB`
        : fmtPercent(vramUsedPercent);
  }

  // Bars (RAM/VRAM)
  setBar(ui.ramUsedBar, typeof memUsedPercent === "number" ? memUsedPercent / 100 : null);
  setBar(ui.vramUsedBar, typeof vramUsedPercent === "number" ? vramUsedPercent / 100 : null);

  // 60s history graphs (1 point per second)
  const now = Date.now();
  if (now - lastHistoryTickMs >= 1000) {
    lastHistoryTickMs = now;
    pushHistory(cpuLoadHistory, payload.cpuLoad);
    pushHistory(gpuLoadHistory, gpuLoad);

    drawBarHistory(ui.cpuLoadGraph, cpuLoadHistory, "");
    drawBarHistory(ui.gpuLoadGraph, gpuLoadHistory, "");
  }

  if (ui.cpuLoadLabel) ui.cpuLoadLabel.textContent = `CPU LOAD (60s): ${fmtPercent(payload.cpuLoad)}`;
  if (ui.gpuLoadLabel) ui.gpuLoadLabel.textContent = `GPU LOAD (60s): ${fmtPercent(gpuLoad)}`;
}

function wireGraphHover(canvas, history, label) {
  if (!canvas) return;
  canvas.addEventListener("mouseleave", hideGraphTip);
  canvas.addEventListener("touchend", hideGraphTip, { passive: true });
  canvas.addEventListener("mousemove", (ev) => {
    const hit = pickHistoryValueAtCanvasX(canvas, history, ev.clientX);
    if (!hit) {
      hideGraphTip();
      return;
    }
    const tip = ensureGraphTip();
    const ageSec = HISTORY_SECONDS - 1 - hit.index;
    tip.textContent = `${label}: ${Math.round(hit.value)}%  (${ageSec}s)`;
    tip.style.left = `${ev.clientX}px`;
    tip.style.top = `${ev.clientY}px`;
    tip.style.display = "block";
  });
  canvas.addEventListener(
    "touchmove",
    (ev) => {
      const t = ev.touches && ev.touches[0];
      if (!t) return;
      const hit = pickHistoryValueAtCanvasX(canvas, history, t.clientX);
      if (!hit) {
        hideGraphTip();
        return;
      }
      const tip = ensureGraphTip();
      const ageSec = HISTORY_SECONDS - 1 - hit.index;
      tip.textContent = `${label}: ${Math.round(hit.value)}%  (${ageSec}s)`;
      tip.style.left = `${t.clientX}px`;
      tip.style.top = `${t.clientY}px`;
      tip.style.display = "block";
    },
    { passive: true }
  );
}

updateClock();
setInterval(updateClock, 1000);

wireGraphHover(ui.cpuLoadGraph, cpuLoadHistory, "CPU");
wireGraphHover(ui.gpuLoadGraph, gpuLoadHistory, "GPU");

if (ui.styleBtn) {
  ui.styleBtn.addEventListener("click", () => {
    const idx = THEMES.indexOf(currentTheme);
    const next = THEMES[(idx + 1) % THEMES.length] || "terminal";
    currentTheme = applyTheme(next);
    saveTheme(currentTheme);
    syncBgForTheme(currentTheme);
  });
}

ui.gpuName.addEventListener("click", () => {
  const gpus = normalizeGpus(lastPayload);
  if (gpus.length <= 1) return;
  selectedGpuIndex = (selectedGpuIndex + 1) % gpus.length;
  if (lastPayload) applyStats(lastPayload);
});

function connectSocket() {
  if (typeof window.io !== "function") {
    setConn(false);
    ui.note.textContent = "Carregando Socket.IO...";
    return null;
  }

  const socket = window.io({
    transports: ["websocket", "polling"]
  });

  socket.on("connect", () => {
    setConn(true);
    ui.note.textContent = "Conectado. Aguardando telemetria...";
  });

  socket.on("disconnect", () => {
    setConn(false);
    ui.note.textContent = "Desconectado. Verifique o servidor.";
  });

  socket.on("hello", (cfg) => {
    if (cfg && cfg.target) {
      document.title = `Hardware Monitor TV - ${cfg.target}`;
    }
  });

  socket.on("stats", (payload) => {
    setConn(true);
    if (payload) applyStats(payload);
  });

  return socket;
}

let socket = connectSocket();
if (!socket) {
  const timer = setInterval(() => {
    socket = connectSocket();
    if (socket) clearInterval(timer);
  }, 250);
}

// Start animated bg if theme loads as animated
syncBgForTheme(currentTheme);
