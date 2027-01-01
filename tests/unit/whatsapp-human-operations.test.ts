import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { buscaDoAtendimento } from "@/lib/comum/buscas-das-rotas";
import { funcao } from "../support/schema-brizu";

const root = resolve(process.cwd());
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/*
 * O comportamento do código TypeScript tem teste próprio (correção 11):
 *   - inbox → outbox → recibo do provedor: tests/unit/whatsapp-resposta-humana.test.ts
 *   - central (status vivo, segredos, troca de provedor): tests/unit/whatsapp-hub-comportamento.test.ts
 *   - Evolution (status, logout, rota de desconexão, histórico, reset da plataforma):
 *     tests/unit/evolution-operacoes-comportamento.test.ts
 *   - webhook connection.update sem gravar status: tests/integration/evolution-webhook-async.test.ts
 * As regras que vivem no BANCO são provadas EXECUTANDO as funções em
 * tests/sql/whatsapp-atendimento-comportamento.sql (npm run test:db-local):
 *   - enqueue_whatsapp_reply: mensagem na fila + evento + outbox + log numa vez
 *     só, idempotente (mesma chave devolve o mesmo evento; outro texto é
 *     conflito), só para quem assumiu, é da equipe e está no atendimento humano;
 *   - assume_conversation / release_conversation: ninguém rouba nem solta a
 *     conversa de outro (o gerente pode soltar); sem sessão nada;
 *   - switch_whatsapp_provider: só a dona, Meta só com token e posse do número,
 *     troca e audita juntos, sem mexer no status da Evolution.
 * Aqui ficam as travas de linha (só uma corrida entre duas conexões provaria)
 * e, como pendência, o texto das telas.
 */
describe("WhatsApp human operations: travas (o que só uma corrida provaria)", () => {
  it.each([
    "public.enqueue_whatsapp_reply",
    "public.assume_conversation",
    "public.release_conversation",
  ])("%s trava a conversa (FOR UPDATE) antes de decidir", (nome) => {
    expect(funcao(nome)).toMatch(
      /FROM public\.whatsapp_conversations\s+WHERE id = _conversation_id\s+FOR UPDATE;/,
    );
  });
  it("switch_whatsapp_provider trava a loja (FOR UPDATE) antes de trocar", () => {
    expect(funcao("public.switch_whatsapp_provider")).toMatch(
      /FROM public\.shops WHERE id = _shop_id FOR UPDATE;/,
    );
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
    // "Meus" é o responsável e "Fila" é sem responsável, na consulta do servidor e
    // na atualização incremental (o comportamento: tests/unit/fila-de-conversas)
    const fila = read("src/lib/atendimento/fila-de-conversas.ts");
    expect(page).toContain("pessoa: user?.id");
    expect(fila).toContain('consulta.eq("assigned_to", aba.pessoa)');
    expect(fila).toContain('consulta.is("assigned_to", null)');
    expect(fila).toContain("return c.assigned_to === aba.pessoa;");
    expect(fila).toContain('if (aba.tipo === "fila") return !c.assigned_to;');
    // a rota valida a busca com o esquema comum (G6 item 9, O4: sem zod no bundle)
    expect(page).toContain("validateSearch: buscaDoAtendimento");
    expect(alerts).toContain("search={{ conversation: p.id }}");
  });

  it("a busca do atendimento aceita só ?conversation com UUID", () => {
    const uuid = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
    expect(buscaDoAtendimento.parse({ conversation: uuid })).toEqual({ conversation: uuid });
    expect(buscaDoAtendimento.parse({})).toEqual({});
    // chave desconhecida não passa adiante
    expect(buscaDoAtendimento.parse({ conversation: uuid, outra: "x" })).toEqual({
      conversation: uuid,
    });
    for (const invalido of ["xx", "../x", `${uuid}/../x`, 123, ["a"], null, ""]) {
      expect(() => buscaDoAtendimento.parse({ conversation: invalido })).toThrow();
    }
  });

  it("the platform page never sends a WhatsApp status", () => {
    const platformPage = read("src/routes/_authenticated/platform.whatsapp.tsx");
    expect(platformPage).not.toContain('status: "connected"');
    expect(platformPage).not.toContain('status: "disconnected"');
  });
});
