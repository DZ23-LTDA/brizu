import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), email: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.email }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { avisarGestaoDasSaidas, montarAvisoDeSaida } from "@/lib/lgpd/avisos-de-saida.server";

const aviso = {
  pedido_id: "ped-1",
  shop_id: "loja-1",
  momento: "entrada" as const,
  loja: "Studio Prova",
  quem: "Ana <b>Prova</b>",
  ate: "16/01/2027",
  user_id: "u-dona",
  para: "dona@teste.invalid",
};
const DOIS = [aviso, { ...aviso, user_id: "u-socia", para: "socia@teste.invalid" }];
const fechados = () => m.rpc.mock.calls.filter(([n]) => n === "brizu_aviso_de_saida_enviado");

beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockImplementation((nome: string) =>
    Promise.resolve({ data: nome === "brizu_pegar_avisos_de_saida" ? DOIS : null, error: null }),
  );
  m.email.mockResolvedValue({ ok: true });
});

describe("e-mail à dona e à sócia sobre quem pediu para sair", () => {
  it("diz quem, até quando e onde ver, com o nome escapado no HTML", () => {
    const carta = montarAvisoDeSaida(aviso);
    expect(carta.text).toContain("até 16/01/2027");
    // o Hoje deste estabelecimento, também para quem ainda vai entrar
    expect(carta.text).toContain("/escolher-contexto?loja=loja-1&tela=hoje");
    expect(carta.html).not.toContain("<b>Prova</b>");
    expect(montarAvisoDeSaida({ ...aviso, momento: "perto_do_fim" }).text).toContain(
      "O prazo para remanejar termina em 16/01/2027",
    );
  });

  it("um e-mail por pessoa, sem uma ver o endereço da outra, e cada aviso fecha", async () => {
    await expect(avisarGestaoDasSaidas()).resolves.toEqual({ enviados: 2, falhas: 0 });
    expect(m.email.mock.calls.map(([e]) => e.to)).toEqual(DOIS.map((a) => a.para));
    expect(new Set(m.email.mock.calls.map(([e]) => e.chaveDeIdempotencia)).size).toBe(2);
    expect(fechados()).toHaveLength(2);
  });

  it("valor a devolver: quanto e a quantos clientes, sem dizer quem são; nova falha é outro aviso", async () => {
    const devolucao = {
      pedido_id: "ped-1",
      shop_id: "loja-1",
      loja: "Studio Prova",
      user_id: "u-dona",
      para: "dona@teste.invalid",
      momento: "devolucao" as const,
      clientes: 1,
      valor_cents: 2000,
      desde: 10,
    };
    const umCliente = montarAvisoDeSaida(devolucao).text.replace(/\s/g, " ");
    expect(umCliente).toContain("o horário de um cliente foi cancelado");
    expect(umCliente).toContain("precisa devolver R$ 20,00. Abra a tela Hoje e faça a devolução");
    expect(montarAvisoDeSaida({ ...devolucao, clientes: 2 }).text).toContain(
      "os horários de 2 clientes",
    );
    m.rpc.mockResolvedValueOnce({ data: [devolucao, { ...devolucao, desde: 11 }], error: null });
    await avisarGestaoDasSaidas();
    expect(new Set(m.email.mock.calls.map(([e]) => e.chaveDeIdempotencia)).size).toBe(2);
  });

  it("um e-mail recusado: só o dele fica aberto, e quem já recebeu não recebe outra vez", async () => {
    m.email.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    await expect(avisarGestaoDasSaidas()).resolves.toEqual({ enviados: 1, falhas: 1 });
    expect(fechados().map(([, a]) => a._user_id)).toEqual(["u-dona"]);
  });
});
