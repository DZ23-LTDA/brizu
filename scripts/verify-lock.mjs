import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
if (lock.lockfileVersion !== 3 || !lock.packages?.[""]) throw new Error("Unsupported lockfile");
let checked = 0;
let bundled = 0;
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (entry.inBundle && !entry.resolved && !entry.link) {
    const split = path.lastIndexOf("/node_modules/");
    const parent = lock.packages[path.slice(0, split)];
    const name = path.slice(split + "/node_modules/".length);
    if (split < 0 || !parent?.resolved || !parent.bundleDependencies?.includes(name)) {
      throw new Error(`Bundled dependency without a verified parent archive: ${path}`);
    }
    bundled++;
    continue;
  }
  if (entry.link || typeof entry.resolved !== "string")
    throw new Error(`Non-registry dependency: ${path}`);
  const url = new URL(entry.resolved);
  const registry = url.hostname === "registry.npmjs.org";
  const sheet =
    path === "node_modules/xlsx" &&
    entry.resolved === manifest.dependencies.xlsx &&
    url.hostname === "cdn.sheetjs.com";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    (!registry && !sheet)
  ) {
    throw new Error(`Unapproved dependency origin: ${path}`);
  }
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity ?? ""))
    throw new Error(`Missing SHA-512 integrity: ${path}`);
  checked++;
}
for (const section of ["dependencies", "devDependencies"]) {
  if (JSON.stringify(lock.packages[""][section]) !== JSON.stringify(manifest[section]))
    throw new Error(`Manifest mismatch: ${section}`);
}
console.log(
  JSON.stringify({
    lock: fileURLToPath(new URL("package-lock.json", root)),
    archives_checked: checked,
    packages_bundled_in_verified_parent: bundled,
    approved_origins_only: true,
    sha512_required: true,
  }),
);
