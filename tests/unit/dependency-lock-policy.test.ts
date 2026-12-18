import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const roots: string[] = [];
const integrity = `sha512-${createHash("sha512").update("fixture").digest("base64")}`;
const manifest = { dependencies: { fixture: "1.0.0" }, devDependencies: {} };
const archive = {
  version: "1.0.0",
  resolved: "https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz",
  integrity,
};

function verify(packages: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "barber-lock-test-"));
  roots.push(root);
  mkdirSync(join(root, "scripts"));
  copyFileSync("scripts/verify-lock.mjs", join(root, "scripts/verify-lock.mjs"));
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
  writeFileSync(
    join(root, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": manifest, ...packages } }),
  );
  return spawnSync(process.execPath, ["scripts/verify-lock.mjs"], { cwd: root, encoding: "utf8" });
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("dependency lock origin and integrity policy", () => {
  it("accepts SHA-512 registry archives", () => {
    expect(verify({ "node_modules/fixture": archive }).status).toBe(0);
  });
  it.each([
    "http://registry.npmjs.org/fixture.tgz",
    "https://registry.npmjs.org.invalid/fixture.tgz",
    "https://untrusted.invalid/fixture.tgz",
    "https://registry.npmjs.org/fixture.tgz?authorization=fixture",
    "file:///tmp/fixture.tgz",
  ])("rejects unexpected origins: %s", (resolved) => {
    expect(verify({ "node_modules/fixture": { ...archive, resolved } }).status).not.toBe(0);
  });
  it("rejects archives without integrity", () => {
    expect(
      verify({ "node_modules/fixture": { ...archive, integrity: undefined } }).status,
    ).not.toBe(0);
  });
  it("rejects linked dependencies", () => {
    expect(verify({ "node_modules/fixture": { ...archive, link: true } }).status).not.toBe(0);
  });
  it("requires the parent archive to declare bundled children", () => {
    const child = { version: "1.0.0", inBundle: true };
    expect(
      verify({ "node_modules/fixture": archive, "node_modules/fixture/node_modules/child": child })
        .status,
    ).not.toBe(0);
    expect(
      verify({
        "node_modules/fixture": { ...archive, bundleDependencies: ["child"] },
        "node_modules/fixture/node_modules/child": child,
      }).status,
    ).toBe(0);
  });
  it("rejects bundles whose parent has no integrity", () => {
    expect(
      verify({
        "node_modules/fixture": { ...archive, integrity: undefined, bundleDependencies: ["child"] },
        "node_modules/fixture/node_modules/child": { inBundle: true },
      }).status,
    ).not.toBe(0);
  });
});
