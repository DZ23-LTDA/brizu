import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const env = {
  ...process.env,
  NODE_ENV: "production",
  NITRO_PRESET: "node-server",
};

function run(script, args = []) {
  const result = spawnSync(process.execPath, [resolve(script), ...args], {
    cwd: process.cwd(),
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("node_modules/vite/bin/vite.js", ["build"]);
run("scripts/pwa-postbuild.mjs");

const nitro = JSON.parse(readFileSync(resolve(".output/nitro.json"), "utf8"));
assert.equal(nitro.preset, "node-server", "Container artifact must use the node-server preset");
