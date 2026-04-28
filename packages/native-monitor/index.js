const fs = require("fs");
const path = require("path");

let cachedAddon;

function ensureBridgeEnvPath() {
  if (process.env.LHM_BRIDGE_PATH) {
    return;
  }

  const baseDir = process.pkg ? path.join(path.dirname(process.execPath), "native-monitor") : __dirname;
  const bridgePath = path.resolve(baseDir, "lib", "LibreHardwareMonitorBridge.dll");
  if (fs.existsSync(bridgePath)) {
    process.env.LHM_BRIDGE_PATH = bridgePath;
  }
}

function resolveAddonPath() {
  const baseDir = process.pkg ? path.join(path.dirname(process.execPath), "native-monitor") : __dirname;
  const candidatePaths = [
    path.resolve(baseDir, "src", "build", "Release", "native_monitor.node"),
    path.resolve(process.cwd(), "packages", "native-monitor", "src", "build", "Release", "native_monitor.node")
  ];

  return candidatePaths.find((candidate) => fs.existsSync(candidate)) || null;
}

function loadAddon() {
  if (cachedAddon !== undefined) {
    return cachedAddon;
  }

  const addonPath = resolveAddonPath();
  if (!addonPath) {
    cachedAddon = null;
    return cachedAddon;
  }

  try {
    cachedAddon = require(addonPath);
  } catch {
    cachedAddon = null;
  }

  return cachedAddon;
}

function init() {
  ensureBridgeEnvPath();
  const addon = loadAddon();
  if (!addon || typeof addon.init !== "function") {
    throw new Error("Native addon not found. Run: npm run native:build");
  }

  addon.init();
}

function readSensors() {
  const addon = loadAddon();
  if (!addon || typeof addon.readSensors !== "function") {
    return {
      cpuLoad: null,
      cpuTemperatureC: null,
      gpuTemperatureC: null,
      gpuLoadPercent: null,
      cpuFanRpm: null,
      chassisFanRpm: null,
      source: "unavailable",
      note: "Native addon not found. Run: npm run native:build"
    };
  }

  try {
    return addon.readSensors();
  } catch {
    return {
      cpuLoad: null,
      cpuTemperatureC: null,
      gpuTemperatureC: null,
      gpuLoadPercent: null,
      cpuFanRpm: null,
      chassisFanRpm: null,
      source: "unavailable",
      note: "Failed to read sensors from native addon."
    };
  }
}

function readAllSensors() {
  const addon = loadAddon();
  if (!addon || typeof addon.readAllSensorsRaw !== "function") {
    return {
      count: 0,
      sensors: [],
      source: "unavailable",
      note: "Native addon not found or sensors listing is not supported."
    };
  }

  try {
    const raw = addon.readAllSensorsRaw();
    if (typeof raw !== "string" || raw.trim().length === 0) {
      return {
        count: 0,
        sensors: [],
        source: "unavailable",
        note: "Bridge returned an empty sensors payload."
      };
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return {
        count: 0,
        sensors: [],
        source: "unavailable",
        note: "Invalid sensors payload."
      };
    }

    if (!Array.isArray(parsed.sensors)) {
      parsed.sensors = [];
    }

    if (typeof parsed.count !== "number") {
      parsed.count = parsed.sensors.length;
    }

    return parsed;
  } catch {
    return {
      count: 0,
      sensors: [],
      source: "unavailable",
      note: "Failed to parse sensors payload from bridge."
    };
  }
}

function shutdown() {
  const addon = loadAddon();
  if (addon && typeof addon.shutdown === "function") {
    addon.shutdown();
  }
}

module.exports = {
  init,
  readSensors,
  readAllSensors,
  shutdown
};
