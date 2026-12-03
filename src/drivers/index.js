// Registered vertical agent drivers (Strangler Fig entry point).

import { driverRegistryMap, registerDriver } from "./driver-contract.js";
import { kimicodeDriver } from "./kimicode.js";
import { hermesDriver } from "./hermes.js";
import { cursorDriver } from "./cursor.js";

for (const driver of [kimicodeDriver, hermesDriver, cursorDriver]) {
  registerDriver(driver);
}

/** Returns registered driver by agent id, or null when not yet migrated. */
export function getDriver(id) {
  return driverRegistryMap().get(String(id || "")) || null;
}

/** Returns all registered vertical drivers in registration order. */
export function listDrivers() {
  return [...driverRegistryMap().values()];
}

/** Returns all registered drivers matching a given source kind ("jsonl" | "sqlite" | "hook"). */
export function listDriversByKind(kind) {
  return listDrivers().filter((d) => d.kind === kind);
}

/** Checks whether an agent id has a registered vertical driver. */
export function hasDriver(id) {
  return driverRegistryMap().has(String(id || ""));
}
