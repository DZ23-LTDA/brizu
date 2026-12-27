import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { mascararTelefone, semTelefone } from "@/lib/comum/phone";

/*
 * O registro de envio da resposta da avaliação (review_notifications) é lido
 * pelos membros da loja. Ele nunca pode levar o número inteiro do cliente: nem
 * no destinatário, nem na resposta do provedor (que traz o número no
 * remoteJid), nem na mensagem de erro (decisão do orquestrador, 2026-12-02).
 * Roda o notifyReviewReply real; só o Supabase, o hub e o fetch são simulados.
 */

const REVIEW = "11111111-1111-4111-8111-111111111111";
const LOJA = "22222222-2222-4222-8222-222222222222";
const CLIENTE = "33333333-3333-4333-8333-333333333333";
const DONO = "44444444-4444-4444-8444-444444444444";
const DIGITOS = "5561987654321";

const m = vi.hoisted(() => ({
  admin: null as unknown,
  enviar: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
  requireSupabaseAuthOuSuporte: {},
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return m.admin;
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: m.enviar }));

import { notifyReviewReply } from "@/lib/clientes/review-notifications.functions";

type Linha = Record<string, unknown>;

function montar(telefoneDoPerfil: string) {
  const avaliacao = {
    id: REVIEW,
    shop_id: LOJA,
    user_id: CLIENTE,
    author_name: "Cliente",
    owner_reply: "Obrigado!",
    shops: { name: "Loja" },
  };
  const admin = makeSupabaseMock({
    shop_reviews: [avaliacao],
    profiles: [{ id: CLIENTE, phone: telefoneDoPerfil }],
    review_notifications: [],
  }) as unknown as Record<string, unknown> & { chamadas: Array<Linha> };
  admin.auth = { admin: { getUserById: async () => ({ data: { user: null } }) } };
  m.admin = admin;
  const usuario = makeSupabaseMock(
    { shop_reviews: [{ id: REVIEW, shop_id: LOJA }] },
    { rpc: { is_shop_owner: () => true } },
  );
  return { admin, contexto: { supabase: usuario, userId: DONO } };
}

function registros(admin: { chamadas: Array<Linha> }): Linha[] {
  return admin.chamadas
    .filter((c) => c.tabela === "review_notifications" && c.operacao === "insert")
    .flatMap((c) => (Array.isArray(c.dados) ? (c.dados as Linha[]) : [c.dados as Linha]));
}

function semNumeroInteiro(linhas: Linha[]) {
  const texto = JSON.stringify(linhas);
  expect(texto).not.toContain(DIGITOS);
  // nem o número sem o 55 (DDD + assinante)
  expect(texto).not.toContain(DIGITOS.slice(2));
}

describe("registro da resposta da avaliação sem o número inteiro", () => {
  beforeEach(() => {
    m.enviar.mockReset();
  });

  it("envio que deu certo: destinatário mascarado e sem a resposta do provedor", async () => {
    // o provedor devolve o número no remoteJid; nada disso pode ir para o registro
    m.enviar.mockResolvedValue({
      id: `msg-${DIGITOS}`,
      status: "PENDING",
      key: { remoteJid: `${DIGITOS}@s.whatsapp.net` },
    });
    const { admin, contexto } = montar("(61) 98765-4321");

    const r = await notifyReviewReply({ data: { reviewId: REVIEW }, context: contexto } as never);

    expect(r).toEqual({ whatsapp: "sent", email: "skipped" });
    expect(m.enviar).toHaveBeenCalledWith(expect.objectContaining({ to: DIGITOS }));
    const linhas = registros(admin);
    const whatsapp = linhas.find((l) => l.channel === "whatsapp")!;
    expect(whatsapp.status).toBe("sent");
    expect(whatsapp.recipient).toBe("+55 61 •••••-4321");
    expect(whatsapp.payload).toEqual({ aceito: true });
    semNumeroInteiro(linhas);
  });

  it.each([
    "+55 61 98765-4321",
    "55 (61) 98765-4321",
    "(61) 98765-4321",
    "61 98765 4321",
    "+55-61-9-8765-4321",
    "98765-4321",
    "https://api.exemplo/chat/5561987654321@s.whatsapp.net",
    "55/61/98765/4321",
    "005561987654321",
    "061 98765-4321",
    "55_61_98765_4321",
    "+55:61:98765:4321",
    "%2B5561987654321",
    "id9935561987654321",
    '{"jid":"5561987654321"}',
  ])("erro com o número escrito como %s não chega ao registro", async (escrito) => {
    m.enviar.mockRejectedValue(new Error(`provedor recusou ${escrito}: não está no WhatsApp`));
    const { admin, contexto } = montar(DIGITOS);

    await notifyReviewReply({ data: { reviewId: REVIEW }, context: contexto } as never);

    const linhas = registros(admin);
    const whatsapp = linhas.find((l) => l.channel === "whatsapp")!;
    expect(whatsapp.reason).toContain("+55 61 •••••-4321");
    expect(whatsapp.reason).toContain("não está no WhatsApp");
    // nenhum resto do assinante: nem 8765-4321 com qualquer separação
    expect(String(whatsapp.reason).replace(/\D/g, "")).not.toMatch(/87654321/);
    semNumeroInteiro(linhas);
  });

  it("envio que falhou: destinatário mascarado e o número tirado do erro", async () => {
    m.enviar.mockRejectedValue(
      new Error(`provedor recusou ${DIGITOS}@s.whatsapp.net (número ${DIGITOS.slice(2)})`),
    );
    const { admin, contexto } = montar(DIGITOS);

    const r = await notifyReviewReply({ data: { reviewId: REVIEW }, context: contexto } as never);

    expect(r.whatsapp).toBe("failed");
    const linhas = registros(admin);
    const whatsapp = linhas.find((l) => l.channel === "whatsapp")!;
    expect(whatsapp.recipient).toBe("+55 61 •••••-4321");
    expect(whatsapp.reason).toContain("+55 61 •••••-4321");
    semNumeroInteiro(linhas);
  });

  it("telefone fixo (8 dígitos depois do DDD) também sai mascarado", async () => {
    m.enviar.mockResolvedValue({ ok: true });
    const { admin, contexto } = montar("6133334444");

    await notifyReviewReply({ data: { reviewId: REVIEW }, context: contexto } as never);

    const texto = JSON.stringify(registros(admin));
    expect(texto).toContain("+55 61 ••••-4444");
    expect(texto).not.toContain("556133334444");
    expect(texto).not.toContain("6133334444");
  });
});

describe("mascararTelefone e semTelefone", () => {
  it("mostra só DDI, DDD e os 4 últimos", () => {
    expect(mascararTelefone("5561987654321")).toBe("+55 61 •••••-4321");
    expect(mascararTelefone("556133334444")).toBe("+55 61 ••••-4444");
    expect(mascararTelefone("+1 415 555 0100")).toBe("••••-0100");
    expect(mascararTelefone("61987654321")).toBe("+55 61 •••••-4321");
    expect(mascararTelefone(null)).toBe("");
  });

  it("tira o número do texto, com e sem o 55", () => {
    expect(semTelefone("erro 5561987654321 e 61987654321", "5561987654321")).toBe(
      "erro +55 61 •••••-4321 e +55 61 •••••-4321",
    );
    expect(semTelefone("sem número", "5561987654321")).toBe("sem número");
    // outro número com os mesmos 4 últimos não é tocado
    expect(semTelefone("outro 11912344321", "5561987654321")).toBe("outro 11912344321");
  });
});
