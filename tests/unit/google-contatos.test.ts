import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Mock único do Supabase em modo estrito (correção 11): as funções puras não
 * tocam no banco (o mock vazio estrito faria qualquer acesso falhar), e a
 * sincronização roda contra tabelas de verdade (conexão, cliente, loja, vínculo)
 * para provar O QUE fica gravado no vínculo — e que uma reserva de outro
 * processador, de outro profissional ou de outra conta Google nunca é atingida.
 */
const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/secrets.server", () => ({
  decryptSecret: async (v: string | null) => (v ? `claro-${v}` : null),
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

// a 1ª importação do módulo é lenta sob carga (vários segundos): aquecida aqui, com orçamento próprio,
// para nenhum caso estourar o limite de 5 s ao importá-lo dentro de si
beforeAll(async () => {
  await import("@/lib/clientes/google-contatos.server");
  // o módulo de sincronização importa o cliente da API do Google sob demanda: aquecido também aqui
  await import("@/lib/quest/google-calendar-api.server");
}, 60_000);

beforeEach(() => {
  estado.sb = makeSupabaseMock({}, { gravar: true });
  // nenhum caminho pode ir à rede de verdade; os testes que simulam o Google
  // sobrescrevem o fetch
  vi.stubGlobal("fetch", async () => {
    throw new Error("teste: rede real proibida");
  });
});

describe("Google Contatos: cliente da loja vira contato do dono", () => {
  it("monta o contato com nome, celular brasileiro em +55 e e-mail", async () => {
    const { montarContato } = await import("@/lib/clientes/google-contatos.server");
    expect(
      montarContato({ name: " Ana Souza ", phone: "(11) 98888-7777", email: "ana@x.com " }),
    ).toEqual({
      names: [{ givenName: "Ana Souza" }],
      phoneNumbers: [{ value: "+5511988887777", type: "mobile" }],
      emailAddresses: [{ value: "ana@x.com" }],
    });
    expect(
      montarContato({ name: "Bia", phone: "5511988887777", email: null }).phoneNumbers,
    ).toEqual([{ value: "+5511988887777", type: "mobile" }]);
    // número estrangeiro com código de país: nunca vira +55
    expect(
      montarContato({ name: "Joe", phone: "+1 234 567 8900", email: null }).phoneNumbers,
    ).toEqual([{ value: "+12345678900", type: "mobile" }]);
    expect(
      montarContato({ name: "Rui", phone: "+351 912 345 678", email: null }).phoneNumbers,
    ).toEqual([{ value: "+351912345678", type: "mobile" }]);
    // sem DDD brasileiro válido: fica como digitado
    expect(montarContato({ name: "X", phone: "0800 123 4567", email: null }).phoneNumbers).toEqual([
      { value: "0800 123 4567", type: "mobile" },
    ]);
    expect(montarContato({ name: "", phone: "", email: "" })).toEqual({
      names: [],
      phoneNumbers: [],
      emailAddresses: [],
    });
  });

  it("atualizar MESCLA: nunca apaga telefone ou e-mail que a dona pôs à mão no Google", async () => {
    const { mesclarContato, montarContato } = await import("@/lib/clientes/google-contatos.server");
    const atual = {
      etag: "e1",
      phoneNumbers: [
        { value: "+55 11 98888-7777", type: "mobile" },
        { value: "+55 11 3333-4444", type: "work" },
      ],
      emailAddresses: [{ value: "Ana.Pessoal@gmail.com" }],
    };
    // mesmo celular (formatos diferentes) e sem e-mail no Brizu
    const r1 = mesclarContato(
      atual,
      montarContato({ name: "Ana", phone: "11988887777", email: null }),
    );
    expect(r1.corpo.phoneNumbers).toEqual(atual.phoneNumbers);
    expect(r1.corpo.emailAddresses).toEqual(atual.emailAddresses);
    expect(r1.campos).toEqual(["names", "phoneNumbers", "emailAddresses"]);
    // celular novo e e-mail novo: entram na frente, os antigos ficam
    const r2 = mesclarContato(
      atual,
      montarContato({ name: "Ana", phone: "11977776666", email: "ana@loja.com" }),
    );
    expect(r2.corpo.phoneNumbers).toHaveLength(3);
    expect((r2.corpo.phoneNumbers as { value: string }[])[0].value).toBe("+5511977776666");
    expect(r2.corpo.emailAddresses).toHaveLength(2);
    // nome que a dona ajustou no Google nunca é sobrescrito
    const r4 = mesclarContato(
      { names: [{ givenName: "Ana Paula" }], phoneNumbers: [] },
      montarContato({ name: "Ana", phone: "", email: "" }),
    );
    expect(r4.campos).not.toContain("names");
    // campos de leitura do Google não são reenviados
    const r5 = mesclarContato(
      {
        phoneNumbers: [
          { value: "+5511988887777", type: "mobile", metadata: { primary: true } } as never,
        ],
      },
      montarContato({ name: "", phone: "", email: "" }),
    );
    expect(r5.corpo.phoneNumbers).toEqual([{ value: "+5511988887777", type: "mobile" }]);
    // nada no Brizu e nada no Google: não manda lista vazia
    const r3 = mesclarContato({}, montarContato({ name: "", phone: "", email: "" }));
    expect(r3.campos).toEqual([]);
  });
});

/* ------------- sincronização: o vínculo só é gravado na reserva certa ------------- */

const SENHA = "11111111-2222-3333-4444-555555555555";
type Linha = Record<string, unknown>;
const vinculo = (extra: Linha = {}): Linha => ({
  client_id: "c1",
  professional_id: "p1",
  conta_google: "dona@gmail.com",
  reserva: SENHA,
  resource_name: null,
  etag: null,
  synced_at: null,
  ...extra,
});
// vínculo de outro cliente da loja: nunca é tocado
const vizinho = (): Linha =>
  vinculo({
    client_id: "c2",
    reserva: "99999999-2222-3333-4444-555555555555",
    resource_name: "people/c2",
    etag: "e-c2",
  });

function montarSincronizacao(acao: "criar" | "atualizar" | "reconciliar", vinculoC1: Linha) {
  estado.sb = makeSupabaseMock(
    {
      professional_calendar_tokens: [
        {
          professional_id: "p1",
          provider: "google",
          state: "CONNECTED",
          scope: "openid https://www.googleapis.com/auth/contacts",
          email: "Dona@Gmail.com",
          refresh_token_enc: "cifra-1",
          access_token: null,
          access_token_enc: "cifra-acesso",
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
        },
      ],
      clients: [
        {
          id: "c1",
          shop_id: "loja-1",
          name: "Ana",
          phone: "11988887777",
          email: null,
          archived_at: null,
        },
      ],
      professionals: [{ id: "p1", shop_id: "loja-1", user_id: "u1" }],
      shops: [{ id: "loja-1", owner_id: "u1" }],
      client_google_contacts: [vinculoC1, vizinho()],
    },
    {
      gravar: true,
      rpc: {
        brizu_reservar_contato_google: () => `${acao}:${SENHA}`,
        brizu_renovar_reserva_contato: () => true,
        brizu_iniciar_envio_google: () => "envio-1",
        brizu_terminar_envio_google: () => null,
      },
    },
  );
}
const vinculoDe = (id: string) =>
  estado.sb!.tabelas.client_google_contacts!.find((l) => l.client_id === id);

/**
 * People API simulada: cria people/c123; o contato people/c9 já existe e
 * people/c8 foi apagado (404). `achado`: o contato que a busca pelo marcador
 * do cliente encontra. `trocarConexaoAoCriar`: a dona reconecta outra conta
 * enquanto o Google cria o contato.
 */
function googleContatos(
  statusCriar = 200,
  opc: { achado?: string; trocarConexaoAoCriar?: boolean } = {},
) {
  const chamadas: Array<{ metodo: string; url: string; corpo?: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
    chamadas.push({
      metodo: init.method,
      url,
      corpo: init.body ? JSON.parse(init.body) : undefined,
    });
    if (init.method === "GET" && url.includes("/people/me/connections?"))
      return Response.json({
        connections: opc.achado
          ? [
              { resourceName: "people/c5", externalIds: [{ type: "brizu", value: "c-outro" }] },
              {
                resourceName: opc.achado,
                etag: "e0",
                externalIds: [{ type: "brizu", value: "c1" }],
              },
            ]
          : [],
      });
    if (init.method === "POST" && url.includes("people:createContact")) {
      if (opc.trocarConexaoAoCriar)
        estado.sb!.tabelas.professional_calendar_tokens![0]!.refresh_token_enc = "cifra-2";
      return statusCriar === 200
        ? Response.json({ resourceName: "people/c123", etag: "e1" })
        : new Response("{}", { status: statusCriar });
    }
    if (init.method === "DELETE" && url.includes(":deleteContact")) return Response.json({});
    if (init.method === "GET" && url.includes("/people/c9?"))
      return Response.json({ etag: "e0", names: [{ givenName: "Ana Paula" }] });
    if (init.method === "PATCH" && url.includes("people/c9:updateContact"))
      return Response.json({ etag: "e2" });
    return new Response("", { status: 404 });
  });
  return chamadas;
}
const sincronizar = async (tenant = "loja-1") =>
  (await import("@/lib/clientes/google-contatos.server")).sincronizarClienteNoGoogle(
    "c1",
    "p1",
    tenant,
  );

describe("Google Contatos: o vínculo só é gravado na reserva desta tentativa", () => {
  it("criar: grava o contato na linha desta reserva (conta e profissional certos)", async () => {
    montarSincronizacao("criar", vinculo());
    const google = googleContatos();
    expect(await sincronizar()).toBe("criado");
    expect(vinculoDe("c1")).toMatchObject({
      resource_name: "people/c123",
      etag: "e1",
      reserva: SENHA,
      conta_google: "dona@gmail.com",
    });
    expect(Date.parse(String(vinculoDe("c1")!.synced_at))).toBeGreaterThan(Date.now() - 60_000);
    expect(vinculoDe("c2")).toEqual(vizinho());
    // o contato nasce com o marcador do cliente (reconciliação sem duplicar)
    expect(google[0]!.corpo).toMatchObject({ externalIds: [{ type: "brizu", value: "c1" }] });
    // o envio foi registrado com a conexão lida (a desconexão espera por ele)
    const envio = estado.sb!.chamadasRpc.find((c) => c.nome === "brizu_iniciar_envio_google");
    expect(envio!.args).toEqual({ p_professional: "p1", p_refresh_enc: "cifra-1" });
  });

  it.each([
    ["outro processador tomou a reserva", { reserva: "aaaaaaaa-2222-3333-4444-555555555555" }],
    ["a reserva é de outro profissional", { professional_id: "p-outro" }],
    ["a reserva é de outra conta Google", { conta_google: "outra@gmail.com" }],
  ])("criar com %s: não grava o vínculo e tenta de novo", async (_n, diferente) => {
    montarSincronizacao("criar", vinculo(diferente));
    googleContatos();
    await expect(sincronizar()).rejects.toThrow(/google_contacts_temporario:vinculo/);
    expect(vinculoDe("c1")).toEqual(vinculo(diferente));
    expect(vinculoDe("c2")).toEqual(vizinho());
  });

  it("atualizar: mescla no Google e grava o etag novo só no vínculo desta reserva", async () => {
    montarSincronizacao("atualizar", vinculo({ resource_name: "people/c9", etag: "e0" }));
    const google = googleContatos();
    expect(await sincronizar()).toBe("atualizado");
    expect(vinculoDe("c1")).toMatchObject({ resource_name: "people/c9", etag: "e2" });
    expect(vinculoDe("c2")).toEqual(vizinho());
    const patch = google.find((c) => c.metodo === "PATCH")!;
    // nome que a dona ajustou no Google não é sobrescrito; o celular entra
    expect(patch.url).toContain("updatePersonFields=phoneNumbers&");
    expect(patch.corpo).toMatchObject({ etag: "e0", resourceName: "people/c9" });
  });

  it("atualizar com a reserva tomada por outro processador: nem lê o vínculo, nada vai ao Google", async () => {
    const antes = vinculo({
      resource_name: "people/c9",
      etag: "e0",
      reserva: "aaaaaaaa-2222-3333-4444-555555555555",
    });
    montarSincronizacao("atualizar", antes);
    const google = googleContatos();
    expect(await sincronizar()).toBe("ignorado");
    expect(google).toEqual([]);
    expect(vinculoDe("c1")).toEqual(antes);
    // a leitura do vínculo é presa à senha desta reserva
    const leitura = estado.sb!.chamadas.find(
      (c) => c.tabela === "client_google_contacts" && c.operacao === "select",
    );
    expect(leitura!.filtros).toContainEqual(["eq", "reserva", SENHA]);
  });

  it.each([
    ["de outro profissional", { professional_id: "p-outro" }],
    ["de outra conta Google", { conta_google: "outra@gmail.com" }],
  ])("atualizar com reserva %s: não grava o etag e tenta de novo", async (_n, diferente) => {
    const antes = vinculo({ resource_name: "people/c9", etag: "e0", ...diferente });
    montarSincronizacao("atualizar", antes);
    googleContatos();
    await expect(sincronizar()).rejects.toThrow(/google_contacts_temporario:vinculo/);
    expect(vinculoDe("c1")).toEqual(antes);
  });

  it("Google recusa a criação (400): solta SÓ a reserva desta tentativa", async () => {
    montarSincronizacao("criar", vinculo());
    googleContatos(400);
    await expect(sincronizar()).rejects.toThrow(/google_contacts_recusado_400/);
    expect(vinculoDe("c1")).toBeUndefined();
    expect(vinculoDe("c2")).toEqual(vizinho());
  });

  it.each([
    ["de outro processador", { reserva: "aaaaaaaa-2222-3333-4444-555555555555" }],
    ["de outro profissional", { professional_id: "p-outro" }],
    ["de outra conta Google", { conta_google: "outra@gmail.com" }],
    ["que já tem contato salvo", { resource_name: "people/c7" }],
  ])("Google recusa a criação: reserva %s não é apagada", async (_n, diferente) => {
    montarSincronizacao("criar", vinculo(diferente));
    googleContatos(400);
    await expect(sincronizar()).rejects.toThrow(/google_contacts_recusado_400/);
    expect(vinculoDe("c1")).toEqual(vinculo(diferente));
  });

  // Rede de segurança por COMPORTAMENTO (antes era varredura do texto): em
  // cada caminho que grava o vínculo, toda gravação em client_google_contacts
  // filtra a senha da reserva, o profissional e a conta Google. Cada caso diz
  // o resultado e as gravações esperadas, provando que o ramo rodou: criar
  // (salvar), atualizar, recusa do Google (soltar), contato apagado no Google
  // (esquecer e recriar), reconciliação que acha o contato, que o acha e ele
  // some, e que não acha, e criação desfeita porque a conexão mudou (soltar).
  // Um caminho de gravação NOVO precisa de um caso novo aqui.
  type Caso = [
    string,
    "criar" | "atualizar" | "reconciliar",
    Linha,
    number,
    { achado?: string; trocarConexaoAoCriar?: boolean },
    string,
    string[],
  ];
  it.each<Caso>([
    ["criar", "criar", {}, 200, {}, "criado", ["update"]],
    [
      "atualizar",
      "atualizar",
      { resource_name: "people/c9", etag: "e0" },
      200,
      {},
      "atualizado",
      ["update"],
    ],
    ["recusa do Google", "criar", {}, 400, {}, "google_contacts_recusado_400", ["delete"]],
    [
      "contato apagado no Google (404): esquece e recria",
      "atualizar",
      { resource_name: "people/c8", etag: "e0" },
      200,
      {},
      "criado",
      ["update", "update"],
    ],
    [
      "reconciliar achando o contato",
      "reconciliar",
      {},
      200,
      { achado: "people/c9" },
      "atualizado",
      ["update", "update"],
    ],
    [
      "reconciliar achando, mas o contato some antes de atualizar",
      "reconciliar",
      {},
      200,
      { achado: "people/c8" },
      "criado",
      ["update", "update", "update"],
    ],
    ["reconciliar sem achar: cria", "reconciliar", {}, 200, {}, "criado", ["update"]],
    [
      "criação desfeita porque a conexão mudou",
      "criar",
      {},
      200,
      { trocarConexaoAoCriar: true },
      "google_contacts_temporario:conexao_mudou_desfeito",
      ["delete"],
    ],
  ])(
    "%s: toda gravação do vínculo filtra reserva, profissional e conta",
    async (_n, acao, extra, status, opc, resultado, operacoes) => {
      montarSincronizacao(acao, vinculo(extra));
      googleContatos(status, opc);
      // o erro esperado pelo começo da mensagem (um TypeError não passa)
      const r = await sincronizar().catch((e: Error) =>
        e.message.startsWith(resultado) ? resultado : `inesperado: ${e.message}`,
      );
      expect(r).toBe(resultado);
      const gravacoes = estado.sb!.chamadas.filter(
        (c) =>
          c.tabela === "client_google_contacts" &&
          ["update", "delete", "upsert", "insert"].includes(c.operacao),
      );
      expect(gravacoes.map((g) => g.operacao)).toEqual(operacoes);
      expect(vinculoDe("c2")).toEqual(vizinho());
      for (const g of gravacoes) {
        expect(g.filtros).toContainEqual(["eq", "reserva", SENHA]);
        expect(g.filtros).toContainEqual(["eq", "professional_id", "p1"]);
        expect(g.filtros).toContainEqual(["eq", "conta_google", "dona@gmail.com"]);
      }
    },
  );

  it("pedido com o profissional ANTIGO (o dono trocou): sincroniza com o profissional vigente da loja", async () => {
    montarSincronizacao("criar", vinculo());
    const google = googleContatos();
    const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
    // o pedido foi reivindicado ainda com o profissional antigo
    expect(await sincronizarClienteNoGoogle("c1", "p-antigo", "loja-1")).toBe("criado");
    const reserva = estado.sb!.chamadasRpc.find((c) => c.nome === "brizu_reservar_contato_google");
    expect(reserva!.args).toMatchObject({ p_professional: "p1" });
    expect(vinculoDe("c1")).toMatchObject({ professional_id: "p1", resource_name: "people/c123" });
    expect(google.length).toBeGreaterThan(0);
  });

  it.each([
    ["ninguém conectado", { state: "TOKEN_EXPIRED" }, "sem_token"],
    [
      "conectado só com a agenda (sem escopo de Contatos)",
      { scope: "openid https://www.googleapis.com/auth/calendar.events" },
      "sem_escopo",
    ],
  ])(
    "sem profissional vigente (%s): segue com o do pedido e nada vai ao Google",
    async (_n, token, resultado) => {
      montarSincronizacao("criar", vinculo());
      Object.assign(estado.sb!.tabelas.professional_calendar_tokens![0]!, token);
      const google = googleContatos();
      const { sincronizarClienteNoGoogle } = await import("@/lib/clientes/google-contatos.server");
      expect(await sincronizarClienteNoGoogle("c1", "p1", "loja-1")).toBe(resultado);
      expect(google).toEqual([]);
      expect(estado.sb!.chamadasRpc.map((c) => c.nome)).not.toContain(
        "brizu_reservar_contato_google",
      );
    },
  );

  it("pedido de outra loja: ignora sem reservar nem chamar o Google", async () => {
    montarSincronizacao("criar", vinculo());
    const google = googleContatos();
    expect(await sincronizar("loja-2")).toBe("ignorado");
    expect(google).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
    expect(vinculoDe("c1")).toEqual(vinculo());
  });
});
