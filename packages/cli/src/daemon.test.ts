import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDaemonLog } from "./daemon.ts";

const mode = (path: string): number => statSync(path).mode & 0o777;

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "fctry-log-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function append(home: string, text: string): string {
  const file = join(home, "logs", "daemon.log");
  const fd = openDaemonLog(home, file);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  return file;
}

describe.skipIf(process.platform === "win32")("daemon log", () => {
  it("creates a new home, logs/ and the log for the owner only", () => {
    const home = join(root, "new", "home");
    const file = append(home, "started\n");
    expect(readFileSync(file, "utf8")).toBe("started\n");
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, "logs"))).toBe(0o700);
    expect(mode(file)).toBe(0o600);
  });

  it("restricts an existing log and logs/ but keeps the home's mode and the log's content", () => {
    const home = join(root, "home");
    mkdirSync(join(home, "logs"), { recursive: true });
    chmodSync(home, 0o755);
    chmodSync(join(home, "logs"), 0o755);
    const file = join(home, "logs", "daemon.log");
    writeFileSync(file, "old\n");
    chmodSync(file, 0o644);
    append(home, "new\n");
    expect(readFileSync(file, "utf8")).toBe("old\nnew\n");
    expect(mode(file)).toBe(0o600);
    expect(mode(join(home, "logs"))).toBe(0o700);
    expect(mode(home)).toBe(0o755);
  });

  it("writes through a log the user linked elsewhere but leaves that file's mode alone", () => {
    const home = join(root, "home");
    mkdirSync(join(home, "logs"), { recursive: true });
    const target = join(root, "elsewhere.txt");
    writeFileSync(target, "keep\n");
    chmodSync(target, 0o644);
    symlinkSync(target, join(home, "logs", "daemon.log"));
    append(home, "started\n");
    expect(readFileSync(target, "utf8")).toBe("keep\nstarted\n");
    expect(mode(target)).toBe(0o644);
  });
});
