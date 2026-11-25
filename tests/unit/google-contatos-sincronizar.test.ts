import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Simula o banco e o Google para provar as regras da sincronização:
 * nunca duplicar contato, nunca cruzar lojas, e repetir só o que é temporário.
 */
const estado = {
  reserva: "criar" as string,
  cliente: {
    id: "c1",
    shop_id: "loja-1",
    name: "Ana",
    phone: "11988887777",
    email: null as string | null,
    archived_at: null as string | null,
  },
  profLoja: "loja-1",
  donoDaLoja: "u1",
  vinculo: null as null | { resource_name: string; etag: string | null },
  gravacoes: [] as unknown[],
  apagados: 0,
  renovaOk: true,
  erroToken: false,
  erroVinculo: false,
  tokenTemporario: false,
  // a conexão foi trocada (reconectou outra conta) entre a leitura e o token
  conexaoMudou: false,
  gravacaoPerdida: false,
  semRefresh: false,
  // leituras da conexão; na leitura de número N a conexão já é outra (null)
  leiturasConexao: 0,
  conexaoTrocadaNaLeitura: 0,
  // registro do envio recusado (desconectando ou reconectou outra conta)
  envioNegado: false,
  envios: [] as string[],
};

function consulta(tabela: string) {
  const q = {
    select: () => q,
    eq: () => q,
    is: () => q,
    maybeSingle: async () => {
      if (tabela === "clients") return { data: estado.cliente, error: null };
      if (
        tabela === "professional_calendar_tokens" &&
        ++estado.leiturasConexao === estado.conexaoTrocadaNaLeitura
      )
        return { data: null, error: null };
      if (tabela === "professional_calendar_tokens")
        return estado.erroToken
          ? { data: null, error: { message: "banco fora do ar" } }
          : {
              data: {
                state: "CONNECTED",
                scope: "openid https://www.googleapis.com/auth/contacts",
                email: "Dona@Gmail.com",
                refresh_token_enc: estado.semRefresh ? null : "cifra-1",
              },
              error: null,
            };
      if (tabela === "professionals")
        return { data: { shop_id: estado.profLoja, user_id: "u1" }, error: null };
      if (tabela === "shops") return { data: { owner_id: estado.donoDaLoja }, error: null };
      return estado.erroVinculo
        ? { data: null, error: { message: "banco fora do ar" } }
        : { data: estado.vinculo, error: null };
    },
    update: (v: unknown) => {
      estado.gravacoes.push(v);
      const fim = {
        eq: () => fim,
        is: () => fim,
        select: () => fim,
        then: (ok: (x: unknown) => void) =>
          ok({ error: null, data: estado.gravacaoPerdida ? [] : [{ client_id: "c1" }] }),
      };
      return fim;
    },
    delete: () => {
      estado.apagados++;
      const fim = { eq: () => fim, is: async () => ({ error: null }) };
      return fim;
    },
  };
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (t: string) => consulta(t),
    rpc: async (nome: string) =>
      nome === "brizu_renovar_reserva_contato"
        ? { data: estado.renovaOk, error: null }
        : {
            data: ["negado", "ocupado"].includes(estado.reserva)
              ? estado.reserva
              : `${estado.reserva}:11111111-2222-3333-4444-555555555555`,
            error: null,
          },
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

beforeEach(() => {
  estado.reserva = "criar";
  estado.cliente.archived_at = null;
  estado.profLoja = "loja-1";
  estado.donoDaLoja = "u1";
  estado.vinculo = null;
  estado.gravacoes = [];
  estado.apagados = 0;
  estado.renovaOk = true;
  estado.erroToken = false;
  estado.erroVinculo = false;
  estado.tokenTemporario = false;
  estado.conexaoMudou = false;
  estado.leiturasConexao = 0;
  estado.conexaoTrocadaNaLeitura = 0;
  estado.envioNegado = false;
  estado.envios = [];
  estado.gravacaoPerdida = false;
  estado.semRefresh = false;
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
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
    const criar = chamadas.find((c) => c.url.includes("createContact"))!;
    expect(criar.body?.externalIds).toEqual([{ type: "brizu", value: "c1" }]);
    expect(estado.gravacoes).toContainEqual(
      expect.objectContaining({ resource_name: "people/c9", etag: "e1" }),
    );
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
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("atualizado");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
    expect(estado.gravacoes).toContainEqual(
      expect.objectContaining({ resource_name: "people/c7" }),
    );
  });

  it("reconciliar sem marcador encontrado: aí sim cria", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({ connections: [] }) : null));
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/c3", etag: "e" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
  });

  it("erro 5xx ao criar mantém a reserva (pode ter criado) e pede nova tentativa", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 503) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    expect(estado.apagados).toBe(0);
  });

  it("recusa 4xx ao criar libera a reserva e falha de forma visível (nunca entregue)", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 400) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/recusado_400/);
    expect(estado.apagados).toBe(1);
  });

  it("outro processador criando agora: não cria, tenta depois", async () => {
    estado.reserva = "ocupado";
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/ocupado/);
    expect(chamadas).toHaveLength(0);
  });

  it("profissional de outra loja nunca recebe o cliente", async () => {
    estado.profLoja = "loja-2";
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("evento de outra loja (tenant diferente) é recusado", async () => {
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-2")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("profissional que não é o dono da loja não recebe os clientes", async () => {
    estado.donoDaLoja = "outra-pessoa";
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });

  it("banco recusa a reserva (cliente de outra loja): não chama o Google", async () => {
    estado.reserva = "negado";
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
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
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("criado");
    expect(estado.gravacoes).toContainEqual(expect.objectContaining({ resource_name: null }));
    expect(estado.gravacoes).toContainEqual(
      expect.objectContaining({ resource_name: "people/c8" }),
    );
  });

  it("erro desconhecido do Google ao atualizar nunca vira sucesso", async () => {
    estado.reserva = "atualizar";
    estado.vinculo = { resource_name: "people/c5", etag: "e5" };
    respostas.push((c) => (c.url.includes(":updateContact") ? json({}, 422) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
  });

  it("erro do banco ao ler o token pede nova tentativa (nunca 'entregue')", async () => {
    estado.erroToken = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/leitura_token/);
    expect(chamadas).toHaveLength(0);
  });

  it("reserva tomada por outro processador: para antes de criar no Google", async () => {
    estado.renovaOk = false;
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/x", etag: "e" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("pedido inválido na fila não é marcado como entregue", () => {
    const h = readFileSync("src/lib/realtime/channel-handlers.server.ts", "utf8");
    const bloco = h.slice(h.indexOf('registerChannelHandler("google_contacts"'));
    expect(bloco).toContain('throw new Error("google_contacts_payload_invalido")');
  });

  it("erro do banco ao ler o vínculo existente nunca cria outro contato", async () => {
    estado.reserva = "atualizar";
    estado.erroVinculo = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /leitura_vinculo/,
    );
    expect(chamadas).toHaveLength(0);
  });

  it("falha temporária ao obter o token pede nova tentativa (nunca 'token inválido')", async () => {
    estado.tokenTemporario = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    expect(chamadas).toHaveLength(0);
  });

  it("conta trocada no meio da sincronização: não chama o Google com a conta nova", async () => {
    estado.conexaoMudou = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/temporario/);
    expect(chamadas).toHaveLength(0);
    expect(estado.gravacoes).toHaveLength(0);
  });

  it("reconectou outra conta logo antes de criar: não envia o cliente ao Google", async () => {
    // o registro do envio é recusado: a conexão já não é a mesma/CONNECTED
    estado.envioNegado = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/conexao_mudou/);
    expect(chamadas.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("reconectou outra conta DURANTE a criação: apaga o contato da conta antiga", async () => {
    // 1ª leitura: início; 2ª: depois de criar (mudou)
    estado.conexaoTrocadaNaLeitura = 2;
    respostas.push((c) =>
      c.url.includes("people:createContact")
        ? json({ resourceName: "people/c9", etag: "e1" })
        : c.url.includes(":deleteContact")
          ? json({})
          : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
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
    expect(estado.gravacoes).not.toContainEqual(
      expect.objectContaining({ resource_name: expect.any(String) }),
    );
  });

  it("token revogado (401) na busca de reconciliação vira token inválido, sem repetir", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("reserva trocada entre criar no Google e salvar: não confirma, tenta de novo", async () => {
    estado.gravacaoPerdida = true;
    respostas.push((c) =>
      c.url.includes("createContact") ? json({ resourceName: "people/c9", etag: "e1" }) : null,
    );
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(/vinculo/);
  });

  it("403 do Google (API desligada/escopo/política) nunca vira entregue", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:criar/,
    );
  });

  it("403 na busca de reconciliação também falha de forma visível", async () => {
    estado.reserva = "reconciliar";
    respostas.push((c) => (c.url.includes("connections") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:listar/,
    );
    expect(chamadas.some((c) => c.url.includes("createContact"))).toBe(false);
  });

  it("403 ao atualizar contato existente também falha de forma visível", async () => {
    estado.reserva = "atualizar";
    estado.vinculo = { resource_name: "people/c5", etag: "e5" };
    respostas.push((c) => (c.url.includes(":updateContact") ? json({}, 403) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /proibido_403:atualizar/,
    );
  });

  it("401 do Google marca a conexão como vencida (a tela pede reconectar)", async () => {
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(estado.gravacoes).toContainEqual(
      expect.objectContaining({ state: "TOKEN_EXPIRED", error_message: "contacts_401" }),
    );
  });

  it("401 atrasado depois de reconectar não derruba a conexão nova", async () => {
    estado.gravacaoPerdida = true; // UPDATE condicionado à conexão antiga: 0 linhas
    respostas.push((c) => (c.url.includes("createContact") ? json({}, 401) : null));
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    await expect(sincronizarClienteNoGoogle("c1", "p1", "loja-1")).rejects.toThrow(
      /reconectou_no_meio/,
    );
  });

  it("conexão sem refresh token: marca vencida (pede reconectar), nunca sincroniza calado", async () => {
    estado.semRefresh = true;
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("token_invalido");
    expect(estado.gravacoes).toContainEqual(
      expect.objectContaining({
        state: "TOKEN_EXPIRED",
        error_message: "contacts_sem_refresh_token",
      }),
    );
    expect(chamadas).toHaveLength(0);
  });

  it("cliente arquivado não vai para o Google", async () => {
    estado.cliente.archived_at = "2026-11-24T00:00:00Z";
    const { sincronizarClienteNoGoogle } = await import("@/lib/google-contatos.server");
    expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe("ignorado");
    expect(chamadas).toHaveLength(0);
  });
});
