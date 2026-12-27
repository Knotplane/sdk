import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const workspace = resolve(import.meta.dirname, "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function runNpm(arguments_, cwd) {
  return execFileSync(npm, arguments_, { cwd, encoding: "utf8" });
}

test("workspace tarballs contain exports and install into a clean consumer", async () => {
  const directory = await mkdtemp(join(tmpdir(), "knotplane-sdk-pack-"));
  const tarballs = join(directory, "tarballs");
  const consumer = join(directory, "consumer");
  try {
    await mkdir(tarballs);
    await mkdir(consumer);

    const packed = JSON.parse(runNpm(["pack", "--workspaces", "--json", "--pack-destination", tarballs], workspace));
    assert.equal(packed.length, 7);
    const byName = new Map(packed.map((item) => [item.name, item]));
    for (const packageName of ["@knotplane/core", "@knotplane/rpc", "@knotplane/config", "@knotplane/sdk", "@knotplane/observability", "@knotplane/drizzle", "@knotplane/cli"]) {
      const item = byName.get(packageName);
      assert.ok(item, `missing tarball for ${packageName}`);
      assert.ok(item.files.some((file) => file.path.startsWith("dist/")), `${packageName} omits dist`);
      assert.equal(item.files.some((file) => file.path.endsWith(".tsbuildinfo")), false, `${packageName} includes build metadata`);
    }
    assert.ok(byName.get("@knotplane/cli").files.some((file) => file.path === "bin/knotplane.mjs"));

    await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "knotplane-tarball-smoke", private: true, type: "module" }), "utf8");
    runNpm([
      "install", "--prefer-offline", "--ignore-scripts", "--no-audit", "--no-fund",
      ...packed.map((item) => join(tarballs, item.filename))
    ], consumer);

    const imported = execFileSync(process.execPath, ["--input-type=module", "--eval", [
      'await import("@knotplane/core");',
      'await import("@knotplane/rpc");',
      'await import("@knotplane/config");',
      'await import("@knotplane/sdk");',
      'await import("@knotplane/observability");',
      'await import("@knotplane/drizzle/postgres");',
      'await import("@knotplane/cli");'
    ].join("")], { cwd: consumer, encoding: "utf8" });
    assert.equal(imported, "");
    const help = execFileSync(join(consumer, "node_modules", ".bin", "knotplane"), ["help"], { cwd: consumer, encoding: "utf8" });
    assert.match(help, /Knotplane CLI/);

    const packageLock = JSON.parse(await readFile(join(consumer, "package-lock.json"), "utf8"));
    assert.equal(packageLock.packages["node_modules/@knotplane/sdk"].version, "0.0.2");
    assert.equal(packageLock.packages["node_modules/@knotplane/observability"].version, "0.0.1");
    assert.equal(packageLock.packages["node_modules/@knotplane/drizzle"].version, "0.0.2");
    assert.equal(packageLock.packages["node_modules/@knotplane/cli"].version, "0.0.2");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
