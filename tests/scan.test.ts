import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findHpScan, getNextNumber } from "../src/commands/scan";

describe("Scanner backend selection", () => {
  it("finds hp-scan on a custom PATH", () => {
    const testDir = join(process.cwd(), `.test_scan_${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    try {
      const hpScanPath = join(testDir, "hp-scan");
      writeFileSync(hpScanPath, "#!/bin/sh\n");
      chmodSync(hpScanPath, 0o755);

      expect(findHpScan(testDir)).toBe(hpScanPath);
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("ignores non-executable hp-scan files", () => {
    const testDir = join(process.cwd(), `.test_scan_${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    try {
      writeFileSync(join(testDir, "hp-scan"), "not executable");
      // Fallbacks for the current machine may still find an installed hp-scan.
      const found = findHpScan(testDir);
      expect(found === null || !found.startsWith(testDir)).toBe(true);
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("increments the next journal page number", () => {
    const testDir = join(process.cwd(), `.test_scan_${Date.now()}`);
    mkdirSync(testDir, { recursive: true });

    try {
      expect(getNextNumber(testDir)).toBe(1);
      writeFileSync(join(testDir, "JRNL-0001.png"), "");
      writeFileSync(join(testDir, "JRNL-0002.png"), "");
      expect(getNextNumber(testDir)).toBe(3);
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  });
});
