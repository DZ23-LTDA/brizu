import assert from "node:assert/strict";
import { test } from "node:test";
import { ownedDockerProbe } from "./owned-docker-probe.mjs";

test("removes an owned container created before docker run reports failure", () => {
  let token;
  let exists = false;
  let removed = 0;
  const probe = ownedDockerProbe("test-partial", (_binary, args) => {
    if (args[0] === "run") {
      token = args[args.indexOf("--label") + 1].split("=")[1];
      exists = true;
      return { status: 125, stdout: "", stderr: "synthetic startup failure" };
    }
    if (args[0] === "inspect")
      return {
        status: 0,
        stdout: JSON.stringify([{ Config: { Labels: { "dz23.ci-probe": token } } }]),
      };
    if (args[0] === "rm") {
      exists = false;
      removed++;
      return { status: 0, stdout: "" };
    }
    return { status: 0, stdout: exists ? "owned-id\n" : "" };
  });
  assert.throws(() => probe.run(["synthetic-image"]));
  assert.equal(probe.cleanup(), true);
  assert.equal(removed, 1);
});

test("never removes a container with another ownership label", () => {
  let removed = false;
  const probe = ownedDockerProbe("test-foreign", (_binary, args) => {
    if (args[0] === "inspect")
      return {
        status: 0,
        stdout: JSON.stringify([{ Config: { Labels: { "dz23.ci-probe": "other-run" } } }]),
      };
    if (args[0] === "rm") removed = true;
    return { status: 0, stdout: "" };
  });
  probe.run(["synthetic-image"]);
  assert.throws(() => probe.cleanup(), /ownership mismatch/);
  assert.equal(removed, false);
});

test("daemon failure never becomes confirmed cleanup", () => {
  const probe = ownedDockerProbe("test-daemon", (_binary, args) =>
    args[0] === "run"
      ? { status: 0, stdout: "" }
      : { status: 1, stdout: "", stderr: "daemon unavailable" },
  );
  probe.run(["synthetic-image"]);
  assert.throws(() => probe.cleanup(), /daemon unavailable/);
});
