import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildLocalHpScanArgs,
  buildRemoteHpScanCmd,
  buildRemoteHpScanProbeCmd,
  buildRemoteScanimageCmd,
  findHpScan,
  getNextNumber,
} from "../src/commands/scan";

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

  it("builds local hp-scan args with an explicit page size", () => {
    const args = buildLocalHpScanArgs("/tmp/out.png");
    expect(args).toContain("-m");
    expect(args).toContain("Color");
    expect(args).toContain("-r");
    expect(args).toContain("300");
    expect(args.some((a) => a.startsWith("--size="))).toBe(true);
    expect(args[args.length - 1]).toBe("/tmp/out.png");
  });

  it("builds an SSH probe that checks hp-scan presence and usability", () => {
    const cmd = buildRemoteHpScanProbeCmd("raspi@raspi.local", "secret");
    expect(cmd).toContain("sshpass -p secret ssh");
    expect(cmd).toContain("command -v hp-scan");
    expect(cmd).toContain("hp-scan");
    expect(cmd).toContain("--help");
    expect(cmd).toContain("-L");
    expect(cmd).toContain("/Library/Printers/hplip/hp-scan");
  });

  it("builds an SSH hp-scan command that streams a temp PNG to stdout", () => {
    const cmd = buildRemoteHpScanCmd("raspi@raspi.local", "secret");
    expect(cmd).toContain("hp-scan");
    expect(cmd).toContain("--mode=color");
    expect(cmd).toContain("--size=");
    expect(cmd).toContain("-m Color -r 300");
    expect(cmd).toContain("/tmp/jrnl-scan-");
    expect(cmd).toContain("cat \\$tmp");
    expect(cmd).toContain("rm -f \\$tmp");
    expect(cmd).not.toContain("scanimage");
  });

  it("keeps the scanimage fallback command unchanged", () => {
    const cmd = buildRemoteScanimageCmd("raspi@raspi.local", "secret");
    expect(cmd).toContain(
      "sudo -S scanimage --format=pnm --mode Color --resolution 300",
    );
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
