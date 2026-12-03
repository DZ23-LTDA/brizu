import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  conferirAprovacaoEnvio,
  ehConfirmacaoExplicita,
  emitirAprovacaoEnvio,
  VALIDADE_DA_APROVACAO_S,
} from "@/lib/sofia-envio-whatsapp.server";

const ctx = { shopId: "shop-a", userId: "user-1", threadId: "thread-1" };
const conteudo = { to: "+55 11 90000-0000", text: "Oi, seu horário está confirmado!" };
const msg = (id: string, role: string, text: string) => ({
  id,
  role,
  parts: [{ type: "text", text }],
});
const pedido = [msg("u1", "user", "manda pro João que o horário está confirmado")];
const comResposta = (resposta: string, id = "u2") => [
  ...pedido,
  msg("a1", "assistant", "Posso enviar esta mensagem?"),
  msg(id, "user", resposta),
];

let chaveAntes: string | undefined;
beforeEach(() => {
  chaveAntes = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-teste";
});
afterEach(() => {
  if (chaveAntes === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = chaveAntes;
  vi.useRealTimers();
});

const previa = () => emitirAprovacaoEnvio(ctx, conteudo, pedido)!;

describe("aprovação do envio da Sofia (do lado do servidor)", () => {
  it("prévia + 'sim' do usuário: aprova e dá a chave de envio único", () => {
    const r = conferirAprovacaoEnvio(previa(), ctx, conteudo, comResposta("Sim, pode enviar"));
    expect(r).toEqual({
      ok: true,
      externalId: expect.stringMatching(/^sofia-reply:[0-9a-f]{64}$/),
    });
  });

  it("confirmed=true sem token, ou token adulterado: não envia", () => {
    const msgs = comResposta("sim");
    expect(conferirAprovacaoEnvio(undefined, ctx, conteudo, msgs)).toEqual({
      ok: false,
      motivo: "sem_aprovacao",
    });
    const t = previa();
    const adulterado = t.slice(0, -2) + (t.endsWith("A") ? "BB" : "AA");
    expect(conferirAprovacaoEnvio(adulterado, ctx, conteudo, msgs)).toMatchObject({ ok: false });
  });

  it("texto ou destino diferentes da prévia: não envia", () => {
    const msgs = comResposta("sim");
    expect(
      conferirAprovacaoEnvio(previa(), ctx, { ...conteudo, text: "Outro texto" }, msgs),
    ).toEqual({ ok: false, motivo: "conteudo_diferente_da_previa" });
    expect(
      conferirAprovacaoEnvio(previa(), ctx, { ...conteudo, to: "5511911111111" }, msgs),
    ).toEqual({ ok: false, motivo: "conteudo_diferente_da_previa" });
  });

  it("token de outra loja, usuário ou conversa: não envia", () => {
    const msgs = comResposta("sim");
    for (const outro of [
      { ...ctx, shopId: "shop-b" },
      { ...ctx, userId: "user-2" },
      { ...ctx, threadId: "thread-2" },
    ]) {
      expect(conferirAprovacaoEnvio(previa(), outro, conteudo, msgs)).toEqual({
        ok: false,
        motivo: "aprovacao_de_outra_conversa",
      });
    }
  });

  it("o modelo confirmando sozinho no mesmo turno da prévia: não envia", () => {
    expect(conferirAprovacaoEnvio(previa(), ctx, conteudo, pedido)).toEqual({
      ok: false,
      motivo: "sem_resposta_do_usuario_a_previa",
    });
  });

  it("prévia antiga (mais de uma mensagem do usuário depois): não envia", () => {
    const msgs = [
      ...comResposta("depois vejo"),
      msg("a2", "assistant", "Ok"),
      msg("u3", "user", "sim"),
    ];
    expect(conferirAprovacaoEnvio(previa(), ctx, conteudo, msgs)).toEqual({
      ok: false,
      motivo: "sem_resposta_do_usuario_a_previa",
    });
  });

  it("resposta que não confirma (ou nega): não envia", () => {
    for (const r of ["não", "espera", "muda o texto", "quanto custa?", "sim, mas não agora"]) {
      expect(conferirAprovacaoEnvio(previa(), ctx, conteudo, comResposta(r))).toEqual({
        ok: false,
        motivo: "usuario_nao_confirmou",
      });
    }
  });

  it("vence depois do prazo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const t = previa();
    vi.setSystemTime(new Date(Date.now() + (VALIDADE_DA_APROVACAO_S + 1) * 1000));
    expect(conferirAprovacaoEnvio(t, ctx, conteudo, comResposta("sim"))).toEqual({
      ok: false,
      motivo: "aprovacao_vencida",
    });
  });

  it("sem id de mensagem não há prévia (nem envio)", () => {
    expect(emitirAprovacaoEnvio(ctx, conteudo, [{ role: "user", parts: [] }])).toBeNull();
  });
});

describe("chave de envio único da Sofia", () => {
  const chave = (t: string, msgs: ReturnType<typeof comResposta>) => {
    const r = conferirAprovacaoEnvio(t, ctx, conteudo, msgs);
    if (!r.ok) throw new Error(r.motivo);
    return r.externalId;
  };

  it("o mesmo turno repetido dá a mesma chave, em qualquer horário (nada aleatório)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const a = chave(previa(), comResposta("sim"));
    vi.setSystemTime(new Date("2026-01-01T00:20:00Z"));
    // outra prévia do mesmo conteúdo (o modelo repetiu) e a mesma confirmação
    const b = chave(previa(), comResposta("sim"));
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(300);
  });

  it("outra confirmação ou outro conteúdo: outra chave (envios legítimos distintos)", () => {
    const a = chave(previa(), comResposta("sim"));
    expect(chave(previa(), comResposta("sim", "u9"))).not.toBe(a);
    const outro = { ...conteudo, text: "Outro texto" };
    const t2 = emitirAprovacaoEnvio(ctx, outro, pedido)!;
    const r = conferirAprovacaoEnvio(t2, ctx, outro, comResposta("sim"));
    expect(r.ok && r.externalId).not.toBe(a);
  });
});

describe("confirmação explícita", () => {
  it.each([
    "sim",
    "Sim!",
    "pode enviar",
    "ok, manda",
    "confirmo",
    "isso",
    "👍",
    "pode sim",
    "ok, pode mandar",
    "Sim, pode enviar por favor",
  ])("'%s' confirma", (t) => expect(ehConfirmacaoExplicita(t)).toBe(true));
  it.each([
    "não",
    "nao envia",
    "espera",
    "cancela",
    "muda o texto",
    "qual o horário?",
    "",
    "quem mandou isso?",
    "envia hoje ou amanhã?",
    "envia amanhã",
    "pode mandar pro Pedro",
    "sim, mas não agora",
  ])("'%s' não confirma", (t) => expect(ehConfirmacaoExplicita(t)).toBe(false));
});
