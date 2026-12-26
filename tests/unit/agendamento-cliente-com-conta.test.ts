import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Contrato da migração 20261124001610: agendamento público de cliente que já tem
// conta. Prova contra o banco local (transações desfeitas, 2026-11-28): logada na
// conta da ficha = ok; sem login, com outra conta, interna ou WhatsApp =
// phone_linked_to_account; telefone novo = ok.
const MIG = readFileSync(
  "supabase/migrations/20261124001610_brizu_agendamento_cliente_com_conta.sql",
  "utf8",
);
const BASE = readFileSync("supabase/migrations/20261124000000_brizu_schema_inicial.sql", "utf8");
const RESERVA = readFileSync(
  "supabase/migrations/20261124001580_brizu_agendamento_web_com_reserva.sql",
  "utf8",
);

function corpo(texto: string, nome: string, fim: string): string {
  const ini = texto.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${nome}\\(`));
  expect(ini).toBeGreaterThanOrEqual(0);
  return texto.slice(ini, texto.indexOf(fim, ini) + fim.length);
}

const guestNova = corpo(MIG, "book_appointment_guest", "$$;");
const guestAntiga = corpo(BASE, "book_appointment_guest", "$$;");
const reservaNova = corpo(MIG, "book_appointment_guest_com_reserva", "$fn$;");
const reservaAntiga = corpo(RESERVA, "book_appointment_guest_com_reserva", "$fn$;");

describe("book_appointment_guest: ficha com conta (001610)", () => {
  it("só usa a ficha com conta da conta LOGADA (nunca por telefone, e-mail ou canal)", () => {
    expect(guestNova).toContain(
      "_conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;",
    );
    expect(guestNova).toMatch(/AND c\.auth_user_id = _conta_logada/);
    expect(MIG).not.toContain("telefone_do_canal");
    // nenhuma busca por e-mail decide a ficha
    expect(guestNova).not.toMatch(/lower\(c\.email\)\s*=/);
    expect(guestNova).not.toContain("auth.users");
  });

  it("sem a conta logada, recusa com phone_linked_to_account antes do INSERT", () => {
    const recusa = guestNova.indexOf("'phone_linked_to_account'::text");
    const insert = guestNova.indexOf("INSERT INTO public.clients");
    expect(recusa).toBeGreaterThan(0);
    expect(insert).toBeGreaterThan(recusa);
  });

  it("não reescreve o e-mail de uma ficha com conta", () => {
    expect(guestNova).toContain(
      "ELSIF NOT _ficha_com_conta AND _normalized_email IS NOT NULL THEN",
    );
    expect(guestNova.match(/UPDATE public\.clients/g)).toHaveLength(1);
  });

  it("corrida no telefone vira client_conflict, não slot_taken", () => {
    expect(guestNova).toContain("GET STACKED DIAGNOSTICS _restricao = CONSTRAINT_NAME;");
    expect(guestNova).toMatch(
      /_restricao = 'clients_shop_id_phone_key' THEN\s+RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;/,
    );
  });

  it("o resto de book_appointment_guest é idêntico ao original", () => {
    const desfeita = guestNova
      .replace("CREATE OR REPLACE FUNCTION", "CREATE FUNCTION")
      .replace(
        "  _conta_logada uuid;\n  _ficha_com_conta boolean := false;\n  _restricao text;\n",
        "",
      )
      .replace(
        / {2}-- O telefone já é de uma ficha com conta[\s\S]*?\n {2}END IF;\n\n(?= {2}IF _client IS NULL THEN\n {4}INSERT)/,
        "",
      )
      .replace("ELSIF NOT _ficha_com_conta AND _normalized_email", "ELSIF _normalized_email")
      .replace(
        /\n {4}-- duas primeiras reservas[\s\S]*?END IF;\nEND;/,
        "\n    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;\nEND;",
      );
    expect(desfeita).toBe(guestAntiga);
  });
});

describe("book_appointment_guest_com_reserva: conta logada (001610)", () => {
  it("recebe _auth_user_id e só o põe na sessão em volta da chamada interna", () => {
    expect(reservaNova).toContain("_auth_user_id uuid DEFAULT NULL");
    const liga = reservaNova.indexOf(
      "PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);",
    );
    const chama = reservaNova.indexOf("FROM public.book_appointment_guest(");
    const desliga = reservaNova.indexOf("PERFORM set_config('brizu.agendamento_conta', '', true);");
    expect(liga).toBeGreaterThan(0);
    expect(chama).toBeGreaterThan(liga);
    expect(desliga).toBeGreaterThan(chama);
  });

  it("o resto é idêntico ao da 001580", () => {
    const desfeita = reservaNova
      .replace(
        "  _idempotency_key text DEFAULT NULL,\n  _auth_user_id uuid DEFAULT NULL\n)",
        "  _idempotency_key text DEFAULT NULL\n)",
      )
      .replace(
        / {2}-- conta logada \(token validado[\s\S]*?coalesce\(_auth_user_id::text, ''\), true\);\n/,
        "",
      )
      .replace("  PERFORM set_config('brizu.agendamento_conta', '', true);\n", "");
    expect(desfeita).toBe(reservaAntiga);
  });

  it("troca a assinatura de 10 por 11 argumentos e só service_role executa", () => {
    const sig10 = "uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text";
    expect(MIG).toContain(
      `DROP FUNCTION IF EXISTS public.book_appointment_guest_com_reserva(${sig10});`,
    );
    expect(MIG).toContain(
      `REVOKE ALL ON FUNCTION public.book_appointment_guest_com_reserva(${sig10}, uuid)\n  FROM PUBLIC, anon, authenticated;`,
    );
    expect(MIG).toContain(
      `GRANT EXECUTE ON FUNCTION public.book_appointment_guest_com_reserva(${sig10}, uuid)\n  TO service_role;`,
    );
  });

  it("WhatsApp não é redefinido: continua a função da 001450 (sem conta)", () => {
    expect(MIG).not.toMatch(/CREATE (OR REPLACE )?FUNCTION public\.book_appointment_whatsapp/);
  });

  it("permissões das três funções escritas: só service_role", () => {
    for (const nome of ["book_appointment_guest", "book_appointment_whatsapp"]) {
      expect(MIG).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${nome}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`,
        ),
      );
      expect(MIG).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${nome}\\([^)]*\\) TO service_role;`),
      );
    }
  });

  it("tem verificação reproduzível no banco", () => {
    const v = readFileSync("supabase/verificacoes/agendamento-cliente-com-conta.sql", "utf8");
    expect(v).toContain("phone_linked_to_account");
    expect(v.trim().endsWith("ROLLBACK;")).toBe(true);
  });

  it("está listada no pré-voo de migrações", () => {
    expect(readFileSync("docs/deploy/pre-voo-migracoes.sql", "utf8")).toContain(
      "('20261124001610')",
    );
  });
});

describe("rota pública: a conta vem do token validado, nunca do corpo", () => {
  const rota = readFileSync("src/routes/api/public/booking.ts", "utf8");
  it("valida o Bearer com auth.getUser e passa só o id devolvido", () => {
    expect(rota).toContain("await supabaseAdmin.auth.getUser(bearer.trim())");
    expect(rota).toContain("_auth_user_id: contaLogada,");
    expect(rota).not.toMatch(/_auth_user_id:\s*body/);
  });
  it("mapeia os erros novos", () => {
    expect(rota).toMatch(
      /case "phone_linked_to_account":\s+return \{ status: 409, code: "PHONE_HAS_ACCOUNT" \};/,
    );
    expect(rota).toMatch(/case "client_conflict":\s+return \{ status: 409, code: "TRY_AGAIN" \};/);
  });
});
