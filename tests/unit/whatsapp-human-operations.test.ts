import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { funcao, SCHEMA_INICIAL } from "../support/schema-brizu";

const root = resolve(process.cwd());
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/*
 * O comportamento do código TypeScript tem teste próprio (correção 11):
 *   - inbox → outbox → recibo do provedor: tests/unit/whatsapp-resposta-humana.test.ts
 *   - central (status vivo, segredos, troca de provedor): tests/unit/whatsapp-hub-comportamento.test.ts
 *   - Evolution (status, logout, rota de desconexão, histórico, reset da plataforma):
 *     tests/unit/evolution-operacoes-comportamento.test.ts
 *   - webhook connection.update sem gravar status: tests/integration/evolution-webhook-async.test.ts
 * Aqui ficam só as regras que vivem no BANCO (funções SQL, só prováveis lendo
 * o schema ou executando-o) e, como pendência, as das telas.
 */
describe("WhatsApp human operations: regras do banco", () => {
  // Antes: texto das migrações legadas 20261009190100 e 20261009230000; agora o estado
  // final do banco do Brizu (formato pg_dump: CREATE FUNCTION, sem OR REPLACE).
  const migration = SCHEMA_INICIAL;

  it("persists a queued reply and its outbox event atomically and idempotently", () => {
    expect(migration).toContain("CREATE FUNCTION public.enqueue_whatsapp_reply(");
    expect(migration).toMatch(/INSERT INTO public\.whatsapp_messages[\s\S]*?'queued'/);
    expect(migration).toMatch(/INSERT INTO public\.domain_events[\s\S]*?WHATSAPP_REPLY_REQUESTED/);
    expect(migration).toMatch(/INSERT INTO public\.outbox_events[\s\S]*?'whatsapp'/);
    expect(migration).toContain("ON CONFLICT (id) DO NOTHING");
  });

  it("requires the current staff member to own the human conversation before sending", () => {
    expect(migration).toContain("public.is_shop_staff(_conversation.shop_id, _uid)");
    expect(migration).toContain("_conversation.pipeline_status <> 'human_active'");
    expect(migration).toContain("_conversation.assigned_to IS DISTINCT FROM _uid");
  });

  it("serializes handoff and refuses to steal a conversation from another attendant", () => {
    expect(migration.match(/FOR UPDATE;/g)?.length).toBeGreaterThanOrEqual(3);
    expect(migration).toContain("conversation already assigned");
    expect(migration).toContain("conversation is assigned to another user");
  });

  it("switching provider updates the shop and the audit log in one function", () => {
    expect(migration).toContain("CREATE FUNCTION public.switch_whatsapp_provider(");
    expect(migration).toMatch(
      /UPDATE public\.shops[\s\S]*?INSERT INTO public\.whatsapp_audit_logs/,
    );
    expect(migration).toContain("p.secret_refs ->> 'access_token'");
  });

  it("provider switching no longer writes Evolution status outside the fence", () => {
    const switchBlock = funcao("public.switch_whatsapp_provider");
    expect(switchBlock).toContain("SET active_whatsapp_provider = _provider");
    expect(switchBlock).not.toContain("whatsapp_status");
  });
});

/*
 * PENDENTE da correção 11: regras de TELA. Prová-las por comportamento pede um
 * teste de DOM da página de atendimento, da central de alertas e do painel da
 * plataforma (roteador, sessão e consultas simulados) — fica como próximo passo.
 */
describe("pendente: telas do atendimento (texto)", () => {
  it("uses assignment ownership for Mine and Queue filters and links human alerts directly", () => {
    const page = read("src/routes/_authenticated/admin/atendimento.tsx");
    const alerts = read("src/components/human-alert-center.tsx");
    expect(page).toContain("c.assigned_to === user.id");
    expect(page).toContain("!c.assigned_to");
    expect(page).toContain(
      "validateSearch: z.object({ conversation: z.string().uuid().optional() })",
    );
    expect(alerts).toContain("search={{ conversation: p.id }}");
  });

  it("the platform page never sends a WhatsApp status", () => {
    const platformPage = read("src/routes/_authenticated/platform.whatsapp.tsx");
    expect(platformPage).not.toContain('status: "connected"');
    expect(platformPage).not.toContain('status: "disconnected"');
  });
});
