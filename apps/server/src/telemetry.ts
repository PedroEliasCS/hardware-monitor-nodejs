import type { RawSensorEntry } from "@hardware-monitor/native-monitor";

export type CpuCoreTelemetry = {
  name: string;
  loadPercent: number | null;
  clockMhz: number | null;
  temperatureC: number | null;
};

export type CpuDesktopTelemetry = {
  name: string | null;
  loadPercent: number | null;
  temperatureC: number | null;
  powerW: number | null;
  clockMhz: number | null;
  vidV: number | null;
  cores: CpuCoreTelemetry[];
};

export type GpuEngineTelemetry = {
  name: string;
  loadPercent: number;
};

export type GpuDesktopTelemetry = {
  id: string;
  hardwareType: string;
  hardwareName: string;
  temperatureC: number | null;
  hotspotC: number | null;
  loadPercent: number | null;
  powerW: number | null;
  coreClockMhz: number | null;
  memoryClockMhz: number | null;
  fanRpm: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  memoryUsedPercent: number | null;
  engines: GpuEngineTelemetry[];
  pcieRxMBs: number | null;
  pcieTxMBs: number | null;
};

export type DiskTelemetry = {
  id: string;
  name: string;
  usedPercent: number | null;
  temperatureC: number | null;
  activityPercent: number | null;
  readMBs: number | null;
  writeMBs: number | null;
};

export type VolumeTelemetry = {
  id: string;
  name: string | null;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
};

export type NetworkAdapterTelemetry = {
  id: string;
  name: string;
  uploadKBs: number | null;
  downloadKBs: number | null;
};

export type FanTelemetry = {
  id: string;
  name: string;
  hardware: string;
  value: number | null;
};

export type NamedSensorTelemetry = {
  id: string;
  name: string;
  hardware: string;
  value: number | null;
};

export type ProcessTelemetry = {
  name: string;
  pid: number;
  cpuPercent: number;
  memoryMb: number;
};

export type HostTelemetry = {
  hostname: string;
  uptimeSec: number;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
};

export function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sensorGroupId(sensor: RawSensorEntry): string {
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

function pickBest(sensors: RawSensorEntry[], terms: string[]): RawSensorEntry | null {
  if (sensors.length === 0) {
    return null;
  }
  return [...sensors].sort((a, b) => {
    const scoreA = scoreByName(a.name, terms);
    const scoreB = scoreByName(b.name, terms);
    if (scoreA !== scoreB) {
      return scoreB - scoreA;
    }
    return (b.value ?? 0) - (a.value ?? 0);
  })[0];
}

function coreIndex(name: string): number | null {
  const match = name.match(/#\s*(\d+)/) || name.match(/core\s+(\d+)/i);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function groupByHardware(sensors: RawSensorEntry[]): Map<string, RawSensorEntry[]> {
  const grouped = new Map<string, RawSensorEntry[]>();
  for (const sensor of sensors) {
    const id = sensorGroupId(sensor);
    const bucket = grouped.get(id);
    if (bucket) {
      bucket.push(sensor);
    } else {
      grouped.set(id, [sensor]);
    }
  }
  return grouped;
}

function throughputToKBs(value: number | null, name: string): number | null {
  if (!isFiniteNumber(value)) {
    return null;
  }
  if (/mb\/s|mbyte/i.test(name)) {
    return value * 1024;
  }
  if (/gb\/s|gbyte/i.test(name)) {
    return value * 1024 * 1024;
  }
  if (/byte/i.test(name) && !/kbyte|kb\/s/i.test(name)) {
    return value / 1024;
  }
  return value;
}

function pcieToMBs(value: number | null): number | null {
  if (!isFiniteNumber(value) || value < 0) {
    return null;
  }
  return value / (1024 * 1024);
}

const GPU_ENGINE_RULES: Array<{ test: RegExp; label: string }> = [
  { test: /^d3d 3d$/i, label: "3D" },
  { test: /d3d copy/i, label: "COPY" },
  { test: /video encode/i, label: "ENCODE" },
  { test: /video decode/i, label: "DECODE" },
  { test: /memory controller/i, label: "MEM CTRL" },
  { test: /^gpu memory$/i, label: "VRAM" },
  { test: /^gpu bus$/i, label: "BUS" },
  { test: /^gpu video engine$/i, label: "VIDEO" },
  { test: /^gpu power$/i, label: "TDP" },
  { test: /board power/i, label: "BOARD" }
];

function extractGpuEngines(loads: RawSensorEntry[]): GpuEngineTelemetry[] {
  const buckets = new Map<string, number>();
  for (const sensor of loads) {
    if (/^gpu core$/i.test(sensor.name) || !isFiniteNumber(sensor.value)) {
      continue;
    }
    const rule = GPU_ENGINE_RULES.find((item) => item.test.test(sensor.name));
    if (!rule) {
      continue;
    }
    const next = Math.max(0, Math.min(100, sensor.value));
    const prev = buckets.get(rule.label);
    buckets.set(rule.label, prev == null ? next : Math.max(prev, next));
  }

  const seen = new Set<string>();
  const engines: GpuEngineTelemetry[] = [];
  for (const rule of GPU_ENGINE_RULES) {
    if (seen.has(rule.label) || !buckets.has(rule.label)) {
      continue;
    }
    seen.add(rule.label);
    engines.push({ name: rule.label, loadPercent: buckets.get(rule.label)! });
  }
  return engines;
}

export function extractCpuDesktop(sensors: RawSensorEntry[], fallbackLoad: number | null, fallbackTemp: number | null): CpuDesktopTelemetry {
  const cpuSensors = sensors.filter((sensor) => sensor.hardwareType === "Cpu");
  const name = cpuSensors[0]?.hardwareName ?? null;

  const loadSensors = cpuSensors.filter((sensor) => sensor.sensorType === "Load" && isFiniteNumber(sensor.value));
  const clockSensors = cpuSensors.filter((sensor) => sensor.sensorType === "Clock" && isFiniteNumber(sensor.value) && sensor.value > 0);
  const tempSensors = cpuSensors.filter((sensor) => sensor.sensorType === "Temperature" && isFiniteNumber(sensor.value) && sensor.value > 0);
  const powerSensors = cpuSensors.filter((sensor) => sensor.sensorType === "Power" && isFiniteNumber(sensor.value) && sensor.value >= 0);
  const voltageSensors = cpuSensors.filter((sensor) => sensor.sensorType === "Voltage" && isFiniteNumber(sensor.value) && sensor.value > 0);

  const totalLoad = pickBest(loadSensors, ["cpu total", "total"]);
  const packagePower = pickBest(powerSensors, ["package", "ppt", "cpu package"]);
  const packageClock = pickBest(clockSensors, ["core #1", "cpu core", "core"]);
  const packageTemp = pickBest(tempSensors, ["package", "tdie", "tctl", "cpu"]);
  const vid = pickBest(voltageSensors, ["vid", "core"]);

  const coreLoads = loadSensors.filter(
    (sensor) => /core/i.test(sensor.name) && !/max|total|package|effective/i.test(sensor.name)
  );

  const cores: CpuCoreTelemetry[] = coreLoads
    .map((sensor) => {
      const index = coreIndex(sensor.name);
      const clock =
        index === null
          ? null
          : clockSensors.find((item) => coreIndex(item.name) === index) ?? null;
      const temperature =
        index === null
          ? null
          : tempSensors.find((item) => coreIndex(item.name) === index) ?? null;
      return {
        name: sensor.name.replace(/^cpu\s+/i, ""),
        loadPercent: sensor.value,
        clockMhz: clock && isFiniteNumber(clock.value) ? clock.value : null,
        temperatureC: temperature && isFiniteNumber(temperature.value) ? temperature.value : null
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  return {
    name,
    loadPercent: isFiniteNumber(totalLoad?.value ?? null) ? totalLoad!.value : fallbackLoad,
    temperatureC: isFiniteNumber(packageTemp?.value ?? null) ? packageTemp!.value : fallbackTemp,
    powerW: isFiniteNumber(packagePower?.value ?? null) ? packagePower!.value : null,
    clockMhz: isFiniteNumber(packageClock?.value ?? null) ? packageClock!.value : null,
    vidV: isFiniteNumber(vid?.value ?? null) ? vid!.value : null,
    cores
  };
}

export function extractGpuDesktop(sensors: RawSensorEntry[]): GpuDesktopTelemetry[] {
  const gpuSensors = sensors.filter((sensor) => /^Gpu/i.test(sensor.hardwareType));
  const grouped = groupByHardware(gpuSensors);
  const gpus: GpuDesktopTelemetry[] = [];

  for (const [id, entries] of grouped.entries()) {
    const first = entries[0];
    const temps = entries.filter((sensor) => sensor.sensorType === "Temperature" && isFiniteNumber(sensor.value) && sensor.value > 0);
    const loads = entries.filter((sensor) => sensor.sensorType === "Load" && isFiniteNumber(sensor.value) && sensor.value >= 0);
    const powers = entries.filter((sensor) => sensor.sensorType === "Power" && isFiniteNumber(sensor.value) && sensor.value >= 0);
    const clocks = entries.filter((sensor) => sensor.sensorType === "Clock" && isFiniteNumber(sensor.value) && sensor.value > 0);
    const fans = entries.filter((sensor) => sensor.sensorType === "Fan" && isFiniteNumber(sensor.value) && sensor.value > 0);
    const memoryUsed = entries.filter(
      (sensor) =>
        (sensor.sensorType === "SmallData" || sensor.sensorType === "Data") &&
        isFiniteNumber(sensor.value) &&
        /gpu memory used|dedicated memory used|vram used/i.test(sensor.name)
    );
    const memoryTotal = entries.filter(
      (sensor) =>
        (sensor.sensorType === "SmallData" || sensor.sensorType === "Data") &&
        isFiniteNumber(sensor.value) &&
        sensor.value > 0 &&
        /gpu memory total|dedicated memory total|vram total/i.test(sensor.name)
    );

    const coreTemp = pickBest(temps, ["gpu core", "core", "edge", "temp"]);
    const hotspot = pickBest(temps, ["hot spot", "hotspot", "junction"]);
    const coreLoad = pickBest(loads, ["gpu core", "d3d 3d", "core", "gpu", "total"]);
    const power = pickBest(powers, ["package", "gpu", "board", "total"]);
    const coreClock = pickBest(clocks, ["gpu core", "core"]);
    const memClock = pickBest(clocks, ["memory", "mem"]);
    const fan = pickBest(fans, ["gpu", "fan"]);
    const used = pickBest(memoryUsed, ["gpu memory used", "dedicated memory used"]);
    const total = pickBest(memoryTotal, ["gpu memory total", "dedicated memory total"]);
    const usedMb = used && isFiniteNumber(used.value) ? used.value : null;
    const totalMb = total && isFiniteNumber(total.value) ? total.value : null;
    const pcieRx = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /pcie\s*rx|\brx\b/i.test(sensor.name)),
      ["pcie rx", "rx"]
    );
    const pcieTx = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /pcie\s*tx|\btx\b/i.test(sensor.name)),
      ["pcie tx", "tx"]
    );

    gpus.push({
      id,
      hardwareType: first.hardwareType,
      hardwareName: first.hardwareName,
      temperatureC: coreTemp && isFiniteNumber(coreTemp.value) ? coreTemp.value : null,
      hotspotC: hotspot && hotspot !== coreTemp && isFiniteNumber(hotspot.value) ? hotspot.value : null,
      loadPercent: coreLoad && isFiniteNumber(coreLoad.value) ? coreLoad.value : null,
      powerW: power && isFiniteNumber(power.value) ? power.value : null,
      coreClockMhz: coreClock && isFiniteNumber(coreClock.value) ? coreClock.value : null,
      memoryClockMhz: memClock && memClock !== coreClock && isFiniteNumber(memClock.value) ? memClock.value : null,
      fanRpm: fan && isFiniteNumber(fan.value) ? fan.value : null,
      memoryUsedMb: usedMb,
      memoryTotalMb: totalMb,
      memoryUsedPercent:
        isFiniteNumber(usedMb) && isFiniteNumber(totalMb) && totalMb > 0
          ? Math.max(0, Math.min(100, Math.round((usedMb / totalMb) * 100)))
          : null,
      engines: extractGpuEngines(loads),
      pcieRxMBs: pcieToMBs(pcieRx?.value ?? null),
      pcieTxMBs: pcieToMBs(pcieTx?.value ?? null)
    });
  }

  return gpus.sort((a, b) => a.id.localeCompare(b.id));
}

export function extractDisks(sensors: RawSensorEntry[]): DiskTelemetry[] {
  const storage = sensors.filter((sensor) => /Storage|HDD|SSD|NVMe/i.test(sensor.hardwareType));
  const grouped = groupByHardware(storage);
  const disks: DiskTelemetry[] = [];

  for (const [id, entries] of grouped.entries()) {
    const first = entries[0];
    const used = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Load" && /used space|usage/i.test(sensor.name)),
      ["used space"]
    );
    const activity = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Load" && /total activity|activity|busy/i.test(sensor.name)),
      ["total activity", "activity"]
    );
    const temp = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Temperature" && isFiniteNumber(sensor.value) && sensor.value > 0),
      ["temperature", "airflow"]
    );
    const read = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /read/i.test(sensor.name)),
      ["read"]
    );
    const write = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /write/i.test(sensor.name)),
      ["write"]
    );

    disks.push({
      id,
      name: first.hardwareName,
      usedPercent: used && isFiniteNumber(used.value) ? used.value : null,
      temperatureC: temp && isFiniteNumber(temp.value) ? temp.value : null,
      activityPercent: activity && isFiniteNumber(activity.value) ? activity.value : null,
      readMBs: read && isFiniteNumber(read.value) ? ( /kb/i.test(read.name) ? read.value / 1024 : read.value ) : null,
      writeMBs: write && isFiniteNumber(write.value) ? ( /kb/i.test(write.name) ? write.value / 1024 : write.value ) : null
    });
  }

  return disks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function extractNetwork(sensors: RawSensorEntry[]): NetworkAdapterTelemetry[] {
  const netSensors = sensors.filter((sensor) => /Network/i.test(sensor.hardwareType));
  const grouped = groupByHardware(netSensors);
  const adapters: NetworkAdapterTelemetry[] = [];

  for (const [id, entries] of grouped.entries()) {
    const first = entries[0];
    const upload = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /upload|up|sent|transmit/i.test(sensor.name)),
      ["upload speed", "upload", "sent"]
    );
    const download = pickBest(
      entries.filter((sensor) => sensor.sensorType === "Throughput" && /download|down|received|receive/i.test(sensor.name)),
      ["download speed", "download", "received"]
    );

    const uploadKBs = upload ? throughputToKBs(upload.value, upload.name) : null;
    const downloadKBs = download ? throughputToKBs(download.value, download.name) : null;
    if (!isFiniteNumber(uploadKBs) && !isFiniteNumber(downloadKBs)) {
      continue;
    }

    adapters.push({
      id,
      name: first.hardwareName,
      uploadKBs,
      downloadKBs
    });
  }

  return adapters.sort((a, b) => {
    const aTraffic = (a.uploadKBs ?? 0) + (a.downloadKBs ?? 0);
    const bTraffic = (b.uploadKBs ?? 0) + (b.downloadKBs ?? 0);
    return bTraffic - aTraffic;
  });
}

export function extractFans(sensors: RawSensorEntry[]): FanTelemetry[] {
  return sensors
    .filter((sensor) => sensor.sensorType === "Fan" && isFiniteNumber(sensor.value) && sensor.value > 0)
    .map((sensor) => ({
      id: sensor.identifier,
      name: sensor.name,
      hardware: sensor.hardwareName,
      value: sensor.value
    }))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

export function extractTemperatures(sensors: RawSensorEntry[]): NamedSensorTelemetry[] {
  const seen = new Set<string>();
  const items: NamedSensorTelemetry[] = [];

  for (const sensor of sensors) {
    if (sensor.sensorType !== "Temperature" || !isFiniteNumber(sensor.value) || sensor.value <= 0) {
      continue;
    }
    const key = `${sensor.hardwareName}:${sensor.name}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    items.push({
      id: sensor.identifier,
      name: sensor.name,
      hardware: sensor.hardwareName,
      value: sensor.value
    });
  }

  return items.sort((a, b) => {
    const labelA = `${a.hardware} ${a.name}`;
    const labelB = `${b.hardware} ${b.name}`;
    return labelA.localeCompare(labelB, "pt", { numeric: true, sensitivity: "base" });
  }).slice(0, 40);
}

export function extractFanFallback(sensors: RawSensorEntry[]): { cpuFanRpm: number | null; chassisFanRpm: number | null } {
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
    chassisCandidate ?? sortedByRpm.find((sensor) => sensor.identifier !== cpuFallback?.identifier) ?? null;

  return {
    cpuFanRpm: cpuFallback && isFiniteNumber(cpuFallback.value) ? cpuFallback.value : null,
    chassisFanRpm: chassisFallback && isFiniteNumber(chassisFallback.value) ? chassisFallback.value : null
  };
}

export function extractPowers(sensors: RawSensorEntry[]): NamedSensorTelemetry[] {
  return extractNamedSensors(sensors, "Power", 10, 0.1);
}

function extractNamedSensors(
  sensors: RawSensorEntry[],
  sensorType: string,
  limit: number,
  minAbs: number
): NamedSensorTelemetry[] {
  const seen = new Set<string>();
  const items: NamedSensorTelemetry[] = [];

  for (const sensor of sensors) {
    if (sensor.sensorType !== sensorType || !isFiniteNumber(sensor.value)) {
      continue;
    }
    if (Math.abs(sensor.value) < minAbs) {
      continue;
    }
    const key = `${sensor.hardwareName}:${sensor.name}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    items.push({
      id: sensor.identifier,
      name: sensor.name,
      hardware: sensor.hardwareName,
      value: sensor.value
    });
  }

  return items.sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0)).slice(0, limit);
}

export function extractClocks(sensors: RawSensorEntry[]): NamedSensorTelemetry[] {
  return extractNamedSensors(sensors, "Clock", 12, 1);
}

export function extractVoltages(sensors: RawSensorEntry[]): NamedSensorTelemetry[] {
  return extractNamedSensors(sensors, "Voltage", 10, 0.05);
}
