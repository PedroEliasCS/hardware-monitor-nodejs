import { spawn } from "node:child_process";
import os from "node:os";
import type { NetworkAdapterTelemetry, ProcessTelemetry, VolumeTelemetry } from "./telemetry";

const PROCESS_LIMIT = 18;

function parseJsonSafe<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function runPowerShell<T>(script: string, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve(null);
      return;
    }

    const child = spawn("powershell", ["-NoProfile", "-Command", script], {
      windowsHide: true
    });

    let stdout = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill();
      resolve(null);
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });

    child.on("error", () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(null);
    });

    child.on("close", () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(parseJsonSafe<T>(stdout.trim()));
    });
  });
}

function cleanProcessName(name: string): string {
  return name.replace(/#\d+$/, "").replace(/_total$/i, "").trim();
}

export async function readTopProcesses(): Promise<ProcessTelemetry[]> {
  const cpuCount = Math.max(1, os.cpus().length);
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$rows = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process |",
    "  Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' } |",
    "  Sort-Object PercentProcessorTime -Descending |",
    `  Select-Object -First ${PROCESS_LIMIT} @{N='name';E={$_.Name}}, @{N='pid';E={[int]$_.IDProcess}}, @{N='cpu';E={[double]$_.PercentProcessorTime}}, @{N='mem';E={[double]$_.WorkingSet}})`,
    "if ($rows.Count -eq 0) { '[]' } else { $rows | ConvertTo-Json -Compress }"
  ].join(" ");

  const parsed = await runPowerShell<Array<{ name?: string; pid?: number; cpu?: number; mem?: number }>>(script, 12000);
  const rows = asArray(parsed);

  return rows
    .map((row) => {
      const cpuRaw = typeof row.cpu === "number" && Number.isFinite(row.cpu) ? row.cpu : 0;
      const memBytes = typeof row.mem === "number" && Number.isFinite(row.mem) ? row.mem : 0;
      return {
        name: cleanProcessName(typeof row.name === "string" ? row.name : "?"),
        pid: typeof row.pid === "number" && Number.isFinite(row.pid) ? row.pid : 0,
        cpuPercent: Math.max(0, cpuRaw / cpuCount),
        memoryMb: Math.max(0, memBytes / (1024 * 1024))
      };
    })
    .filter((row) => row.name.length > 0);
}

export async function readVolumes(): Promise<VolumeTelemetry[]> {
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$rows = @(Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" |",
    "  Where-Object { $_.Size -gt 0 } |",
    "  Select-Object @{N='id';E={$_.DeviceID}}, @{N='name';E={$_.VolumeName}}, @{N='total';E={[int64]$_.Size}}, @{N='free';E={[int64]$_.FreeSpace}})",
    "if ($rows.Count -eq 0) { '[]' } else { $rows | ConvertTo-Json -Compress }"
  ].join(" ");

  const parsed = await runPowerShell<Array<{ id?: string; name?: string; total?: number; free?: number }>>(script, 6000);
  const rows = asArray(parsed);

  return rows
    .map((row) => {
      const totalBytes = typeof row.total === "number" && Number.isFinite(row.total) ? row.total : 0;
      const freeBytes = typeof row.free === "number" && Number.isFinite(row.free) ? row.free : 0;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      return {
        id: typeof row.id === "string" ? row.id : "?",
        name: typeof row.name === "string" && row.name.length > 0 ? row.name : null,
        totalBytes,
        freeBytes,
        usedBytes,
        usedPercent: totalBytes > 0 ? Math.max(0, Math.min(100, (usedBytes / totalBytes) * 100)) : 0
      };
    })
    .filter((row) => row.totalBytes > 0);
}

export async function readNetwork(): Promise<NetworkAdapterTelemetry[]> {
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$rows = @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch 'Loopback|isatap|Teredo|WAN Miniport|Pseudo|VirtualBox|vEthernet|Bluetooth' -and ($_.CurrentBandwidth -gt 0 -or $_.BytesReceivedPersec -gt 0 -or $_.BytesSentPersec -gt 0) } | Select-Object @{N='id';E={$_.Name}}, @{N='rx';E={[double]$_.BytesReceivedPersec}}, @{N='tx';E={[double]$_.BytesSentPersec}})",
    "if ($null -eq $rows -or $rows.Count -eq 0) { '[]' } else { $rows | ConvertTo-Json -Compress }"
  ].join("; ");

  const parsed = await runPowerShell<Array<{ id?: string; rx?: number; tx?: number }>>(script, 12000);
  const rows = asArray(parsed);

  return rows
    .map((row) => {
      const rx = typeof row.rx === "number" && Number.isFinite(row.rx) ? Math.max(0, row.rx) : 0;
      const tx = typeof row.tx === "number" && Number.isFinite(row.tx) ? Math.max(0, row.tx) : 0;
      return {
        id: typeof row.id === "string" && row.id.length > 0 ? row.id : "nic",
        name: typeof row.id === "string" ? row.id.replace(/_+/g, " ") : "NIC",
        downloadKBs: rx / 1024,
        uploadKBs: tx / 1024
      };
    })
    .sort((a, b) => b.downloadKBs + b.uploadKBs - (a.downloadKBs + a.uploadKBs))
    .slice(0, 6);
}

export function startBackgroundPoll<T>(
  reader: () => Promise<T>,
  apply: (value: T) => void,
  intervalMs: number
): void {
  let inFlight = false;

  const tick = async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      const value = await reader();
      apply(value);
    } catch {
      // keep last good cache
    } finally {
      inFlight = false;
    }
  };

  void tick();
  setInterval(() => {
    void tick();
  }, intervalMs);
}
