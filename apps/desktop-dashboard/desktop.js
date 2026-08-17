/* global io */

const el = (id) => document.getElementById(id);

const ui = {
  hostname: el("hostname"),
  cpuModel: el("cpuModel"),
  gpuChip: el("gpuChip"),
  uptime: el("uptime"),
  fanChip: el("fanChip"),
  conn: el("conn"),
  themeBtn: el("themeBtn"),
  themeList: el("themeList"),
  clock: el("clock"),
  cpuName: el("cpuName"),
  cpuRing: el("cpuRing"),
  cpuLoad: el("cpuLoad"),
  cpuTemp: el("cpuTemp"),
  cpuPower: el("cpuPower"),
  cpuClock: el("cpuClock"),
  cpuVid: el("cpuVid"),
  cpuChart: el("cpuChart"),
  gpuName: el("gpuName"),
  gpuRing: el("gpuRing"),
  gpuLoad: el("gpuLoad"),
  gpuTemp: el("gpuTemp"),
  gpuHotspot: el("gpuHotspot"),
  gpuPower: el("gpuPower"),
  gpuClock: el("gpuClock"),
  vramText: el("vramText"),
  vramBar: el("vramBar"),
  gpuChart: el("gpuChart"),
  ramText: el("ramText"),
  ramRing: el("ramRing"),
  ramLoad: el("ramLoad"),
  ramUsed: el("ramUsed"),
  ramTotal: el("ramTotal"),
  ramFree: el("ramFree"),
  ramChart: el("ramChart"),
  coreCount: el("coreCount"),
  cores: el("cores"),
  temps: el("temps"),
  powers: el("powers"),
  sysChart: el("sysChart"),
  engineHead: el("engineHead"),
  engines: el("engines"),
  netDown: el("netDown"),
  netUp: el("netUp"),
  netHead: el("netHead"),
  netChart: el("netChart"),
  note: el("note")
};

const HISTORY = 120;
const hist = {
  cpu: [],
  gpu: [],
  ram: [],
  netDown: [],
  netUp: []
};
let lastHistoryTickMs = 0;
let lastPayload = null;
let selectedGpuIndex = 0;

const THEME_KEY = "desktopTheme";
const THEMES = [
  "night",
  "phosphor",
  "amber",
  "ice",
  "scifi",
  "nms",
  "led",
  "mission",
  "minimal",
  "minimal-dark",
  "math",
  "math-dark"
];
const THEME_LABEL = {
  night: "NIGHT",
  phosphor: "PHOS",
  amber: "AMBER",
  ice: "ICE",
  scifi: "SCIFI",
  nms: "NMS",
  led: "LED",
  mission: "MISSION",
  minimal: "MIN",
  "minimal-dark": "MIN DARK",
  math: "MATH",
  "math-dark": "MATH DARK"
};

function syncThemeMenu(active) {
  if (!ui.themeList) return;
  for (const btn of ui.themeList.querySelectorAll(".themeOpt")) {
    const on = btn.dataset.theme === active;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
}

function applyTheme(theme) {
  const next = THEMES.includes(theme) ? theme : "night";
  document.documentElement.className = next === "night" ? "" : `theme-${next}`;
  if (ui.themeBtn) ui.themeBtn.textContent = `TEMA: ${THEME_LABEL[next]}`;
  syncThemeMenu(next);
  return next;
}

function persistTheme(theme) {
  currentTheme = applyTheme(theme);
  try {
    localStorage.setItem(THEME_KEY, currentTheme);
  } catch {
    // ignore
  }
  if (lastPayload) applyStats(lastPayload);
  drawAllCharts();
}

function buildThemeMenu() {
  if (!ui.themeList) return;
  ui.themeList.innerHTML = THEMES.map(
    (id) =>
      `<button type="button" class="themeOpt" role="option" data-theme="${id}">${THEME_LABEL[id]}</button>`
  ).join("");
  ui.themeList.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".themeOpt");
    if (!btn) return;
    persistTheme(btn.dataset.theme);
  });
}

function getSavedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return THEMES.includes(saved) ? saved : "night";
  } catch {
    return "night";
  }
}

buildThemeMenu();
let currentTheme = applyTheme(getSavedTheme());

function cssVar(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function isNum(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function fmt(value, digits, suffix) {
  if (!isNum(value)) return "--";
  const text = digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
  return suffix ? `${text}${suffix}` : text;
}

function fmtPct(value) {
  if (!isNum(value)) return "--";
  return `${Math.round(Math.max(0, Math.min(100, value)))}%`;
}

function fmtTemp(value) {
  return isNum(value) ? `${Math.round(value)}°C` : "--";
}

function fmtMhz(value) {
  if (!isNum(value)) return "--";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} GHz`;
  return `${Math.round(value)} MHz`;
}

function fmtWatts(value) {
  return isNum(value) ? `${value.toFixed(1)} W` : "--";
}

function fmtMb(value) {
  if (!isNum(value)) return "--";
  if (value >= 1024) return `${(value / 1024).toFixed(1)} GB`;
  return `${Math.round(value)} MB`;
}

function fmtMBs(value) {
  if (!isNum(value)) return "--";
  if (value >= 1024) return `${(value / 1024).toFixed(1)} GB/s`;
  if (value >= 1) return `${value.toFixed(1)} MB/s`;
  return `${Math.round(value * 1024)} KB/s`;
}

function fmtRate(kb) {
  if (!isNum(kb)) return "--";
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB/s`;
  return `${kb.toFixed(0)} KB/s`;
}

function fmtFan(rpm) {
  return isNum(rpm) && rpm > 0 ? `${Math.round(rpm)} RPM` : "--";
}

function firstFan(payload) {
  const fans = Array.isArray(payload?.fans) ? payload.fans : [];
  const named = fans.find((fan) => isNum(fan.value) && fan.value > 0);
  if (named) return named;
  if (isNum(payload?.cpuFanRpm) && payload.cpuFanRpm > 0) {
    return { name: "CPU", value: payload.cpuFanRpm };
  }
  if (isNum(payload?.chassisFanRpm) && payload.chassisFanRpm > 0) {
    return { name: "SYS", value: payload.chassisFanRpm };
  }
  return null;
}

function renderFanChip(payload) {
  if (!ui.fanChip) return;
  const fan = firstFan(payload);
  if (!fan) {
    ui.fanChip.textContent = "FAN --";
    ui.fanChip.title = "";
    return;
  }
  const label = String(fan.name || "FAN").replace(/\s+/g, " ").trim();
  ui.fanChip.textContent = `FAN ${fmtFan(fan.value)}`;
  ui.fanChip.title = label;
}

function fmtUptime(sec) {
  if (!isNum(sec)) return "UP --";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `UP ${d}d ${h}h`;
  if (h > 0) return `UP ${h}h ${m}m`;
  return `UP ${m}m`;
}

function heatClass(value, warn, hot) {
  if (!isNum(value)) return "";
  if (value >= hot) return "is-hot";
  if (value >= warn) return "is-warn";
  return "";
}

function setRing(node, percent) {
  const p = isNum(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  node.style.setProperty("--p", String(p));
}

function setBar(node, percent) {
  const p = isNum(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  node.style.width = `${p}%`;
}

function pushHist(list, value) {
  list.push(isNum(value) ? value : 0);
  while (list.length > HISTORY) list.shift();
}

function historyValueAt(history, index) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const start = HISTORY - history.length;
  if (index < start) return null;
  const value = history[history.length - HISTORY + index];
  return isNum(value) ? value : null;
}

function pickHistoryIndex(canvas, clientX) {
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  if (x < 0 || x > rect.width) return null;
  const scale = rect.width / Math.max(1, canvas.width);
  const pad = 6 * scale;
  const innerW = rect.width - pad * 2;
  if (innerW <= 0) return null;
  const rel = Math.max(0, Math.min(innerW, x - pad));
  return Math.round((rel / innerW) * Math.max(1, HISTORY - 1));
}

let graphTipEl = null;

function ensureGraphTip() {
  if (graphTipEl) return graphTipEl;
  const node = document.createElement("div");
  node.className = "graphTip";
  node.style.display = "none";
  document.body.appendChild(node);
  graphTipEl = node;
  return node;
}

function hideGraphTip() {
  if (!graphTipEl) return;
  graphTipEl.style.display = "none";
}

function showGraphTip(clientX, clientY, text) {
  const tip = ensureGraphTip();
  tip.textContent = text;
  tip.style.left = `${clientX}px`;
  tip.style.top = `${clientY}px`;
  tip.style.display = "block";
}

function chartStyle() {
  return cssVar("--chart-style", "line") || "line";
}

function drawGridLines(ctx, pad, innerW, innerH) {
  ctx.strokeStyle = cssVar("--line", "#243040");
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, pad + innerH * 0.25);
  ctx.lineTo(pad + innerW, pad + innerH * 0.25);
  ctx.moveTo(pad, pad + innerH * 0.5);
  ctx.lineTo(pad + innerW, pad + innerH * 0.5);
  ctx.moveTo(pad, pad + innerH * 0.75);
  ctx.lineTo(pad + innerW, pad + innerH * 0.75);
  ctx.stroke();
}

function sampleXY(series, i, n, pad, innerW, innerH, max) {
  const v = series[series.length - n + i] ?? 0;
  const x = pad + (i / Math.max(1, n - 1)) * innerW;
  const y = pad + innerH - (Math.min(max, v) / max) * innerH;
  return { x, y };
}

function drawTickSeries(ctx, series, color, n, pad, innerW, innerH, max, fill) {
  const dpr = window.devicePixelRatio || 1;
  const bottom = pad + innerH;
  const points = [];
  for (let i = 0; i < n; i += 1) {
    points.push(sampleXY(series, i, n, pad, innerW, innerH, max));
  }
  if (points.length === 0) return;

  const step = () => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i].x, points[i - 1].y);
      ctx.lineTo(points[i].x, points[i].y);
    }
  };

  if (fill) {
    step();
    ctx.lineTo(points[points.length - 1].x, bottom);
    ctx.lineTo(points[0].x, bottom);
    ctx.closePath();
    ctx.fillStyle = color.startsWith("#") ? `${color}26` : color;
    ctx.fill();
  }

  step();
  ctx.strokeStyle = color;
  ctx.lineJoin = "miter";
  ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(1, Math.round(dpr));
  ctx.stroke();

  const sq = Math.max(3, Math.round(3 * dpr));
  const stride = Math.max(3, Math.round(n / Math.max(10, innerW / (12 * dpr))));
  ctx.fillStyle = color;
  for (let i = 0; i < points.length; i += stride) {
    const { x, y } = points[i];
    ctx.fillRect(Math.round(x - sq / 2), Math.round(y - sq / 2), sq, sq);
  }
  const last = points[points.length - 1];
  ctx.fillRect(Math.round(last.x - sq / 2), Math.round(last.y - sq / 2), sq, sq);
}

function drawLineSeries(ctx, series, color, n, pad, innerW, innerH, max, fill) {
  ctx.beginPath();
  for (let i = 0; i < n; i += 1) {
    const { x, y } = sampleXY(series, i, n, pad, innerW, innerH, max);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fill) {
    ctx.lineTo(pad + innerW, pad + innerH);
    ctx.lineTo(pad, pad + innerH);
    ctx.closePath();
    ctx.fillStyle = color.replace(")", ", 0.18)").replace("rgb", "rgba").replace("hsl", "hsla");
    if (color.startsWith("#")) ctx.fillStyle = `${color}2e`;
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < n; i += 1) {
      const { x, y } = sampleXY(series, i, n, pad, innerW, innerH, max);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, Math.round((window.devicePixelRatio || 1) * 1.5));
  ctx.stroke();
}

function drawDotMatrix(ctx, seriesList, n, pad, innerW, innerH, max) {
  const list = Array.isArray(seriesList) ? seriesList.filter((s) => s && s.color) : [];
  if (list.length === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const count = list.length;
  const cell = Math.max(3, Math.round(4.2 * dpr));
  const colsRaw = Math.max(count * 8, Math.floor(innerW / cell));
  const cols = Math.max(count, colsRaw - (colsRaw % count));
  const groups = cols / count;
  const rows = Math.max(5, Math.floor(innerH / cell));
  const slot = innerW / cols;
  const r = Math.max(1.05, Math.min(cell * 0.28, slot * 0.38));

  ctx.fillStyle = cssVar("--line", "#243040");
  ctx.globalAlpha = 0.28;
  for (let c = 0; c < cols; c += 1) {
    const x = pad + (c + 0.5) * slot;
    for (let row = 0; row < rows; row += 1) {
      const y = pad + innerH - (row + 0.45) * (innerH / rows);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (let c = 0; c < cols; c += 1) {
    const s = c % count;
    const group = Math.floor(c / count);
    const idx = Math.round((group / Math.max(1, groups - 1)) * (n - 1));
    const series = list[s];
    const v = series.data[series.data.length - n + idx] ?? 0;
    const lit = Math.round((Math.min(max, v) / max) * rows);
    const x = pad + (c + 0.5) * slot;
    ctx.fillStyle = series.color;
    for (let row = 0; row < lit; row += 1) {
      const y = pad + innerH - (row + 0.45) * (innerH / rows);
      ctx.globalAlpha = 0.38 + 0.62 * ((row + 1) / rows);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function drawDotSeries(ctx, series, color, n, pad, innerW, innerH, max) {
  drawDotMatrix(ctx, [{ data: series, color }], n, pad, innerW, innerH, max);
}

function drawSeries(ctx, series, color, n, pad, innerW, innerH, max, fill) {
  const style = chartStyle();
  if (style === "ticks") {
    drawTickSeries(ctx, series, color, n, pad, innerW, innerH, max, fill);
    return;
  }
  if (style === "dots") {
    drawDotSeries(ctx, series, color, n, pad, innerW, innerH, max);
    return;
  }
  drawLineSeries(ctx, series, color, n, pad, innerW, innerH, max, fill);
}

function drawHoverMarker(ctx, pad, innerW, innerH, canvas) {
  const index = canvas._hoverIndex;
  if (typeof index !== "number") return;
  const x = pad + (index / Math.max(1, HISTORY - 1)) * innerW;
  ctx.save();
  ctx.strokeStyle = cssVar("--fg", "#d7e1ec");
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = Math.max(1, Math.round((window.devicePixelRatio || 1)));
  ctx.beginPath();
  ctx.moveTo(x, pad);
  ctx.lineTo(x, pad + innerH);
  ctx.stroke();
  ctx.restore();
}

function resizeCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h, dpr };
}

function drawArea(canvas, series, color) {
  if (!canvas) return;
  const { w, h } = resizeCanvas(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  const pad = 6;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const n = HISTORY;
  const max = Math.max(100, ...series, 1);

  drawGridLines(ctx, pad, innerW, innerH);
  drawSeries(ctx, series, color, n, pad, innerW, innerH, max, true);
  drawHoverMarker(ctx, pad, innerW, innerH, canvas);
}

function drawDualArea(canvas, downSeries, upSeries) {
  if (!canvas) return;
  const { w, h } = resizeCanvas(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  const pad = 6;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const n = HISTORY;
  const max = Math.max(1, ...downSeries, ...upSeries);

  drawGridLines(ctx, pad, innerW, innerH);
  if (chartStyle() === "dots") {
    drawTickSeries(ctx, downSeries, cssVar("--net", "#8fd98f"), n, pad, innerW, innerH, max, true);
    drawTickSeries(ctx, upSeries, cssVar("--gpu", "#ff7eb6"), n, pad, innerW, innerH, max, true);
  } else {
    drawSeries(ctx, downSeries, cssVar("--net", "#8fd98f"), n, pad, innerW, innerH, max, false);
    drawSeries(ctx, upSeries, cssVar("--gpu", "#ff7eb6"), n, pad, innerW, innerH, max, false);
  }
  drawHoverMarker(ctx, pad, innerW, innerH, canvas);
}

function drawOverlay(canvas, seriesList, maxValue) {
  if (!canvas) return;
  const { w, h } = resizeCanvas(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  const pad = 6;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const n = HISTORY;
  const max = maxValue || 100;

  drawGridLines(ctx, pad, innerW, innerH);
  if (chartStyle() === "dots") {
    for (const series of seriesList) {
      drawTickSeries(ctx, series.data, series.color, n, pad, innerW, innerH, max, true);
    }
  } else {
    for (const series of seriesList) {
      drawSeries(ctx, series.data, series.color, n, pad, innerW, innerH, max, false);
    }
  }
  drawHoverMarker(ctx, pad, innerW, innerH, canvas);
}

function scoreGpu(gpu) {
  const name = gpu.hardwareName || "";
  const type = gpu.hardwareType || "";
  return (
    (/nvidia/i.test(name) || /GpuNvidia/i.test(type) ? 300 : 0) +
    (/amd|radeon/i.test(name) || /GpuAmd/i.test(type) ? 200 : 0) +
    (/intel|arc/i.test(name) || /GpuIntel/i.test(type) ? 100 : 0)
  );
}

function sortedGpus(payload) {
  const gpus = Array.isArray(payload?.gpus) ? payload.gpus.filter(Boolean) : [];
  return [...gpus].sort((a, b) => scoreGpu(b) - scoreGpu(a));
}

function pickGpu(payload) {
  const gpus = sortedGpus(payload);
  if (gpus.length === 0) return null;
  if (selectedGpuIndex >= gpus.length) selectedGpuIndex = 0;
  return gpus[selectedGpuIndex];
}

function setHeat(node, value, warn, hot) {
  node.classList.remove("is-hot", "is-warn");
  const cls = heatClass(value, warn, hot);
  if (cls) node.classList.add(cls);
}

function renderCores(cores) {
  if (!Array.isArray(cores) || cores.length === 0) {
    ui.cores.innerHTML = `<div class="empty">Sem leitura por núcleo</div>`;
    ui.coreCount.textContent = "--";
    return;
  }
  ui.coreCount.textContent = `${cores.length} núcleos`;
  ui.cores.innerHTML = cores
    .map((core) => {
      const load = isNum(core.loadPercent) ? Math.max(0, Math.min(100, core.loadPercent)) : 0;
      const label = String(core.name || "Core").replace(/cpu\s+/i, "");
      return `<div class="core">
        <div class="coreName">${escapeHtml(label)}</div>
        <div class="coreVal">${fmtPct(core.loadPercent)}</div>
        <div class="bar"><div class="barFill barFill--cpu" style="width:${load}%"></div></div>
      </div>`;
    })
    .join("");
}

function renderEngines(gpu) {
  if (!ui.engines) return;
  if (ui.engineHead) {
    ui.engineHead.textContent = gpu?.hardwareName ? `MOTORES · ${gpu.hardwareName}` : "MOTORES GPU";
  }

  const engines = gpu && Array.isArray(gpu.engines) ? gpu.engines : [];
  const rows = engines.map((engine) => {
    const pct = isNum(engine.loadPercent) ? Math.max(0, Math.min(100, engine.loadPercent)) : 0;
    return `<div class="engineRow">
      <div class="rowName">${escapeHtml(engine.name)}</div>
      <div class="bar"><div class="barFill barFill--engine" style="width:${pct}%"></div></div>
      <div class="rowVal">${fmtPct(engine.loadPercent)}</div>
    </div>`;
  });

  if (gpu && (isNum(gpu.pcieRxMBs) || isNum(gpu.pcieTxMBs))) {
    rows.push(`<div class="sensorRow">
      <div class="rowName">PCIE RX / TX</div>
      <div class="rowVal">${fmtMBs(gpu.pcieRxMBs)} / ${fmtMBs(gpu.pcieTxMBs)}</div>
    </div>`);
  }

  ui.engines.innerHTML = rows.length > 0 ? rows.join("") : `<div class="empty">Sem motores nessa GPU</div>`;
}

function sensorLabel(item) {
  if (item && item.hardware && item.name && !item.name.includes(item.hardware)) {
    return `${item.hardware} · ${item.name}`;
  }
  return (item && (item.name || item.hardware)) || "";
}

function sortSensorsAlpha(items) {
  if (!Array.isArray(items)) return [];
  return [...items].sort((a, b) =>
    sensorLabel(a).localeCompare(sensorLabel(b), "pt", { numeric: true, sensitivity: "base" })
  );
}

function renderSensorList(target, items, formatter) {
  if (!target) return;
  if (!Array.isArray(items) || items.length === 0) {
    target.innerHTML = `<div class="empty">Sem sensores</div>`;
    return;
  }
  target.innerHTML = items
    .map((item) => {
      const name = item.hardware && item.name && !item.name.includes(item.hardware)
        ? `${item.hardware} · ${item.name}`
        : item.name || item.hardware || "--";
      return `<div class="sensorRow">
        <div class="rowName" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
        <div class="rowVal">${formatter(item.value)}</div>
      </div>`;
    })
    .join("");
}

function renderTemps(items) {
  if (!ui.temps) return;
  if (!Array.isArray(items) || items.length === 0) {
    ui.temps.innerHTML = `<div class="empty">Sem sensores</div>`;
    return;
  }
  ui.temps.innerHTML = items
    .map((item) => {
      const name = sensorLabel(item);
      const t = isNum(item.value) ? item.value : 0;
      const pct = Math.max(0, Math.min(100, t));
      const over = isNum(item.value) && item.value > 100;
      const heat = heatClass(item.value, 75, 90);
      const barCls = over ? "bar bar--shake" : "bar";
      const fillCls = ["barFill", "barFill--temp", heat].filter(Boolean).join(" ");
      const valCls = ["rowVal", heat].filter(Boolean).join(" ");
      return `<div class="tempRow">
        <div class="rowName" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
        <div class="${barCls}"><div class="${fillCls}" style="width:${pct}%"></div></div>
        <div class="${valCls}">${fmtTemp(item.value)}</div>
      </div>`;
    })
    .join("");
}

const POWER_HOLD_MS = 5000;
const powerSlots = [];

function powerId(item) {
  return item.id || `${item.hardware || ""}:${item.name || ""}`;
}

function stickyPowers(items) {
  const now = Date.now();
  const incoming = Array.isArray(items) ? items : [];
  const present = new Set(incoming.map((item) => powerId(item)));

  for (const slot of powerSlots) {
    const next = incoming.find((item) => powerId(item) === slot.id);
    if (next) {
      slot.item = next;
      slot.holdUntil = 0;
      continue;
    }
    if (!slot.holdUntil) {
      slot.holdUntil = now + POWER_HOLD_MS;
    }
    slot.item = { ...slot.item, value: 0 };
  }

  for (const item of incoming) {
    const id = powerId(item);
    if (powerSlots.some((slot) => slot.id === id)) continue;
    powerSlots.push({ id, item, holdUntil: 0 });
  }

  for (let i = powerSlots.length - 1; i >= 0; i -= 1) {
    const slot = powerSlots[i];
    if (!present.has(slot.id) && slot.holdUntil && slot.holdUntil <= now) {
      powerSlots.splice(i, 1);
    }
  }

  return powerSlots.map((slot) => slot.item);
}

function renderNet(adapters) {
  const list = Array.isArray(adapters) ? adapters : [];
  const down = list.reduce((sum, a) => sum + (isNum(a.downloadKBs) ? a.downloadKBs : 0), 0);
  const up = list.reduce((sum, a) => sum + (isNum(a.uploadKBs) ? a.uploadKBs : 0), 0);
  ui.netDown.textContent = fmtRate(down);
  ui.netUp.textContent = fmtRate(up);
  if (ui.netHead) {
    const top = list[0];
    ui.netHead.textContent = top && top.name ? `REDE · ${top.name}` : "REDE";
  }
  return { down, up };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function applyStats(payload) {
  lastPayload = payload;
  const cpu = payload.cpuDesktop || {};
  const gpu = pickGpu(payload);
  const host = payload.host || {};

  ui.hostname.textContent = host.hostname || payload.target || "desktop";
  ui.cpuModel.textContent = host.cpuModel ? `${host.cpuModel} · ${host.cpuCount || "?"}T` : "CPU --";
  ui.uptime.textContent = fmtUptime(host.uptimeSec);
  ui.note.textContent = payload.note || "";

  ui.cpuName.textContent = cpu.name || host.cpuModel || "--";
  const cpuLoad = isNum(cpu.loadPercent) ? cpu.loadPercent : payload.cpuLoad;
  const cpuTemp = isNum(cpu.temperatureC) ? cpu.temperatureC : payload.cpuTemperatureC;
  ui.cpuLoad.textContent = fmtPct(cpuLoad);
  ui.cpuTemp.textContent = fmtTemp(cpuTemp);
  ui.cpuPower.textContent = fmtWatts(cpu.powerW);
  ui.cpuClock.textContent = fmtMhz(cpu.clockMhz);
  ui.cpuVid.textContent = isNum(cpu.vidV) ? `${cpu.vidV.toFixed(3)} V` : "--";
  setRing(ui.cpuRing, cpuLoad);
  setHeat(ui.cpuTemp, cpuTemp, 75, 88);

  const gpus = sortedGpus(payload);
  if (!gpu) {
    ui.gpuName.textContent = "--";
    ui.gpuChip.textContent = "GPU --";
  } else {
    ui.gpuName.textContent = gpu.hardwareName;
    ui.gpuChip.textContent = gpus.length > 1 ? `GPU ${selectedGpuIndex + 1}/${gpus.length}: ${gpu.hardwareName}` : gpu.hardwareName;
  }
  const gpuLoad = gpu?.loadPercent ?? payload.gpuLoadPercent;
  const gpuTemp = gpu?.temperatureC ?? payload.gpuTemperatureC;
  ui.gpuLoad.textContent = fmtPct(gpuLoad);
  ui.gpuTemp.textContent = fmtTemp(gpuTemp);
  ui.gpuHotspot.textContent = fmtTemp(gpu?.hotspotC);
  ui.gpuPower.textContent = fmtWatts(gpu?.powerW);
  const clocks = [fmtMhz(gpu?.coreClockMhz), fmtMhz(gpu?.memoryClockMhz)].filter((v) => v !== "--");
  ui.gpuClock.textContent = clocks.length ? clocks.join(" / ") : "--";
  setRing(ui.gpuRing, gpuLoad);
  setHeat(ui.gpuTemp, gpuTemp, 78, 90);
  if (isNum(gpu?.memoryUsedMb) && isNum(gpu?.memoryTotalMb)) {
    ui.vramText.textContent = `${fmtMb(gpu.memoryUsedMb)} / ${fmtMb(gpu.memoryTotalMb)}`;
  } else {
    ui.vramText.textContent = fmtPct(gpu?.memoryUsedPercent);
  }
  setBar(ui.vramBar, gpu?.memoryUsedPercent);

  const ramPct = payload.memoryUsedPercent;
  const ramUsed = payload.memoryUsedMb;
  const ramTotal = payload.memoryTotalMb;
  ui.ramLoad.textContent = fmtPct(ramPct);
  ui.ramUsed.textContent = fmtMb(ramUsed);
  ui.ramTotal.textContent = fmtMb(ramTotal);
  ui.ramFree.textContent = isNum(ramTotal) && isNum(ramUsed) ? fmtMb(ramTotal - ramUsed) : "--";
  ui.ramText.textContent = isNum(ramUsed) && isNum(ramTotal) ? `${fmtMb(ramUsed)} / ${fmtMb(ramTotal)}` : "--";
  setRing(ui.ramRing, ramPct);

  renderCores(cpu.cores);
  renderTemps(sortSensorsAlpha(payload.temperatures));
  renderFanChip(payload);
  renderSensorList(ui.powers, sortSensorsAlpha(stickyPowers(payload.powers)), fmtWatts);
  renderEngines(gpu);
  const net = renderNet(payload.network);

  const now = Date.now();
  if (now - lastHistoryTickMs >= 1000) {
    lastHistoryTickMs = now;
    pushHist(hist.cpu, cpuLoad);
    pushHist(hist.gpu, gpuLoad);
    pushHist(hist.ram, ramPct);
    pushHist(hist.netDown, net.down);
    pushHist(hist.netUp, net.up);
    drawAllCharts();
  }
}

function drawAllCharts() {
  drawArea(ui.cpuChart, hist.cpu, cssVar("--cpu", "#3fd6c5"));
  drawArea(ui.gpuChart, hist.gpu, cssVar("--gpu", "#ff7eb6"));
  drawArea(ui.ramChart, hist.ram, cssVar("--ram", "#7eb8ff"));
  drawDualArea(ui.netChart, hist.netDown, hist.netUp);
  drawOverlay(ui.sysChart, [
    { data: hist.cpu, color: cssVar("--cpu", "#3fd6c5") },
    { data: hist.gpu, color: cssVar("--gpu", "#ff7eb6") },
    { data: hist.ram, color: cssVar("--ram", "#7eb8ff") }
  ], 100);
}

function wireChartHover(canvas, redraw, lines) {
  if (!canvas) return;

  const onMove = (clientX, clientY) => {
    const index = pickHistoryIndex(canvas, clientX);
    if (index == null) {
      canvas._hoverIndex = null;
      hideGraphTip();
      redraw();
      return;
    }
    canvas._hoverIndex = index;
    const ageSec = HISTORY - 1 - index;
    const parts = lines()
      .map((line) => {
        const value = historyValueAt(line.history, index);
        if (value == null) return null;
        return `${line.label} ${line.format(value)}`;
      })
      .filter(Boolean);
    if (parts.length === 0) hideGraphTip();
    else showGraphTip(clientX, clientY, `${parts.join("   ")}   (${ageSec}s)`);
    redraw();
  };

  canvas.addEventListener("mousemove", (ev) => onMove(ev.clientX, ev.clientY));
  canvas.addEventListener("mouseleave", () => {
    canvas._hoverIndex = null;
    hideGraphTip();
    redraw();
  });
  canvas.addEventListener(
    "touchmove",
    (ev) => {
      const t = ev.touches && ev.touches[0];
      if (!t) return;
      onMove(t.clientX, t.clientY);
    },
    { passive: true }
  );
  canvas.addEventListener("touchend", () => {
    canvas._hoverIndex = null;
    hideGraphTip();
    redraw();
  });
}

wireChartHover(ui.cpuChart, () => drawArea(ui.cpuChart, hist.cpu, cssVar("--cpu", "#3fd6c5")), () => [
  { label: "CPU", history: hist.cpu, format: fmtPct }
]);
wireChartHover(ui.gpuChart, () => drawArea(ui.gpuChart, hist.gpu, cssVar("--gpu", "#ff7eb6")), () => [
  { label: "GPU", history: hist.gpu, format: fmtPct }
]);
wireChartHover(ui.ramChart, () => drawArea(ui.ramChart, hist.ram, cssVar("--ram", "#7eb8ff")), () => [
  { label: "RAM", history: hist.ram, format: fmtPct }
]);
wireChartHover(ui.netChart, () => drawDualArea(ui.netChart, hist.netDown, hist.netUp), () => [
  { label: "↓", history: hist.netDown, format: fmtRate },
  { label: "↑", history: hist.netUp, format: fmtRate }
]);
wireChartHover(
  ui.sysChart,
  () =>
    drawOverlay(
      ui.sysChart,
      [
        { data: hist.cpu, color: cssVar("--cpu", "#3fd6c5") },
        { data: hist.gpu, color: cssVar("--gpu", "#ff7eb6") },
        { data: hist.ram, color: cssVar("--ram", "#7eb8ff") }
      ],
      100
    ),
  () => [
    { label: "CPU", history: hist.cpu, format: fmtPct },
    { label: "GPU", history: hist.gpu, format: fmtPct },
    { label: "RAM", history: hist.ram, format: fmtPct }
  ]
);

function updateClock() {
  const d = new Date();
  ui.clock.textContent = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function setConn(online) {
  ui.conn.textContent = online ? "ONLINE" : "OFFLINE";
  ui.conn.classList.toggle("is-on", online);
}

function cycleGpu() {
  const gpus = sortedGpus(lastPayload);
  if (gpus.length <= 1) return;
  selectedGpuIndex = (selectedGpuIndex + 1) % gpus.length;
  if (lastPayload) applyStats(lastPayload);
}

ui.gpuChip.addEventListener("click", cycleGpu);
ui.gpuChip.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" || ev.key === " ") {
    ev.preventDefault();
    cycleGpu();
  }
});

window.addEventListener("resize", () => {
  drawAllCharts();
});

updateClock();
setInterval(updateClock, 1000);

function connectSocket() {
  if (typeof window.io !== "function") {
    setConn(false);
    ui.note.textContent = "Carregando Socket.IO...";
    return null;
  }

  const socket = window.io({ transports: ["websocket", "polling"] });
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
      document.title = `Hardware Monitor · ${cfg.target}`;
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
