/**
 * Avisos de prazo dos Pedidos LGPD (migração 20261124003507), por comportamento: a função de verdade, com o banco, o
 * e-mail e o push simulados só na fronteira. Quem recebe e quando é prova do banco: tests/sql/lgpd-avisos-de-prazo.sql.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ email: vi.fn(), push: vi.fn(), erro: vi.fn(), alerta: vi.fn() }));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: m.email }));
vi.mock("@/lib/infra/push.server", () => ({ sendPushToUser: m.push }));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: vi.fn(), warn: m.alerta, error: m.erro },
}));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.com.br" }));

import { enviarAvisosDePrazo, textoDoAviso } from "@/lib/lgpd/avisos-de-prazo.server";

const MEIO_DIA = new Date("2026-12-16T15:00:00Z");
const aviso = (extra: Record<string, unknown> = {}) => ({
  id: "a1",
  reserva: "r1",
  user_id: "u1",
  email: "gestao@exemplo.invalid",
  marco: 0,
  prazo_em: "2026-12-30T12:00:00Z",
  loja: "Salão Exemplo",
  loja_id: "l1",
  fuso: "America/Sao_Paulo",
  ...extra,
});

/** O banco entrega um aviso por vez e depois mais nada. */
function banco(...fila: unknown[]) {
  const entregues: unknown[] = [];
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "lgpd_aviso_entregue") {
      entregues.push(args);
      return { data: true, error: null };
    }
    const proximo = fila.shift();
    return { data: proximo ? [proximo] : [], error: null };
  });
  return { rpc, entregues };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.email.mockResolvedValue({ ok: true });
  m.push.mockResolvedValue({ configured: true, subscriptions: 1, sent: 1, failed: 0 });
});

describe("avisos de prazo dos Pedidos LGPD", () => {
  it("chegada: e-mail e aparelho, com o prazo e o link da tela, e a entrega registrada", async () => {
    const { rpc, entregues } = banco(aviso());
    expect(await enviarAvisosDePrazo(rpc, MEIO_DIA)).toEqual({
      entregues: 1,
      sem_entrega: 0,
      falhou: false,
    });
    const envio = m.email.mock.calls[0][0];
    expect(envio).toMatchObject({
      to: "gestao@exemplo.invalid",
      subject: "Um cliente fez um pedido sobre os dados dele",
      chaveDeIdempotencia: "lgpd-aviso/a1",
    });
    for (const corpo of [envio.html, envio.text]) {
      expect(corpo).toContain(
        "Responda até 30/12 em Pedidos LGPD. Estabelecimento: Salão Exemplo.",
      );
      expect(corpo).toContain("https://brizu.com.br/escolher-contexto?loja=l1");
      expect(corpo).toContain("tela=pedidos-lgpd");
    }
    expect(m.push).toHaveBeenCalledWith("u1", {
      title: "Um cliente fez um pedido sobre os dados dele",
      body: "Responda até 30/12 em Pedidos LGPD. Estabelecimento: Salão Exemplo.",
      url: "/escolher-contexto?loja=l1&tela=pedidos-lgpd",
      tag: "lgpd-aviso-a1",
    });
    expect(entregues).toEqual([{ _id: "a1", _reserva: "r1", _canais: ["email", "push"] }]);
  });

  it("faltando dias: o título diz quantos faltam de verdade; vencido, outro texto", () => {
    const texto = (agora: string, extra = {}) =>
      textoDoAviso({ ...aviso({ marco: 1 }), ...extra }, new Date(agora));
    expect(texto("2026-12-25T12:30:00Z")).toEqual({
      titulo: "Faltam 5 dias para responder a um cliente",
      mensagem:
        "O pedido sobre os dados dele vence em 30/12. Responda em Pedidos LGPD. Estabelecimento: Salão Exemplo.",
    });
    expect(texto("2026-12-28T12:30:00Z").titulo).toBe("Faltam 2 dias para responder a um cliente");
    expect(texto("2026-12-29T23:00:00Z").titulo).toBe("Falta 1 dia para responder a um cliente");
    expect(texto("2026-12-30T11:00:00Z").titulo).toBe(
      "Vence hoje o prazo para responder a um cliente",
    );
    for (const marco of [2, 3, 9]) {
      expect(texto("2026-12-30T13:00:00Z", { marco })).toEqual({
        titulo: "O prazo de um pedido de cliente venceu",
        mensagem:
          "O pedido esperava resposta até 30/12. Responda em Pedidos LGPD. Estabelecimento: Salão Exemplo.",
      });
    }
  });

  it("a data e os dias contam no fuso do estabelecimento", () => {
    // 0h30 do dia 30 em Brasília ainda é dia 29 em Manaus (UTC-4) e em Rio Branco (UTC-5)
    const de = (fuso: string, prazo_em: string) =>
      textoDoAviso({ ...aviso({ marco: 1 }), fuso, prazo_em }, new Date("2026-12-28T15:00:00Z"));
    expect(de("America/Sao_Paulo", "2026-12-30T03:30:00Z")).toMatchObject({
      titulo: "Faltam 2 dias para responder a um cliente",
      mensagem: expect.stringContaining("vence em 30/12"),
    });
    expect(de("America/Manaus", "2026-12-30T03:30:00Z")).toMatchObject({
      titulo: "Falta 1 dia para responder a um cliente",
      mensagem: expect.stringContaining("vence em 29/12"),
    });
    expect(de("America/Rio_Branco", "2026-12-30T04:30:00Z").mensagem).toContain("vence em 29/12");
    expect(de("America/Manaus", "2026-12-30T04:30:00Z").mensagem).toContain("vence em 30/12");
  });

  it("nome do estabelecimento: sem ponto dobrado nem quebra de linha, e escapado no e-mail", async () => {
    const nome = (loja: string) => textoDoAviso({ ...aviso(), loja } as never, MEIO_DIA).mensagem;
    expect(nome("Salão S.A.")).toMatch(/Estabelecimento: Salão S\.A\.$/);
    expect(nome("Salão\n  Novo")).toMatch(/Estabelecimento: Salão Novo\.$/);
    expect(nome("  ")).toBe("Responda até 30/12 em Pedidos LGPD.");
    const { rpc } = banco(aviso({ loja: '<a href="https://x.invalid">Clique</a>' }));
    await enviarAvisosDePrazo(rpc, MEIO_DIA);
    expect(m.email.mock.calls[0][0].html).not.toContain('<a href="https://x.invalid"');
  });

  it("a chave do e-mail já usada quer dizer que ele saiu; envio em andamento e falha 500, não", async () => {
    m.email
      .mockResolvedValueOnce({ ok: false, status: 409, codigo: "invalid_idempotent_request" })
      .mockResolvedValueOnce({ ok: false, status: 409, codigo: "concurrent_idempotent_requests" })
      .mockResolvedValueOnce({ ok: false, status: 500, codigo: "internal_server_error" });
    m.push.mockResolvedValue({ sent: 0 });
    const { rpc, entregues } = banco(aviso(), aviso({ id: "a2" }), aviso({ id: "a3" }));
    expect(await enviarAvisosDePrazo(rpc, MEIO_DIA)).toMatchObject({
      entregues: 1,
      sem_entrega: 2,
    });
    expect(entregues).toEqual([{ _id: "a1", _reserva: "r1", _canais: ["email"] }]);
  });

  it("um canal fora do ar não impede o outro; sem e-mail que receba, só o aparelho", async () => {
    m.email.mockRejectedValueOnce(new Error("rede"));
    const { rpc, entregues } = banco(aviso(), aviso({ id: "a2", email: null }));
    m.push.mockResolvedValue({ sent: 1 });
    expect(await enviarAvisosDePrazo(rpc, MEIO_DIA)).toMatchObject({ entregues: 2 });
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(entregues).toMatchObject([{ _canais: ["push"] }, { _canais: ["push"] }]);

    m.push.mockRejectedValue(new Error("push"));
    const so = banco(aviso());
    await enviarAvisosDePrazo(so.rpc, MEIO_DIA);
    expect(so.entregues).toMatchObject([{ _canais: ["email"] }]);
  });

  it("ninguém recebeu: não registra entrega, não é erro da rotina e segue para o próximo", async () => {
    m.email.mockResolvedValueOnce({ ok: false, error: "fora" });
    m.push.mockResolvedValueOnce({ sent: 0 });
    const { rpc, entregues } = banco(aviso(), aviso({ id: "a2" }));
    expect(await enviarAvisosDePrazo(rpc, MEIO_DIA)).toEqual({
      entregues: 1,
      sem_entrega: 1,
      falhou: false,
    });
    expect(entregues).toMatchObject([{ _id: "a2" }]);
  });

  it("banco com erro ou resposta estranha: a rodada para e avisa", async () => {
    const falhas = [
      async () => ({ data: null, error: { code: "42501" } }),
      async () => ({ data: { nao: "lista" }, error: null }),
      async () => ({ data: [aviso({ marco: "1" })], error: null }),
    ];
    for (const rpc of falhas) {
      expect((await enviarAvisosDePrazo(rpc, MEIO_DIA)).falhou).toBe(true);
    }
    expect(m.erro).toHaveBeenCalledTimes(falhas.length);
    expect(m.email).not.toHaveBeenCalled();
  });

  it("entrega que não registra é alerta, e não segura o aviso seguinte", async () => {
    const { rpc } = banco(aviso(), aviso({ id: "a2" }));
    const comFalha = async (fn: string, args?: Record<string, unknown>) =>
      fn === "lgpd_aviso_entregue" && args?._id === "a1"
        ? { data: null, error: { code: "57014" } }
        : rpc(fn, args);
    expect(await enviarAvisosDePrazo(comFalha, MEIO_DIA)).toEqual({
      entregues: 1,
      sem_entrega: 0,
      falhou: true,
    });
    expect(m.erro).toHaveBeenCalledTimes(1);
  });

  it("registro que já não existe não conta como entregue, e a rodada segue", async () => {
    const { rpc } = banco(aviso(), aviso({ id: "a2" }));
    const semRegistro = async (fn: string, args?: Record<string, unknown>) =>
      fn === "lgpd_aviso_entregue" && args?._id === "a1"
        ? { data: false, error: null }
        : rpc(fn, args);
    expect(await enviarAvisosDePrazo(semRegistro, MEIO_DIA)).toEqual({
      entregues: 1,
      sem_entrega: 0,
      falhou: false,
    });
  });

  it("no máximo 20 por rodada", async () => {
    const { rpc } = banco(...Array.from({ length: 30 }, (_, i) => aviso({ id: `a${i}` })));
    expect(await enviarAvisosDePrazo(rpc, MEIO_DIA)).toMatchObject({ entregues: 20 });
  });

  it("o log não leva endereço nem conta", async () => {
    m.email.mockRejectedValue(new Error("gestao@exemplo.invalid recusado"));
    m.push.mockRejectedValue(new Error("u1"));
    const { rpc } = banco(aviso());
    await enviarAvisosDePrazo(rpc, MEIO_DIA);
    const log = JSON.stringify([...m.alerta.mock.calls, ...m.erro.mock.calls]);
    expect(m.alerta).toHaveBeenCalledTimes(2);
    expect(log).not.toMatch(/exemplo\.invalid|u1/);
  });
});
