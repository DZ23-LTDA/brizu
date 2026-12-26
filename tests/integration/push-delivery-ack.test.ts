import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock, type OpcoesSupabaseMock } from "../setup/supabase-mock";
import { createECDH, randomBytes } from "node:crypto";

/*
 * R29: o createECDH do Node omite os zeros à esquerda da privada, e cerca de 1
 * chave em 256 sai com 31 bytes (medido: 83 de 20 000). O servidor completa
 * para 32 bytes, e este teste esperava a crua: falhava ao acaso, ~1 vez em 256,
 * sem relação com carga. O par fixo já vem com a privada em 32 bytes (o
 * formato normalizado); a chave curta tem caso próprio, determinístico, abaixo.
 */
function parDe(privada32: Buffer) {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privada32);
  return {
    publica: ecdh.getPublicKey().toString("base64url"),
    privada: privada32.toString("base64url"),
  };
}
const PAR_SINTETICO = (() => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const lida = ecdh.getPrivateKey();
  return parDe(Buffer.concat([Buffer.alloc(32 - lida.length), lida]));
})();

/*
 * Mock único do Supabase em modo estrito (correção 11): `push_subscriptions`
 * é lida pelo filtro do usuário e a limpeza das inscrições vencidas (404/410)
 * apaga de fato da tabela — inscrições de outro usuário provam o isolamento.
 */
const state = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  send: vi.fn(),
  log: vi.fn(),
  configure: vi.fn(),
}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: state.configure, sendNotification: state.send },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: state.log } }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.sb;
  },
}));

const subscription = {
  id: "sub-a",
  user_id: "user-a",
  endpoint: "https://fcm.googleapis.com/fcm/send/endpoint-secret",
  p256dh: "synthetic",
  auth: "synthetic",
};
const subB = { ...subscription, id: "sub-b" };
const deOutro = { ...subscription, id: "sub-outro", user_id: "user-z" };

// Aquece a compilação fora do tempo dos casos: sem isto os primeiros casos
// importavam o módulo e passavam de 5 s no contêiner cheio. O beforeEach segue
// reavaliando o módulo a cada caso (resetModules).
await import("@/lib/infra/push.server");

function montar(
  subs: Array<Record<string, unknown>>,
  extra: Pick<OpcoesSupabaseMock, "erros" | "vazios"> = {},
): void {
  state.sb = makeSupabaseMock({ push_subscriptions: subs }, { gravar: true, ...extra });
}
const ids = () => (state.sb!.tabelas.push_subscriptions ?? []).map((s) => s.id);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  // par sintético VÁLIDO: o servidor agora recusa par incoerente (PWA)
  vi.stubEnv("VAPID_PUBLIC_KEY", PAR_SINTETICO.publica);
  vi.stubEnv("VAPID_PRIVATE_KEY", PAR_SINTETICO.privada);
  montar([subscription, deOutro]);
  state.send.mockResolvedValue({ statusCode: 201 });
});
afterEach(() => vi.unstubAllEnvs());

describe("push provider and persistence receipts", () => {
  it.each([
    ["erro na leitura", { erros: { "push_subscriptions.select": { message: "unavailable" } } }],
    ["leitura sem confirmação (data null)", { vazios: ["push_subscriptions.select"] }],
  ] as const)("propagates subscriptions query failure before dispatch: %s", async (_, extra) => {
    montar([subscription], extra);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "push_subscriptions_read_failed",
    );
    expect(state.send).not.toHaveBeenCalled();
  });

  it("accepts a confirmed empty subscription list (só há inscrições de OUTRO usuário)", async () => {
    montar([deOutro]);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      subscriptions: 0,
      sent: 0,
    });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("endereço gravado direto na tabela fora dos serviços de push: nenhuma conexão, linha removida", async () => {
    montar([
      { ...subscription, id: "interna", endpoint: "https://10.0.0.5/admin" },
      { ...subscription, id: "porta", endpoint: "https://fcm.googleapis.com:8443/x" },
      subscription,
    ]);
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({ sent: 1 });
    expect(state.send.mock.calls.map(([s]) => s.endpoint)).toEqual([subscription.endpoint]);
    expect(ids()).toEqual(["sub-a"]);
  });

  it("serviço que nunca responde: termina no prazo e derruba a conexão", async () => {
    vi.useFakeTimers();
    try {
      state.send.mockReturnValue(new Promise(() => {}));
      const { sendPushToUser, PRAZO_DO_ENVIO_MS } = await import("@/lib/infra/push.server");
      const envio = expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
        "outbox_delivery_uncertain",
      );
      await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
      const { agent, timeout } = state.send.mock.calls[0]![2];
      const derrubar = vi.spyOn(agent, "destroy");
      expect(timeout).toBe(PRAZO_DO_ENVIO_MS);
      await vi.advanceTimersByTimeAsync(PRAZO_DO_ENVIO_MS);
      await envio;
      expect(derrubar).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps partial delivery uncertain without exposing endpoint/provider error", async () => {
    montar([subscription, subB]);
    state.send.mockResolvedValueOnce({ statusCode: 201 }).mockRejectedValueOnce({
      statusCode: 503,
      body: "provider-secret",
      endpoint: subscription.endpoint,
    });
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/endpoint-secret|provider-secret/);
    // falha temporária não apaga inscrição nenhuma
    expect(ids()).toEqual(["sub-a", "sub-b"]);
  });

  it("inscrição vencida (410) é apagada da tabela; a válida e a de outro usuário ficam", async () => {
    montar([subscription, subB, deOutro]);
    state.send
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410 });
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      subscriptions: 2,
      sent: 1,
      failed: 0,
    });
    expect(ids()).toEqual(["sub-a", "sub-outro"]);
  });

  it("keeps the effect uncertain when stale-subscription cleanup fails after another delivery", async () => {
    montar([subscription, subB], {
      erros: { "push_subscriptions.delete": { message: "db unavailable" } },
    });
    state.send
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce({ statusCode: 410 });
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).rejects.toThrow(
      "outbox_delivery_uncertain",
    );
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("confirms all deliveries (só as inscrições do próprio usuário)", async () => {
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toMatchObject({
      configured: true,
      subscriptions: 1,
      sent: 1,
      failed: 0,
    });
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0]?.[0]).toEqual({
      endpoint: subscription.endpoint,
      keys: { p256dh: "synthetic", auth: "synthetic" },
    });
  });

  it("sem VAPID: nada é lido nem enviado", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    const { sendPushToUser } = await import("@/lib/infra/push.server");
    await expect(sendPushToUser("user-a", { title: "QA" })).resolves.toEqual({
      configured: false,
      subscriptions: 0,
      sent: 0,
      failed: 0,
    });
    expect(state.sb!.chamadas).toEqual([]);
    expect(state.send).not.toHaveBeenCalled();
  });
});

describe("push para a loja: nunca diz sucesso sem ter enviado", () => {
  const LOJA = "11111111-1111-4111-8111-111111111111";
  function montarLoja(extra: Pick<OpcoesSupabaseMock, "erros" | "vazios"> = {}): void {
    state.sb = makeSupabaseMock(
      {
        shops: [{ id: "11111111-1111-4111-8111-111111111111", owner_id: "user-a" }],
        shop_members: [{ shop_id: "11111111-1111-4111-8111-111111111111", user_id: "user-b" }],
        push_subscriptions: [subscription, { ...subB, user_id: "user-b" }, deOutro],
      },
      { gravar: true, ...extra },
    );
  }

  it("aparelho ligado a OUTRA loja da mesma pessoa não recebe o aviso desta", async () => {
    state.sb = makeSupabaseMock(
      {
        shops: [{ id: LOJA, owner_id: "user-a" }],
        shop_members: [],
        push_subscriptions: [
          { ...subscription, id: "sub-desta", shop_id: LOJA },
          { ...subscription, id: "sub-sem-loja", shop_id: null },
          {
            ...subscription,
            id: "sub-outra-loja",
            shop_id: "33333333-3333-4333-8333-333333333333",
          },
        ],
      },
      { gravar: true },
    );
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(sendPushToShop(LOJA, { title: "QA" })).resolves.toMatchObject({
      ok: true,
      sent: 2,
    });
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("id de loja fora do formato não chega ao filtro do banco", async () => {
    montarLoja();
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(sendPushToShop("x),user_id.neq.0", { title: "QA" })).resolves.toMatchObject({
      ok: false,
    });
    expect(state.sb!.chamadas).toEqual([]);
  });

  it("envia para dono e membros, e devolve quantos foram", async () => {
    montarLoja();
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toEqual({
      ok: true,
      sent: 2,
      failed: 0,
    });
    expect(state.send).toHaveBeenCalledTimes(2);
  });

  it("parte recebeu e parte não: entrega parcial explícita (não é sucesso), com as contagens", async () => {
    montarLoja();
    state.send.mockRejectedValueOnce(Object.assign(new Error("boom"), { statusCode: 500 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(sendPushToShop(LOJA, { title: "QA" })).resolves.toEqual({
      ok: false,
      motivo: "entrega_parcial",
      sent: 1,
      failed: 1,
      repetivel: false,
    });
  });

  it("ninguém recebeu: falha de envio (não sucesso)", async () => {
    montarLoja();
    state.send.mockRejectedValue(Object.assign(new Error("boom"), { statusCode: 500 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toEqual({
      ok: false,
      motivo: "falha_envio",
      sent: 0,
      failed: 2,
      repetivel: true,
    });
  });

  it("todas as inscrições vencidas (410): limpa e NÃO confirma sucesso", async () => {
    montarLoja();
    state.send.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toMatchObject({
      ok: false,
      motivo: "falha_envio",
      sent: 0,
      // as vencidas já saíram: repetir não alcançaria ninguém
      repetivel: false,
    });
    expect(ids()).toEqual(["sub-outro"]);
  });

  it("uma entrega e um aparelho vencido (410): entrega parcial, não repetível, e a vencida sai", async () => {
    montarLoja();
    state.send.mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toEqual({
      ok: false,
      motivo: "entrega_parcial",
      sent: 1,
      failed: 1,
      repetivel: false,
    });
    expect(ids()).toHaveLength(2);
  });

  it("uma entrega, um vencido e a limpeza falha: continua entrega parcial (não repete)", async () => {
    montarLoja({ erros: { "push_subscriptions.delete": { message: "unavailable" } } });
    state.send.mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toMatchObject({ ok: false, motivo: "entrega_parcial", repetivel: false });
  });

  it("todas vencidas e a limpeza falha: falha de envio (ninguém recebeu)", async () => {
    montarLoja({ erros: { "push_subscriptions.delete": { message: "unavailable" } } });
    state.send.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toMatchObject({
      ok: false,
      motivo: "falha_envio",
      sent: 0,
    });
  });

  it("loja sem ninguém com notificações ativas: sem destinatários, não é sucesso", async () => {
    state.sb = makeSupabaseMock(
      {
        shops: [{ id: "11111111-1111-4111-8111-111111111111", owner_id: "user-a" }],
        shop_members: [],
        push_subscriptions: [deOutro],
      },
      { gravar: true },
    );
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toEqual({
      ok: false,
      motivo: "sem_destinatarios",
      sent: 0,
      failed: 0,
      repetivel: false,
    });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("loja sem dono nem membros: sem destinatários, nada é enviado", async () => {
    state.sb = makeSupabaseMock(
      { shops: [], shop_members: [], push_subscriptions: [subscription] },
      { gravar: true },
    );
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("22222222-2222-4222-8222-222222222222", { title: "QA" }),
    ).resolves.toMatchObject({
      ok: false,
      motivo: "sem_destinatarios",
    });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("erro ao ler os membros ou as inscrições volta como falha de leitura", async () => {
    montarLoja({ erros: { "shop_members.select": { message: "unavailable" } } });
    let mod = await import("@/lib/infra/push.server");
    await expect(
      mod.sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toMatchObject({
      ok: false,
      motivo: "falha_leitura",
    });
    vi.resetModules();
    montarLoja({ erros: { "push_subscriptions.select": { message: "unavailable" } } });
    mod = await import("@/lib/infra/push.server");
    await expect(
      mod.sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toMatchObject({
      ok: false,
      motivo: "falha_leitura",
    });
    expect(state.send).not.toHaveBeenCalled();
  });

  it("sem VAPID válido: não configurado, nada lido nem enviado", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    montarLoja();
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await expect(
      sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" }),
    ).resolves.toEqual({
      ok: false,
      motivo: "nao_configurado",
      sent: 0,
      failed: 0,
      repetivel: false,
    });
    expect(state.sb!.chamadas).toEqual([]);
  });

  it("o web-push recebe o par NORMALIZADO, mesmo com a chave em base64 padrão e com '='", async () => {
    const padrao = (b64url: string) => Buffer.from(b64url, "base64url").toString("base64");
    vi.stubEnv("VAPID_PUBLIC_KEY", `${padrao(PAR_SINTETICO.publica)}`);
    vi.stubEnv("VAPID_PRIVATE_KEY", padrao(PAR_SINTETICO.privada));
    montarLoja();
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" });
    expect(state.configure).toHaveBeenCalledWith(
      expect.any(String),
      PAR_SINTETICO.publica,
      PAR_SINTETICO.privada,
    );
  });

  it("privada com zero à esquerda (31 bytes, como o Node gera ~1 vez em 256): vai completa", async () => {
    // privada de 32 bytes que começa em 0x00: a variável de ambiente traz só 31
    const privada32 = Buffer.concat([Buffer.from([0]), randomBytes(31)]);
    privada32[1] = privada32[1]! | 0x01; // segundo byte diferente de zero
    const par = parDe(privada32);
    vi.stubEnv("VAPID_PUBLIC_KEY", par.publica);
    vi.stubEnv("VAPID_PRIVATE_KEY", privada32.subarray(1).toString("base64url"));
    montarLoja();
    const { sendPushToShop } = await import("@/lib/infra/push.server");
    await sendPushToShop("11111111-1111-4111-8111-111111111111", { title: "QA" });
    expect(state.configure).toHaveBeenCalledWith(expect.any(String), par.publica, par.privada);
    expect(Buffer.from(state.configure.mock.calls[0]![2] as string, "base64url")).toHaveLength(32);
  });
});

describe("inscrição do aparelho: aparelho compartilhado sem tomar a de outro", () => {
  // cópia nova a cada uso: o mock grava nas próprias linhas recebidas
  const ana = () => ({ ...subscription, id: "sub-ana", user_id: "ana", shop_id: "loja-ana" });
  const ANA = ana();
  const segredo = { endpoint: ANA.endpoint, p256dh: ANA.p256dh, auth: ANA.auth };
  const linha = () => (state.sb!.tabelas.push_subscriptions ?? [])[0];

  it("aparelho novo: grava em nome de quem pediu, com a loja informada", async () => {
    montar([]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(
      gravarInscricaoDoAparelho("ana", { ...segredo, shopId: "loja-ana", assumir: true }),
    ).resolves.toEqual({ ok: true });
    expect(linha()).toMatchObject({ user_id: "ana", shop_id: "loja-ana", endpoint: ANA.endpoint });
  });

  it("conferência ao abrir o app sem linha no servidor: não recria (sem loja) a inscrição", async () => {
    montar([]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("ana", segredo)).resolves.toEqual({
      ok: false,
      error: "sem_inscricao",
    });
    expect(state.sb!.tabelas.push_subscriptions ?? []).toEqual([]);
  });

  it("Ativar sem loja deixa o aparelho pessoal (quem tem várias lojas recebe de todas)", async () => {
    montar([ana()]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("ana", { ...segredo, assumir: true })).resolves.toEqual({
      ok: true,
    });
    expect(linha()).toMatchObject({ user_id: "ana", shop_id: null });
  });

  it("mesma pessoa regravando sem loja: mantém a loja que já estava", async () => {
    montar([ana()]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("ana", segredo)).resolves.toEqual({ ok: true });
    expect(linha()).toMatchObject({ user_id: "ana", shop_id: "loja-ana" });
  });

  it("outra pessoa no MESMO aparelho clica em Ativar (tem o segredo): passa para ela e zera a loja", async () => {
    montar([ana()]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("bia", { ...segredo, assumir: true })).resolves.toEqual({
      ok: true,
    });
    expect(linha()).toMatchObject({ user_id: "bia", shop_id: null });
  });

  it("só abrir o app logada como outra pessoa NÃO troca o dono da inscrição", async () => {
    montar([ana()]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("bia", segredo)).resolves.toEqual({
      ok: false,
      error: "de_outra_pessoa",
    });
    expect(linha()).toMatchObject({ user_id: "ana", shop_id: "loja-ana" });
  });

  it("atualização e remoção só valem para a MESMA linha conferida (corrida de troca de dono)", async () => {
    montar([ana()]);
    const mod = await import("@/lib/infra/push.server");
    await mod.gravarInscricaoDoAparelho("bia", { ...segredo, assumir: true });
    await mod.removerInscricaoDoAparelho("bia", segredo);
    const mutacoes = state.sb!.chamadas.filter(
      (c) =>
        c.tabela === "push_subscriptions" && (c.operacao === "update" || c.operacao === "delete"),
    );
    expect(mutacoes).toHaveLength(2);
    for (const m of mutacoes) {
      expect(m.filtros.map(([, col]) => col).sort()).toEqual(["auth", "id", "p256dh", "user_id"]);
    }
  });

  it("outra pessoa só com o endpoint (sem o segredo): recusado, linha intacta", async () => {
    montar([ana()]);
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(
      gravarInscricaoDoAparelho("intrusa", { ...segredo, auth: "outro", p256dh: "outro" }),
    ).resolves.toEqual({ ok: false, error: "forbidden" });
    expect(linha()).toMatchObject({ user_id: "ana", shop_id: "loja-ana", auth: ANA.auth });
  });

  it("remover: a dona remove; quem tem o segredo remove a de outra; sem segredo não", async () => {
    montar([ana()]);
    let mod = await import("@/lib/infra/push.server");
    await expect(
      mod.removerInscricaoDoAparelho("intrusa", { ...segredo, auth: "x", p256dh: "x" }),
    ).resolves.toEqual({ ok: false, error: "forbidden" });
    expect(ids()).toEqual(["sub-ana"]);
    await expect(mod.removerInscricaoDoAparelho("bia", segredo)).resolves.toEqual({
      ok: true,
      removidas: 1,
    });
    expect(ids()).toEqual([]);
    vi.resetModules();
    mod = await import("@/lib/infra/push.server");
    await expect(mod.removerInscricaoDoAparelho("ana", segredo)).resolves.toEqual({
      ok: true,
      removidas: 0,
    });
  });

  it("remoção com as chaves ANTIGAS da mesma pessoa não apaga a inscrição nova (mesmo endereço)", async () => {
    montar([ana()]);
    const { removerInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(
      removerInscricaoDoAparelho("ana", { ...segredo, auth: "velha", p256dh: "velha" }),
    ).resolves.toEqual({ ok: true, removidas: 0 });
    expect(ids()).toEqual(["sub-ana"]);
  });

  it("duas abas ativando juntas: quem perde o INSERT para a MESMA inscrição também conclui", async () => {
    montar([]);
    const original = state.sb!.from.bind(state.sb);
    let leituras = 0;
    // a 1ª leitura não vê a linha (a outra aba ainda não gravou); o INSERT colide
    state.sb!.from = ((tabela: string) => {
      const consulta = original(tabela);
      if (tabela !== "push_subscriptions") return consulta;
      return new Proxy(consulta, {
        get(alvo, prop, recebedor) {
          if (prop === "insert") {
            return () => {
              state.sb!.tabelas.push_subscriptions = [ana()];
              return Promise.resolve({
                data: null,
                error: { code: "23505", message: "duplicate" },
              });
            };
          }
          if (prop === "select") {
            leituras += 1;
            if (leituras === 1) {
              return () => ({
                eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
              });
            }
          }
          return Reflect.get(alvo, prop, recebedor);
        },
      });
    }) as NonNullable<typeof state.sb>["from"];
    const { gravarInscricaoDoAparelho } = await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("ana", { ...segredo, assumir: true })).resolves.toEqual({
      ok: true,
    });
  });

  it("falha ao ler a inscrição: não grava nem remove", async () => {
    montar([ana()], { erros: { "push_subscriptions.select": { message: "unavailable" } } });
    const { gravarInscricaoDoAparelho, removerInscricaoDoAparelho } =
      await import("@/lib/infra/push.server");
    await expect(gravarInscricaoDoAparelho("ana", segredo)).resolves.toEqual({
      ok: false,
      error: "falha_gravacao",
    });
    await expect(removerInscricaoDoAparelho("ana", segredo)).resolves.toEqual({
      ok: false,
      error: "falha_remocao",
    });
  });
});
