import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
if (realpathSync(process.cwd()) !== root) {
  throw new Error("Run build cleanup from this checkout root.");
}

const targets = ["dist", ".nitro", "node_modules/.nitro"];
for (const target of targets) {
  const path = resolve(root, target);
  const parent = dirname(path);
  if (existsSync(parent) && realpathSync(parent) !== parent) {
    throw new Error(`Refusing cleanup through a linked parent: ${target}`);
  }
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new Error(`Refusing cleanup of linked build output: ${target}`);
  }
}
for (const target of targets) {
  rmSync(resolve(root, target), { recursive: true, force: true });
}
