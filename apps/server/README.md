# apps/server

Main hardware telemetry server.

## Purpose

- Consolidate sensor reading (CPU, GPU, and fans).
- Publish an HTTP API for local consumption.
- Expose runtime diagnostics to investigate Windows conflicts/permissions.

## Endpoints

- `GET /` basic status + route list
- `GET /stats` consolidated telemetry payload
- `GET /cpu` CPU-focused payload + fallback
- `GET /sensors` raw sensor list
- `GET /gpus` GPU list + primary GPU
- `GET /diag/runtime` environment diagnostics
- `GET /tv` CRT TV dashboard
- `GET /desktop` large-screen desktop dashboard

## Main Dependency

- Uses `@hardware-monitor/native-monitor` as native backend.

## Status

This app is the center of current tests, still evolving and without a final API contract.