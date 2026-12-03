import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Contrato da migração 20261124001620: agendamento pelo WhatsApp de cliente com
// conta. Prova de comportamento no banco local:
// supabase/verificacoes/agendamento-cliente-com-conta.sql (casos 5a a 5d).
const MIG = readFileSync(
  "supabase/migrations/20261124001620_brizu_whatsapp_cliente_com_conta.sql",
  "utf8",
);

function corpo(texto: string, nome: string, fim: string): string {
  const ini = texto.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${nome}\\(`));
  expect(ini).toBeGreaterThanOrEqual(0);
  return texto.slice(ini, texto.indexOf(fim, ini) + fim.length);
}

const guest = corpo(MIG, "book_appointment_guest", "$$;");
const zap = corpo(MIG, "book_appointment_whatsapp", "$function$;");
const guest1610 = corpo(
  readFileSync(
    "supabase/migrations/20261124001610_brizu_agendamento_cliente_com_conta.sql",
    "utf8",
  ),
  "book_appointment_guest",
  "$$;",
);
const zap1450 = corpo(
  readFileSync("supabase/migrations/20261124001450_brizu_reserva_whatsapp_atomica.sql", "utf8"),
  "book_appointment_whatsapp",
  "$function$;",
);

describe("WhatsApp: ficha com conta só com a conversa do remetente (001620)", () => {
  it("marca a conversa só se ela é desta loja e tem o telefone do pedido", () => {
    expect(zap).toMatch(/WHERE w\.id::text = trim\(_conversation_id\)\s+AND w\.shop_id = _shop_id/);
    expect(zap).toContain("regexp_replace(regexp_replace(coalesce(w.phone, '')");
    // e o remetente escreveu de fato: mensagem recebida com id do provedor
    expect(zap).toMatch(
      /m\.conversation_id = w\.id\s+AND m\.direction = 'inbound'\s+AND m\.external_id IS NOT NULL/,
    );
    const liga = zap.indexOf("PERFORM set_config('brizu.telefone_da_conversa', 'sim', true);");
    const chama = zap.indexOf("FROM public.book_appointment_guest(");
    const desliga = zap.indexOf("PERFORM set_config('brizu.telefone_da_conversa', '', true);");
    expect(liga).toBeGreaterThan(0);
    expect(chama).toBeGreaterThan(liga);
    expect(desliga).toBeGreaterThan(chama);
  });

  it("a interna aceita a ficha pelo telefone só com a marca da conversa ou a conta logada", () => {
    expect(guest).toContain(
      "_telefone_da_conversa := coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim';",
    );
    // conta logada: telefone exato e a própria conta
    expect(guest).toContain(
      "(_conta_logada IS NOT NULL AND c.phone = _guest_phone AND c.auth_user_id = _conta_logada)",
    );
    // conversa: a MESMA forma canônica da prova (só dígitos, sem o 55) dos dois lados
    expect(guest).toMatch(
      /OR \(_telefone_da_conversa\s+AND regexp_replace\(regexp_replace\(coalesce\(c\.phone, ''\)[^\n]*\n\s+= regexp_replace\(regexp_replace\(coalesce\(_guest_phone, ''\)/,
    );
  });

  it("o resto das duas funções é igual às versões anteriores (001610 e 001450)", () => {
    const g = guest
      .replace("  _telefone_da_conversa boolean := false;\n", "")
      .replace(
        / {2}-- WhatsApp \(20261124001620\)[\s\S]*?pessoa que está conversando\.\n/,
        "  -- O WhatsApp (book_appointment_whatsapp) não marca conta: o telefone vem do\n  -- conector e não há prova, no banco, de que é o do remetente da conversa.\n",
      )
      .replace(
        "    _telefone_da_conversa := coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim';\n    IF _conta_logada IS NOT NULL OR _telefone_da_conversa THEN",
        "    IF _conta_logada IS NOT NULL THEN",
      )
      .replace(
        /AND \(\n\s+\(_conta_logada IS NOT NULL AND c\.phone = _guest_phone AND c\.auth_user_id = _conta_logada\)[\s\S]*?\n {8}\)\n/,
        "AND c.phone = _guest_phone\n        AND c.auth_user_id = _conta_logada\n",
      );
    expect(g).toBe(guest1610);
    const z = zap
      .replace(
        / {2}-- telefone comprovado pela conversa[\s\S]*?'sim', true\);\n {2}END IF;\n\n/,
        "",
      )
      .replace("  PERFORM set_config('brizu.telefone_da_conversa', '', true);\n", "");
    expect(z).toBe(zap1450);
  });

  it("só service_role executa e está no pré-voo", () => {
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
    expect(readFileSync("docs/deploy/pre-voo-migracoes.sql", "utf8")).toContain(
      "('20261124001620')",
    );
  });
});
