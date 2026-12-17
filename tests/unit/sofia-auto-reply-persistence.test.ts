import { describe, expect, it } from "vitest";

import { assertAutoReplyPersistence } from "@/lib/sofia/sofia-barber.functions";

const shopId = "00000000-0000-0000-0000-000000000001";

describe("Sofia auto-reply persistence contract", () => {
  it("accepts only the requested shop and value confirmed by the update", () => {
    expect(() =>
      assertAutoReplyPersistence(
        { data: { id: shopId, ai_auto_reply_enabled: true }, error: null },
        shopId,
        true,
      ),
    ).not.toThrow();
  });

  it.each([
    { data: null, error: null, label: "zero rows" },
    {
      data: { id: "00000000-0000-0000-0000-000000000002", ai_auto_reply_enabled: true },
      error: null,
      label: "wrong shop",
    },
    { data: { id: shopId, ai_auto_reply_enabled: false }, error: null, label: "wrong value" },
    { data: null, error: { message: "database unavailable" }, label: "database error" },
  ])("fails closed for $label", ({ data, error }) => {
    expect(() => assertAutoReplyPersistence({ data, error }, shopId, true)).toThrow(
      error ? "sofia_auto_reply_update_failed" : "sofia_auto_reply_persistence_unconfirmed",
    );
  });
});
