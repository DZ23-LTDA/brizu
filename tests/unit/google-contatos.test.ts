import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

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

  it("toda gravação do vínculo exige senha da reserva, profissional e conta", () => {
    const s = readFileSync("src/lib/google-contatos.server.ts", "utf8");
    // só as gravações na tabela do vínculo cliente → contato
    const updates = s
      .split('.from("client_google_contacts" as never)')
      .slice(1)
      .filter((b) => b.trimStart().startsWith(".update("))
      .map((b) => b.slice(b.indexOf(".update(") + 8));
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) {
      const trecho = u.slice(0, u.indexOf(";"));
      expect(trecho).toContain('"reserva" as never');
    }
    const salvar = s.slice(
      s.indexOf("async function salvarVinculo"),
      s.indexOf("async function soltarReserva"),
    );
    expect(salvar).toContain('"conta_google" as never');
    const etag = s.slice(s.indexOf("etag: p?.etag"), s.indexOf("etag: p?.etag") + 500);
    expect(etag).toContain('"conta_google" as never');
    expect(etag).toContain('"professional_id" as never');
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
