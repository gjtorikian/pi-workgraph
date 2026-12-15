import { findWorkspaceRoot, sync } from "./store.ts";

// Per workspace, like model tiers. Read at dispatch so an adjustment applies
// to the next attempt without changing the timer on an existing worker.
export const defaultImplementationMinutes = 90;
const key = "implementationTimeoutMinutes";
const maxMinutes = Math.floor(2_147_483_647 / 60_000);

function minutes(raw: string): number {
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > maxMinutes) {
    throw new Error(`Choose a whole number of minutes between 1 and ${maxMinutes}, or default to reset it.`);
  }
  return Number(raw);
}

export function implementationTimeoutMs(cwd?: string): number {
  const raw = cwd && findWorkspaceRoot(cwd) ? sync.getSetting(cwd, key) : undefined;
  return (raw === undefined ? defaultImplementationMinutes : minutes(raw)) * 60_000;
}

export function setImplementationTimeout(cwd: string, value: string): void {
  sync.setSetting(cwd, key, value === "default" || value === "off" ? null : String(minutes(value)));
}
