import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F27-4A: o que o servidor da Sofia faz. Quem decide de quem é o horário é o
 * banco (supabase/verificacoes/sofia-agenda-do-cliente.sql); aqui, o que vai
 * para ele e como a resposta volta para o modelo.
 */
const rpc = vi.fn();
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const equipe = vi.fn();
vi.mock("@/lib/atendimento/ficha-pelo-whatsapp.server", async (original) => ({
  ...(await original<typeof import("@/lib/atendimento/ficha-pelo-whatsapp.server")>()),
  encaminharParaEquipe: (...a: unknown[]) => equipe(...a),
}));

const { agirPelaProposta } = await import("@/lib/sofia/sofia-agenda-do-cliente.server");

const EU = { shopId: "loja-1", conversaId: "conv-1" };
const responde = (data: unknown, error: unknown = null) => rpc.mockResolvedValue({ data, error });

beforeEach(() => {
  rpc.mockReset();
  equipe.mockReset().mockResolvedValue(true);
});

describe("Sofia: cancelar e remarcar", () => {
  it("vai para o banco só qual item de qual confirmação; horário e telefone ele lê do que gravou", async () => {
    for (const feito of ["cancelado", "remarcado"]) {
      responde(feito);
      expect(await agirPelaProposta(EU, "m-1", 1)).toEqual({ ok: true });
    }
    expect(rpc.mock.calls[0]).toEqual([
      "brizu_sofia_proposta_agir",
      { _shop_id: "loja-1", _conversation_id: "conv-1", _mensagem_id: "m-1", _posicao: 1 },
    ]);
  });

  it.each(["nao_encontrado", "invalido"])("%s: responde como inexistente", async (motivo) => {
    responde(motivo);
    expect(await agirPelaProposta(EU, "m-1", 0)).toEqual({
      ok: false,
      error: "appointment_not_found",
    });
    expect(equipe).not.toHaveBeenCalled();
  });

  it("já cancelado: diz que sim", async () => {
    responde("ja_cancelado");
    expect(await agirPelaProposta(EU, "m-1", 0)).toEqual({ ok: true, jaEstavaCancelado: true });
  });

  it.each([
    "janela",
    "reschedule_window_closed",
    "pago_online",
    "iniciado",
    "limite",
    "telefone_ambiguo",
  ])("%s: passa para a equipe, como no link", async (motivo) => {
    responde(motivo);
    const r = await agirPelaProposta(EU, "m-1", 0);
    expect(r).toMatchObject({ ok: false, error: "precisa_da_equipe" });
    expect((r as { message: string }).message).toContain("equipe do estabelecimento");
    expect(equipe).toHaveBeenCalledWith("loja-1", "conv-1", motivo);
  });

  it("sem a marca da equipe, não promete atendimento", async () => {
    equipe.mockResolvedValue(false);
    responde("janela");
    const r = (await agirPelaProposta(EU, "m-1", 0)) as { message: string };
    expect(r.message).not.toContain("equipe do estabelecimento");
  });

  it("loja sem plano: frase neutra da loja", async () => {
    responde("loja_indisponivel");
    expect(await agirPelaProposta(EU, "m-1", 0)).toMatchObject({
      error: "loja_sem_agendamento_por_aqui",
    });
  });

  it.each([
    [{ data: "outside_business_hours", error: null }, "outside_business_hours"],
    [{ data: "slot_taken", error: null }, "slot_taken"],
    [{ data: "mudou", error: null }, "mudou"],
    [{ data: "com_a_equipe", error: null }, "com_a_equipe"],
    [{ data: "nenhuma", error: null }, "nenhuma"],
    [{ data: null, error: { code: "40P01", message: "x" } }, "try_again"],
    [{ data: null, error: { code: "XX000", message: "segredo" } }, "internal_error"],
  ])("recusa: %o", async (resposta, erro) => {
    rpc.mockResolvedValue(resposta);
    expect(await agirPelaProposta(EU, "m-1", 0)).toEqual({ ok: false, error: erro });
  });
});

describe("as ferramentas da Sofia passam por aqui", () => {
  it("não há cancelamento nem remarcação direta no banco, por identificador do modelo", () => {
    const sofia = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    const executar = readFileSync("src/lib/sofia/sofia-proposta-executar.server.ts", "utf8");
    for (const fonte of [sofia, executar])
      expect(fonte).not.toMatch(
        /rpc\(\s*"(cancel_appointment|reschedule_appointment|brizu_whatsapp_)/,
      );
    expect(executar.match(/await agirPelaProposta\(/g)).toHaveLength(2);
    expect(executar.match(/await reservarPelaProposta\(/g)).toHaveLength(1);
    // a reserva direta só LÊ o que esta mensagem já marcou
    expect(executar.match(/reservarPelaSofia\(/g)).toHaveLength(2);
    expect(executar.match(/soConsultar: true/g)).toHaveLength(2);
    // R64: as ferramentas do modelo só propõem; quem age é o "sim" do cliente
    expect(sofia).not.toMatch(/agirPelaProposta|reservarPela/);
  });
});
