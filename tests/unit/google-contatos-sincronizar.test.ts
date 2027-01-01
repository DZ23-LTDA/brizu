import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Simula o banco e o Google para provar as regras da sincronização:
 * nunca duplicar contato, nunca cruzar lojas, e repetir só o que é temporário.
 */
const SENHA = "11111111-2222-3333-4444-555555555555";
/* Só o lado do Google e as respostas das funções de reserva; o banco é o mock único. */
const estado = {
  /** resposta de brizu_reservar_contato_google (criar | reconciliar | atualizar | negado | ocupado) */
  reserva: "criar" as string,
  /** contato já salvo (a reserva "atualizar" devolve a linha com ele) */
  vinculo: null as null | { resource_name: string; etag: string | null },
  renovaOk: true,
  tokenTemporario: false,
  // a conexão foi trocada (reconectou outra conta) entre a leitura e o token
  conexaoMudou: false,
  // registro do envio recusado (desconectando ou reconectou outra conta)
  envioNegado: false,
  envios: [] as string[],
};
const banco = { sb: null as null | ReturnType<typeof makeSupabaseMock> };
/** falhas de banco por "tabela.operação", lidas na hora de cada chamada */
const erros: Record<string, { message: string }> = {};

/**
 * Mock único do Supabase em modo estrito (correção 11): cliente, profissional,
 * lojas, conexões do Google e vínculos de contato são tabelas de verdade. Há
 * OUTRO profissional com a mesma credencial cifrada: marcar a conexão como
 * vencida nunca pode alcançá-lo. A reserva (brizu_reservar_contato_google)
 * cria a linha do vínculo como a função do banco.
 */
function montar(
  o: {
    profLoja?: string;
    donoDaLoja?: string;
    refresh?: string | null;
    arquivado?: string | null;
  } = {},
) {
  banco.sb = makeSupabaseMock(
    {
      clients: [
        {
          id: "c1",
          shop_id: "loja-1",
          name: "Ana",
          phone: "11988887777",
          email: null,
          archived_at: o.arquivado ?? null,
        },
      ],
      professionals: [{ id: "p1", shop_id: o.profLoja ?? "loja-1", user_id: "u1" }],
      shops: [
        { id: "loja-1", owner_id: o.donoDaLoja ?? "u1" },
        { id: "loja-2", owner_id: "u2" },
      ],
      professional_calendar_tokens: [
        {
          professional_id: "p1",
          provider: "google",
          state: "CONNECTED",
          scope: "openid https://www.googleapis.com/auth/contacts",
          email: "Dona@Gmail.com",
          refresh_token_enc: o.refresh === undefined ? "cifra-1" : o.refresh,
          error_message: null,
        },
        {
          professional_id: "p2",
          provider: "google",
          state: "CONNECTED",
          scope: "openid https://www.googleapis.com/auth/contacts",
          // mesmo e-mail e mesma credencial: só o profissional distingue
          email: "Dona@Gmail.com",
          // a MESMA credencial (ou a mesma falta dela) do profissional p1
          refresh_token_enc: o.refresh === undefined ? "cifra-1" : o.refresh,
          error_message: null,
        },
      ],
      client_google_contacts: [],
    },
    {
      gravar: true,
      erros,
      rpc: {
        brizu_reservar_contato_google: (a) => {
          const args = a as Record<string, string>;
          if (estado.reserva === "erro")
            return { data: null, error: { message: "banco fora do ar" } };
          if (["negado", "ocupado"].includes(estado.reserva)) return estado.reserva;
          const linhas = banco.sb!.tabelas.client_google_contacts!;
          const linha = {
            client_id: args.p_client,
            shop_id: args.p_shop,
            professional_id: args.p_professional,
            conta_google: args.p_conta,
            reserva: SENHA,
            resource_name: estado.vinculo?.resource_name ?? null,
            etag: estado.vinculo?.etag ?? null,
          };
          const i = linhas.findIndex((l) => l.client_id === args.p_client);
          if (i >= 0) linhas[i] = linha;
          else linhas.push(linha);
          return `${estado.reserva}:${SENHA}`;
        },
        brizu_renovar_reserva_contato: () => estado.renovaOk,
      },
    },
  );
}
const vinculo = () => banco.sb!.tabelas.client_google_contacts![0];
const conexao = (prof = "p1") =>
  banco.sb!.tabelas.professional_calendar_tokens!.find((t) => t.professional_id === prof)!;
/** o que foi gravado no vínculo, na ordem */
const gravacoesVinculo = () =>
  banco
    .sb!.chamadas.filter((c) => c.tabela === "client_google_contacts" && c.operacao === "update")
    .map((c) => c.dados as Record<string, unknown>);
/** a dona reconectou (outra credencial) enquanto o Google respondia */
const reconectar = () => {
  conexao().refresh_token_enc = "cifra-2";
};

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return banco.sb;
  },
}));

vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  iniciarEnvioGoogle: async (_p: string, conexao: string | null) => {
    if (conexao !== "cifra-1") throw new Error("teste: envio tem de usar a conexao lida");
    if (estado.envioNegado) return null;
    estado.envios.push("inicio");
    return "envio-1";
  },
  terminarEnvioGoogle: async () => {
    // quantas chamadas ao Google já tinham acontecido quando o registro fechou
    estado.envios.push(`fim:${chamadas.length}`);
  },
  GOOGLE_CONTACTS_SCOPE: "https://www.googleapis.com/auth/contacts",
  getCalendarTokenRow: async () => ({
    email: "Dona@Gmail.com",
    state: "CONNECTED",
    scope: "openid https://www.googleapis.com/auth/contacts",
  }),
  getValidAccessToken: async (_p: string, o?: { estrito?: boolean; conexao?: string }) => {
    if (!o?.estrito) throw new Error("teste: tem de pedir o modo estrito");
    if (o.conexao !== "cifra-1") throw new Error("teste: o token tem de ser preso a conexao lida");
    if (estado.conexaoMudou) throw new Error("google_token_temporario:conexao_mudou");
    if (estado.tokenTemporario) throw new Error("google_token_temporario:leitura");
    return "token-de-teste";
  },
}));

type Chamada = { url: string; method: string; body?: Record<string, unknown> };
let chamadas: Chamada[] = [];
let respostas: ((c: Chamada) => Response | null)[] = [];

// a 1ª importação do módulo é lenta sob carga (vários segundos): aquecida aqui, com orçamento próprio,
// para nenhum caso estourar o limite de 5 s ao importá-lo dentro de si
beforeAll(async () => {
  await import("@/lib/clientes/google-contatos.server");
}, 60_000);

beforeEach(() => {
  for (const k of Object.keys(erros)) delete erros[k];
  estado.reserva = "criar";
  estado.vinculo = null;
  estado.renovaOk = true;
  estado.tokenTemporario = false;
  estado.conexaoMudou = false;
  estado.envioNegado = false;
  estado.envios = [];
  montar();
  chamadas = [];
  respostas = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { method: string; body?: string }) => {
      const c: Chamada = {
        url,
        method: init.method,
        body: init.body ? JSON.parse(init.body) : undefined,
      };
      chamadas.push(c);
      for (const r of respostas) {
        const x = r(c);
        if (x) return x;
      }
      // padrão: ler um contato existente (antes de atualizar, o Brizu sempre lê
      // o atual para mesclar) devolve o contato com etag
      if (c.method === "GET" && /\/people\/c[^/:?]*\?personFields=/.test(c.url)) {
        return new Response(JSON.stringify({ etag: "e-atual" }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }),
  );
});

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

describe("sincronizarClienteNoGoogle", () => {
  it("primeira vez: cria o contato com o marcador do cliente e salva o vínculo", async () => {
    respostas.push((c) =>
      c.url.includes("people:createContact")
        ? json({ resourceName: "people/c9", etag: "e1" })
        : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
    const criar = chamadas.find((c) => c.url.includes("createContact"))!;
    expect(criar.body?.externalIds).toEqual([{ type: "brizu", value: "c1" }]);
    // o vínculo gravado é o desta reserva, da loja e do profissional do cliente
    expect(vinculo()).toMatchObject({
      client_id: "c1",
      shop_id: "loja-1",
      professional_id: "p1",
      reserva: SENHA,
      resource_name: "people/c9",
      etag: "e1",
    });
    expect(banco.sb!.chamadasRpc[0]).toEqual({
      nome: "brizu_reservar_contato_google",
      args: { p_client: "c1", p_shop: "loja-1", p_professional: "p1", p_conta: expect.any(String) },
    });
  });

  it("tentativa anterior criou e caiu: acha pelo marcador e NÃO cria outro", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) =>
      c.url.includes("people/me/connections")
        ? json({
            connections: [
              { resourceName: "people/c1outro", externalIds: [{ type: "brizu", value: "zz" }] },
              {
                resourceName: "people/c7",
                etag: "e7",
                externalIds: [{ type: "brizu", value: "c1" }],
              },
            ],
          })
        : null,
    );
    respostas.push((c) => (c.url.includes(":updateContact") ? json({ etag: "e8" }) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("atualizado");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
    expect(vinculo()).toMatchObject({ resource_name: "people/c7" });
  });

  it("ATAQUE: a lista do Google chega cortada: não vale como 'não existe', e nada é criado", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) =>
      c.url.includes("people/me/connections") ? new Response('{"connections":[{"res') : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow();
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("reconciliar sem marcador encontrado: aí sim cria", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({ connections: [] }) : null));
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/c3", etag: "e" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
  });

  it("erro 5xx ao criar mantém a reserva (pode ter criado) e pede nova tentativa", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 503) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    // a reserva fica (o Google pode ter criado): a próxima tentativa reconcilia
    expect(vinculo()).toMatchObject({ reserva: SENHA, resource_name: null });
  });

  it("recusa 4xx ao criar libera a reserva e falha de forma visível (nunca entregue)", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 400) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/recusado_400/);
    // reserva solta: o vínculo some da tabela
    expect(banco.sb!.tabelas.client_google_contacts).toEqual([]);
  });

  it("4xx ao criar não solta a reserva que outro processador já assumiu", async () => {
    const outraSenha = "99999999-9999-4999-8999-999999999999";
    respostas.push((c) => {
      if (!c.url.includes("createContact")) return null;
      vinculo()!.reserva = outraSenha;
      return json({}, 400);
    });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/recusado_400/);
    expect(banco.sb!.tabelas.client_google_contacts).toEqual([
      expect.objectContaining({ reserva: outraSenha }),
    ]);
  });

  it("4xx ao criar não apaga um vínculo que já tem contato salvo", async () => {
    respostas.push((c) => {
      if (!c.url.includes("createContact")) return null;
      vinculo()!.resource_name = "people/salvo";
      return json({}, 400);
    });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/recusado_400/);
    expect(vinculo()).toMatchObject({ resource_name: "people/salvo" });
  });

  it("outro processador criando agora: não cria, tenta depois", async () => {
    estado.reserva = "ocupado";
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/ocupado/);
    expect(chamadas).toHaveLength(0);
  });

  it("profissional de outra loja nunca recebe o cliente", async () => {
    montar({ profLoja: "loja-2" });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("evento de outra loja (tenant diferente) é recusado", async () => {
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-2")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("profissional que não é o dono da loja não recebe os clientes", async () => {
    montar({ donoDaLoja: "outra-pessoa" });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("erro do banco na reserva: pede nova tentativa, sem chamar o Google", async () => {
    estado.reserva = "erro";
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/reserva/);
    expect(chamadas).toHaveLength(0);
  });

  it("banco recusa a reserva (cliente de outra loja): não chama o Google", async () => {
    estado.reserva = "negado";
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("achou pelo marcador mas o contato foi apagado antes do PATCH: recria, não finge sucesso", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) =>
      c.url.includes("people/me/connections")
        ? json({
            connections: [
              {
                resourceName: "people/c7",
                etag: "e7",
                externalIds: [{ type: "brizu", value: "c1" }],
              },
            ],
          })
        : null,
    );
    respostas.push((c) => (c.url.includes(":updateContact") ? json({}, 404) : null));
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/c8", etag: "e" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
    // grava o achado pelo marcador, esquece quando ele sumiu e grava o recriado
    expect(gravacoesVinculo().map((g) => g.resource_name)).toEqual([
      "people/c7",
      null,
      "people/c8",
    ]);
    expect(vinculo()).toMatchObject({ resource_name: "people/c8" });
  });

  it("erro desconhecido do Google ao atualizar nunca vira sucesso", async () => {
    estado.reserva = "atualizar";
    estado.vinculo = { resource_name: "people/c5", etag: "e5" };
    respostas.push((c) => (c.url.includes(":updateContact") ? json({}, 422) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
  });

  it("erro do banco ao ler o token pede nova tentativa (nunca 'entregue')", async () => {
    erros["professional_calendar_tokens.select"] = { message: "banco fora do ar" };
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/leitura_token/);
    expect(chamadas).toHaveLength(0);
  });

  it("reserva tomada por outro processador: para antes de criar no Google", async () => {
    estado.renovaOk = false;
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/x", etag: "e" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("erro do banco ao ler o vínculo existente nunca cria outro contato", async () => {
    estado.reserva = "atualizar";
    erros["client_google_contacts.select"] = { message: "banco fora do ar" };
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /leitura_vinculo/,
    );
    expect(chamadas).toHaveLength(0);
  });

  it("falha temporária ao obter o token pede nova tentativa (nunca 'token inválido')", async () => {
    estado.tokenTemporario = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    expect(chamadas).toHaveLength(0);
  });

  it("conta trocada no meio da sincronização: não chama o Google com a conta nova", async () => {
    estado.conexaoMudou = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    expect(chamadas).toHaveLength(0);
    expect(banco.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });

  it("reconectou outra conta logo antes de criar: não envia o cliente ao Google", async () => {
    // o registro do envio é recusado: a conexão já não é a mesma/CONNECTED
    estado.envioNegado = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/conexao_mudou/);
    expect(chamadas.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("reconectou outra conta DURANTE a criação: apaga o contato da conta antiga", async () => {
    // a dona reconecta enquanto o Google cria o contato
    respostas.push((c) => {
      if (c.url.includes("people:createContact")) {
        reconectar();
        return json({ resourceName: "people/c9", etag: "e1" });
      }
      return c.url.includes(":deleteContact") ? json({}) : null;
    });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /conexao_mudou_desfeito/,
    );
    const criou = chamadas.find((c) => c.url.includes("createContact"));
    const apagou = chamadas.find((c) => c.url.includes(":deleteContact"));
    // apagar acontece ANTES de fechar o registro do envio
    const posApagar = chamadas.findIndex((c) => c.url.includes(":deleteContact")) + 1;
    expect(estado.envios).toContain(`fim:${posApagar}`);
    expect(criou).toBeTruthy();
    expect(apagou?.method).toBe("DELETE");
    // o vínculo nunca aponta para o contato da conta antiga
    expect(vinculo()?.resource_name ?? null).toBeNull();
    expect(gravacoesVinculo().filter((g) => typeof g.resource_name === "string")).toEqual([]);
  });

  it("token revogado (401) na busca de reconciliação vira token inválido, sem repetir", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("reserva trocada entre criar no Google e salvar: não confirma, tenta de novo", async () => {
    respostas.push((c) => {
      if (!c.url.includes("createContact")) return null;
      // outro processador assumiu a reserva enquanto o Google respondia
      vinculo()!.reserva = "99999999-9999-4999-8999-999999999999";
      return json({ resourceName: "people/c9", etag: "e1" });
    });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/vinculo/);
  });

  it("403 do Google (API desligada/escopo/política) nunca vira entregue", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:criar/,
    );
  });

  it("403 na busca de reconciliação também falha de forma visível", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:listar/,
    );
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("403 ao atualizar contato existente também falha de forma visível", async () => {
    estado.reserva = "atualizar";
    estado.vinculo = { resource_name: "people/c5", etag: "e5" };
    respostas.push((c) => (c.url.includes(":updateContact") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:atualizar/,
    );
  });

  it("401 com falha ao soltar a reserva: ela fica e a próxima tentativa reconcilia sem duplicar", async () => {
    erros["client_google_contacts.delete"] = { message: "banco fora do ar" };
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    // o servidor TENTOU soltar a reserva 3 vezes (o banco falhou em todas)
    expect(
      banco.sb!.chamadas.filter(
        (c) => c.tabela === "client_google_contacts" && c.operacao === "delete",
      ),
    ).toHaveLength(3);
    // a reserva não foi solta (sem contato): vence em 60 s e vira "reconciliar"
    // (provado em tests/sql/contatos-reserva-comportamento.sql)
    expect(vinculo()).toMatchObject({ reserva: SENHA, resource_name: null });
    // a dona reconecta; a próxima tentativa procura pelo marcador antes de criar
    delete erros["client_google_contacts.delete"];
    conexao().state = "CONNECTED";
    estado.reserva = "reconciliar";
    respostas.length = 0;
    chamadas.length = 0;
    respostas.push((c) =>
      c.url.includes("people/me/connections") ? json({ connections: [] }) : null,
    );
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/c9", etag: "e1" }) : null,
    );
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
    const ordem = chamadas.map((c) =>
      c.url.includes("connections") ? "busca" : c.url.includes("createContact") ? "cria" : "outro",
    );
    expect(ordem.indexOf("busca")).toBeGreaterThanOrEqual(0);
    expect(ordem.indexOf("busca")).toBeLessThan(ordem.indexOf("cria"));
    expect(chamadas.filter((c) => c.url.includes("createContact"))).toHaveLength(1);
    expect(vinculo()).toMatchObject({ resource_name: "people/c9" });
  });

  it("403 com falha ao soltar a reserva: erro temporário (a fila tenta de novo), não some em silêncio", async () => {
    erros["client_google_contacts.delete"] = { message: "banco fora do ar" };
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /temporario:soltar_reserva/,
    );
    expect(vinculo()).toMatchObject({ reserva: SENHA, resource_name: null });
  });

  it("recusa 4xx com falha ao soltar a reserva: erro temporário, a reserva não fica presa calada", async () => {
    erros["client_google_contacts.delete"] = { message: "banco fora do ar" };
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 400) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /temporario:soltar_reserva/,
    );
  });
  it("falha persistente ao soltar a reserva: a fila só tenta de novo depois de ela vencer", async () => {
    erros["client_google_contacts.delete"] = { message: "banco fora do ar" };
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 400) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    const erro = await sincronizarClienteNoGoogle("c1", "p1", "loja-1").catch((e: unknown) => e);
    expect(erro).toMatchObject({
      message: expect.stringMatching(/temporario:soltar_reserva/),
      atrasoMinimoMs: 65_000,
    });
  });

  it("reserva ocupada: a fila espera o prazo da reserva (não esgota as tentativas em ~15 s)", async () => {
    estado.reserva = "ocupado";
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    const erro = await sincronizarClienteNoGoogle("c1", "p1", "loja-1").catch((e: unknown) => e);
    expect(erro).toMatchObject({ atrasoMinimoMs: 65_000 });
  });

  it("falha curta ao soltar a reserva: repete na hora e libera (a fila não fica presa em 'ocupado')", async () => {
    let falhas = 0;
    Object.defineProperty(erros, "client_google_contacts.delete", {
      configurable: true,
      enumerable: true,
      get() {
        falhas += 1;
        if (falhas >= 2) delete erros["client_google_contacts.delete"];
        return { message: "banco piscou" };
      },
    });
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 400) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    // 400 continua visível como recusa, mas a reserva foi solta na 3ª tentativa
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /google_contacts_recusado_400/,
    );
    expect(falhas).toBe(2);
    expect(vinculo()).toBeUndefined();
  });

  it("401 do Google marca a conexão como vencida (a tela pede reconectar)", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(conexao()).toMatchObject({ state: "TOKEN_EXPIRED", error_message: "contacts_401" });
    // só a conexão deste profissional (a outra, com a mesma credencial, fica)
    expect(conexao("p2")).toMatchObject({ state: "CONNECTED", error_message: null });
  });

  it("401 atrasado depois de reconectar não derruba a conexão nova", async () => {
    // a dona reconectou enquanto o Google respondia 401 à conexão antiga
    respostas.push((c) => {
      if (!c.url.includes("createContact")) return null;
      reconectar();
      return json({}, 401);
    });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /reconectou_no_meio/,
    );
    expect(conexao()).toMatchObject({ state: "CONNECTED", refresh_token_enc: "cifra-2" });
  });

  it("conexão sem refresh token: marca vencida (pede reconectar), nunca sincroniza calado", async () => {
    montar({ refresh: null });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(conexao()).toMatchObject({
      state: "TOKEN_EXPIRED",
      error_message: "contacts_sem_refresh_token",
    });
    expect(conexao("p2").state).toBe("CONNECTED");
    expect(chamadas).toHaveLength(0);
  });

  it("cliente arquivado não vai para o Google", async () => {
    montar({ arquivado: "2026-11-24T00:00:00Z" });
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });
});
