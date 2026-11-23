import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261009100000_shared_sofia_dispatch_outbox.sql"),
  "utf8",
);

describe("shared Sofia dispatch outbox migration", () => {
  it("amarra a fila à mensagem, conversa e tenant e bloqueia acesso direto", () => {
    expect(migration).toContain("FOREIGN KEY (message_id, conversation_id, shop_id)");
    expect(migration).toContain(
      "REFERENCES public.whatsapp_messages (id, conversation_id, shop_id)",
    );
    expect(migration).toContain(
      "ALTER TABLE public.sofia_dispatch_outbox FORCE ROW LEVEL SECURITY",
    );
    expect(migration).toMatch(
      /REVOKE ALL ON TABLE public\.sofia_dispatch_outbox\s+FROM PUBLIC, anon, authenticated, service_role/,
    );
  });

  it("exige service_role nas quatro RPCs e concede execução somente a ela", () => {
    expect(migration.match(/coalesce\(auth\.role\(\), ''\) <> 'service_role'/g)).toHaveLength(4);
    expect(migration.match(/TO service_role;/g)).toHaveLength(4);
    expect(migration).toContain("persist_whatsapp_message_with_sofia_outbox");
    expect(migration).toContain("claim_sofia_dispatch_outbox");
    expect(migration).toContain("complete_sofia_dispatch_outbox");
    expect(migration).toContain("fail_sofia_dispatch_outbox");
  });

  it("preserva idempotência tenant-scoped e lease para retries", () => {
    expect(migration).toContain("ON public.sofia_dispatch_outbox (shop_id, idempotency_key)");
    expect(migration).toContain("ON CONFLICT (shop_id, idempotency_key) DO NOTHING");
    expect(migration).toContain("FOR UPDATE SKIP LOCKED");
    expect(migration).toContain("AND lock_token = p_lock_token");
    expect(migration).toContain("interval '5 minutes'");
  });
});
