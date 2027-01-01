import { beforeEach, describe, expect, it, vi } from "vitest";

// Quem avisar é decisão do banco (tests/sql/fila-de-espera-continua.sql); aqui, o que vai na mensagem e o que falha.
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  ofertas: vi.fn(),
  bloqueado: vi.fn(),
  ficha: vi.fn(),
  enviar: vi.fn(),
  aConferir: [] as string[],
}));
vi.mock("@/lib/atendimento/ficha-a-conferir.server", () => ({
  fichasAConferir: async (ids: string[]) =>
    new Map(ids.filter((i) => m.aConferir.includes(i)).map((i) => [i, "2026-12-01T00:00:00Z"])),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/infra/public-url", () => ({ getPublicAppUrl: () => "https://exemplo.test" }));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({ sendText: m.enviar }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: m.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: m.ficha }) }) }),
  },
}));

import { oferecerVagaParaListaDeEspera } from "@/lib/lista-espera.server";

const VAGA = {
  shopId: "11111111-1111-4111-8111-111111111111",
  appointmentId: "22222222-2222-4222-8222-222222222222",
};
const oferta = (id: string, muda: Record<string, unknown> = {}) => ({
  espera_id: id,
  cliente: `cliente-${id}`,
  nome: "Ana",
  telefone: "61981000001",
  servico: null,
  inicio: "2026-12-01T13:00:00.000Z",
  fuso: "America/Sao_Paulo",
  slug: "studio-bela",
  reserva_online: true,
  ...muda,
});
const texto = (i = 0) => m.enviar.mock.calls[i]![0].text as string;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-28T12:00:00Z"), toFake: ["Date"] });
  m.ofertas.mockReset().mockResolvedValue({ data: [oferta("w1"), oferta("w2")], error: null });
  m.bloqueado.mockReset().mockResolvedValue({ data: false, error: null });
  m.ficha.mockReset().mockResolvedValue({ data: { archived_at: null }, error: null });
  m.rpc
    .mockReset()
    .mockImplementation((nome: string, args: unknown) =>
      nome === "brizu_numero_bloqueado" ? m.bloqueado(args) : m.ofertas(args),
    );
  m.aConferir = [];
  m.enviar.mockReset().mockResolvedValue({ status: "sent", id: "x" });
  return () => vi.useRealTimers();
});

describe("oferta da vaga para a lista de espera", () => {
  it("avisa quem o banco escolheu, uma mensagem por pessoa e vaga", async () => {
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 2, falhas: 0 });
    expect(m.rpc).toHaveBeenCalledWith("brizu_ofertas_da_vaga", {
      _shop_id: VAGA.shopId,
      _appointment_id: VAGA.appointmentId,
    });
    expect(m.enviar.mock.calls.map(([a]) => a.externalId)).toEqual([
      `waitlist:w1:${VAGA.appointmentId}`,
      `waitlist:w2:${VAGA.appointmentId}`,
    ]);
  });

  it("número bloqueado não recebe, e sem conferir o bloqueio não envia", async () => {
    m.bloqueado
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 0, falhas: 1 });
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("resposta vazia sobre o bloqueio não é 'liberado'", async () => {
    m.bloqueado.mockResolvedValue({ data: null, error: null });
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 0, falhas: 2 });
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("ficha arquivada na hora do envio não recebe; sem conferir, também não", async () => {
    m.ficha
      .mockResolvedValueOnce({ data: { archived_at: "2026-11-28T11:59:00Z" }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "rede" } });
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 0, falhas: 1 });
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("a mensagem leva o link no dia da vaga e diz que é de quem reservar primeiro", async () => {
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(texto()).toContain("em 01/12, 10:00.");
    expect(texto()).toContain("https://exemplo.test/agendar/studio-bela?data=2026-12-01");
    expect(texto()).toContain("a vaga é de quem reservar primeiro");
    expect(texto()).toContain("você continua na lista de espera");
  });

  it("número parado: a oferta sai sem o nome e sem o serviço; os demais seguem com os dois", async () => {
    m.aConferir = ["cliente-w1"];
    m.ofertas.mockResolvedValue({
      data: [
        oferta("w1", { servico: "Consulta" }),
        oferta("w2", { nome: "Bia", servico: "Consulta" }),
      ],
      error: null,
    });
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(texto(0)).not.toMatch(/Ana|Consulta/);
    expect(texto(1)).toMatch(/Bia/);
    expect(texto(1)).toMatch(/Consulta/);
  });

  it("sem reserva online não manda link que não funciona", async () => {
    m.ofertas.mockResolvedValue({ data: [oferta("w1", { reserva_online: false })], error: null });
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(texto()).not.toContain("http");
    expect(texto()).toContain("de quem confirmar primeiro com a equipe");
  });

  it("a hora e o dia são os do estabelecimento", async () => {
    m.ofertas.mockResolvedValue({
      data: [oferta("w1", { fuso: "America/Manaus", inicio: "2026-12-02T03:30:00.000Z" })],
      error: null,
    });
    await oferecerVagaParaListaDeEspera(VAGA);
    expect(texto()).toContain("em 01/12, 23:30 (horário de Manaus)");
    expect(texto()).toContain("?data=2026-12-01");
  });

  it("leitura que falha sobe para a fila tentar de novo; ninguém a avisar não é falha", async () => {
    m.ofertas.mockResolvedValue({ data: null, error: { message: "caiu" } });
    await expect(oferecerVagaParaListaDeEspera(VAGA)).rejects.toThrow("lista_espera_ofertas");
    m.ofertas.mockResolvedValue({ data: [], error: null });
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 0, falhas: 0 });
    expect(m.enviar).not.toHaveBeenCalled();
  });

  it("envio que falha é contado e não impede os outros; telefone fora do padrão não recebe", async () => {
    m.ofertas.mockResolvedValue({
      data: [oferta("w1"), oferta("w2", { telefone: "123" }), oferta("w3")],
      error: null,
    });
    m.enviar.mockRejectedValueOnce(new Error("provedor fora"));
    expect(await oferecerVagaParaListaDeEspera(VAGA)).toEqual({ offered: 1, falhas: 1 });
    expect(m.enviar).toHaveBeenCalledTimes(2);
  });
});
