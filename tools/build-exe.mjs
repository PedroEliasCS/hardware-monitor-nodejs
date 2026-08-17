import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const releaseDir = path.join(repoRoot, "release");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options
  });

  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}`);
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyDir(src, dst) {
  ensureDir(dst);
  fs.cpSync(src, dst, { recursive: true, force: true });
}

function copyFile(src, dst) {
  ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
}

function emptyDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);
}

function exists(filePath) {
  try {
    fs.accessSync(filePath);
    return true;
  } catch {
    return false;
  }
}

console.log("==> Building server (tsc)...");
run("npm", ["run", "build", "-w", "@hardware-monitor/server"]);

console.log("==> Building native addon + bridge...");
run("npm", ["run", "native:build", "-w", "@hardware-monitor/native-monitor"]);

console.log("==> Preparing release folder...");
emptyDir(releaseDir);

console.log("==> Copying dashboards...");
copyDir(path.join(repoRoot, "apps", "tv-dashboard"), path.join(releaseDir, "tv-dashboard"));
copyDir(path.join(repoRoot, "apps", "desktop-dashboard"), path.join(releaseDir, "desktop-dashboard"));

console.log("==> Copying Socket.IO client bundle...");
const socketIoClientDist = path.join(repoRoot, "node_modules", "socket.io", "client-dist", "socket.io.js");
if (!exists(socketIoClientDist)) {
  throw new Error(
    `Socket.IO client bundle not found at ${socketIoClientDist}. ` +
      "Did npm install succeed?"
  );
}
copyFile(socketIoClientDist, path.join(releaseDir, "tv-dashboard", "socket.io.js"));
copyFile(socketIoClientDist, path.join(releaseDir, "desktop-dashboard", "socket.io.js"));

console.log("==> Copying native runtime binaries...");
copyDir(path.join(repoRoot, "packages", "native-monitor", "lib"), path.join(releaseDir, "native-monitor", "lib"));

const builtAddon = path.join(
  repoRoot,
  "packages",
  "native-monitor",
  "src",
  "build",
  "Release",
  "native_monitor.node"
);

if (!exists(builtAddon)) {
  throw new Error(
    `native_monitor.node not found at ${builtAddon}. ` +
      "Did the native build succeed? (Try running as Administrator if needed.)"
  );
}

copyFile(
  builtAddon,
  path.join(releaseDir, "native-monitor", "src", "build", "Release", "native_monitor.node")
);

console.log("==> Building hardware-monitor.exe...");
const entryJs = path.join(repoRoot, "apps", "server", "dist", "server.js");
if (!exists(entryJs)) {
  throw new Error(`Server entry not found at ${entryJs}. Did tsc build succeed?`);
}

run("npx", [
  "pkg",
  entryJs,
  "--targets",
  "node18-win-x64",
  "--output",
  path.join(releaseDir, "hardware-monitor.exe")
]);

console.log("");
console.log("Done.");
console.log(`- EXE: ${path.join(releaseDir, "hardware-monitor.exe")}`);
console.log(`- TV dashboard: ${path.join(releaseDir, "tv-dashboard")}`);
console.log(`- Desktop dashboard: ${path.join(releaseDir, "desktop-dashboard")}`);
console.log(`- Native runtime: ${path.join(releaseDir, "native-monitor")}`);
console.log("");
console.log("Run:");
console.log(`  ${path.join(releaseDir, "hardware-monitor.exe")}`);
