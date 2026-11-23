import { afterEach, describe, expect, it } from "vitest";

import { assertMutableE2ETarget, requireE2EEnv } from "../e2e/support/safety";

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

function qaEnv() {
  process.env.E2E_BASE_URL = "http://127.0.0.1:33342";
  process.env.E2E_MUTATION_TARGET = "qa";
  process.env.E2E_SUPABASE_PROJECT_REF = "qordupvhbwygjayqtwpw";
  process.env.E2E_SUPABASE_URL = "https://qordupvhbwygjayqtwpw.supabase.co";
}

describe("mutable E2E safety boundary", () => {
  it("accepts the approved QA app/backend pair", () => {
    qaEnv();
    expect(() => assertMutableE2ETarget("booking")).not.toThrow();
  });

  it.each(["https://dz23barber.com.br", "https://www.dz23barber.com.br/login"])(
    "always refuses a production app host: %s",
    (url) => {
      qaEnv();
      process.env.E2E_BASE_URL = url;
      expect(() => assertMutableE2ETarget("booking")).toThrow(/production Barber host/);
    },
  );

  it("refuses the production Supabase project behind a loopback app", () => {
    qaEnv();
    process.env.E2E_SUPABASE_PROJECT_REF = "ldenvqayxdgxkiawcgqu";
    process.env.E2E_SUPABASE_URL = "https://ldenvqayxdgxkiawcgqu.supabase.co";
    expect(() => assertMutableE2ETarget("booking")).toThrow(/production Supabase project/);
  });

  it("fails closed when the mutation target is not explicit", () => {
    qaEnv();
    delete process.env.E2E_MUTATION_TARGET;
    expect(() => assertMutableE2ETarget("booking")).toThrow(/E2E_MUTATION_TARGET is required/);
  });

  it("fails closed when the backend URL is not explicit", () => {
    qaEnv();
    delete process.env.E2E_SUPABASE_URL;
    expect(() => assertMutableE2ETarget("booking")).toThrow(/E2E_SUPABASE_URL is required/);
  });

  it("requires secrets/configuration instead of supplying a fallback", () => {
    delete process.env.E2E_PASSWORD;
    expect(() => requireE2EEnv("E2E_PASSWORD")).toThrow(/E2E_PASSWORD is required/);
  });
});
