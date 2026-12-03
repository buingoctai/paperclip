import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveInstalledProviderAuthority(moduleUrl: string): { root: string; manifest: string } | undefined {
  const url = new URL(moduleUrl);
  if (url.protocol !== "file:") return undefined;
  const modulePath = fileURLToPath(url);
  const suffix = "/dist/vendor/paperclip-runner/drivers/acpx/installation-integrity.js";
  if (!modulePath.endsWith(suffix)) return undefined;
  const root = modulePath.slice(0, -suffix.length);
  if (!isAbsolute(root) || resolve(root) !== root || realpathSync(root) !== root) {
    throw new Error("Installed ACPX server authority must be a canonical package directory");
  }
  for (const relative of ["", "dist", "dist/vendor", "dist/vendor/paperclip-runner", "dist/vendor/paperclip-runner/drivers", "dist/vendor/paperclip-runner/drivers/acpx"]) {
    const path = join(root, relative);
    const metadata = lstatSync(path);
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || realpathSync(path) !== path) {
      throw new Error("Installed ACPX server authority escapes its package layout");
    }
  }
  const moduleMetadata = lstatSync(modulePath);
  if (!moduleMetadata.isFile() || moduleMetadata.isSymbolicLink() || realpathSync(modulePath) !== modulePath) {
    throw new Error("Installed ACPX verifier must remain in its package layout");
  }
  const manifest = join(root, "package.json");
  readAdmittedManifest(manifest, "server", value => {
    if (!Object.hasOwn(value, "name") || value.name !== "@paperclipai/server") {
      throw new Error("Installed ACPX verifier requires the owning server package");
    }
  });
  return { root: adoptPnpmWorkspaceRoot(root) ?? root, manifest };
}

function readAdmittedManifest(manifest: string, label: string, validate: (value: Record<string, unknown>) => void): void {
  const fd = openSync(manifest, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > 256n * 1024n) {
      throw new Error(`Installed ACPX ${label} manifest must be a bounded regular file`);
    }
    const bytes = readFileSync(fd);
    const after = fstatSync(fd, { bigint: true });
    const named = lstatSync(manifest, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
      || named.dev !== before.dev || named.ino !== before.ino || named.isSymbolicLink()
      || bytes.length !== Number(before.size) || realpathSync(manifest) !== manifest) {
      throw new Error(`Installed ACPX ${label} manifest changed during admission`);
    }
    const value = JSON.parse(bytes.toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Installed ACPX ${label} manifest must be a JSON object`);
    }
    validate(value);
  } finally {
    closeSync(fd);
  }
}

function requireRealEntry(path: string, kind: "directory" | "file"): void {
  const metadata = lstatSync(path);
  if (metadata.isSymbolicLink() || (kind === "directory" ? !metadata.isDirectory() : !metadata.isFile())
    || realpathSync(path) !== path) {
    throw new Error("Installed ACPX workspace marker escapes its package layout");
  }
}

/** Docker/source builds share the workspace pnpm store; npm and self-rooted installs keep the server root. */
function adoptPnpmWorkspaceRoot(serverRoot: string): string | undefined {
  const workspaceRoot = dirname(serverRoot);
  if (basename(serverRoot) !== "server" || workspaceRoot === serverRoot
    || (existsSync(join(serverRoot, "node_modules/.pnpm")) && !serverLinksEscape(serverRoot))) return undefined;
  const markers = ["node_modules/.pnpm", "pnpm-workspace.yaml", "package.json"].map(m => join(workspaceRoot, m));
  if (!markers.every(m => existsSync(m) || isSymlink(m))) return undefined;
  if (!isAbsolute(workspaceRoot) || resolve(workspaceRoot) !== workspaceRoot || realpathSync(workspaceRoot) !== workspaceRoot) {
    throw new Error("Installed ACPX workspace authority must be a canonical directory");
  }
  requireRealEntry(join(workspaceRoot, "node_modules"), "directory");
  requireRealEntry(join(workspaceRoot, "node_modules/.pnpm"), "directory");
  requireRealEntry(join(workspaceRoot, "pnpm-workspace.yaml"), "file");
  readAdmittedManifest(join(workspaceRoot, "package.json"), "workspace", value => {
    if (!Object.hasOwn(value, "name") || value.name !== "paperclip" || !Object.hasOwn(value, "private") || value.private !== true) {
      throw new Error("Installed ACPX workspace manifest must identify the private paperclip workspace");
    }
  });
  return workspaceRoot;
}

/** A server node_modules can hold its own .pnpm yet link its packages into the workspace store (Cloud image). */
export function serverLinksEscape(serverRoot: string): boolean {
  const modules = join(serverRoot, "node_modules");
  try {
    const canonical = realpathSync(modules);
    const escapes = (link: string) => {
      try { return lstatSync(link).isSymbolicLink() && !realpathSync(link).startsWith(canonical + "/"); } catch { return false; }
    };
    for (const entry of readdirSync(modules)) {
      if (entry.startsWith(".")) continue;
      const path = join(modules, entry);
      if (entry.startsWith("@") && !lstatSync(path).isSymbolicLink()) {
        if (readdirSync(path).some(name => escapes(join(path, name)))) return true;
      } else if (escapes(path)) return true;
    }
  } catch { /* unreadable layout keeps the server root */ }
  return false;
}

function isSymlink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}
