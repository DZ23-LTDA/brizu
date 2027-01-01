import { describe, expect, it } from "vitest";

import { funcao, migracao, permissoes, SCHEMA_INICIAL } from "../support/schema-brizu";

// Antes: conferia o texto da migração legada 20261009100000_shared_sofia_dispatch_outbox.
// Agora: confere as mesmas regras no estado final do banco do Brizu (formato pg_dump).
const RPCS = [
  "persist_whatsapp_message_with_sofia_outbox",
  "claim_sofia_dispatch_outbox",
  "complete_sofia_dispatch_outbox",
  "fail_sofia_dispatch_outbox",
] as const;

describe("shared Sofia dispatch outbox migration", () => {
  it("amarra a fila à mensagem, conversa e tenant e bloqueia acesso direto", () => {
    expect(SCHEMA_INICIAL).toContain(
      "FOREIGN KEY (message_id, conversation_id, shop_id) REFERENCES public.whatsapp_messages(id, conversation_id, shop_id)",
    );
    expect(SCHEMA_INICIAL).toContain(
      "ALTER TABLE ONLY public.sofia_dispatch_outbox FORCE ROW LEVEL SECURITY;",
    );
    // Na produção o navegador ainda tinha SELECT/INSERT/UPDATE/DELETE nesta tabela (sem
    // política, então o RLS negava tudo). A migração do Brizu tira essa segunda camada.
    expect(migracao("20261124000200_brizu_tabelas_internas_so_servidor.sql")).toContain(
      "'sofia_dispatch_outbox'",
    );
    expect(permissoes("ON TABLE public.sofia_dispatch_outbox TO anon")).toEqual([]);
  });

  it("exige service_role nas quatro RPCs e concede execução somente a ela", () => {
    for (const rpc of RPCS) {
      const corpo = funcao(`public.${rpc}`);
      expect(corpo.match(/coalesce\(auth\.role\(\), ''\) <> 'service_role'/g), rpc).toHaveLength(1);
      const acessos = permissoes(`FUNCTION public.${rpc}(`);
      expect(acessos[0], rpc).toMatch(/^REVOKE ALL ON FUNCTION .* FROM PUBLIC;$/);
      expect(acessos.slice(1), rpc).toEqual([expect.stringMatching(/ TO service_role;$/)]);
    }
  });

  it("preserva idempotência tenant-scoped e lease para retries", () => {
    expect(SCHEMA_INICIAL).toContain(
      "CREATE UNIQUE INDEX sofia_dispatch_outbox_shop_idempotency_uniq ON public.sofia_dispatch_outbox USING btree (shop_id, idempotency_key);",
    );
    expect(SCHEMA_INICIAL).toContain("ON CONFLICT (shop_id, idempotency_key) DO NOTHING");
    expect(SCHEMA_INICIAL).toContain("FOR UPDATE SKIP LOCKED");
    expect(SCHEMA_INICIAL).toContain("AND lock_token = p_lock_token");
    expect(SCHEMA_INICIAL).toContain("interval '5 minutes'");
  });
});
