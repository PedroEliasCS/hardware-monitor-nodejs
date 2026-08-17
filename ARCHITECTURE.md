# Architecture

This document describes the current architecture (still evolving) of the monorepo.

## High-Level Diagram

```mermaid
flowchart LR
  A[Local client / TV / desktop dashboard] --> B[apps/server - Express API]
  B --> C[packages/native-monitor - JS loader]
  C --> D[native_monitor.node - N-API C++]
  D --> E[Bridge C++/CLI]
  E --> F[Bridge.cs - LibreHardwareMonitor]
  F --> G[Windows sensors: CPU/GPU/Fan]
```

## Components

### 1) apps/server

- Main telemetry API.
- Keeps a cached reading loop (`HARDWARE_REFRESH_MS`).
- Exposes diagnostics and raw sensor endpoints.

Main endpoints:

- `GET /`
- `GET /stats`
- `GET /cpu`
- `GET /sensors`
- `GET /gpus`
- `GET /diag/runtime`
- `GET /tv`
- `GET /desktop`

### 2) packages/native-monitor

- Core native reading layer.
- Loads `native_monitor.node` and exposes a JS API (`init`, `readSensors`, `readAllSensors`, `shutdown`).
- Injects the bridge path (`LHM_BRIDGE_PATH`) when the DLL exists in `lib/`.

### 3) Bridge C++/CLI + C# (LibreHardwareMonitor)

- Intermediate layer between the C++ addon and .NET libraries.
- Collects CPU/GPU/fan sensors with a name-priority strategy.
- Performs recursive sub-hardware reads to avoid missing sensors.

## Data Flow Summary

1. The API starts and calls addon `init()`.
2. A periodic loop runs `readSensors()` and `readAllSensors()`.
3. Raw data goes through selection heuristics (CPU, GPU, fan).
4. The consolidated result is stored in the API cache.
5. Endpoints return aggregated data plus runtime context.

## Current Scope

- There is no stability guarantee for all hardware.
- Practical focus on testing for RX 7600 and RTX 4060 Ti.
- Project is in an experimental phase, with frequent adjustments to reading heuristics.