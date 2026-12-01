import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docker/scripts/backup.sh");

// Fake `docker`: `compose ... exec -T db pg_dump` prints SQL; `exec -T [-e K=V] server sh -c ...`
// runs the script locally (the data dir is passed as an argument).
const DOCKER_STUB = `#!/bin/sh
case " $* " in
  *" pg_dump "*)
    [ "$FAIL_PG_DUMP" = 1 ] && exit 3
    echo "-- fake dump"; exit 0;;
esac
[ "$FAIL_TAR" = 1 ] && exit 2
while [ $# -gt 0 ]; do
  case "$1" in
    -e) export "$2"; shift 2;;
    server) shift; break;;
    *) shift;;
  esac
done
exec "$@"
`;

let root: string;
let data: string;
let backups: string;
let bin: string;

function write(rel: string, content = "x") {
  const file = path.join(data, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function run(env: Record<string, string> = {}) {
  return spawnSync("bash", [script, backups], {
    encoding: "utf8",
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: root,
      ENV_FILE: path.join(root, "env"),
      BACKUP_DATA_DIR: data,
      ...env,
    },
  });
}

function backupDirs() {
  return readdirSync(backups).sort();
}

function tarList(dir: string): string[] {
  return execFileSync("tar", ["-tzf", path.join(backups, dir, "paperclip-data.tar.gz")], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.replace(/^\.\//, ""))
    .filter(Boolean);
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "paperclip-backup-test-"));
  data = path.join(root, "data");
  backups = path.join(root, "backups");
  bin = path.join(root, "bin");
  mkdirSync(bin);
  mkdirSync(backups);
  writeFileSync(path.join(root, "env"), "POSTGRES_USER=paperclip\n");
  writeFileSync(path.join(bin, "docker"), DOCKER_STUB);
  chmodSync(path.join(bin, "docker"), 0o755);

  for (const rel of [
    "instances/default/secrets/master.key",
    "instances/default/config.json",
    "instances/default/data/storage/file.txt",
    "instances/default/companies/c1/agents/a1/AGENTS.md",
    "instances/default/skills/sk/SKILL.md",
    ".claude/.credentials.json",
    ".claude/skills/s1/SKILL.md",
    ".claude.json",
    ".bun/bin/bun",
    // excluded
    ".paperclip/runtimes/agy/agy_acp_server.par",
    ".cache/ms-playwright/chrome",
    ".npm/_cacache/x",
    ".pnpm-store/v3/x",
    ".bun/install/cache/x",
    ".claude/debug/log.txt",
    ".claude/todos/t.json",
    "instances/default/data/backups/db.sql.gz",
    "instances/default/data/run-logs/run.log",
    "instances/default/logs/server.log",
    "instances/default/runtime/paperclip-runner/live/big",
    "instances/default/ai-local-logins/l/x",
    "instances/default/companies/c1/agents/a1/file-sync/runs/r1/x",
    "instances/default/projects/p1/pr1/ws/node_modules/pkg/index.js",
  ]) write(rel);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("docker/scripts/backup.sh", () => {
  it("excludes caches/runtimes and keeps critical state", () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const [dir] = backupDirs();
    const files = tarList(dir);
    for (const keep of [
      "instances/default/secrets/master.key",
      "instances/default/config.json",
      "instances/default/data/storage/file.txt",
      "instances/default/companies/c1/agents/a1/AGENTS.md",
      "instances/default/skills/sk/SKILL.md",
      ".claude/.credentials.json",
      ".claude/skills/s1/SKILL.md",
      ".claude.json",
      ".bun/bin/bun",
    ]) expect(files, keep).toContain(keep);
    for (const drop of [
      ".paperclip/runtimes", ".cache", ".npm", ".pnpm-store", ".bun/install/cache", ".claude/debug", ".claude/todos",
      "instances/default/data/backups", "instances/default/data/run-logs", "instances/default/logs",
      "instances/default/runtime", "instances/default/ai-local-logins",
      "instances/default/companies/c1/agents/a1/file-sync/runs", "node_modules",
    ]) expect(files.filter((f) => f === drop || f.startsWith(`${drop}/`) || f.includes(`/${drop}/`)), drop).toEqual([]);
  });

  it("BACKUP_INCLUDE_CACHES=1 archives everything", () => {
    expect(run({ BACKUP_INCLUDE_CACHES: "1" }).status).toBe(0);
    expect(tarList(backupDirs()[0])).toContain(".cache/ms-playwright/chrome");
  });

  it("keeps only the newest backup by default and honors BACKUP_KEEP_COUNT", () => {
    for (const name of ["paperclip-20200101T000000Z", "paperclip-20200102T000000Z"]) mkdirSync(path.join(backups, name));
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("pruned 2 old backup(s)");
    const dirs = backupDirs();
    expect(dirs).toHaveLength(1);
    expect(dirs[0]).not.toMatch(/2020/);

    // Keep-count 0 disables pruning (move the first result aside to avoid a same-second name clash).
    renameSync(path.join(backups, dirs[0]), path.join(backups, "paperclip-20210101T000000Z"));
    mkdirSync(path.join(backups, "paperclip-20200101T000000Z"));
    expect(run({ BACKUP_KEEP_COUNT: "0" }).status).toBe(0);
    expect(backupDirs()).toHaveLength(3);
  });

  it("rejects an invalid BACKUP_KEEP_COUNT", () => {
    const result = run({ BACKUP_KEEP_COUNT: "abc" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("BACKUP_KEEP_COUNT");
  });

  it.each([["FAIL_PG_DUMP"], ["FAIL_TAR"]])("%s cleans staging and keeps the previous backup", (flag) => {
    const previous = path.join(backups, "paperclip-20200101T000000Z");
    mkdirSync(previous);
    const result = run({ [flag]: "1" });
    expect(result.status).not.toBe(0);
    expect(backupDirs()).toEqual(["paperclip-20200101T000000Z"]);
    expect(existsSync(previous)).toBe(true);
  });
});
