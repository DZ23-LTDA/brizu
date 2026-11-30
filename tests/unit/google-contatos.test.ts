import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@/lib/quest/secrets.server", () => ({
  decryptSecret: async (v: string | null) => (v ? `claro-${v}` : null),
  encryptSecret: async (v: string) => `cifra-${v}`,
  generateInviteToken: () => "t",
  hashInviteToken: () => "h",
  timingSafeEqualStr: (a: string, b: string) => a === b,
}));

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
    const { montarContato } = await import("@/lib/google-contatos.server");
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
    const { mesclarContato, montarContato } = await import("@/lib/google-contatos.server");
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

  it("o canal google_contacts tem processador registrado", () => {
    const h = readFileSync("src/lib/realtime/channel-handlers.server.ts", "utf8");
    expect(h).toContain('registerChannelHandler("google_contacts"');
    const tipos = readFileSync("src/lib/realtime/event-types.ts", "utf8");
    expect(tipos).toContain('"google_contacts"');
    expect(tipos).toContain('"CLIENT_UPSERTED"');
  });

  it("a migração enfileira sem nunca travar o cadastro do cliente e fecha o acesso", () => {
    const m = readFileSync("supabase/migrations/20261124001300_brizu_google_contatos.sql", "utf8");
    expect(m).toContain(
      "AFTER INSERT OR UPDATE OF name, phone, email, archived_at ON public.clients",
    );
    expect(m).toContain("EXCEPTION WHEN OTHERS THEN");
    // o valor novo do enum NÃO pode ser criado na mesma migração que o usa
    expect(m).not.toMatch(/ADD VALUE/);
    const enumMig = readFileSync(
      "supabase/migrations/20261124001250_brizu_evento_cliente.sql",
      "utf8",
    );
    expect(enumMig).toContain("ADD VALUE IF NOT EXISTS 'CLIENT_UPSERTED'");
    expect(m).toContain("OR g.resource_name IS NULL");
    expect(m).toContain("prazo_vencido_recuperado");
    const dep = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(dep).toContain("brizu-importar-contatos-google");
    const h = readFileSync("src/lib/realtime/channel-handlers.server.ts", "utf8");
    expect(h).toContain("gcal.enfileirarContatosDaLoja(payload.professional_id)");
    expect(m).toContain("REVOKE ALL ON public.client_google_contacts FROM anon, authenticated");
    // o servidor precisa gravar o vínculo (sem isto: permission denied)
    expect(m).toContain(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_google_contacts TO service_role",
    );
    const t = readFileSync("supabase/migrations/20261124001310_brizu_google_tentativa.sql", "utf8");
    expect(t).toContain(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON public.google_oauth_tentativas TO service_role",
    );
    expect(m).toContain("outbox_google_contacts_pendente_uidx");
    expect(m).toContain("pg_advisory_xact_lock");
    expect(m).toMatch(/auth\/contacts/);
    // só o dono (shops.owner_id) com Google conectado alimenta os contatos
    expect(m).toContain("p.user_id = s.owner_id");
  });

  it("rede de segurança: TODA gravação do vínculo filtra a senha da reserva", () => {
    // os testes de comportamento abaixo cobrem criar e atualizar; esta guarda
    // pega um caminho de escrita novo que esqueça a reserva
    const s = readFileSync("src/lib/google-contatos.server.ts", "utf8");
    // toda menção à tabela tem de ser um `.from("client_google_contacts")`
    // literal: nome em variável, aspas simples, template ou helper que receba
    // o builder escaparia da varredura, então qualquer outra forma reprova
    const mencoes = s.match(/client_google_contacts/g) ?? [];
    const froms = s.split('.from("client_google_contacts")').length - 1;
    expect(mencoes.length).toBe(froms);
    const cadeias = s
      .split('.from("client_google_contacts")')
      .slice(1)
      .map((b) => b.slice(0, b.indexOf(";")));
    // gravação = a cadeia tem o verbo em QUALQUER posição (não só logo após o from)
    const gravacoes = cadeias.filter((c) => /\.(update|delete|upsert|insert)\(/.test(c));
    const leituras = cadeias.filter((c) => !gravacoes.includes(c));
    for (const l of leituras) expect(l).toContain(".select(");
    expect(gravacoes.length).toBeGreaterThan(0);
    for (const g of gravacoes) {
      expect(g).toContain('.eq("reserva",');
      expect(g).toContain('.eq("professional_id",');
      expect(g).toContain('.eq("conta_google",');
    }
  });

  it("os dois retornos do Google põem os clientes antigos na fila", () => {
    for (const arq of [
      "src/routes/auth/callback/google-calendar.ts",
      "src/routes/api/public/google-calendar/callback.ts",
    ]) {
      expect(readFileSync(arq, "utf8")).toContain("gcal.enfileirarContatosDaLoja(professionalId)");
    }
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

function montarSincronizacao(acao: "criar" | "atualizar", vinculoC1: Linha) {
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

/** People API simulada: cria people/c123; o contato people/c9 já existe. */
function googleContatos(statusCriar = 200) {
  const chamadas: Array<{ metodo: string; url: string; corpo?: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
    chamadas.push({
      metodo: init.method,
      url,
      corpo: init.body ? JSON.parse(init.body) : undefined,
    });
    if (init.method === "POST" && url.includes("people:createContact"))
      return statusCriar === 200
        ? Response.json({ resourceName: "people/c123", etag: "e1" })
        : new Response("{}", { status: statusCriar });
    if (init.method === "GET" && url.includes("/people/c9?"))
      return Response.json({ etag: "e0", names: [{ givenName: "Ana Paula" }] });
    if (init.method === "PATCH" && url.includes("people/c9:updateContact"))
      return Response.json({ etag: "e2" });
    return new Response("", { status: 404 });
  });
  return chamadas;
}
const sincronizar = async (tenant = "loja-1") =>
  (await import("@/lib/google-contatos.server")).sincronizarClienteNoGoogle("c1", "p1", tenant);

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

  it("pedido de outra loja: ignora sem reservar nem chamar o Google", async () => {
    montarSincronizacao("criar", vinculo());
    const google = googleContatos();
    expect(await sincronizar("loja-2")).toBe("ignorado");
    expect(google).toEqual([]);
    expect(estado.sb!.chamadasRpc).toEqual([]);
    expect(vinculoDe("c1")).toEqual(vinculo());
  });
});
