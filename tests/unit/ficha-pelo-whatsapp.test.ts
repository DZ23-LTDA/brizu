// fichaPeloWhatsApp e vinculoQueVale (F23, migração 20261124002390): a regra é
// do banco (public.brizu_ficha_pelo_whatsapp, provada em
// tests/sql/telefone-canonico.sql); aqui, o que o servidor faz com a resposta:
// só cria ficha quando pode, descarta o vínculo antigo ambíguo, e o motivo fica
// registrado SEM o número (LGPD: só os 4 últimos dígitos).
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  resposta: { data: null as unknown, error: null as null | { message: string } },
  // simula a queda da rede ou o prazo esgotado: a consulta rejeita
  lanca: null as null | Error,
  // simula a falha na gravação do update
  erroUpdate: null as null | { message: string },
  // update que casa zero linhas (conversa apagada ou de outra loja)
  semLinha: false,
  rpc: vi.fn(),
  update: vi.fn(),
  filtros: [] as Array<[string, unknown]>,
  info: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => {
      estado.rpc(...args);
      return {
        maybeSingle: async () => {
          if (estado.lanca) throw estado.lanca;
          return estado.resposta;
        },
      };
    },
    from: (tabela: string) => ({
      update: (valores: unknown) => {
        estado.update(tabela, valores);
        const encadeia = {
          eq: (coluna: string, valor: unknown) => {
            estado.filtros.push([coluna, valor]);
            return encadeia;
          },
          then: (ok: (v: { error: null | { message: string } }) => unknown) =>
            ok({ error: estado.erroUpdate }),
          // update com retorno da linha (encaminharParaEquipe)
          select: () => ({
            // update com retorno das linhas (descarte do vínculo ambíguo)
            then: (
              ok: (v: { data: unknown[] | null; error: null | { message: string } }) => unknown,
            ) =>
              ok({
                data: estado.erroUpdate ? null : estado.semLinha ? [] : [{ id: "conv-1" }],
                error: estado.erroUpdate,
              }),
            maybeSingle: async () => {
              if (estado.lanca) throw estado.lanca;
              return {
                data: estado.semLinha || estado.erroUpdate ? null : { human_requested: true },
                error: estado.erroUpdate,
              };
            },
          }),
        };
        return encadeia;
      },
    }),
  },
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { info: estado.info, warn: vi.fn(), error: estado.erro },
}));

import {
  MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
  encaminharParaEquipe,
  fichaPeloWhatsApp,
  vinculoQueVale,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";

function linha(client_id: string | null, motivo: string | null, nacional: string | null) {
  return { client_id, client_name: client_id ? "Fulana" : null, nacional, motivo };
}

beforeEach(() => {
  estado.rpc.mockReset();
  estado.update.mockReset();
  estado.info.mockReset();
  estado.erro.mockReset();
  estado.filtros = [];
  estado.lanca = null;
  estado.erroUpdate = null;
  estado.semLinha = false;
});

describe("na dúvida, falha fechada (vínculo antigo sem conferência)", () => {
  it.each([
    ["erro do banco", () => (estado.resposta = { data: null, error: { message: "boom" } })],
    ["resposta vazia", () => (estado.resposta = { data: null, error: null })],
    ["prazo esgotado", () => (estado.lanca = new Error("timeout"))],
  ])("%s: o turno segue sem ficha, o vínculo fica e o motivo é registrado", async (_n, prepara) => {
    prepara();
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-antiga")).toBeNull();
    expect(estado.update).not.toHaveBeenCalled();
    const campos = estado.info.mock.calls.map(([, c]) => c as { motivo?: string; final?: string });
    expect(campos).toContainEqual({
      shopId: "loja-1",
      conversaId: "conv-1",
      motivo: "revalidacao_falhou",
      final: "4567",
    });
    expect(JSON.stringify(estado.info.mock.calls)).not.toContain("79991234567");
  });

  it("prazo esgotado na consulta: sem ficha, sem criar, com o erro", async () => {
    estado.lanca = new Error("timeout");
    expect(await fichaPeloWhatsApp("loja-1", "5511987654321")).toEqual({
      ficha: null,
      nacional: null,
      podeCriar: false,
      ambiguo: false,
      erro: "timeout",
    });
  });
});

describe("número ambíguo na hora de agendar pela Sofia", () => {
  it("falha ao marcar o Atendimento: devolve false (quem chamou não promete a equipe)", async () => {
    estado.erroUpdate = { message: "boom" };
    expect(await encaminharParaEquipe("loja-1", "conv-1")).toBe(false);
  });

  it("zero linhas marcadas (conversa apagada ou de outra loja): devolve false", async () => {
    estado.semLinha = true;
    expect(await encaminharParaEquipe("loja-1", "conv-1")).toBe(false);
  });

  it("queda da rede ao marcar: devolve false, sem lançar", async () => {
    estado.lanca = new Error("timeout");
    expect(await encaminharParaEquipe("loja-1", "conv-1")).toBe(false);
  });

  it("a conversa vai para o atendimento humano", async () => {
    expect(await encaminharParaEquipe("loja-1", "conv-1")).toBe(true);
    expect(estado.update).toHaveBeenCalledWith(
      "whatsapp_conversations",
      expect.objectContaining({ human_requested: true }),
    );
    expect(estado.filtros).toEqual([
      ["id", "conv-1"],
      ["shop_id", "loja-1"],
    ]);
  });

  it("a resposta ao cliente é neutra: não fala de outra ficha nem de outro cliente", () => {
    expect(MENSAGEM_ENCAMINHADO_PARA_EQUIPE).toMatch(/equipe/i);
    expect(MENSAGEM_ENCAMINHADO_PARA_EQUIPE).not.toMatch(/ficha|cadastro|outr[oa]|conta|ambíg/i);
  });

  it("a ferramenta de agendar encaminha ANTES de criar ficha ou reservar", () => {
    const src = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    const encaminha = src.indexOf(
      "const marcou = await encaminharParaEquipe(shopId, conversationId);",
    );
    const cria = src.indexOf("name: nomeNaFicha, phone: achada.nacional");
    const reserva = src.indexOf("(await reservarPelaSofia(supabaseAdmin, {", encaminha);
    expect(encaminha).toBeGreaterThan(-1);
    expect(encaminha).toBeLessThan(cria);
    expect(reserva).toBeGreaterThan(cria);
    // a equipe só é prometida com a marca gravada
    expect(src).toMatch(
      /return marcou\s*\?\s*\{[\s\S]*?MENSAGEM_ENCAMINHADO_PARA_EQUIPE[\s\S]*?:\s*\{[^}]*MENSAGEM_TENTE_DE_NOVO/,
    );
  });

  it("a confirmação rápida não agenda com número ambíguo nem com erro na consulta", () => {
    const src = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    const reservaRapida = src.indexOf("const reserva = await reservarPelaSofia(supabaseAdmin, {");
    const consulta = src.lastIndexOf(
      "const achada = await fichaPeloWhatsApp(shopId, c.phone);",
      reservaRapida,
    );
    const recusa = src.indexOf("if (achada.erro || achada.ambiguo) return null;", consulta);
    expect(reservaRapida).toBeGreaterThan(-1);
    expect(consulta).toBeGreaterThan(-1);
    expect(recusa).toBeGreaterThan(consulta);
    expect(recusa).toBeLessThan(reservaRapida);
  });

  it("o conector responde o mesmo, sem agendar com outro profissional", () => {
    const src = readFileSync("src/lib/realtime/whatsapp-booking.server.ts", "utf8");
    expect(src).toContain('result.rawError === "telefone_ambiguo"');
    expect(src).toContain("message: MENSAGEM_ENCAMINHADO_PARA_EQUIPE");
    expect(src).toMatch(/RECUSA_DA_LOJA = new Set\(\[[\s\S]*"telefone_ambiguo"/);
    // sem a conversa marcada pelo banco, não promete a equipe: a mensagem é a
    // de "tente de novo" e o log não conta como encaminhamento; o código da
    // resposta fica o de sempre (conector externo, sem teto provado contra a
    // reentrega de um "tente de novo")
    expect(src).toMatch(
      /rawError === "telefone_ambiguo_sem_conversa"\)\s*\{[\s\S]*?logEvent\("whatsapp_booking_sem_encaminhamento"[\s\S]*?error: "handoff_to_team", message: MENSAGEM_TENTE_DE_NOVO/,
    );
    expect(src).not.toContain("retry_later");
    expect(src).toMatch(/RECUSA_DA_LOJA = new Set\(\[[\s\S]*"telefone_ambiguo_sem_conversa"/);
  });
});

describe("fichaPeloWhatsApp", () => {
  it("chama a regra do banco com a loja e o número como veio", async () => {
    estado.resposta = { data: linha("ficha-1", null, "11987654321"), error: null };
    const r = await fichaPeloWhatsApp("loja-1", "+55 11 98765-4321");
    expect(estado.rpc).toHaveBeenCalledWith("brizu_ficha_pelo_whatsapp", {
      _shop_id: "loja-1",
      _telefone: "+55 11 98765-4321",
    });
    expect(r).toEqual({
      ficha: { id: "ficha-1", name: "Fulana" },
      nacional: "11987654321",
      podeCriar: false,
      ambiguo: false,
      erro: null,
    });
    expect(estado.info).not.toHaveBeenCalled();
  });

  it("número do Brasil sem ficha: pode criar, sem registro", async () => {
    estado.resposta = { data: linha(null, "sem_ficha", "11987654321"), error: null };
    const r = await fichaPeloWhatsApp("loja-1", "5511987654321");
    expect(r).toMatchObject({
      ficha: null,
      nacional: "11987654321",
      podeCriar: true,
      ambiguo: false,
    });
    expect(estado.info).not.toHaveBeenCalled();
  });

  it.each([
    ["ambiguo_com_ficha_estrangeira", true],
    ["remetente_fora_do_padrao", false],
  ])("%s: não cria e registra só a loja, o motivo e os 4 últimos", async (motivo, ambiguo) => {
    estado.resposta = { data: linha(null, motivo, "79991234567"), error: null };
    const r = await fichaPeloWhatsApp("loja-1", "5579991234567");
    expect(r).toMatchObject({ ficha: null, podeCriar: false, ambiguo });
    expect(estado.info).toHaveBeenCalledTimes(1);
    const [, campos] = estado.info.mock.calls[0];
    expect(campos).toEqual({ shopId: "loja-1", motivo, final: "4567" });
    expect(JSON.stringify(estado.info.mock.calls)).not.toContain("79991234567");
  });

  it("falha do banco: não cria e devolve o erro", async () => {
    estado.resposta = { data: null, error: { message: "boom" } };
    const r = await fichaPeloWhatsApp("loja-1", "5511987654321");
    expect(r).toEqual({
      ficha: null,
      nacional: null,
      podeCriar: false,
      ambiguo: false,
      erro: "boom",
    });
  });
});

describe("vinculoQueVale (vínculo antigo da conversa)", () => {
  it("sem vínculo: nada a conferir", async () => {
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", null)).toBeNull();
    expect(estado.rpc).not.toHaveBeenCalled();
  });

  it("número sem ambiguidade: o vínculo continua", async () => {
    estado.resposta = { data: linha("ficha-br", null, "79991234567"), error: null };
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-br")).toBe("ficha-br");
    expect(estado.update).not.toHaveBeenCalled();
  });

  it.each([
    ["resolve para outra ficha (B)", linha("ficha-b", null, "79991234567"), "resolve_outra_ficha"],
    [
      "resolve para nenhuma (a ficha antiga entrou em conciliação)",
      linha(null, "sem_ficha", "79991234567"),
      "resolve_nenhuma_ficha",
    ],
  ])("%s: vínculo não confirmado, turno sem ficha, vínculo gravado", async (_n, dado, motivo) => {
    estado.resposta = { data: dado, error: null };
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-a")).toBeNull();
    expect(estado.update).not.toHaveBeenCalled();
    const campos = estado.info.mock.calls.map(([, c]) => c as { motivo?: string });
    expect(campos).toContainEqual({
      shopId: "loja-1",
      conversaId: "conv-1",
      motivo,
      final: "4567",
    });
  });

  it("ambíguo com ficha estrangeira: o vínculo sai da conversa e o motivo fica sem o número", async () => {
    estado.resposta = {
      data: linha(null, "ambiguo_com_ficha_estrangeira", "79991234567"),
      error: null,
    };
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-br")).toBeNull();
    expect(estado.update).toHaveBeenCalledWith("whatsapp_conversations", { client_id: null });
    // só descarta se a conversa ainda aponta para a ficha conferida
    expect(estado.filtros).toEqual([
      ["id", "conv-1"],
      ["shop_id", "loja-1"],
      ["client_id", "ficha-br"],
    ]);
    expect(JSON.stringify(estado.info.mock.calls)).not.toContain("79991234567");
  });

  it('o banco recusa o update: turno sem ficha, erro no log e nada de "descartado"', async () => {
    estado.resposta = {
      data: linha(null, "ambiguo_com_ficha_estrangeira", "79991234567"),
      error: null,
    };
    estado.erroUpdate = { message: "sem permissão" };
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-br")).toBeNull();
    expect(estado.erro).toHaveBeenCalledTimes(1);
    const mensagens = estado.info.mock.calls.map(([m]) => String(m));
    expect(mensagens.some((m) => m.includes("descartado"))).toBe(false);
    expect(JSON.stringify(estado.erro.mock.calls)).not.toContain("79991234567");
  });

  it('o update não acha a conversa (zero linhas): turno sem ficha, erro no log e nada de "descartado"', async () => {
    estado.resposta = {
      data: linha(null, "ambiguo_com_ficha_estrangeira", "79991234567"),
      error: null,
    };
    estado.semLinha = true;
    expect(await vinculoQueVale("loja-1", "conv-1", "5579991234567", "ficha-br")).toBeNull();
    expect(estado.erro).toHaveBeenCalledTimes(1);
    const mensagens = estado.info.mock.calls.map(([m]) => String(m));
    expect(mensagens.some((m) => m.includes("descartado"))).toBe(false);
    expect(JSON.stringify(estado.erro.mock.calls)).not.toContain("79991234567");
  });
});

describe("todo caminho da Sofia revalida o vínculo antes de usá-lo", () => {
  it("os 4 chamadores passam por sofiaBarberReply", () => {
    const chamadores = [
      "src/lib/sofia/sofia-barber.functions.ts",
      "src/routes/api/internal/sofia/reply.ts",
      "src/lib/sofia/sofia-dispatch-outbox.server.ts",
    ];
    for (const arquivo of chamadores) {
      expect(readFileSync(arquivo, "utf8")).toMatch(/sofiaBarberReply\(/);
    }
  });

  it("sofiaBarberReply troca o vínculo pelo que vale logo depois de ler a conversa", () => {
    const src = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    const inicio = src.indexOf("export async function sofiaBarberReply(");
    const conferencia = src.indexOf(
      "c.client_id = await vinculoQueVale(shopId, c.id, c.phone, c.client_id);",
    );
    const historico = src.indexOf("// 3. Histórico");
    expect(inicio).toBeGreaterThan(-1);
    expect(conferencia).toBeGreaterThan(inicio);
    expect(conferencia).toBeLessThan(historico);
  });
});
