/**
 * Envio dos lembretes de cobrança por COMPORTAMENTO (correção 11): roda
 * enviarLembretesCobranca com o banco simulado (mock único) e confere a
 * reserva, a marca de entregue e a revalidação da loja. Substitui as
 * asserções de texto sobre lembretes-cobranca.server.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  email: vi.fn(),
  push: vi.fn(),
  donoEmail: "dono@exemplo.test" as string | null,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/email/send.server", () => ({
  sendEmail: (...a: unknown[]) => estado.email(...a),
}));
vi.mock("@/lib/email/templates", () => ({
  renderTemplate: (_nome: string, dados: { message: string }) => ({ html: dados.message }),
}));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: (...a: unknown[]) => estado.push(...a),
}));

import {
  enviarLembretesCobranca,
  RESERVA_EXPIRA_MS,
} from "@/lib/financeiro/billing/lembretes-cobranca.server";

const AGORA = new Date("2026-12-10T18:00:00Z"); // 1º dia de atraso de quem venceu 10/12 12:00
const VENCE = "2026-12-10T12:00:00.000Z";
const LOJA = { id: "loja-1", name: "Studio X", owner_id: "dono-1", plan: "pro" };
const CHAVE = ["shop_id", "tipo", "vencimento"];

type Lembrete = {
  shop_id: string;
  tipo: string;
  vencimento: string;
  reservado_em: string;
  entregue?: boolean;
  canais?: string[];
};

function montar(lembretes: Lembrete[] = [], loja: Record<string, unknown> = {}) {
  const sb = makeSupabaseMock(
    {
      shops: [{ ...LOJA, plan_status: "past_due", plan_expires_at: VENCE, ...loja }],
      brizu_lembretes_cobranca: lembretes.map((l) => ({ entregue: false, ...l })),
    },
    {
      gravar: true,
      unicas: { brizu_lembretes_cobranca: CHAVE },
      padroes: { brizu_lembretes_cobranca: { entregue: false } },
    },
  );
  estado.sb = Object.assign(sb, {
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: estado.donoEmail ? { email: estado.donoEmail } : null },
        }),
      },
    },
  });
  return sb;
}
const lembretes = () =>
  (estado.sb!.tabelas.brizu_lembretes_cobranca ?? []) as unknown as Lembrete[];

beforeEach(() => {
  // relógio da máquina = o "agora" da rotina: reservas e prazos derivam de AGORA
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  estado.donoEmail = "dono@exemplo.test";
  estado.email.mockReset().mockResolvedValue({ ok: true });
  estado.push.mockReset().mockResolvedValue({ sent: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("lembretes de cobrança: reserva e entrega", () => {
  it("a reserva é retomável depois de 15 minutos (prazo decidido)", () => {
    expect(RESERVA_EXPIRA_MS).toBe(15 * 60 * 1000);
  });

  it("loja renovou e outra execução retomou a reserva: a reserva dela não é apagada", async () => {
    const sb = montar();
    const from = sb.from;
    let leiturasDeLoja = 0;
    let lembretesChamados = 0;
    sb.from = (tabela: string) => {
      if (tabela === "shops" && ++leiturasDeLoja === 2) {
        (sb.tabelas.shops![0] as Record<string, unknown>).plan_expires_at =
          "2027-01-10T12:00:00.000Z";
      }
      // 2ª chamada à tabela de lembretes = a liberação; antes dela, B retoma
      if (tabela === "brizu_lembretes_cobranca" && ++lembretesChamados === 2) {
        lembretes()[0]!.reservado_em = "2099-01-01T00:00:00.000Z";
      }
      return from(tabela);
    };
    await enviarLembretesCobranca(AGORA);
    expect(lembretes()).toEqual([
      expect.objectContaining({ reservado_em: "2099-01-01T00:00:00.000Z", entregue: false }),
    ]);
  });

  it("nenhum canal e outra execução retomou a reserva: a reserva dela não é apagada", async () => {
    estado.email.mockImplementation(async () => {
      lembretes()[0]!.reservado_em = "2099-01-01T00:00:00.000Z";
      return { ok: false };
    });
    montar();
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.semCanal).toBe(1);
    expect(lembretes()).toEqual([
      expect.objectContaining({ reservado_em: "2099-01-01T00:00:00.000Z", entregue: false }),
    ]);
  });

  it("reserva, envia e marca como entregue com os canais usados", async () => {
    montar();
    const r = await enviarLembretesCobranca(AGORA);
    expect(r).toMatchObject({ verificadas: 1, enviados: 1, falhas: 0, semCanal: 0 });
    expect(estado.email).toHaveBeenCalledTimes(1);
    expect(estado.email.mock.calls[0]?.[0]).toMatchObject({
      to: "dono@exemplo.test",
      tags: [{ name: "tipo", value: "atrasado_dia_1" }],
    });
    expect(lembretes()).toEqual([
      expect.objectContaining({ tipo: "atrasado_dia_1", entregue: true, canais: ["email"] }),
    ]);
  });

  it("lembrete já entregue não é enviado de novo", async () => {
    montar([
      {
        shop_id: LOJA.id,
        tipo: "atrasado_dia_1",
        vencimento: VENCE,
        // reserva velha: mesmo passível de retomada, entregue não volta a sair
        reservado_em: "2020-01-01T00:00:00.000Z",
        entregue: true,
      },
    ]);
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(0);
    expect(estado.email).not.toHaveBeenCalled();
  });

  it("reserva velha não entregue (execução que caiu no meio) é retomada e entregue", async () => {
    const velha = new Date(AGORA.getTime() - RESERVA_EXPIRA_MS - 60_000).toISOString();
    montar([{ shop_id: LOJA.id, tipo: "atrasado_dia_1", vencimento: VENCE, reservado_em: velha }]);
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(1);
    expect(lembretes()[0]).toMatchObject({ entregue: true });
    expect(lembretes()[0]!.reservado_em).not.toBe(velha);
  });

  it("reserva recente de outra execução (em andamento) não é tocada", async () => {
    const recente = new Date(AGORA.getTime() - 60_000).toISOString();
    montar([
      { shop_id: LOJA.id, tipo: "atrasado_dia_1", vencimento: VENCE, reservado_em: recente },
    ]);
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(0);
    expect(estado.email).not.toHaveBeenCalled();
    expect(lembretes()[0]).toMatchObject({ reservado_em: recente, entregue: false });
  });

  it("loja renovou entre a consulta e o envio: não avisa e solta a própria reserva", async () => {
    const sb = montar();
    // a renovação acontece depois da consulta e da reserva, antes da revalidação
    // (2ª leitura de shops)
    const from = sb.from;
    let leiturasDeLoja = 0;
    sb.from = (tabela: string) => {
      if (tabela === "shops" && ++leiturasDeLoja === 2) {
        (sb.tabelas.shops![0] as Record<string, unknown>).plan_expires_at =
          "2027-01-10T12:00:00.000Z";
      }
      return from(tabela);
    };
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(0);
    expect(estado.email).not.toHaveBeenCalled();
    expect(lembretes()).toEqual([]);
  });

  it("nenhum canal entregou: a reserva é solta para a próxima execução tentar", async () => {
    estado.donoEmail = null;
    montar();
    const r = await enviarLembretesCobranca(AGORA);
    expect(r).toMatchObject({ enviados: 0, semCanal: 1, falhas: 0 });
    expect(lembretes()).toEqual([]);
  });

  it("o push não pede pagamento nem abre os planos", async () => {
    for (const vence of [VENCE, "2026-12-12T12:00:00.000Z", "2026-12-08T12:00:00.000Z"]) {
      montar([], { plan_expires_at: vence });
      await enviarLembretesCobranca(AGORA);
    }
    expect(estado.push).toHaveBeenCalledTimes(3);
    for (const [, aviso] of estado.push.mock.calls) {
      expect(aviso.url).toBe("/escolher-contexto?loja=loja-1&tela=assinaturas");
      expect(`${aviso.title} ${aviso.body}`).not.toMatch(/garanta|regularize|pague|planos/i);
    }
  });

  it("push conta como canal quando o e-mail falha", async () => {
    estado.email.mockResolvedValue({ ok: false });
    estado.push.mockResolvedValue({ sent: 1 });
    montar();
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(1);
    expect(lembretes()[0]).toMatchObject({ entregue: true, canais: ["push"] });
  });

  it("outra execução retomou a reserva durante o envio: a marca dela não é sobrescrita", async () => {
    montar();
    estado.email.mockImplementation(async () => {
      // enquanto este envio terminava, outra execução retomou a reserva
      lembretes()[0]!.reservado_em = "2099-01-01T00:00:00.000Z";
      return { ok: true };
    });
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.enviados).toBe(0);
    expect(lembretes()[0]).toMatchObject({ entregue: false });
  });

  it("loja fora da janela (vencimento longe) não recebe lembrete", async () => {
    montar([], { plan_expires_at: "2027-03-01T12:00:00.000Z" });
    const r = await enviarLembretesCobranca(AGORA);
    expect(r.verificadas).toBe(0);
    expect(estado.email).not.toHaveBeenCalled();
  });
});
