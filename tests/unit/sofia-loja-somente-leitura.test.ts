import { beforeEach, describe, expect, it, vi } from "vitest";

// A Sofia numa loja somente leitura (F26, etapa 5, 20261124002450): o cliente
// ouve uma frase neutra, sem plano nem cobrança (privacidade da dona), e a
// conversa vai para a equipe pelo mesmo encaminhamento do número ambíguo
// (encaminharParaEquipe, F23), com o motivo próprio no log.

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  eqs: [] as Array<[string, unknown]>,
  resposta: { data: { human_requested: true }, error: null } as {
    data: unknown;
    error: unknown;
  },
  falhar: false,
  aviso: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/infra/logger", () => ({
  logger: { warn: mocks.aviso, info: mocks.info, error: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (tabela: string) => {
      if (mocks.falhar) throw new Error("rede caiu");
      expect(tabela).toBe("whatsapp_conversations");
      const q = {
        update: (v: unknown) => {
          mocks.update(v);
          return q;
        },
        eq: (c: string, v: unknown) => {
          mocks.eqs.push([c, v]);
          return q;
        },
        select: () => q,
        maybeSingle: () => Promise.resolve(mocks.resposta),
      };
      return q;
    },
  },
}));

const { CODIGO_SHOP_READ_ONLY, respostaLojaSemAgendamento } =
  await import("@/lib/sofia/sofia-loja-somente-leitura.server");
const {
  MENSAGEM_LOJA_SEM_AGENDAMENTO,
  MOTIVO_AMBIGUO,
  MOTIVO_LOJA_SOMENTE_LEITURA,
  encaminharParaEquipe,
} = await import("@/lib/atendimento/ficha-pelo-whatsapp.server");

beforeEach(() => {
  mocks.update.mockReset();
  mocks.aviso.mockReset();
  mocks.info.mockReset();
  mocks.eqs = [];
  mocks.resposta = { data: { human_requested: true }, error: null };
  mocks.falhar = false;
});

const REVELA =
  /plano|pagamento|pagar|assinatura|cobran|venc|bloque|somente leitura|read.?only|trial|teste/i;

function motivoDoLog(): unknown {
  const chamada = mocks.info.mock.calls.find(
    ([msg]) => msg === "[ficha-pelo-whatsapp] atendimento passado para a equipe",
  );
  return (chamada?.[1] as { motivo?: unknown } | undefined)?.motivo;
}

describe("frase da Sofia na loja somente leitura", () => {
  it("é a combinada e não revela plano nem cobrança", () => {
    expect(MENSAGEM_LOJA_SEM_AGENDAMENTO).toBe(
      "No momento o estabelecimento não está recebendo agendamentos por aqui. Fale direto com o estabelecimento.",
    );
    expect(MENSAGEM_LOJA_SEM_AGENDAMENTO).not.toMatch(REVELA);
    expect(CODIGO_SHOP_READ_ONLY).toBe("shop_read_only");
  });

  it("encaminha a conversa DESTA loja para a equipe, com o motivo da loja somente leitura", async () => {
    const r = await respostaLojaSemAgendamento("loja-1", "conversa-1");
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ human_requested: true }));
    expect(mocks.eqs).toEqual([
      ["id", "conversa-1"],
      ["shop_id", "loja-1"],
    ]);
    expect(motivoDoLog()).toBe(MOTIVO_LOJA_SOMENTE_LEITURA);
    expect(r.ok).toBe(false);
    expect(r.error).not.toMatch(REVELA);
    expect(r.message).toContain(MENSAGEM_LOJA_SEM_AGENDAMENTO);
    expect(r.message.replace(MENSAGEM_LOJA_SEM_AGENDAMENTO, "")).not.toMatch(REVELA);
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("o encaminhamento que falha não muda a frase e fica no log", async () => {
    for (const falha of ["sem linha", "erro", "rede"] as const) {
      mocks.aviso.mockReset();
      mocks.falhar = falha === "rede";
      mocks.resposta =
        falha === "erro"
          ? { data: null, error: { message: "falhou" } }
          : { data: null, error: null };
      const r = await respostaLojaSemAgendamento("loja-1", "conversa-1");
      expect(r.message).toContain(MENSAGEM_LOJA_SEM_AGENDAMENTO);
      expect(mocks.aviso).toHaveBeenCalledTimes(1);
    }
  });
});

describe("painel: agendamento rápido numa loja somente leitura", () => {
  it("o código do banco (plano que caiu no meio) tem a mesma mensagem da função autorizada", async () => {
    const { mensagemDoAgendarComPacote } = await import("@/lib/agenda-acoes");
    const { MENSAGEM_LOJA_SOMENTE_LEITURA } = await import("@/lib/loja/loja-somente-leitura");
    expect(mensagemDoAgendarComPacote("shop_read_only", "America/Sao_Paulo")).toBe(
      MENSAGEM_LOJA_SOMENTE_LEITURA,
    );
    expect(mensagemDoAgendarComPacote("LOJA_SOMENTE_LEITURA", "America/Sao_Paulo")).toBe(
      MENSAGEM_LOJA_SOMENTE_LEITURA,
    );
  });
});

describe("encaminharParaEquipe com motivo", () => {
  it("sem motivo, continua registrando o do número ambíguo", async () => {
    await expect(encaminharParaEquipe("loja-1", "conversa-1")).resolves.toBe(true);
    expect(motivoDoLog()).toBe(MOTIVO_AMBIGUO);
  });
});
