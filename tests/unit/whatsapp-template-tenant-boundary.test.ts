import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve("src/routes/_authenticated/admin/whatsapp-templates.tsx"),
  "utf8",
);

describe("WhatsApp template tenant defense-in-depth", () => {
  it.each(["whatsapp_templates", "whatsapp_auto_replies"])(
    "scopes update and delete of %s by id and shop_id",
    (table) => {
      const escapedTable = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(source).toMatch(
        new RegExp(
          `from\\("${escapedTable}"\\)\\s*\\.update\\([\\s\\S]*?\\.eq\\("id", id\\)\\s*\\.eq\\("shop_id", shopId\\)`,
        ),
      );
      expect(source).toMatch(
        new RegExp(
          `from\\("${escapedTable}"\\)\\s*\\.delete\\(\\)\\s*\\.eq\\("id", id\\)\\s*\\.eq\\("shop_id", shopId\\)`,
        ),
      );
    },
  );
});
