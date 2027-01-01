/**
 * B2: prova de posse em lote (prova-em-lote-meta.server.ts). A Graph API é simulada pelo fetch que a
 * MESMA função do salvar (provarPosseDoNumeroMeta) usa; nenhuma chamada sai para a Meta. Casos: prova
 * ok, token inválido, número de outro WABA, erro de rede e limite estourado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const g = vi.hoisted(() => ({
  admin: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  logs: [] as unknown[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return g.admin;
  },
}));
vi.mock("@/lib/infra/logger", () => {
  const anotar = (...a: unknown[]) => void g.logs.push(a);
  return { logger: { info: anotar, warn: anotar, error: anotar, debug: anotar } };
});
vi.mock("@/lib/infra/secrets.server", async (original) => ({
  ...(await original<typeof import("@/lib/infra/secrets.server")>()),
  // envelope sintético "enc:<segredo>"; qualquer outro não decifra
  decryptSecret: async (v: string | null | undefined) =>
    v?.startsWith("enc:") ? v.slice(4) : null,
}));

import { provarPosseEmLote } from "@/lib/atendimento/prova-em-lote-meta.server";

const DONA_PLATAFORMA = "00000000-0000-4000-8000-0000000000aa";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** linha "a confirmar"; o WABA decide o que a Meta simulada responde */
function linha(n: number, waba: string, extra: Record<string, unknown> = {}) {
  return {
    id: id(n),
    shop_id: `loja-${n}`,
    provider: "cloud_api",
    kind: "whatsapp",
    enabled: true,
    config: { phone_number_id: `5561999990${n}00`, waba_id: waba },
    secret_refs: {},
    credentials_enc: { accessToken: `enc:token-da-loja-${n}` },
    updated_at: "2026-12-01T00:00:00Z",
    phone_ownership_verified_at: null,
    phone_ownership_waba_id: null,
    phone_ownership_verified_by: null,
    ...extra,
  };
}

const resposta = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

/** Meta simulada: o WABA da URL escolhe o caso (111111 ok, 222222 token inválido, 333333 outro WABA, 444444 rede, 555555 limite) */
const meta = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  if (u.includes("/444444/")) throw new TypeError("fetch failed");
  if (u.includes("/555555/")) return resposta(429, { error: { code: 4 } });
  if (u.includes("/222222/")) return resposta(401, { error: { code: 190 } });
  if (u.includes("/333333/")) return resposta(200, { data: [{ id: "999999999999" }] });
  // 111111: devolve o número da loja cujo token veio no cabeçalho
  const n = /token-da-loja-(\d)/.exec(auth)?.[1] ?? "x";
  return resposta(200, { data: [{ id: `5561999990${n}00`, display_phone_number: "+55 61" }] });
});

function banco(linhas: Record<string, unknown>[]) {
  g.admin = makeSupabaseMock({ integration_providers: linhas }, { gravar: true });
  return g.admin;
}
const tabela = () => g.admin!.tabelas.integration_providers as Record<string, unknown>[];
const rodar = (extra: Partial<Parameters<typeof provarPosseEmLote>[0]> = {}) =>
  provarPosseEmLote({
    executadoPor: DONA_PLATAFORMA,
    fetchImpl: meta as unknown as typeof fetch,
    esperar: async () => {},
    ...extra,
  });

beforeEach(() => {
  meta.mockClear();
  g.logs = [];
});

describe("prova de posse em lote", () => {
  it("prova ok: grava a posse como o salvar (quando, WABA, quem) com o token da própria loja", async () => {
    banco([linha(1, "111111")]);
    const r = await rodar();
    expect(r).toMatchObject({ conferidas: 1, provadas: 1, aConfirmar: [], proximo: null });
    expect(tabela()[0]).toMatchObject({
      phone_ownership_waba_id: "111111",
      phone_ownership_verified_by: DONA_PLATAFORMA,
    });
    expect(tabela()[0]!.phone_ownership_verified_at).toEqual(expect.any(String));
    const [url, init] = meta.mock.calls[0]!;
    expect(String(url)).toContain("/111111/phone_numbers");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token-da-loja-1");
  });

  it.each([
    ["token inválido", "222222", "token_invalido"],
    ["número de outro WABA", "333333", "nao_pertence"],
    ["erro de rede", "444444", "indisponivel"],
    ["limite estourado (429)", "555555", "indisponivel"],
  ] as const)("%s: continua a confirmar e entra no relatório (%s)", async (_, waba, motivo) => {
    banco([linha(1, waba)]);
    const r = await rodar();
    expect(r.provadas).toBe(0);
    expect(r.aConfirmar).toEqual([{ shopId: "loja-1", numero: "…0100", motivo }]);
    expect(tabela()[0]!.phone_ownership_verified_at).toBeNull();
  });

  it("três respostas seguidas sem conclusão param o lote, com o cursor no ponto de retomada", async () => {
    banco([
      linha(1, "111111"),
      linha(2, "555555"),
      linha(3, "444444"),
      linha(4, "555555"),
      linha(5, "111111"),
    ]);
    const r = await rodar();
    expect(r.interrompidaPelaMeta).toBe(true);
    expect(r.provadas).toBe(1);
    expect(r.conferidas).toBe(4);
    // retoma depois da última linha concluída (a 1), refazendo as três sem resposta
    expect(r.proximo).toBe(id(1));
    expect(tabela()[4]!.phone_ownership_verified_at).toBeNull();
    expect(meta).toHaveBeenCalledTimes(4);
  });

  it("orçamento de tempo: passou dele entre uma loja e outra, para e devolve o cursor", async () => {
    banco([linha(1, "111111"), linha(2, "111111"), linha(3, "111111")]);
    let relogio = 0;
    const metaLenta = (async (url: string, init?: RequestInit) => {
      relogio += 1500;
      return meta(url, init);
    }) as unknown as typeof fetch;
    const r = await rodar({ orcamentoMs: 1000, agora: () => relogio, fetchImpl: metaLenta });
    expect(r).toMatchObject({ conferidas: 1, provadas: 1, aConfirmar: [], proximo: id(1) });
    expect(tabela()[1]!.phone_ownership_verified_at).toBeNull();
  });

  it("orçamento acaba antes da consulta de uma loja: ela fica para a próxima chamada, fora do relatório", async () => {
    banco([linha(1, "111111"), linha(2, "111111")]);
    let relogio = 0;
    // a 2 passa pela checagem do começo; a pausa empurra o relógio e a consulta dela não sai
    const r = await rodar({
      orcamentoMs: 1000,
      agora: () => relogio,
      esperar: async () => {
        relogio += 1200;
      },
    });
    expect(r).toMatchObject({ conferidas: 1, provadas: 1, aConfirmar: [], proximo: id(1) });
    expect(meta).toHaveBeenCalledTimes(1);
    expect(tabela()[1]!.phone_ownership_verified_at).toBeNull();
  });

  it("linha antiga com espaço em volta do id: fica a confirmar (dados incompletos), sem chamar a Meta", async () => {
    banco([
      linha(1, "111111", { config: { phone_number_id: " 5561999990100 ", waba_id: "111111" } }),
    ]);
    const r = await rodar();
    expect(r.aConfirmar).toEqual([
      { shopId: "loja-1", numero: expect.any(String), motivo: "dados_incompletos" },
    ]);
    expect(meta).not.toHaveBeenCalled();
    expect(tabela()[0]!.phone_ownership_verified_at).toBeNull();
  });

  it("falha passageira no meio, com loja provada depois: o cursor segue e a chamada pede nova passada do começo", async () => {
    banco([linha(1, "444444"), linha(2, "111111")]);
    const r = await rodar();
    expect(r).toMatchObject({ provadas: 1, interrompidaPelaMeta: false, voltarDoComeco: true });
    expect(r.aConfirmar).toEqual([
      { shopId: "loja-1", numero: expect.any(String), motivo: "indisponivel" },
    ]);
    // a nova passada do começo reencontra a loja 1, que segue sem posse
    meta.mockClear();
    const segunda = await rodar();
    expect(segunda.conferidas).toBe(1);
    expect(meta).toHaveBeenCalledTimes(1);
  });

  it("só falha definitiva: não pede nova passada", async () => {
    banco([linha(1, "222222"), linha(2, "111111")]);
    const r = await rodar();
    expect(r.voltarDoComeco).toBe(false);
  });

  it("ritmo: espera a pausa entre uma loja e a próxima", async () => {
    banco([linha(1, "111111"), linha(2, "111111"), linha(3, "111111")]);
    const esperar = vi.fn(async () => {});
    await rodar({ esperar, pausaMs: 750 });
    expect(esperar).toHaveBeenCalledTimes(2);
    expect(esperar).toHaveBeenCalledWith(750);
  });

  it("lê só as linhas ligadas a confirmar com número: provada, sem número, outro tipo e desligada ficam fora", async () => {
    banco([
      linha(1, "111111", { phone_ownership_verified_at: "2026-12-01T00:00:00Z" }),
      linha(2, "111111", { config: { phone_number_id: "", waba_id: "111111" } }),
      linha(3, "111111", { kind: "email" }),
      linha(5, "111111", { enabled: false }),
      linha(4, "111111"),
    ]);
    const r = await rodar();
    expect(r).toMatchObject({ conferidas: 1, provadas: 1 });
    expect(meta).toHaveBeenCalledTimes(1);
  });

  it("reexecutável: a segunda rodada não acha nada para provar", async () => {
    banco([linha(1, "111111"), linha(2, "333333")]);
    await rodar();
    const segunda = await rodar();
    // a que falhou volta a ser conferida; a provada, não
    expect(segunda).toMatchObject({ conferidas: 1, provadas: 0 });
    expect(segunda.aConfirmar[0]).toMatchObject({ shopId: "loja-2", motivo: "nao_pertence" });
  });

  it("cursor: lote de 2 em 3 linhas devolve o próximo, e a chamada seguinte termina", async () => {
    banco([linha(1, "111111"), linha(2, "111111"), linha(3, "111111")]);
    const a = await rodar({ limite: 2 });
    expect(a).toMatchObject({ conferidas: 2, provadas: 2, proximo: id(2) });
    const b = await rodar({ limite: 2, depois: a.proximo });
    expect(b).toMatchObject({ conferidas: 1, provadas: 1, proximo: null });
  });

  it("linha antiga: usa o token de secret_refs; envelope que não decifra fica a confirmar sem chamar a Meta", async () => {
    banco([
      linha(1, "111111", {
        credentials_enc: {},
        secret_refs: { access_token: "token-da-loja-1" },
      }),
      linha(2, "111111", { credentials_enc: { accessToken: "envelope-quebrado" } }),
    ]);
    const r = await rodar();
    expect(r.provadas).toBe(1);
    expect(r.aConfirmar).toEqual([{ shopId: "loja-2", numero: "…0200", motivo: "token_ilegivel" }]);
    expect(meta).toHaveBeenCalledTimes(1);
  });

  it("a linha mudou enquanto a Meta respondia: nada é gravado (mudou_durante)", async () => {
    banco([linha(1, "111111")]);
    meta.mockImplementationOnce(async () => {
      Object.assign(tabela()[0]!, { config: {}, updated_at: "2026-12-01T00:00:09Z" });
      return resposta(200, { data: [{ id: "5561999990100" }] });
    });
    const r = await rodar();
    expect(r.aConfirmar).toEqual([{ shopId: "loja-1", numero: "…0100", motivo: "mudou_durante" }]);
    expect(tabela()[0]!.phone_ownership_verified_at).toBeNull();
  });

  it("conta as linhas com token em texto puro em secret_refs (pendência), sem mexer nelas", async () => {
    banco([
      linha(1, "111111", { credentials_enc: {}, secret_refs: { access_token: "token-da-loja-1" } }),
      linha(2, "111111", { secret_refs: { access_token: "token-da-loja-2" } }),
      linha(3, "111111", { secret_refs: { verify_token: "vt" } }),
      linha(4, "111111", { kind: "email", secret_refs: { access_token: "x" } }),
    ]);
    const r = await rodar();
    // provadas, as duas seguem com o texto puro: a prova só prova a posse
    expect(r.provadas).toBe(3);
    expect(r.comTokenEmTextoPuro).toBe(2);
    expect(tabela()[0]!.secret_refs).toEqual({ access_token: "token-da-loja-1" });
  });

  it("rotina do serviço: verified_by fica vazio", async () => {
    banco([linha(1, "111111")]);
    await rodar({ executadoPor: null });
    expect(tabela()[0]!.phone_ownership_verified_by).toBeNull();
  });

  it("nem o relatório nem o log levam o token ou o número inteiro", async () => {
    banco([linha(1, "111111"), linha(2, "222222"), linha(3, "333333")]);
    const r = await rodar();
    const tudo = JSON.stringify([r, g.logs]);
    expect(tudo).not.toMatch(/token-da-loja/);
    expect(tudo).not.toMatch(/5561999990/);
  });
});
