# packages/native-monitor

Main native package of the project for reading sensors on Windows.

## Purpose

- Load the N-API addon (`native_monitor.node`).
- Integrate the C++/CLI and C# bridge with LibreHardwareMonitor.
- Expose consolidated readings and the raw sensors list for the server app.

## JavaScript API

- `init()`
- `readSensors()`
- `readAllSensors()`
- `shutdown()`

## Build

Main package script:

- `npm run native:build`

This script builds the bridge + addon and copies the DLL to `lib/`.

## Role in Architecture

- It is the main layer used by `apps/server`.
- It centralizes addon loading decisions and bridge path resolution (`LHM_BRIDGE_PATH`).

## Status

Component under continuous iteration to improve reading reliability, with a focus on test scenarios involving RX 7600 and RTX 4060 Ti.

## Message Style Guide

Use this guide for runtime notes, errors, and diagnostics emitted by the package:

- Language: English only.
- Tone: clear, neutral, and action-oriented.
- Terms: prefer "CPU temperature" over abbreviations like "CPU temp" in user-facing messages.
- Prefixes: keep source/context prefixes consistent, for example: "Bridge:", "ACPI:", "HWiNFO:".
- Error pattern: "Failed to <action>" for operation failures.
- Availability pattern: "<component> unavailable" when a dependency is missing.
- Initialization pattern: "<component> not initialized" when init flow was not completed.
- Keep messages short and avoid machine-specific assumptions unless confirmed by diagnostics.

For contribution workflow and PR checks, see CONTRIBUTING.md.