using System.Collections.Generic;
using System;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using LibreHardwareMonitor.Hardware;

namespace LibreHardwareMonitorBridge;

#nullable enable

public static unsafe class Bridge
{
    private static readonly object Sync = new();
    private static Computer? _computer;
    private static IntPtr _lastErrorPtr = IntPtr.Zero;

    private static void SetLastError(string message)
    {
        if (_lastErrorPtr != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(_lastErrorPtr);
            _lastErrorPtr = IntPtr.Zero;
        }

        _lastErrorPtr = Marshal.StringToHGlobalAnsi(message);
    }

    [UnmanagedCallersOnly(EntryPoint = "LhmGetLastError", CallConvs = new[] { typeof(CallConvCdecl) })]
    public static IntPtr LhmGetLastError()
    {
        lock (Sync)
        {
            return _lastErrorPtr;
        }
    }

    [UnmanagedCallersOnly(EntryPoint = "LhmInit", CallConvs = new[] { typeof(CallConvCdecl) })]
    public static int LhmInit()
    {
        lock (Sync)
        {
            try
            {
                if (_computer is not null)
                {
                    return 1;
                }

                _computer = new Computer
                {
                    IsCpuEnabled = true,
                    IsGpuEnabled = true,
                    IsMotherboardEnabled = true,
                    IsControllerEnabled = true,
                    IsMemoryEnabled = false,
                    IsStorageEnabled = false,
                    IsNetworkEnabled = false
                };

                _computer.Open();
                SetLastError(string.Empty);
                return 1;
            }
            catch (Exception ex)
            {
                SetLastError($"LhmInit: {ex.GetType().Name}: {ex.Message}");
                return 0;
            }
        }
    }

    [UnmanagedCallersOnly(EntryPoint = "LhmReadSensors", CallConvs = new[] { typeof(CallConvCdecl) })]
    public static int LhmReadSensors(
        double* cpuTemp,
        double* cpuLoad,
        double* gpuTemp,
        double* gpuLoad,
        int* cpuFan,
        int* chassisFan)
    {
        lock (Sync)
        {
            try
            {
                if (_computer is null)
                {
                    SetLastError("LhmReadSensors: Computer not initialized. Call LhmInit first.");
                    return 0;
                }

                foreach (IHardware hardware in _computer.Hardware)
                {
                    UpdateRecursive(hardware);
                }

                if (cpuTemp != null)
                {
                    *cpuTemp = ResolveCpuTemperature();
                }

                if (cpuLoad != null)
                {
                    *cpuLoad = ResolveCpuLoad();
                }

                if (gpuTemp != null)
                {
                    *gpuTemp = ResolveGpuTemperature();
                }

                if (gpuLoad != null)
                {
                    *gpuLoad = ResolveGpuLoad();
                }

                if (cpuFan != null)
                {
                    *cpuFan = ResolveFanRpm(isCpuFan: true);
                }

                if (chassisFan != null)
                {
                    *chassisFan = ResolveFanRpm(isCpuFan: false);
                }

                SetLastError(string.Empty);
                return 1;
            }
            catch (Exception ex)
            {
                SetLastError($"LhmReadSensors: {ex.GetType().Name}: {ex.Message}");
                return 0;
            }
        }
    }

    [UnmanagedCallersOnly(EntryPoint = "LhmShutdown", CallConvs = new[] { typeof(CallConvCdecl) })]
    public static void LhmShutdown()
    {
        lock (Sync)
        {
            _computer?.Close();
            _computer = null;
            SetLastError(string.Empty);
        }
    }

    private static void UpdateRecursive(IHardware hardware)
    {
        hardware.Update();
        foreach (IHardware subHardware in hardware.SubHardware)
        {
            UpdateRecursive(subHardware);
        }
    }

    private static double ResolveCpuTemperature()
    {
        ISensor? sensor = EnumerateSensors()
            .Where(s => s.Hardware.HardwareType == HardwareType.Cpu && s.SensorType == SensorType.Temperature)
            .OrderByDescending(s => SensorPriority(s.Name, "package", "tdie", "tctl", "core max"))
            .FirstOrDefault();

        return sensor?.Value ?? 0;
    }

    private static double ResolveCpuLoad()
    {
        ISensor? sensor = EnumerateSensors()
            .Where(s => s.Hardware.HardwareType == HardwareType.Cpu && s.SensorType == SensorType.Load)
            .OrderByDescending(s => SensorPriority(s.Name, "cpu total", "total"))
            .FirstOrDefault();

        return sensor?.Value ?? 0;
    }

    private static double ResolveGpuTemperature()
    {
        ISensor? sensor = EnumerateSensors()
            .Where(s => IsGpuHardware(s.Hardware.HardwareType) && s.SensorType == SensorType.Temperature)
            .OrderByDescending(s => SensorPriority(s.Name, "gpu core", "core", "hot spot", "junction"))
            .FirstOrDefault();

        return sensor?.Value ?? 0;
    }

    private static double ResolveGpuLoad()
    {
        ISensor? sensor = EnumerateSensors()
            .Where(s => IsGpuHardware(s.Hardware.HardwareType) && s.SensorType == SensorType.Load)
            .OrderByDescending(s => SensorPriority(s.Name, "gpu core", "gpu", "core", "total"))
            .FirstOrDefault();

        return sensor?.Value ?? 0;
    }

    private static int ResolveFanRpm(bool isCpuFan)
    {
        string[] cpuHints = ["cpu", "pump", "aio"];
        string[] chassisHints = ["chassis", "system", "sys", "case"];

        string[] hints = isCpuFan ? cpuHints : chassisHints;

        ISensor? sensor = EnumerateSensors()
            .Where(s => s.SensorType == SensorType.Fan)
            .OrderByDescending(s => SensorPriority(s.Name, hints))
            .FirstOrDefault();

        return sensor?.Value is float value ? (int)Math.Round(value) : 0;
    }

    private static int SensorPriority(string? sensorName, params string[] preferredTerms)
    {
        if (string.IsNullOrWhiteSpace(sensorName))
        {
            return 0;
        }

        string lower = sensorName.ToLowerInvariant();
        for (int i = 0; i < preferredTerms.Length; i++)
        {
            if (lower.Contains(preferredTerms[i]))
            {
                return preferredTerms.Length - i;
            }
        }

        return 1;
    }

    private static bool IsGpuHardware(HardwareType type)
    {
        return type == HardwareType.GpuNvidia || type == HardwareType.GpuAmd || type == HardwareType.GpuIntel;
    }

    private static IEnumerable<ISensor> EnumerateSensors()
    {
        if (_computer is null)
        {
            yield break;
        }

        foreach (IHardware hardware in _computer.Hardware)
        {
            foreach (ISensor sensor in EnumerateSensorsRecursive(hardware))
            {
                yield return sensor;
            }
        }
    }

    private static IEnumerable<ISensor> EnumerateSensorsRecursive(IHardware hardware)
    {
        foreach (ISensor sensor in hardware.Sensors)
        {
            yield return sensor;
        }

        foreach (IHardware subHardware in hardware.SubHardware)
        {
            foreach (ISensor sensor in EnumerateSensorsRecursive(subHardware))
            {
                yield return sensor;
            }
        }
    }
}
