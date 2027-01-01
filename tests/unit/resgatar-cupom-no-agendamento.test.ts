import { describe, expect, it, vi, beforeEach } from "vitest";

const banco = vi.hoisted(() => ({
  resposta: { data: null as unknown, error: null as unknown },
  lanca: false,
  chamadas: [] as Array<[string, unknown]>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (nome: string, args: unknown) => {
      banco.chamadas.push([nome, args]);
      return banco.lanca ? Promise.reject(new Error("rede")) : Promise.resolve(banco.resposta);
    },
  },
}));

const { resgatarCupomNoAgendamento } =
  await import("@/lib/financeiro/resgatar-cupom-no-agendamento");

beforeEach(() => {
  banco.resposta = { data: null, error: null };
  banco.lanca = false;
  banco.chamadas = [];
});

describe("resgatarCupomNoAgendamento", () => {
  it("chama a RPC com o atendimento e o código", async () => {
    banco.resposta = {
      data: [{ ok: true, discount_cents: 1000, price: 90, reason: null }],
      error: null,
    };
    await resgatarCupomNoAgendamento("ag-1", "BRIZU10");
    expect(banco.chamadas[0]?.[0]).toBe("brizu_resgatar_cupom_no_agendamento");
    expect(banco.chamadas[0]?.[1]).toEqual({ _appointment_id: "ag-1", _code: "BRIZU10" });
  });

  it("aplicado: ok true, desconto e preço líquido, mensagem de sucesso", async () => {
    banco.resposta = {
      data: [{ ok: true, discount_cents: 3000, price: 70, reason: null }],
      error: null,
    };
    const r = await resgatarCupomNoAgendamento("ag-1", "X");
    expect(r.ok).toBe(true);
    expect(r.descontoCents).toBe(3000);
    expect(r.preco).toBe(70);
    expect(r.motivo).toBeNull();
    expect(r.mensagem).toMatch(/aplicado/i);
  });

  it("já resgatado neste agendamento: ok, mas com mensagem própria", async () => {
    banco.resposta = {
      data: [
        { ok: true, discount_cents: 2000, price: 80, reason: "ja_resgatado_neste_agendamento" },
      ],
      error: null,
    };
    const r = await resgatarCupomNoAgendamento("ag-1", "X");
    expect(r.ok).toBe(true);
    expect(r.mensagem).toMatch(/já aplicado/i);
  });

  it.each([
    ["nao_encontrado", /não encontrado/i],
    ["inativo", /desativado/i],
    ["expirado", /venceu/i],
    ["limite_atingido", /limite/i],
    ["desconto_atual_maior", /já tem é maior/i],
  ])("motivo %s vira mensagem clara", async (reason, re) => {
    banco.resposta = { data: [{ ok: false, discount_cents: 0, price: 120, reason }], error: null };
    const r = await resgatarCupomNoAgendamento("ag-1", "X");
    expect(r.ok).toBe(false);
    expect(r.motivo).toBe(reason);
    expect(r.mensagem).toMatch(re);
  });

  it("motivo desconhecido: mensagem genérica, sem quebrar", async () => {
    banco.resposta = {
      data: [{ ok: false, discount_cents: 0, price: 120, reason: "coisa_nova" }],
      error: null,
    };
    const r = await resgatarCupomNoAgendamento("ag-1", "X");
    expect(r.ok).toBe(false);
    expect(r.mensagem).toMatch(/não foi possível aplicar/i);
  });

  it("erro do banco: propaga (o chamador decide a mensagem)", async () => {
    banco.resposta = { data: null, error: { message: "boom" } };
    await expect(resgatarCupomNoAgendamento("ag-1", "X")).rejects.toBeTruthy();
  });

  it("falha de rede: propaga", async () => {
    banco.lanca = true;
    await expect(resgatarCupomNoAgendamento("ag-1", "X")).rejects.toThrow(/rede/);
  });

  it("resposta vazia (sem linha): falha de validação", async () => {
    banco.resposta = { data: [], error: null };
    await expect(resgatarCupomNoAgendamento("ag-1", "X")).rejects.toBeTruthy();
  });
});
