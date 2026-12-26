/**
 * "Tentar novamente" numa mensagem com o link do horário: a conversa guarda o código escondido, e o
 * texto inteiro só sai do servidor, com o link conferido na hora do envio.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));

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
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.admin;
  },
}));

import { LINK_QUE_NAO_VALE } from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import { RECUSA_CONFERENCIA, RECUSA_OUTRA_LOJA } from "@/lib/atendimento/whatsapp-conversa-da-loja";
import { linkDaMensagemAbre, sendWhatsAppReply } from "@/lib/atendimento/whatsapp-inbox.functions";
import { comCodigoEscondido, hashDoToken } from "@/lib/link-do-horario.server";

const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";
const CONVERSA = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
const FALHOU = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const CODIGO = "codigo-de-teste_0123456789";
const INTEIRO = `Confirme: https://brizu.test/horario#t=${CODIGO}`;
const ESCONDIDO = comCodigoEscondido(INTEIRO);
const daquiA = (minutos: number) => new Date(Date.now() + minutos * 60_000).toISOString();

const evento = (extra: Record<string, unknown> = {}) => ({
  aggregate_id: FALHOU,
  tenant_id: LOJA,
  event_type: "WHATSAPP_REPLY_REQUESTED",
  payload: { conversation_id: CONVERSA, text: INTEIRO },
  ...extra,
});

function banco(
  eventos: Record<string, unknown>[],
  link: { data: unknown; error?: { message: string } },
) {
  estado.admin = makeSupabaseMock(
    { domain_events: eventos },
    { rpc: { brizu_horario_pelo_link: () => ({ error: null, ...link }) } },
  );
}

function pedir(fn: unknown, data: Record<string, unknown>, lojaDaConversa = LOJA, equipe = true) {
  const usuario = makeSupabaseMock(
    {
      whatsapp_conversations: [{ id: CONVERSA, shop_id: lojaDaConversa }],
      whatsapp_messages: [
        { id: idDoReenvio(FALHOU), conversation_id: CONVERSA, shop_id: LOJA, body: ESCONDIDO },
      ],
    },
    { rpc: { enqueue_whatsapp_reply: () => null, is_shop_staff: () => equipe } },
  );
  const resposta = (fn as (a: unknown) => Promise<unknown>)({
    data: { conversationId: CONVERSA, shopId: LOJA, ...data },
    context: { supabase: usuario, userId: "user-1" },
  });
  const enfileiradas = () =>
    usuario.chamadasRpc.filter((c) => c.nome === "enqueue_whatsapp_reply").map((c) => c.args);
  return { resposta, enfileiradas };
}
const reenviar = (extra: Record<string, unknown> = {}) =>
  pedir(sendWhatsAppReply, {
    clientRequestId: idDoReenvio(FALHOU),
    reenvioDe: FALHOU,
    body: ESCONDIDO,
    ...extra,
  });
const conferir = () => pedir(linkDaMensagemAbre, { messageId: FALHOU }).resposta;

beforeEach(() => banco([evento()], { data: { inicio: daquiA(60) } }));

describe("reenvio de mensagem com o link do horário", () => {
  it("o link abre: sai o texto inteiro, e o código não volta ao navegador", async () => {
    await expect(conferir()).resolves.toEqual({ abre: true });
    const { resposta, enfileiradas } = reenviar();
    expect(JSON.stringify(await resposta)).not.toContain(CODIGO);
    expect(enfileiradas()).toEqual([
      expect.objectContaining({ _message_id: idDoReenvio(FALHOU), _body: INTEIRO }),
    ]);
    // o banco recebe o hash, nunca o código
    expect(estado.admin!.chamadasRpc.map((c) => c.args)).toEqual([
      { _hash: hashDoToken(CODIGO) },
      { _hash: hashDoToken(CODIGO) },
    ]);
  });

  it.each([
    ["cancelado, encerrado ou ficha a conferir", [evento()], null],
    ["o horário já começou", [evento()], { inicio: daquiA(-1) }],
    ["o evento não existe mais", [], { inicio: daquiA(60) }],
    [
      "o texto do evento já foi apagado",
      [evento({ payload: { conversation_id: CONVERSA } })],
      { inicio: daquiA(60) },
    ],
    ["evento de outro estabelecimento", [evento({ tenant_id: "outra" })], { inicio: daquiA(60) }],
    [
      "mensagem de outra conversa",
      [evento({ payload: { conversation_id: "outra", text: INTEIRO } })],
      { inicio: daquiA(60) },
    ],
  ])("%s: não enfileira, e a tela não oferece", async (_caso, eventos, horario) => {
    banco(eventos, { data: horario });
    await expect(conferir()).resolves.toEqual({ abre: false });
    const { resposta, enfileiradas } = reenviar();
    await expect(resposta).rejects.toThrow(LINK_QUE_NAO_VALE);
    expect(enfileiradas()).toEqual([]);
  });

  it("ATAQUE: conversa de outro estabelecimento ou pessoa de fora da equipe: nem consulta o link", async () => {
    const data = { messageId: FALHOU };
    await expect(pedir(linkDaMensagemAbre, data, "outra").resposta).rejects.toThrow(
      RECUSA_OUTRA_LOJA,
    );
    await expect(pedir(linkDaMensagemAbre, data, LOJA, false).resposta).rejects.toThrow();
    expect(estado.admin!.chamadas).toEqual([]);
    expect(estado.admin!.chamadasRpc).toEqual([]);
  });

  it("a conferência falhou: não enfileira nem diz que o link não vale", async () => {
    banco([evento()], { data: null, error: { message: "fora do ar" } });
    const { resposta, enfileiradas } = reenviar();
    await expect(resposta).rejects.toThrow(RECUSA_CONFERENCIA);
    expect(enfileiradas()).toEqual([]);
  });

  it("texto copiado da conversa numa mensagem nova: o link escondido não vai ao cliente", async () => {
    const { resposta, enfileiradas } = reenviar({ reenvioDe: undefined });
    await expect(resposta).rejects.toThrow(LINK_QUE_NAO_VALE);
    expect(enfileiradas()).toEqual([]);
  });

  it("reenvio com outro id (sairia duas vezes): recusado", async () => {
    const { resposta, enfileiradas } = reenviar({ clientRequestId: FALHOU });
    await expect(resposta).rejects.toThrow();
    expect(enfileiradas()).toEqual([]);
  });
});
