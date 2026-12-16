import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, mkdirSync, rmSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { intro, outro, spinner, log, confirm } from "@clack/prompts";
import pc from "picocolors";
import { getJournalDir, getSshHost, getSshPassword } from "../config";
import { isHostReachable, extractHostname } from "../utils/network";

const HP_SCAN_FALLBACK_PATHS = [
  "/Library/Printers/hplip/hp-scan",
  "/opt/homebrew/bin/hp-scan",
  "/usr/local/bin/hp-scan",
];

const LOCAL_SCAN_SIZE = "a4";

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findHpScan(
  pathEnv: string = process.env.PATH ?? "",
): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "hp-scan");
    if (isExecutableFile(candidate)) return candidate;
  }
  for (const candidate of HP_SCAN_FALLBACK_PATHS) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function buildLocalHpScanArgs(out: string): string[] {
  return [
    "-m",
    "Color",
    "-r",
    "300",
    "--size=" + LOCAL_SCAN_SIZE,
    "-o",
    out,
  ];
}

export function buildSshBase(host: string, pass: string): string {
  return [
    "sshpass",
    "-p",
    pass,
    "ssh",
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "ConnectTimeout=5",
    host,
  ].join(" ");
}

export function buildRemoteHpScanProbeCmd(host: string, pass: string): string {
  // Accept both HPLIP hp-scan (--help) and the legacy HP driver hp-scan (-L).
  const script = String.raw`HP=\$(command -v hp-scan 2>/dev/null || echo /Library/Printers/hplip/hp-scan); [ -x \$HP ] && { \$HP --help >/dev/null 2>&1 || \$HP -L >/dev/null 2>&1; }`;
  return `${buildSshBase(host, pass)} 'echo '${pass}' | sudo -S sh -c "${script}"'`;
}

export function buildRemoteHpScanCmd(host: string, pass: string): string {
  // Try HPLIP hp-scan first (needs --size for non-interactive output), then
  // fall back to the legacy HP driver flags.
  const script = String.raw`HP=\$(command -v hp-scan 2>/dev/null || echo /Library/Printers/hplip/hp-scan); tmp=/tmp/jrnl-scan-\$\$.png; \$HP --mode=color --resolution=300 --size=${LOCAL_SCAN_SIZE} --dest=file --file=\$tmp >/dev/null 2>&1 || \$HP -m Color -r 300 -o \$tmp >/dev/null 2>&1; rc=\$?; if [ \$rc -eq 0 ] && [ -s \$tmp ]; then cat \$tmp; rc=0; else rc=1; fi; rm -f \$tmp; exit \$rc`;
  return `${buildSshBase(host, pass)} 'echo '${pass}' | sudo -S sh -c "${script}"'`;
}

export function buildRemoteScanimageCmd(host: string, pass: string): string {
  return `${buildSshBase(host, pass)} 'echo '${pass}' | sudo -S scanimage --format=pnm --mode Color --resolution 300'`;
}

export function getNextNumber(dir: string): number {
  const re = /^JRNL-(\d{4})\.png$/;
  let max = 0;
  try {
    for (const file of readdirSync(dir)) {
      const m = file.match(re);
      if (m) {
        const n = Number(m[1]);
        if (n > max) max = n;
      }
    }
  } catch {
    // directory may not exist yet
  }
  return max + 1;
}

type ScanBackend = {
  kind: "local" | "remote";
  label: string;
  scanPage: (out: string) => number | null;
};

function createLocalBackend(hpScan: string): ScanBackend {
  return {
    kind: "local",
    label: hpScan,
    scanPage: (out) => {
      const tmp = `${out}.raw.png`;
      const res = spawnSync(hpScan, buildLocalHpScanArgs(tmp), {
        stdio: "ignore",
      });
      if (res.status !== 0) {
        rmSync(tmp, { force: true });
        return res.status;
      }
      const rotated = spawnSync(
        "magick",
        [tmp, "-rotate", "-90", out],
        { stdio: "ignore" },
      );
      rmSync(tmp, { force: true });
      return rotated.status;
    },
  };
}

async function createRemoteBackend(
  host: string,
  pass: string,
  s: ReturnType<typeof spinner>,
  announce: boolean,
): Promise<ScanBackend | null> {
  const hostname = extractHostname(host);

  if (announce) s.start(`Checking SSH connection to ${pc.cyan(hostname)}:22...`);

  const reachable = await isHostReachable(host, 22, 3000);
  if (!reachable) {
    if (announce) {
      s.stop(pc.red(`Host ${hostname} is unreachable on port 22.`));
      log.error(
        "Please verify the Raspberry Pi is powered on and on the same network.",
      );
      process.exit(1);
    }
    return null;
  }

  if (announce) {
    s.stop(pc.green(`Host ${hostname} is online.`));
    s.start(`Checking for hp-scan on ${pc.cyan(hostname)}...`);
  }

  const probe = spawnSync(buildRemoteHpScanProbeCmd(host, pass), {
    shell: true,
    stdio: "ignore",
  });

  if (probe.status === 0) {
    if (announce) {
      s.stop(
        pc.green(
          `Found hp-scan on ${pc.cyan(hostname)}; using it instead of scanimage.`,
        ),
      );
    }
    const hpScanCmd = buildRemoteHpScanCmd(host, pass);
    return {
      kind: "remote",
      label: `${hostname} (hp-scan)`,
      scanPage: (out) => {
        const res = spawnSync(`${hpScanCmd} | magick - -rotate -90 "${out}"`, {
          shell: true,
          stdio: "ignore",
        });
        return res.status;
      },
    };
  }

  if (announce) {
    s.stop(
      pc.dim(
        `hp-scan not usable on ${pc.cyan(hostname)}; falling back to scanimage.`,
      ),
    );
  }
  const scanCmd = buildRemoteScanimageCmd(host, pass);
  return {
    kind: "remote",
    label: `${hostname} (scanimage)`,
    scanPage: (out) => {
      const res = spawnSync(`${scanCmd} | magick - -rotate -90 "${out}"`, {
        shell: true,
        stdio: "ignore",
      });
      return res.status;
    },
  };
}

export type ScanOptions = {
  host?: string;
  pass?: string;
  dir?: string;
  once?: boolean;
  local?: boolean;
  remote?: boolean;
};

export async function scanCommand(options: ScanOptions = {}): Promise<void> {
  intro(pc.bgCyan(pc.black(" JRNL - Scanner ")));

  if (options.local && options.remote) {
    log.error("Choose either --local or --remote, not both.");
    process.exit(1);
  }

  const dir = getJournalDir(options.dir);
  mkdirSync(dir, { recursive: true });

  const s = spinner();
  const hpScan = findHpScan();

  let backend: ScanBackend | null = null;

  if (options.local) {
    if (!hpScan) {
      log.error("No local hp-scan installation found.");
      process.exit(1);
    }
    backend = createLocalBackend(hpScan);
  } else if (!options.remote && hpScan) {
    backend = createLocalBackend(hpScan);
  }

  if (backend && backend.kind === "local") {
    log.info(
      pc.green(
        `Found local hp-scan at ${pc.bold(backend.label)}; using it instead of SSH scan.`,
      ),
    );
  } else {
    const host = getSshHost(options.host);
    const pass = getSshPassword(options.pass);
    backend = await createRemoteBackend(host, pass, s, true);
  }

  let activeBackend = backend!;
  let triedRemoteFallback = false;

  while (true) {
    const num = getNextNumber(dir);
    const fileName = `JRNL-${String(num).padStart(4, "0")}.png`;
    const out = join(dir, fileName);

    s.start(`Scanning page #${num}...`);
    let status = activeBackend.scanPage(out);

    // Auto mode: if the local hp-scan installation exists but cannot reach a
    // scanner, transparently retry over SSH before surfacing an error.
    if (
      status !== 0 &&
      activeBackend.kind === "local" &&
      !options.local &&
      !options.remote &&
      !triedRemoteFallback
    ) {
      triedRemoteFallback = true;
      s.message("Local scan failed; trying remote scanner over SSH...");
      let remote: ScanBackend | null = null;
      try {
        const host = getSshHost(options.host);
        const pass = getSshPassword(options.pass);
        remote = await createRemoteBackend(host, pass, s, false);
      } catch {
        remote = null;
      }
      if (remote) {
        activeBackend = remote;
        log.warn(
          pc.yellow(
            `Switched to remote scanner on ${pc.cyan(remote.label)}.`,
          ),
        );
        status = activeBackend.scanPage(out);
      }
    }

    if (status !== 0) {
      s.stop(pc.red(`Scan failed on page #${num}`));
      const retry = await confirm({ message: "Try scanning this page again?" });
      if (retry) continue;
      break;
    }

    s.stop(pc.green(`Captured ${pc.bold(fileName)}`));
    log.message(pc.dim(`Saved to: ${out}`));

    if (options.once) break;

    const next = await confirm({ message: "Scan next page?" });
    if (!next) break;
  }

  outro(pc.cyan("Scan session completed."));
}
