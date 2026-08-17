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
  HardwareStats
} from "@hardware-monitor/native-monitor";
import {
  CpuDesktopTelemetry,
  DiskTelemetry,
  FanTelemetry,
  GpuDesktopTelemetry,
  HostTelemetry,
  NamedSensorTelemetry,
  NetworkAdapterTelemetry,
  VolumeTelemetry,
  extractClocks,
  extractCpuDesktop,
  extractDisks,
  extractFanFallback,
  extractFans,
  extractGpuDesktop,
  extractNetwork,
  extractPowers,
  extractTemperatures,
  extractVoltages,
  isFiniteNumber
} from "./telemetry";
import { readNetwork, readVolumes, startBackgroundPoll } from "./osPoll";

type CpuTelemetryFallback = {
  cpuCoreMaxLoadPercent: number | null;
  cpuPackagePowerW: number | null;
  cpuCoreVidV: number | null;
};

type FanTelemetryFallback = {
  cpuFanRpm: number | null;
  chassisFanRpm: number | null;
};

type GpuTelemetry = GpuDesktopTelemetry;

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
  cpuDesktop: CpuDesktopTelemetry;
  disks: DiskTelemetry[];
  network: NetworkAdapterTelemetry[];
  fans: FanTelemetry[];
  temperatures: NamedSensorTelemetry[];
  powers: NamedSensorTelemetry[];
  clocks: NamedSensorTelemetry[];
  voltages: NamedSensorTelemetry[];
  volumes: VolumeTelemetry[];
  host: HostTelemetry;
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

function readHostTelemetry(): HostTelemetry {
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    uptimeSec: os.uptime(),
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || "CPU",
    cpuCount: Math.max(1, cpus.length)
  };
}

const emptyCpuDesktop: CpuDesktopTelemetry = {
  name: null,
  loadPercent: null,
  temperatureC: null,
  powerW: null,
  clockMhz: null,
  vidV: null,
  cores: []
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
  gpus: [],
  cpuDesktop: emptyCpuDesktop,
  disks: [],
  network: [],
  fans: [],
  temperatures: [],
  powers: [],
  clocks: [],
  voltages: [],
  volumes: [],
  host: readHostTelemetry()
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
    host: readHostTelemetry(),
    target,
    refreshMs,
    timestamp: new Date().toISOString()
  };
}

function cpuFallbackFromDesktop(cpu: CpuDesktopTelemetry): CpuTelemetryFallback {
  const coreMax = cpu.cores.reduce<number | null>((max, core) => {
    if (!isFiniteNumber(core.loadPercent)) {
      return max;
    }
    if (!isFiniteNumber(max)) {
      return core.loadPercent;
    }
    return Math.max(max, core.loadPercent);
  }, null);

  return {
    cpuCoreMaxLoadPercent: coreMax,
    cpuPackagePowerW: cpu.powerW,
    cpuCoreVidV: cpu.vidV
  };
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

startBackgroundPoll(readVolumes, (volumes) => {
  cachedStats = { ...cachedStats, volumes };
}, 10000);

let osNetwork: NetworkAdapterTelemetry[] = [];
startBackgroundPoll(readNetwork, (network) => {
  osNetwork = network;
}, 1000);

setInterval(() => {
  const nextStats = readSensors();
  const raw = readAllSensors();
  const fanTelemetryFallback = extractFanFallback(raw.sensors);
  const gpus = extractGpuDesktop(raw.sensors);
  const primaryGpu = pickPrimaryGpu(gpus);
  const cpuDesktop = extractCpuDesktop(raw.sensors, nextStats.cpuLoad, nextStats.cpuTemperatureC);
  const fromLibreNet = extractNetwork(raw.sensors);

  cachedStats = {
    ...cachedStats,
    ...nextStats,
    cpuFanRpm: isFiniteNumber(nextStats.cpuFanRpm) ? nextStats.cpuFanRpm : fanTelemetryFallback.cpuFanRpm,
    chassisFanRpm: isFiniteNumber(nextStats.chassisFanRpm) ? nextStats.chassisFanRpm : fanTelemetryFallback.chassisFanRpm,
    gpuTemperatureC: isFiniteNumber(nextStats.gpuTemperatureC)
      ? nextStats.gpuTemperatureC
      : primaryGpu?.temperatureC ?? null,
    gpuLoadPercent: isFiniteNumber(nextStats.gpuLoadPercent)
      ? nextStats.gpuLoadPercent
      : primaryGpu?.loadPercent ?? null,
    cpuTelemetryFallback: cpuFallbackFromDesktop(cpuDesktop),
    fanTelemetryFallback,
    gpus,
    cpuDesktop,
    disks: extractDisks(raw.sensors),
    network: fromLibreNet.length > 0 ? fromLibreNet : osNetwork,
    fans: extractFans(raw.sensors),
    temperatures: extractTemperatures(raw.sensors),
    powers: extractPowers(raw.sensors),
    clocks: extractClocks(raw.sensors),
    voltages: extractVoltages(raw.sensors)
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
    cpuDesktop: cachedStats.cpuDesktop,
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
    endpoints: ["/stats", "/cpu", "/sensors", "/gpus", "/diag/runtime", "/tv", "/desktop"],
    refreshMs,
    source: cachedStats.source
  });
});

function dashboardDir(name: string): string {
  return (process as any).pkg
    ? path.join(path.dirname(process.execPath), name)
    : path.resolve(__dirname, `../../${name}`);
}

const tvDashboardDir = dashboardDir("tv-dashboard");
app.use("/tv", express.static(tvDashboardDir, { extensions: ["html"] }));
app.get("/tv", (_req, res) => {
  res.sendFile(path.join(tvDashboardDir, "index.html"));
});

const desktopDashboardDir = dashboardDir("desktop-dashboard");
app.use("/desktop", express.static(desktopDashboardDir, { extensions: ["html"] }));
app.get("/desktop", (_req, res) => {
  res.sendFile(path.join(desktopDashboardDir, "index.html"));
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
  console.log(`TV:      http://localhost:${port}/tv`);
  console.log(`Desktop: http://localhost:${port}/desktop`);
  console.log(`Loop de leitura configurado para ${refreshMs}ms`);
});
