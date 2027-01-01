import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

export function ownedDockerProbe(prefix, spawn = spawnSync) {
  const token = randomUUID();
  const name = `${prefix}-${token}`;
  let attempted = false;
  const raw = (args, options = {}) =>
    spawn("docker", args, {
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 1024 * 1024,
      ...options,
    });
  const docker = (args, options = {}) => {
    const result = raw(args, options);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${args[0]} failed: ${result.stderr || result.stdout}`);
    return result.stdout;
  };
  const remaining = () =>
    docker(["ps", "-a", "--filter", `name=^/${name}$`, "--format", "{{.ID}}"]).trim();
  return {
    name,
    docker,
    run(args) {
      attempted = true;
      return docker([
        "run",
        "--name",
        name,
        "--label",
        `dz23.ci-probe=${token}`,
        "--log-driver",
        "none",
        ...args,
      ]);
    },
    cleanup() {
      if (!attempted) return true;
      const result = raw(["inspect", name]);
      if (result.error || result.status !== 0) {
        assert.equal(remaining(), "", "Cleanup inspection failed with a remaining container");
        return true;
      }
      const [info] = JSON.parse(result.stdout);
      assert.equal(info.Config.Labels?.["dz23.ci-probe"], token, "Cleanup ownership mismatch");
      docker(["rm", "-f", "-v", name]);
      assert.equal(remaining(), "", "Container removal not confirmed");
      return true;
    },
  };
}
