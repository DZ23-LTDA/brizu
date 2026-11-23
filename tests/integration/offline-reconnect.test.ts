/**
 * DZ23 Realtime Orchestration — Offline/Reconnect Version Protection Tests
 *
 * Tests: RECONNECT_STALE_VERSION, stale version detection, conflict response.
 */

import { describe, it, expect, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const mockFixtures = {
  appointments: [
    { id: "appt-001", version: 3, status: "confirmed", updated_at: new Date().toISOString() },
  ],
};

const sb = makeSupabaseMock(mockFixtures);
vi.doMock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: sb }));

describe("Offline/Reconnect Version Protection", () => {
  it("conflictResponse: returns STALE_VERSION with expected and actual version", async () => {
    const { conflictResponse } = await import("@/lib/realtime/offline-reconnect.server");

    const response = conflictResponse(1, 3);

    expect(response.ok).toBe(false);
    expect(response.error).toBe("STALE_VERSION");
    expect(response.expected_version).toBe(1);
    expect(response.actual_version).toBe(3);
    expect(response.detail).toContain("expected 1");
    expect(response.detail).toContain("got 3");
  });

  it("STALE_VERSION_PROTECTION: client with stale version gets typed error", async () => {
    const { validateVersion } = await import("@/lib/realtime/offline-reconnect.server");

    // Client thinks version is 1, but DB has version 3
    const result = await validateVersion("appt-001", 1);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("STALE_VERSION");
      if (result.error === "STALE_VERSION") {
        expect(result.expected).toBe(1);
        expect(result.actual).toBe(3);
      }
    }
  });

  it("Batch validation: checks multiple appointments", async () => {
    const { batchValidateVersions } = await import("@/lib/realtime/offline-reconnect.server");

    const results = await batchValidateVersions([
      { appointmentId: "appt-001", expectedVersion: 1 },
      { appointmentId: "appt-002", expectedVersion: 1 },
    ]);

    expect(results.length).toBe(2);
    // appt-001 exists with version 3, expected 1 → STALE_VERSION
    expect(results[0].result.ok).toBe(false);
    // appt-002 doesn't exist → NOT_FOUND
    expect(results[1].result.ok).toBe(false);
  });

  it("CROSS_TENANT: validateVersion with shop_id filter returns NOT_FOUND for wrong tenant", async () => {
    const { validateVersion } = await import("@/lib/realtime/offline-reconnect.server");

    // When shopId is provided, the query filters by shop_id.
    // appt-001 in the mock doesn't have a shop_id field, so filtering by a shop_id
    // should return NOT_FOUND (the mock's .eq() filter excludes it).
    const result = await validateVersion("appt-001", 3, "shop-tenant-A");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("NOT_FOUND");
    }
  });
});
