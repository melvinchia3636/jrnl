import { spawnSync } from "node:child_process";
import { accessSync, constants, readdirSync, mkdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { intro, outro, spinner, log, confirm } from "@clack/prompts";
import pc from "picocolors";
import { getJournalDir, getSshHost, getSshPassword } from "../config";
import { isHostReachable, extractHostname } from "../utils/network";

const HP_SCAN_FALLBACK_PATHS = ["/Library/Printers/hplip/hp-scan"];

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

export type ScanOptions = {
  host?: string;
  pass?: string;
  dir?: string;
  once?: boolean;
};

export async function scanCommand(options: ScanOptions = {}): Promise<void> {
  intro(pc.bgCyan(pc.black(" JRNL - Scanner ")));

  const dir = getJournalDir(options.dir);
  mkdirSync(dir, { recursive: true });

  const s = spinner();
  const hpScan = findHpScan();

  let scanPage: (out: string) => number | null;
  if (hpScan) {
    log.info(
      pc.green(`Found local hp-scan at ${pc.bold(hpScan)}; using it instead of SSH scanimage.`),
    );
    scanPage = (out) => {
      // hpaio produces page-oriented output directly, so no rotation is needed.
      const res = spawnSync(
        hpScan,
        ["-m", "Color", "-r", "300", "-o", out],
        { stdio: "ignore" },
      );
      return res.status;
    };
  } else {
    const host = getSshHost(options.host);
    const pass = getSshPassword(options.pass);
    const hostname = extractHostname(host);

    s.start(`Checking SSH connection to ${pc.cyan(hostname)}:22...`);

    const reachable = await isHostReachable(host, 22, 3000);
    if (!reachable) {
      s.stop(pc.red(`Host ${hostname} is unreachable on port 22.`));
      log.error(
        "Please verify the Raspberry Pi is powered on and on the same network.",
      );
      process.exit(1);
    }

    s.stop(pc.green(`Host ${hostname} is online.`));
    const scanCmd = [
      "sshpass",
      "-p",
      pass,
      "ssh",
      "-o",
      "StrictHostKeyChecking=no",
      "-o",
      "ConnectTimeout=5",
      host,
      `'echo '${pass}' | sudo -S scanimage --format=pnm --mode Color --resolution 300'`,
    ].join(" ");

    scanPage = (out) => {
      const res = spawnSync(`${scanCmd} | magick - -rotate -90 "${out}"`, {
        shell: true,
        stdio: "ignore",
      });
      return res.status;
    };
  }

  while (true) {
    const num = getNextNumber(dir);
    const fileName = `JRNL-${String(num).padStart(4, "0")}.png`;
    const out = join(dir, fileName);

    s.start(`Scanning page #${num}...`);
    const status = scanPage(out);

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
