# Contributing to @hardware-monitor/native-monitor

This file defines contribution rules for this package.

## Scope

Use this checklist for any change in:

- src/addon.cc
- bridge/Bridge.cs
- bridge-cli/BridgeCli.cpp
- index.js
- index.d.ts
- package README/docs

## Pull Request Checklist

- Keep all user-facing strings in English.
- Keep diagnostics tone neutral, clear, and action-oriented.
- Prefer the term CPU temperature in user-facing text.
- Keep source/context prefixes consistent when applicable:
  - Bridge:
  - ACPI:
  - HWiNFO:
- Use Failed to <action> for operation failures.
- Use <component> unavailable for missing dependencies.
- Use <component> not initialized for init-flow issues.
- Avoid machine-specific assumptions unless diagnostics confirm them.
- Keep message changes consistent across JS, C++, and C# layers.
- If source values evolve, keep index.d.ts in sync with runtime values.

## Validation Before Merge

- Run package build scripts when touching native/bridge code.
- Run workspace build and ensure there are no TypeScript errors.
- Re-scan changed files for non-English leftovers.
- Keep docs aligned with behavior changes.
