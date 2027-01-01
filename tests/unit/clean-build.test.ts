import { afterEach, describe, expect, it } from "vitest";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const temporaryRoots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "barber-build-test-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "scripts"));
  copyFileSync("scripts/clean-build.mjs", join(root, "scripts/clean-build.mjs"));
  return root;
}
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("build cleanup boundaries", () => {
  it("only removes the three generated directories and is repeatable", () => {
    const root = fixture();
    for (const dir of ["dist", ".nitro", "node_modules/.nitro", "runtime-artifacts", ".output"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "kept.txt"), "fixture");
    }
    const run = () => spawnSync(process.execPath, ["scripts/clean-build.mjs"], { cwd: root });
    expect(run().status).toBe(0);
    for (const dir of ["dist", ".nitro", "node_modules/.nitro"])
      expect(existsSync(join(root, dir))).toBe(false);
    for (const dir of ["runtime-artifacts", ".output"])
      expect(existsSync(join(root, dir, "kept.txt"))).toBe(true);
    expect(run().status).toBe(0);
  });

  it("rejects execution from another directory", () => {
    const root = fixture();
    const other = fixture();
    mkdirSync(join(other, "dist"));
    expect(
      spawnSync(process.execPath, [join(root, "scripts/clean-build.mjs")], { cwd: other }).status,
    ).not.toBe(0);
    expect(existsSync(join(other, "dist"))).toBe(true);
  });

  it("rejects linked output before removing any target", () => {
    const root = fixture();
    const other = fixture();
    mkdirSync(join(root, "dist"));
    symlinkSync(other, join(root, ".nitro"), "junction");
    expect(spawnSync(process.execPath, ["scripts/clean-build.mjs"], { cwd: root }).status).not.toBe(
      0,
    );
    expect(existsSync(join(root, "dist"))).toBe(true);
    expect(existsSync(join(other, "scripts/clean-build.mjs"))).toBe(true);
  });

  it("rejects a linked dependency parent", () => {
    const root = fixture();
    const other = fixture();
    mkdirSync(join(other, ".nitro"));
    symlinkSync(other, join(root, "node_modules"), "junction");
    expect(spawnSync(process.execPath, ["scripts/clean-build.mjs"], { cwd: root }).status).not.toBe(
      0,
    );
    expect(existsSync(join(other, ".nitro"))).toBe(true);
  });
});
