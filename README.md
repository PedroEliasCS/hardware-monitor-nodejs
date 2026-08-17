# Hardware Monitor (WIP)

This repository is a technical lab.

It is not a final project, it is not production-ready, and it does not represent a closed solution.
Right now, it concentrates tests, prototypes, and experiments to achieve stable hardware readings on Windows.

## Current Goal

- Validate CPU, GPU, and fan readings through a native addon + managed bridge.
- Expose data through an HTTP API for local consumption.
- Stream the same telemetry in real time over Socket.IO for a small TV dashboard (black & white, 480i).
- Compare reading paths and fallback strategies to reduce null/zero readings.
- Focus on the test scenario with Radeon RX 7600 and GeForce RTX 4060 Ti GPUs.

## Architecture (Overview)

The main flow today is:

1. `apps/server` starts the HTTP API and collection loop.
2. `apps/server` calls `@hardware-monitor/native-monitor`.
3. `packages/native-monitor` loads the Node N-API addon (`native_monitor.node`).
4. The addon calls a C++/CLI + C# bridge (LibreHardwareMonitor) to collect sensors.
5. The API provides endpoints such as `/stats`, `/cpu`, `/sensors`, `/gpus`, and `/diag/runtime`.

Detailed architecture: see `ARCHITECTURE.md`.

## Monorepo Structure

- `apps/server`: Main API for aggregated telemetry.
- `packages/native-monitor`: Main native addon with LibreHardwareMonitor bridge.

Each folder has its own README with responsibility details.

## How to Run (Current State)

```bash
npm install
npm run native:build
npm run dev
```

Main server: `http://localhost:3000`

## Windows: build a standalone `.exe`

This repo can generate a Windows executable for the telemetry server (it serves the TV dashboard at `/tv`).

```bash
npm install
npm run exe:build
```

Artifacts are written to `release/`:

- `release/hardware-monitor.exe`
- `release/tv-dashboard/*`
- `release/native-monitor/*` (native addon + bridge DLL)

Run:

- `release/hardware-monitor.exe` (then open `http://localhost:3100/tv` or `http://localhost:3100/desktop`)

## TV Dashboard (Socket.IO + HTML/CSS)

This repo also ships a very small front-end intended for a **black & white CRT TV**:

- Target TV: **Lenoxx TV-605**, **5 inches**, **480i**, **black & white**
- UI goals: **huge text**, **high contrast**, minimal layout

Open the dashboard:

- `http://localhost:3000/tv`

Socket events:

- `hello`: basic config payload (`target`, `refreshMs`, `timestamp`)
- `stats`: aggregated telemetry payload (same shape as `GET /stats`)

## Desktop Dashboard (large screen)

A denser color dashboard for a PC monitor or a TV used as a wall display:

- CPU / GPU / RAM rings and 120s graphs
- Per-core load, temperatures, fans, power
- Disks, network throughput, top processes

Open:

- `http://localhost:3100/desktop`

## Important Notes

- Windows is the primary test target.
- In some scenarios, running with administrator privileges is required.
- Native/managed dependencies may vary by machine.
- Sensor reads may return `null` or `0` during experimental stages.

## Status

Project in progress. The priority is to learn, validate, and iterate quickly until reaching the expected technical result for RX 7600 and RTX 4060 Ti.