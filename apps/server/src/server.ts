import express from "express";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Server as SocketIOServer } from "socket.io";
import {
  init,
  readSensors,
  readAllSensors,
  shutdown,
  HardwareStats,
  RawSensorEntry
} from "@hardware-monitor/native-monitor";

type CpuTelemetryFallback = {
  cpuCoreMaxLoadPercent: number | null;
  cpuPackagePowerW: number | null;
  cpuCoreVidV: number | null;
};

type FanTelemetryFallback = {
  cpuFanRpm: number | null;
  chassisFanRpm: number | null;
};

type GpuTelemetry = {
  id: string;
  hardwareType: string;
  hardwareName: string;
  temperatureC: number | null;
  loadPercent: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  memoryUsedPercent: number | null;
};

type RuntimePrivilege = {
  name: string;
  description: string;
  state: string;
};

type RuntimeProcess = {
  processName: string;
  id: number;
  path: string | null;
};

type RuntimeDriver = {
  name: string;
  displayName: string;
  state: string;
  startMode: string;
  pathName: string | null;
};

type RuntimeDiagnostics = {
  platform: string;
  supported: boolean;
  isAdmin: boolean | null;
  privileges: RuntimePrivilege[];
  monitoringProcesses: RuntimeProcess[];
  lowLevelDrivers: RuntimeDriver[];
  probableConflict: boolean;
  notes: string[];
  commandOk: boolean;
  commandError: string | null;
};

type ExtendedHardwareStats = HardwareStats & {
  cpuTelemetryFallback: CpuTelemetryFallback;
  fanTelemetryFallback: FanTelemetryFallback;
  gpus: GpuTelemetry[];
};

const app = express();
const port = Number(process.env.PORT) || 3100;
const refreshMs = Number(process.env.HARDWARE_REFRESH_MS) || 500;
const target = "SmallTV-Ultra";

const httpServer = createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: "*"
  }
});

type MemoryTelemetry = {
  memoryTotalMb: number;
  memoryUsedMb: number;
  memoryUsedPercent: number;
};

let cachedMemory: MemoryTelemetry = {
  memoryTotalMb: 0,
  memoryUsedMb: 0,
  memoryUsedPercent: 0
};

let cachedStats: ExtendedHardwareStats = {
  cpuLoad: null,
  cpuTemperatureC: null,
  gpuTemperatureC: null,
  gpuLoadPercent: null,
  cpuFanRpm: null,
  chassisFanRpm: null,
  source: "unavailable",
  note: "Aguardando inicializacao do addon nativo",
  cpuTelemetryFallback: {
    cpuCoreMaxLoadPercent: null,
    cpuPackagePowerW: null,
    cpuCoreVidV: null
  },
  fanTelemetryFallback: {
    cpuFanRpm: null,
    chassisFanRpm: null
  },
  gpus: []
};

function readMemoryTelemetry(): MemoryTelemetry {
  const total = os.totalmem();
  const free = os.freemem();
  const used = Math.max(0, total - free);
  const toMb = (bytes: number) => Math.round(bytes / (1024 * 1024));
  const percent = total > 0 ? (used / total) * 100 : 0;
  return {
    memoryTotalMb: toMb(total),
    memoryUsedMb: toMb(used),
    memoryUsedPercent: Math.max(0, Math.min(100, Math.round(percent)))
  };
}

function buildStatsPayload() {
  return {
    ...cachedStats,
    ...cachedMemory,
    target,
    refreshMs,
    timestamp: new Date().toISOString()
  };
}

function isFiniteNumber(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function extractCpuTelemetryFallback(sensors: RawSensorEntry[]): CpuTelemetryFallback {
  const cpuSensors = sensors.filter((sensor) => sensor.hardwareType === "Cpu");

  const cpuCoreMaxLoad = cpuSensors.find(
    (sensor) =>
      sensor.sensorType === "Load" &&
      (sensor.identifier === "/amdcpu/0/load/1" || /cpu core max/i.test(sensor.name))
  );

  const cpuPackagePower = cpuSensors.find(
    (sensor) =>
      sensor.sensorType === "Power" &&
      (sensor.identifier === "/amdcpu/0/power/0" || /^package$/i.test(sensor.name))
  );

  const cpuCoreVid = cpuSensors.find(
    (sensor) =>
      sensor.sensorType === "Voltage" &&
      (/vid/i.test(sensor.name) || /\/amdcpu\/0\/voltage\//i.test(sensor.identifier))
  );

  return {
    cpuCoreMaxLoadPercent: isFiniteNumber(cpuCoreMaxLoad?.value ?? null) ? cpuCoreMaxLoad!.value : null,
    cpuPackagePowerW: isFiniteNumber(cpuPackagePower?.value ?? null) ? cpuPackagePower!.value : null,
    cpuCoreVidV: isFiniteNumber(cpuCoreVid?.value ?? null) ? cpuCoreVid!.value : null
  };
}

function sensorIdentifierPrefix(sensor: RawSensorEntry): string {
  const parts = sensor.identifier.split("/").filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return `/${parts[0]}/${parts[1]}`;
  }

  return `${sensor.hardwareType}:${sensor.hardwareName}`;
}

function scoreByName(name: string, terms: string[]): number {
  const lower = name.toLowerCase();
  let score = 0;
  for (let i = 0; i < terms.length; i += 1) {
    if (lower.includes(terms[i])) {
      score += (terms.length - i) * 10;
    }
  }
  return score;
}

function extractGpuTelemetry(sensors: RawSensorEntry[]): GpuTelemetry[] {
  const gpuSensors = sensors.filter((sensor) => /^Gpu/i.test(sensor.hardwareType));
  const grouped = new Map<string, RawSensorEntry[]>();

  for (const sensor of gpuSensors) {
    const id = sensorIdentifierPrefix(sensor);
    const bucket = grouped.get(id);
    if (bucket) {
      bucket.push(sensor);
    } else {
      grouped.set(id, [sensor]);
    }
  }

  const gpus: GpuTelemetry[] = [];
  for (const [id, entries] of grouped.entries()) {
    const first = entries[0];

    const temperatureCandidates = entries
      .filter((sensor) => sensor.sensorType === "Temperature" && isFiniteNumber(sensor.value) && sensor.value > 0)
      .sort((a, b) => {
        const scoreA = scoreByName(a.name, ["gpu core", "core", "hot spot", "junction", "edge", "temp"]);
        const scoreB = scoreByName(b.name, ["gpu core", "core", "hot spot", "junction", "edge", "temp"]);
        if (scoreA !== scoreB) {
          return scoreB - scoreA;
        }
        return (b.value ?? 0) - (a.value ?? 0);
      });

    const loadCandidates = entries
      .filter((sensor) => sensor.sensorType === "Load" && isFiniteNumber(sensor.value) && sensor.value >= 0)
      .sort((a, b) => {
        const scoreA = scoreByName(a.name, ["gpu core", "gpu", "core", "total", "d3d", "3d"]);
        const scoreB = scoreByName(b.name, ["gpu core", "gpu", "core", "total", "d3d", "3d"]);
        if (scoreA !== scoreB) {
          return scoreB - scoreA;
        }
        return (b.value ?? 0) - (a.value ?? 0);
      });

    const memoryUsedCandidates = entries
      .filter(
        (sensor) =>
          (sensor.sensorType === "SmallData" || sensor.sensorType === "Data") &&
          isFiniteNumber(sensor.value) &&
          sensor.value >= 0 &&
          /gpu memory used|dedicated memory used|vram used/i.test(sensor.name)
      )
      .sort((a, b) => {
        const scoreA = scoreByName(a.name, ["gpu memory used", "dedicated memory used", "d3d dedicated memory used"]);
        const scoreB = scoreByName(b.name, ["gpu memory used", "dedicated memory used", "d3d dedicated memory used"]);
        if (scoreA !== scoreB) {
          return scoreB - scoreA;
        }
        return (b.value ?? 0) - (a.value ?? 0);
      });

    const memoryTotalCandidates = entries
      .filter(
        (sensor) =>
          (sensor.sensorType === "SmallData" || sensor.sensorType === "Data") &&
          isFiniteNumber(sensor.value) &&
          sensor.value > 0 &&
          /gpu memory total|dedicated memory total|vram total/i.test(sensor.name)
      )
      .sort((a, b) => {
        const scoreA = scoreByName(a.name, ["gpu memory total", "dedicated memory total", "d3d dedicated memory total"]);
        const scoreB = scoreByName(b.name, ["gpu memory total", "dedicated memory total", "d3d dedicated memory total"]);
        if (scoreA !== scoreB) {
          return scoreB - scoreA;
        }
        return (b.value ?? 0) - (a.value ?? 0);
      });

    const memoryUsedMb = memoryUsedCandidates.length > 0 ? (memoryUsedCandidates[0].value as number) : null;
    const memoryTotalMb = memoryTotalCandidates.length > 0 ? (memoryTotalCandidates[0].value as number) : null;
    const memoryUsedPercent =
      isFiniteNumber(memoryUsedMb) && isFiniteNumber(memoryTotalMb) && memoryTotalMb > 0
        ? Math.max(0, Math.min(100, Math.round((memoryUsedMb / memoryTotalMb) * 100)))
        : null;

    gpus.push({
      id,
      hardwareType: first.hardwareType,
      hardwareName: first.hardwareName,
      temperatureC: temperatureCandidates.length > 0 ? (temperatureCandidates[0].value as number) : null,
      loadPercent: loadCandidates.length > 0 ? (loadCandidates[0].value as number) : null,
      memoryUsedMb,
      memoryTotalMb,
      memoryUsedPercent
    });
  }

  return gpus.sort((a, b) => a.id.localeCompare(b.id));
}

function pickPrimaryGpu(gpus: GpuTelemetry[]): GpuTelemetry | null {
  if (gpus.length === 0) {
    return null;
  }

  const sorted = [...gpus].sort((a, b) => {
    const score = (gpu: GpuTelemetry) => {
      let value = 0;
      if (/GpuNvidia/i.test(gpu.hardwareType)) {
        value += 140;
      }
      if (/GpuAmd/i.test(gpu.hardwareType)) {
        value += 115;
      }
      if (/GpuIntel/i.test(gpu.hardwareType)) {
        value += 40;
      }
      if (/geforce|rtx|radeon\s+rx|arc\s+/i.test(gpu.hardwareName)) {
        value += 35;
      }
      if (/\(tm\)\s+graphics/i.test(gpu.hardwareName)) {
        value -= 20;
      }
      if (isFiniteNumber(gpu.temperatureC)) {
        value += 25;
      }
      if (isFiniteNumber(gpu.loadPercent)) {
        value += 20;
      }
      value += isFiniteNumber(gpu.loadPercent) ? gpu.loadPercent / 10 : 0;
      return value;
    };

    return score(b) - score(a);
  });

  return sorted[0] ?? null;
}

function extractFanTelemetryFallback(sensors: RawSensorEntry[]): FanTelemetryFallback {
  const fanSensors = sensors.filter(
    (sensor) => sensor.sensorType === "Fan" && isFiniteNumber(sensor.value) && sensor.value > 0
  );

  const scoreFan = (sensor: RawSensorEntry, hints: string[]): number => {
    const nameScore = scoreByName(sensor.name, hints);
    const boardBonus = /Motherboard|SuperIO|EmbeddedController|Controller/i.test(sensor.hardwareType) ? 15 : 0;
    const rpmBonus = isFiniteNumber(sensor.value) ? Math.min(sensor.value, 5000) / 100 : 0;
    return nameScore + boardBonus + rpmBonus;
  };

  const cpuHints = ["cpu fan", "cpu", "pump", "aio", "water"];
  const chassisHints = ["chassis", "system", "sys", "case", "rear", "front", "top"];

  const sortedByRpm = [...fanSensors].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const cpuCandidate = [...fanSensors]
    .sort((a, b) => scoreFan(b, cpuHints) - scoreFan(a, cpuHints))
    .find((sensor) => scoreFan(sensor, cpuHints) > 0);

  const chassisCandidate = [...fanSensors]
    .sort((a, b) => scoreFan(b, chassisHints) - scoreFan(a, chassisHints))
    .find((sensor) => scoreFan(sensor, chassisHints) > 0 && sensor.identifier !== cpuCandidate?.identifier);

  const cpuFallback = cpuCandidate ?? sortedByRpm[0] ?? null;
  const chassisFallback =
    chassisCandidate ??
    sortedByRpm.find((sensor) => sensor.identifier !== cpuFallback?.identifier) ??
    null;

  return {
    cpuFanRpm: cpuFallback && isFiniteNumber(cpuFallback.value) ? cpuFallback.value : null,
    chassisFanRpm: chassisFallback && isFiniteNumber(chassisFallback.value) ? chassisFallback.value : null
  };
}

function parseJsonSafe<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function readRuntimeDiagnostics(): RuntimeDiagnostics {
  const base: RuntimeDiagnostics = {
    platform: process.platform,
    supported: process.platform === "win32",
    isAdmin: null,
    privileges: [],
    monitoringProcesses: [],
    lowLevelDrivers: [],
    probableConflict: false,
    notes: [],
    commandOk: false,
    commandError: null
  };

  if (process.platform !== "win32") {
    base.notes.push("Rota de diagnostico detalhado suportada apenas no Windows.");
    return base;
  }

  const psScript = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "$privLines = @(whoami /priv | Select-String -Pattern 'SeLoadDriverPrivilege|SeDebugPrivilege|SeSystemEnvironmentPrivilege' | ForEach-Object { $_.Line.Trim() })",
    "$privs = @()",
    "foreach ($line in $privLines) {",
    "  $parts = $line -split '\\s{2,}'",
    "  if ($parts.Count -ge 3) {",
    "    $privs += [PSCustomObject]@{ name=$parts[0]; description=$parts[1]; state=$parts[$parts.Count-1] }",
    "  } elseif ($line.Length -gt 0) {",
    "    $privs += [PSCustomObject]@{ name=$line; description=''; state='unknown' }",
    "  }",
    "}",
    "$monitoringNames = @('MSIAfterburner','RTSS','RTSSHooksLoader64','HWMonitor','LibreHardwareMonitor','HWiNFO64','HWiNFO32')",
    "$processes = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $monitoringNames -contains $_.ProcessName } | Select-Object @{Name='processName';Expression={$_.ProcessName}}, @{Name='id';Expression={$_.Id}}, @{Name='path';Expression={$_.Path}})",
    "$drivers = @(Get-CimInstance Win32_SystemDriver -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'WinRing|Libre|OpenHardware|RTCore|inpout|giveio|HWiNFO|CPUID' -or $_.DisplayName -match 'WinRing|Libre|OpenHardware|RTCore|inpout|giveio|HWiNFO|CPUID' } | Select-Object @{Name='name';Expression={$_.Name}}, @{Name='displayName';Expression={$_.DisplayName}}, @{Name='state';Expression={$_.State}}, @{Name='startMode';Expression={$_.StartMode}}, @{Name='pathName';Expression={$_.PathName}})",
    "$result = [PSCustomObject]@{ isAdmin=[bool]$isAdmin; privileges=$privs; monitoringProcesses=$processes; lowLevelDrivers=$drivers }",
    "$result | ConvertTo-Json -Depth 6 -Compress"
  ].join("; ");

  const command = spawnSync("powershell", ["-NoProfile", "-Command", psScript], {
    encoding: "utf8",
    timeout: 8000
  });

  if (command.error) {
    base.commandError = command.error.message;
    base.notes.push("Falha ao executar PowerShell para diagnostico de runtime.");
    return base;
  }

  if (command.status !== 0) {
    base.commandError = command.stderr?.trim() || `PowerShell retornou codigo ${command.status}`;
    base.notes.push("Comando de diagnostico retornou erro.");
    return base;
  }

  const parsed = parseJsonSafe<{
    isAdmin?: boolean;
    privileges?: RuntimePrivilege[];
    monitoringProcesses?: RuntimeProcess[];
    lowLevelDrivers?: RuntimeDriver[];
  }>(command.stdout ?? "");

  if (!parsed) {
    base.commandError = "Nao foi possivel parsear JSON do diagnostico.";
    base.notes.push("PowerShell respondeu, mas o payload nao estava em JSON valido.");
    return base;
  }

  const privileges = Array.isArray(parsed.privileges) ? parsed.privileges : [];
  const monitoringProcesses = Array.isArray(parsed.monitoringProcesses) ? parsed.monitoringProcesses : [];
  const lowLevelDrivers = Array.isArray(parsed.lowLevelDrivers) ? parsed.lowLevelDrivers : [];

  const seLoadDriver = privileges.find((item) => item.name === "SeLoadDriverPrivilege");
  const seLoadDriverEnabled = /enabled|ativada|habilitada/i.test(seLoadDriver?.state ?? "");
  const hasRunningLowLevelDriver = lowLevelDrivers.some((driver) => /running/i.test(driver.state));
  const hasMonitoringApps = monitoringProcesses.length > 0;

  const notes: string[] = [];
  if (!parsed.isAdmin) {
    notes.push("Processo sem elevacao de administrador; pode limitar leitura low-level.");
  }
  if (seLoadDriver && !seLoadDriverEnabled) {
    notes.push("SeLoadDriverPrivilege presente, mas nao aparece como habilitado no token atual.");
  }
  if (hasMonitoringApps) {
    notes.push("Apps de monitoramento ativos podem disputar acesso aos sensores/driver.");
  }
  if (hasRunningLowLevelDriver) {
    notes.push("Driver low-level em execucao detectado no sistema.");
  }

  return {
    ...base,
    commandOk: true,
    commandError: null,
    isAdmin: typeof parsed.isAdmin === "boolean" ? parsed.isAdmin : null,
    privileges,
    monitoringProcesses,
    lowLevelDrivers,
    probableConflict: hasMonitoringApps && hasRunningLowLevelDriver,
    notes
  };
}

try {
  init();
  console.log("Addon nativo inicializado. WinRing0/Libre bridge prontos para leitura.");
} catch (error) {
  console.error("Falha ao inicializar addon nativo. Execute como administrador e verifique a pasta lib.");
  console.error(error instanceof Error ? error.message : error);
}

setInterval(() => {
  const nextStats = readSensors();
  const raw = readAllSensors();
  const fanTelemetryFallback = extractFanTelemetryFallback(raw.sensors);
  const gpus = extractGpuTelemetry(raw.sensors);
  const primaryGpu = pickPrimaryGpu(gpus);

  cachedStats = {
    ...nextStats,
    cpuFanRpm: isFiniteNumber(nextStats.cpuFanRpm) ? nextStats.cpuFanRpm : fanTelemetryFallback.cpuFanRpm,
    chassisFanRpm: isFiniteNumber(nextStats.chassisFanRpm) ? nextStats.chassisFanRpm : fanTelemetryFallback.chassisFanRpm,
    gpuTemperatureC: isFiniteNumber(nextStats.gpuTemperatureC)
      ? nextStats.gpuTemperatureC
      : primaryGpu?.temperatureC ?? null,
    gpuLoadPercent: isFiniteNumber(nextStats.gpuLoadPercent)
      ? nextStats.gpuLoadPercent
      : primaryGpu?.loadPercent ?? null,
    cpuTelemetryFallback: extractCpuTelemetryFallback(raw.sensors),
    fanTelemetryFallback,
    gpus
  };
  cachedMemory = readMemoryTelemetry();

  io.emit("stats", buildStatsPayload());
}, refreshMs);

app.get("/stats", (_req, res) => {
  res.json(buildStatsPayload());
});

app.get("/cpu", (_req, res) => {
  res.json({
    cpuLoad: cachedStats.cpuLoad,
    cpuTemperatureC: cachedStats.cpuTemperatureC,
    cpuTelemetryFallback: cachedStats.cpuTelemetryFallback,
    fanTelemetryFallback: cachedStats.fanTelemetryFallback,
    cpuTemperatureSource: cachedStats.source,
    cpuTemperatureNote: cachedStats.note,
    unit: "%",
    timestamp: new Date().toISOString(),
    backend: "native-addon",
    refreshMs
  });
});

app.get("/sensors", (_req, res) => {
  const raw = readAllSensors();
  res.json({
    ...raw,
    timestamp: new Date().toISOString(),
    refreshMs
  });
});

app.get("/gpus", (_req, res) => {
  res.json({
    gpus: cachedStats.gpus,
    primaryGpu: pickPrimaryGpu(cachedStats.gpus),
    timestamp: new Date().toISOString(),
    refreshMs
  });
});

app.get("/diag/runtime", (_req, res) => {
  const diag = readRuntimeDiagnostics();
  res.json({
    ...diag,
    source: cachedStats.source,
    cpuTemperatureC: cachedStats.cpuTemperatureC,
    cpuTemperatureNote: cachedStats.note,
    timestamp: new Date().toISOString(),
    refreshMs
  });
});

app.get("/", (_req, res) => {
  res.json({
    status: "online",
    endpoints: ["/stats", "/cpu", "/sensors", "/gpus", "/diag/runtime", "/tv"],
    refreshMs,
    source: cachedStats.source
  });
});

const tvDashboardDir = (process as any).pkg
  ? path.join(path.dirname(process.execPath), "tv-dashboard")
  : path.resolve(__dirname, "../../tv-dashboard");
app.use("/tv", express.static(tvDashboardDir, { extensions: ["html"] }));
app.get("/tv", (_req, res) => {
  res.sendFile(path.join(tvDashboardDir, "index.html"));
});

io.on("connection", (socket) => {
  socket.emit("hello", {
    target,
    refreshMs,
    timestamp: new Date().toISOString()
  });

  socket.emit("stats", buildStatsPayload());
});

process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});

process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});

httpServer.listen(port, () => {
  console.log(`Servidor de hardware ativo em http://localhost:${port}`);
  console.log(`Loop de leitura configurado para ${refreshMs}ms`);
});
