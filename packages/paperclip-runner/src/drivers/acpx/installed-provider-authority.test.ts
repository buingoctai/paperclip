import { mkdtemp, mkdir, writeFile, symlink, rm, realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolveInstalledProviderAuthority } from "./installed-provider-authority.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(name = "@paperclipai/server") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "installed-acpx-authority-")));
  roots.push(root);
  const directory = join(root, "dist/vendor/paperclip-runner/drivers/acpx");
  await mkdir(directory, { recursive: true });
  const module = join(directory, "installation-integrity.js");
  await writeFile(module, "export {};\n");
  const manifest = join(root, "package.json");
  await writeFile(manifest, JSON.stringify({ name }));
  return { root, module, manifest };
}

describe("installed provider authority", () => {
  it("derives the owning server only from the normal installed verifier layout", async () => {
    const f = await fixture();
    expect(resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toEqual({ root: f.root, manifest: f.manifest });
    expect(resolveInstalledProviderAuthority(pathToFileURL(join(f.root, "src/drivers/acpx/installation-integrity.ts")).href)).toBeUndefined();
    expect(resolveInstalledProviderAuthority(pathToFileURL(join(f.root, "dist/drivers/acpx/installation-integrity.js")).href)).toBeUndefined();
  });

  it("rejects a substituted package owner", async () => {
    const f = await fixture("unrelated-package");
    expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow("owning server package");
  });

  it("rejects a symlinked manifest before adopting its declarations", async () => {
    const f = await fixture();
    const other = join(f.root, "other.json");
    await writeFile(other, JSON.stringify({ name: "@paperclipai/server" }));
    await rm(f.manifest);
    await symlink(other, f.manifest);
    expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow();
  });

  it("rejects a redirected verifier directory", async () => {
    const f = await fixture();
    const old = join(f.root, "dist/vendor/paperclip-runner/drivers/acpx");
    const other = join(f.root, "other");
    await mkdir(other);
    await writeFile(join(other, "installation-integrity.js"), "export {};\n");
    await rm(old, { recursive: true });
    await symlink(other, old);
    expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow("package layout");
  });

  it.each(["", " ".repeat(256 * 1024 + 1)])("rejects unbounded or empty owner metadata", async contents => {
    const f = await fixture();
    await writeFile(f.manifest, contents);
    expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow("bounded regular file");
  });

  async function workspaceFixture() {
    const ws = await realpath(await mkdtemp(join(tmpdir(), "installed-acpx-workspace-")));
    roots.push(ws);
    const serverRoot = join(ws, "server");
    const directory = join(serverRoot, "dist/vendor/paperclip-runner/drivers/acpx");
    await mkdir(directory, { recursive: true });
    const module = join(directory, "installation-integrity.js");
    await writeFile(module, "export {};\n");
    const manifest = join(serverRoot, "package.json");
    await writeFile(manifest, JSON.stringify({ name: "@paperclipai/server" }));
    await mkdir(join(ws, "node_modules/.pnpm"), { recursive: true });
    await writeFile(join(ws, "pnpm-workspace.yaml"), "packages:\n  - server\n");
    await writeFile(join(ws, "package.json"), JSON.stringify({ name: "paperclip", private: true }));
    return { ws, serverRoot, module, manifest };
  }

  describe("docker/source pnpm workspace", () => {
    it("adopts the workspace root while keeping the server manifest", async () => {
      const f = await workspaceFixture();
      expect(resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toEqual({ root: f.ws, manifest: f.manifest });
    });

    it("keeps the server root for self-rooted server installs", async () => {
      const f = await workspaceFixture();
      await mkdir(join(f.serverRoot, "node_modules/.pnpm"), { recursive: true });
      expect(resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toEqual({ root: f.serverRoot, manifest: f.manifest });
    });

    it("adopts the workspace root when server node_modules has .pnpm but links into the workspace store", async () => {
      const f = await workspaceFixture();
      await mkdir(join(f.serverRoot, "node_modules/.pnpm"), { recursive: true });
      await mkdir(join(f.ws, "node_modules/.pnpm/pkg/node_modules/@scope/pkg"), { recursive: true });
      await mkdir(join(f.serverRoot, "node_modules/@scope"), { recursive: true });
      await symlink(join(f.ws, "node_modules/.pnpm/pkg/node_modules/@scope/pkg"), join(f.serverRoot, "node_modules/@scope/pkg"));
      expect(resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toEqual({ root: f.ws, manifest: f.manifest });
    });

    it("keeps the server root for published npm layouts", async () => {
      const ws = await realpath(await mkdtemp(join(tmpdir(), "installed-acpx-npm-")));
      roots.push(ws);
      const serverRoot = join(ws, "node_modules/@paperclipai/server");
      const directory = join(serverRoot, "dist/vendor/paperclip-runner/drivers/acpx");
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "installation-integrity.js"), "export {};\n");
      await writeFile(join(serverRoot, "package.json"), JSON.stringify({ name: "@paperclipai/server" }));
      expect(resolveInstalledProviderAuthority(pathToFileURL(join(directory, "installation-integrity.js")).href))
        .toEqual({ root: serverRoot, manifest: join(serverRoot, "package.json") });
    });

    it("keeps the server root when workspace markers are absent", async () => {
      const f = await workspaceFixture();
      await rm(join(f.ws, "pnpm-workspace.yaml"));
      expect(resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toEqual({ root: f.serverRoot, manifest: f.manifest });
    });

    it("fails closed on a symlinked workspace package.json", async () => {
      const f = await workspaceFixture();
      await writeFile(join(f.ws, "other.json"), JSON.stringify({ name: "paperclip", private: true }));
      await rm(join(f.ws, "package.json"));
      await symlink(join(f.ws, "other.json"), join(f.ws, "package.json"));
      expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow();
    });

    it("fails closed on a symlinked pnpm-workspace.yaml", async () => {
      const f = await workspaceFixture();
      await writeFile(join(f.ws, "other.yaml"), "packages: []\n");
      await rm(join(f.ws, "pnpm-workspace.yaml"));
      await symlink(join(f.ws, "other.yaml"), join(f.ws, "pnpm-workspace.yaml"));
      expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow();
    });

    it("fails closed on a symlinked node_modules/.pnpm", async () => {
      const f = await workspaceFixture();
      await mkdir(join(f.ws, "elsewhere"));
      await rm(join(f.ws, "node_modules/.pnpm"), { recursive: true });
      await symlink(join(f.ws, "elsewhere"), join(f.ws, "node_modules/.pnpm"));
      expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow();
    });

    it("fails closed on a symlinked node_modules", async () => {
      const f = await workspaceFixture();
      await mkdir(join(f.ws, "real"));
      await rename(join(f.ws, "node_modules"), join(f.ws, "real/node_modules"));
      await symlink(join(f.ws, "real/node_modules"), join(f.ws, "node_modules"));
      expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow();
    });

    it.each(["", " ".repeat(256 * 1024 + 1)])("fails closed on unbounded or empty workspace manifest", async contents => {
      const f = await workspaceFixture();
      await writeFile(join(f.ws, "package.json"), contents);
      expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow("bounded regular file");
    });

    it.each([{ name: "other", private: true }, { name: "paperclip", private: false }, { name: "paperclip" }])(
      "fails closed on a non-matching workspace manifest %j", async value => {
        const f = await workspaceFixture();
        await writeFile(join(f.ws, "package.json"), JSON.stringify(value));
        expect(() => resolveInstalledProviderAuthority(pathToFileURL(f.module).href)).toThrow("workspace");
      });
  });
});
