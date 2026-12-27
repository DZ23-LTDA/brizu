// Portão do envio (F27-10): a finalidade declarada é conferida no banco NO INSTANTE
// do envio, falhando fechado. A regra do aceite é do banco (supabase/verificacoes/
// portao-do-envio.sql); aqui, o que o servidor faz com a resposta.
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  rpc: vi.fn(),
  aviso: vi.fn(),
  lanca: false,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => {
      if (st.lanca) throw new Error("rede");
      return Promise.resolve(st.rpc(...args));
    },
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: st.aviso },
}));

import {
  avaliacao,
  OPERACIONAL,
  oferta,
  RESPOSTA,
  type FinalidadeDoEnvio,
} from "@/lib/atendimento/finalidade-do-envio";
import {
  consultarPortao,
  exigirPortao,
  MOTIVO_ENVIO_BLOQUEADO,
  MOTIVO_NUMERO_SAIU,
  MOTIVO_PORTAO_INDISPONIVEL,
} from "@/lib/atendimento/portao-do-envio.server";

const FONE = "5511900000000";

beforeEach(() => {
  vi.clearAllMocks();
  st.lanca = false;
  st.rpc.mockReturnValue({ data: true, error: null });
});

describe("consultarPortao", () => {
  it("resposta a quem escreveu passa sem consultar o banco", async () => {
    expect(await consultarPortao("loja-1", RESPOSTA, FONE)).toBe("liberado");
    expect(st.rpc).not.toHaveBeenCalled();
  });

  it("ataque: número que saiu da conta não recebe lembrete, avaliação nem oferta da pessoa de antes", async () => {
    st.rpc.mockImplementation((nome: string) => ({
      data: nome !== "brizu_numero_recebe",
      error: null,
    }));
    for (const finalidade of [OPERACIONAL, avaliacao("cli-1"), oferta("cli-1")]) {
      expect(await consultarPortao("loja-1", finalidade, FONE)).toBe("numero_saiu");
      expect(st.rpc).toHaveBeenLastCalledWith("brizu_numero_recebe", {
        _shop_id: "loja-1",
        _fone: FONE,
      });
    }
    await expect(exigirPortao("loja-1", OPERACIONAL, FONE)).rejects.toThrow(MOTIVO_NUMERO_SAIU);
  });

  it("sem saber se o número saiu da conta, o lembrete também não sai", async () => {
    st.rpc.mockReturnValue({ data: null, error: { code: "57014" } });
    expect(await consultarPortao("loja-1", OPERACIONAL, FONE)).toBe("indisponivel");
  });

  it.each([
    ["sem finalidade", undefined],
    ["finalidade que não é objeto", "marketing" as unknown as FinalidadeDoEnvio],
    ["tipo desconhecido", { tipo: "promo" } as unknown as FinalidadeDoEnvio],
    ["oferta sem cliente", { tipo: "marketing", clienteId: "" } as FinalidadeDoEnvio],
    ["avaliação sem cliente", { tipo: "avaliacao", clienteId: "" } as FinalidadeDoEnvio],
  ])("%s: nada sai e o banco nem é consultado", async (_nome, finalidade) => {
    expect(await consultarPortao("loja-1", finalidade, FONE)).toBe("indisponivel");
    expect(st.rpc).not.toHaveBeenCalled();
  });

  it("oferta: pergunta ao banco pelo aceite do cliente nesta loja", async () => {
    expect(await consultarPortao("loja-1", oferta("cli-1"), FONE)).toBe("liberado");
    expect(st.rpc).toHaveBeenCalledWith("brizu_pode_enviar_oferta", {
      _shop_id: "loja-1",
      _client_id: "cli-1",
    });
  });

  it("avaliação: pergunta pela recusa da pessoa, não pelo aceite", async () => {
    expect(await consultarPortao("loja-1", avaliacao("cli-1"), FONE)).toBe("liberado");
    expect(st.rpc).toHaveBeenCalledWith("brizu_pode_pedir_avaliacao", {
      _shop_id: "loja-1",
      _client_id: "cli-1",
    });
  });

  it.each([false, null, undefined, "true", 1])("resposta %j do banco = bloqueado", async (data) => {
    st.rpc.mockReturnValue({ data, error: null });
    expect(await consultarPortao("loja-1", oferta("cli-1"), FONE)).toBe("bloqueado");
  });

  it("erro do banco = indisponível, registrado sem telefone nem nome", async () => {
    st.rpc.mockReturnValue({
      data: null,
      error: { code: "57014", message: "falha com 5511999990000 e Maria" },
    });
    expect(await consultarPortao("loja-1", oferta("cli-1"), FONE)).toBe("indisponivel");
    const registro = JSON.stringify(st.aviso.mock.calls);
    expect(registro).toContain("loja-1");
    expect(registro).toContain("57014");
    expect(registro).not.toContain("5511999990000");
    expect(registro).not.toContain("Maria");
    expect(registro).not.toContain("cli-1");
  });

  it("consulta que lança (rede) = indisponível", async () => {
    st.lanca = true;
    expect(await consultarPortao("loja-1", avaliacao("cli-1"), FONE)).toBe("indisponivel");
  });
});

describe("exigirPortao e o hub", () => {
  it("lança o motivo sem dado pessoal", async () => {
    st.rpc.mockReturnValue({ data: false, error: null });
    await expect(exigirPortao("loja-1", oferta("cli-1"), FONE)).rejects.toThrow(
      MOTIVO_ENVIO_BLOQUEADO,
    );
    st.rpc.mockReturnValue({ data: null, error: { code: "x", message: "m" } });
    await expect(exigirPortao("loja-1", oferta("cli-1"), FONE)).rejects.toThrow(
      MOTIVO_PORTAO_INDISPONIVEL,
    );
    st.rpc.mockReturnValue({ data: true, error: null });
    await expect(exigirPortao("loja-1", oferta("cli-1"), FONE)).resolves.toBeUndefined();
  });

  it("o hub recusa a oferta sem aceite ANTES de ler a loja ou reservar o envio", async () => {
    st.rpc.mockReturnValue({ data: false, error: null });
    const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
    await expect(
      sendText({
        to: "5511900000000",
        text: "Promo",
        shopId: "loja-1",
        finalidade: oferta("cli-1"),
      }),
    ).rejects.toThrow(MOTIVO_ENVIO_BLOQUEADO);
    // a única chamada ao banco foi a do portão
    expect(st.rpc).toHaveBeenCalledOnce();
    expect(st.rpc.mock.calls[0]![0]).toBe("brizu_pode_enviar_oferta");
  });

  it("o hub recusa envio sem finalidade (chamador antigo)", async () => {
    const { sendText } = await import("@/lib/atendimento/whatsapp-hub.server");
    await expect(
      sendText({
        to: "5511900000000",
        text: "Oi",
        shopId: "loja-1",
      } as unknown as Parameters<typeof sendText>[0]),
    ).rejects.toThrow(MOTIVO_PORTAO_INDISPONIVEL);
    expect(st.rpc).not.toHaveBeenCalled();
  });
});
