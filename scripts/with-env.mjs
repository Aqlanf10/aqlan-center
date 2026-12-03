#!/usr/bin/env node
/**
 * Cross-platform (POSIX + Windows) environment variable runner for npm scripts.
 * Usage: node scripts/with-env.mjs KEY=VAL [KEY2=VAL2 ...] -- <command> [args...]
 */
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const sepIdx = args.indexOf("--");
if (sepIdx === -1 || sepIdx === args.length - 1) {
  console.error("Usage: node scripts/with-env.mjs KEY=VAL [...] -- <command> [args...]");
  process.exit(2);
}

const env = { ...process.env };
for (const entry of args.slice(0, sepIdx)) {
  const eq = entry.indexOf("=");
  if (eq <= 0) continue;
  const key = entry.slice(0, eq);
  const val = entry.slice(eq + 1);
  env[key] = val;
}

const [cmd, ...cmdArgs] = args.slice(sepIdx + 1);
const child = spawn(cmd, cmdArgs, {
  stdio: "inherit",
  env,
  shell: process.platform === "win32",
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on("error", (err) => {
  console.error(err);
  process.exit(1);
});
