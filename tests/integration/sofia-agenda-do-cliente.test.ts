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

const { cancelarPeloWhatsApp, remarcarPeloWhatsApp } =
  await import("@/lib/sofia/sofia-agenda-do-cliente.server");

const ID = "00000000-0000-4000-8000-000000000001";
const EU = { shopId: "loja-1", conversaId: "conv-1", telefone: "5561999990001" };
const INICIO = "2099-01-05T10:00:00-03:00";
const responde = (data: unknown, error: unknown = null) => rpc.mockResolvedValue({ data, error });

beforeEach(() => {
  rpc.mockReset();
  equipe.mockReset().mockResolvedValue(true);
});

describe("Sofia: cancelar e remarcar", () => {
  it("vai para o banco com o telefone da CONVERSA; o modelo só escolhe o horário", async () => {
    responde("cancelado");
    expect(await cancelarPeloWhatsApp(EU, ID, "fiquei doente")).toEqual({ ok: true });
    responde("remarcado");
    expect(await remarcarPeloWhatsApp(EU, ID, INICIO)).toEqual({ ok: true });
    expect(rpc.mock.calls).toEqual([
      [
        "brizu_whatsapp_cancelar",
        {
          _shop_id: "loja-1",
          _telefone: EU.telefone,
          _appointment_id: ID,
          _motivo: "fiquei doente",
        },
      ],
      [
        "brizu_whatsapp_remarcar",
        {
          _shop_id: "loja-1",
          _telefone: EU.telefone,
          _appointment_id: ID,
          _starts_at: "2099-01-05T13:00:00.000Z",
        },
      ],
    ]);
  });

  it("identificador inventado ou data que não se entende: nada vai ao banco", async () => {
    expect(await cancelarPeloWhatsApp(EU, "1 or 1=1")).toEqual({
      ok: false,
      error: "appointment_not_found",
    });
    expect(await remarcarPeloWhatsApp(EU, "abc", INICIO)).toMatchObject({ ok: false });
    expect(await remarcarPeloWhatsApp(EU, ID, "amanhã")).toEqual({
      ok: false,
      error: "invalid_datetime",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["nao_encontrado", "invalido"])("%s: responde como inexistente", async (motivo) => {
    responde(motivo);
    expect(await cancelarPeloWhatsApp(EU, ID)).toEqual({
      ok: false,
      error: "appointment_not_found",
    });
    expect(equipe).not.toHaveBeenCalled();
  });

  it("já cancelado: diz que sim", async () => {
    responde("ja_cancelado");
    expect(await cancelarPeloWhatsApp(EU, ID)).toEqual({ ok: true, jaEstavaCancelado: true });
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
    const r = await remarcarPeloWhatsApp(EU, ID, INICIO);
    expect(r).toMatchObject({ ok: false, error: "precisa_da_equipe" });
    expect((r as { message: string }).message).toContain("equipe da loja");
    expect(equipe).toHaveBeenCalledWith("loja-1", "conv-1", motivo);
  });

  it("sem a marca da equipe, não promete atendimento", async () => {
    equipe.mockResolvedValue(false);
    responde("janela");
    const r = (await cancelarPeloWhatsApp(EU, ID)) as { message: string };
    expect(r.message).not.toContain("equipe da loja");
  });

  it("loja sem plano: frase neutra da loja", async () => {
    responde("loja_indisponivel");
    expect(await cancelarPeloWhatsApp(EU, ID)).toMatchObject({
      error: "loja_sem_agendamento_por_aqui",
    });
  });

  it.each([
    [{ data: "outside_business_hours", error: null }, "outside_business_hours"],
    [{ data: "slot_taken", error: null }, "slot_taken"],
    [{ data: null, error: { code: "40P01", message: "x" } }, "try_again"],
    [{ data: null, error: { code: "XX000", message: "segredo" } }, "internal_error"],
  ])("recusa: %o", async (resposta, erro) => {
    rpc.mockResolvedValue(resposta);
    expect(await remarcarPeloWhatsApp(EU, ID, INICIO)).toEqual({ ok: false, error: erro });
  });
});

describe("as ferramentas da Sofia passam por aqui", () => {
  it("não há cancelamento nem remarcação direta no banco, por identificador do modelo", () => {
    const sofia = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    expect(sofia).not.toMatch(/rpc\(\s*"(cancel_appointment|reschedule_appointment)/);
    expect(sofia).toContain("await cancelarPeloWhatsApp(");
    expect(sofia).toContain("await remarcarPeloWhatsApp(");
  });
});
