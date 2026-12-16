import { spawn } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSpineData, type SpineMetadata } from "./crypto";
// @ts-ignore - Bun file/text imports
import bundledScannerBin from "../../bin/scanner" with { type: "file" };
// @ts-ignore - Bun text import
import bundledSwiftSource from "./scanner.swift" with { type: "text" };

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveScanner(): Promise<{ cmd: string; args: string[]; cleanup?: () => void }> {
  const candidates = [
    join(process.cwd(), "bin", "scanner"),
    join(dirname(process.execPath), "bin", "scanner"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate) && isExecutable(candidate)) {
      return { cmd: candidate, args: [] };
    }
  }

  // Embedded prebuilt scanner from the bundle (works from any cwd).
  if (bundledScannerBin && existsSync(bundledScannerBin)) {
    if (isExecutable(bundledScannerBin)) {
      return { cmd: bundledScannerBin, args: [] };
    }
    const dir = mkdtempSync(join(tmpdir(), "jrnl-scanner-"));
    const binCopy = join(dir, "scanner");
    const bytes = await Bun.file(bundledScannerBin).bytes();
    writeFileSync(binCopy, bytes, { mode: 0o755 });
    chmodSync(binCopy, 0o755);
    return {
      cmd: binCopy,
      args: [],
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  // Last resort: compile-and-run the embedded Swift source via `swift`.
  const swiftPath = join(process.cwd(), "src", "utils", "scanner.swift");
  if (existsSync(swiftPath)) {
    return { cmd: "swift", args: [swiftPath] };
  }
  const dir = mkdtempSync(join(tmpdir(), "jrnl-scanner-"));
  const tmpSwift = join(dir, "scanner.swift");
  writeFileSync(tmpSwift, bundledSwiftSource, "utf8");
  return {
    cmd: "swift",
    args: [tmpSwift],
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export async function scanSpineWithWebcam(): Promise<SpineMetadata> {
  const { cmd, args, cleanup } = await resolveScanner();

  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });

    let stdoutData = "";
    let stderrData = "";

    proc.stdout.on("data", (chunk: Buffer) => {
      stdoutData += chunk.toString("utf8");
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrData += chunk.toString("utf8");
    });

    proc.on("close", (code: number) => {
      cleanup?.();
      if (code !== 0) {
        const errorMsg = stderrData.trim() || "Webcam scan cancelled or timed out.";
        return reject(new Error(errorMsg));
      }

      const raw = stdoutData.trim();
      if (!raw) {
        return reject(new Error("No Data Matrix payload received from scanner."));
      }

      try {
        const metadata = parseSpineData(raw);
        resolve(metadata);
      } catch (err) {
        reject(err);
      }
    });

    proc.on("error", (err: Error) => {
      cleanup?.();
      reject(new Error(`Failed to launch webcam scanner: ${err.message}`));
    });
  });
}
