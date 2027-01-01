/**
 * R64: ficha do estabelecimento para o suporte. A trava dos 30 minutos e quem vê os acessos estão no banco
 * (tests/sql/ficha-do-suporte.sql); aqui, o servidor: confere a plataforma antes, não deixa campo a mais
 * passar e não diz que abriu quando o registro falhou.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), plataforma: vi.fn(), log: vi.fn() }));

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
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: m.rpc } }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: m.log } }));
vi.mock("@/lib/plataforma/platform-auth.server", () => ({ assertSuperAdmin: m.plataforma }));
vi.mock("@/lib/plataforma/origem-do-pedido.server", () => ({
  origemDoPedido: () => ({ ip: "203.0.113.9", navegador: "n" }),
}));

import { readFileSync } from "node:fs";
import {
  type FichaDoSuporte,
  MOTIVOS_DO_SUPORTE,
  nomeDaFalha,
  textoDaCobranca,
  textoDoUso,
  textoDoWhatsapp,
} from "@/lib/plataforma/ficha-do-suporte";
import {
  ABERTURA_FALHOU,
  ABERTURAS_FALHARAM,
  abrirFicha,
  FICHA_FALHOU,
  fichasDaMinhaConta,
  lerFicha,
} from "@/lib/plataforma/ficha-do-suporte.functions";

const LOJA = "00000000-0000-4000-8000-000000003401";
const chamar = (fn: unknown, data: Record<string, unknown>) =>
  (fn as (a: unknown) => Promise<unknown>)({
    data: { shopId: LOJA, ...data },
    context: { userId: "suporte-1", claims: {} },
  });

const FICHA: FichaDoSuporte = {
  segundos_restantes: 1800,
  estabelecimento: {
    nome: "Studio Aurora",
    criado_em: "2026-10-01T12:00:00Z",
    suspenso_em: null,
    oculto_em: null,
    motivo_da_suspensao: null,
    motivo_da_ocultacao: null,
  },
  falhou: ["envios"],
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.plataforma.mockResolvedValue(undefined);
});

describe("abrir", () => {
  it("grava quem abriu, o motivo e a origem", async () => {
    m.rpc.mockResolvedValue({ data: "2026-12-26T15:30:00Z", error: null });
    expect(await chamar(abrirFicha, { motivo: "cobranca" })).toEqual({
      valeAte: "2026-12-26T15:30:00Z",
    });
    expect(m.rpc).toHaveBeenCalledWith("brizu_suporte_abrir", {
      _shop_id: LOJA,
      _ator: "suporte-1",
      _motivo: "cobranca",
      _ip: "203.0.113.9",
      _navegador: "n",
    });
  });

  it.each([
    ["erro do banco", { data: null, error: { code: "XX000", message: "x" } }, ABERTURA_FALHOU],
    ["resposta sem prazo", { data: null, error: null }, ABERTURA_FALHOU],
    ["não existe", { data: null, error: { code: "P0002", message: "x" } }, "não encontrado"],
  ])("%s nunca vira aberto", async (_nome, resposta, mensagem) => {
    m.rpc.mockResolvedValue(resposta);
    await expect(chamar(abrirFicha, { motivo: "outro" })).rejects.toThrow(mensagem);
  });

  it("motivo fora da lista não chega ao banco", async () => {
    await expect(chamar(abrirFicha, { motivo: "curiosidade" })).rejects.toThrow();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("ler", () => {
  it("quem não é da plataforma não chega ao banco", async () => {
    m.plataforma.mockRejectedValue(new Error("Forbidden: super_admin only"));
    await expect(chamar(lerFicha, {})).rejects.toThrow("Forbidden");
    await expect(chamar(abrirFicha, { motivo: "outro" })).rejects.toThrow("Forbidden");
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("sem abertura válida devolve null, para a tela pedir o motivo", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "SUPORTE_SEM_ABERTURA" },
    });
    expect(await chamar(lerFicha, {})).toBeNull();
  });

  it("campo fora da lista combinada não passa", async () => {
    m.rpc.mockResolvedValue({
      data: {
        ...FICHA,
        clientes: 120,
        estabelecimento: { ...FICHA.estabelecimento, faturamento: 90000 },
        lgpd: { abertos: 1, prazo: null, titular: "Fulana" },
      },
      error: null,
    });
    expect(await chamar(lerFicha, {})).toEqual({
      ...FICHA,
      lgpd: { abertos: 1, prazo: null },
    });
  });

  it.each([
    ["erro do banco", { data: null, error: { code: "XX000", message: "telefone 5561" } }],
    ["formato estranho", { data: { nome: "x" }, error: null }],
  ])("%s é erro na tela, e o log não leva a mensagem", async (_nome, resposta) => {
    m.rpc.mockResolvedValue(resposta);
    await expect(chamar(lerFicha, {})).rejects.toThrow(FICHA_FALHOU);
    expect(JSON.stringify(m.log.mock.calls)).not.toContain("5561");
  });
});

describe("o que a pessoa responsável vê", () => {
  it("só as dela, sem pedir papel da plataforma", async () => {
    const linhas = [{ loja: "Studio Aurora", motivo: "Outro", aberta_em: "2026-12-26T15:00:00Z" }];
    m.rpc.mockResolvedValue({ data: linhas, error: null });
    // o que vier do navegador não muda de quem é a lista
    expect(await chamar(fichasDaMinhaConta, { _quem: "outra" })).toEqual(linhas);
    expect(m.rpc).toHaveBeenCalledWith("brizu_fichas_da_conta", { _quem: "suporte-1" });
    expect(m.plataforma).not.toHaveBeenCalled();
  });

  it("falha nunca vira lista vazia", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "x" } });
    await expect(chamar(fichasDaMinhaConta, {})).rejects.toThrow(ABERTURAS_FALHARAM);
  });

  it("os motivos do banco são os da tela", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124003401_brizu_ficha_do_suporte.sql",
      "utf8",
    );
    for (const [codigo, texto] of Object.entries(MOTIVOS_DO_SUPORTE)) {
      expect(sql).toMatch(
        codigo === "outro" ? `ELSE '${texto}'` : `WHEN '${codigo}' THEN '${texto}'`,
      );
    }
  });
});

describe("textos", () => {
  const base = {
    plano: "growth",
    acesso: "FULL",
    situacao: "active",
    pago_ate: "2027-01-10T12:00:00Z",
    em_teste: false,
    teste_ate: null,
    concessao: null,
    recebimentos: false,
  };
  it.each([
    [{}, "Em dia até 10/01/2027"],
    [{ pago_ate: null }, "Em dia"],
    [{ situacao: "past_due" }, "Pagamento atrasado desde 10/01/2027"],
    [{ situacao: "unpaid" }, "Pagamento não confirmado"],
    [{ situacao: "canceled" }, "Assinatura cancelada"],
    [{ plano: "free" }, "Sem assinatura"],
    [
      { plano: "free", em_teste: true, teste_ate: "2027-01-05T12:00:00Z" },
      "Teste grátis até 05/01/2027",
    ],
    [{ concessao: { acao: "lifetime", ate: null } }, "Concessão da plataforma, sem prazo"],
    [
      { situacao: "canceled", concessao: { acao: "courtesy", ate: "2027-02-01T12:00:00Z" } },
      "Concessão da plataforma até 01/02/2027",
    ],
    [{ concessao: { acao: "block", ate: null } }, "Bloqueado pela plataforma"],
  ])("cobrança %j", (mudanca, texto) => {
    expect(textoDaCobranca({ ...base, ...mudanca })).toBe(texto);
  });

  it.each([
    [3, 5, "3 profissionais ativos, de 5 no plano"],
    [1, null, "1 profissional ativo, sem limite"],
  ])("uso %i de %s", (profissionais_ativos, limite, texto) => {
    expect(textoDoUso({ profissionais_ativos, limite })).toBe(texto);
  });

  it("WhatsApp diz a data da situação gravada; falha sem nome conhecido não mostra o código", () => {
    const em = "2026-12-25T12:00:00Z";
    expect(textoDoWhatsapp({ situacao: "connected", em })).toBe("Conectado em 25/12/2026");
    expect(textoDoWhatsapp({ situacao: "qrcode", em })).toBe("Desconectado em 25/12/2026");
    expect(textoDoWhatsapp(null)).toBe("Não configurado");
    expect(nomeDaFalha("whatsapp", "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED")).toBe(
      "WhatsApp, campanha",
    );
    expect(nomeDaFalha("avisos", "TIPO_NOVO")).toBe("Avisos do sistema, evento");
  });
});
