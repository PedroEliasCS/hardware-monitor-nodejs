export type HardwareStats = {
  cpuLoad: number | null;
  cpuTemperatureC: number | null;
  gpuTemperatureC: number | null;
  gpuLoadPercent: number | null;
  cpuFanRpm: number | null;
  chassisFanRpm: number | null;
  source:
    | "libre-bridge"
    | "libre-bridge+acpi"
    | "libre-bridge+hwinfo"
    | "native-fallback"
    | "native-fallback+hwinfo"
    | "unavailable";
  note: string | null;
};

export type RawSensorEntry = {
  index: number;
  hardwareType: string;
  hardwareName: string;
  sensorType: string;
  name: string;
  identifier: string;
  value: number | null;
  min: number | null;
  max: number | null;
};

export type RawSensorsPayload = {
  count: number;
  sensors: RawSensorEntry[];
  source?: string;
  note?: string;
};

export declare function init(): void;
export declare function readSensors(): HardwareStats;
export declare function readAllSensors(): RawSensorsPayload;
export declare function shutdown(): void;
