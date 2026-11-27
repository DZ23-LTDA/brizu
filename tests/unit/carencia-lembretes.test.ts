import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AVISO_ANTES_DIAS,
  CARENCIA_DIAS,
  lembreteDevido,
  textoDoLembrete,
} from "@/lib/billing/lembretes-cobranca.server";

/*
 * Carência de 3 dias por atraso + lembretes 2 dias antes e 3 dias depois
 * (decisão do dono, 2026-11-25). A regra de acesso vive no banco (migração
 * 20261124001350); a verificação real é supabase/verificacoes/carencia-3-dias.sql.
 */
const H = 3600 * 1000;
const D = 24 * H;
const vence = new Date("2026-12-10T12:00:00Z");
const em = (ms: number) => new Date(vence.getTime() + ms);

describe("qual lembrete cabe", () => {
  it("2 dias antes do vencimento, pelo calendário (e não antes disso)", () => {
    expect(lembreteDevido(vence, em(-3 * D))).toBeNull();
    // rotina às 09:00, vencimento às 09:05 daqui a 2 dias: avisa hoje
    expect(lembreteDevido(vence, em(-2 * D - 5 * 60 * 1000))).toBe("vence_em_2_dias");
    expect(lembreteDevido(vence, em(-2 * D))).toBe("vence_em_2_dias");
    expect(lembreteDevido(vence, em(-1 * H))).toBe("vence_em_2_dias");
  });

  it("rotina às 09:00 com vencimento às 09:00: 1º, 2º e último dia antes do corte", () => {
    expect(lembreteDevido(vence, em(0))).toBe("atrasado_dia_1");
    expect(lembreteDevido(vence, em(24 * H))).toBe("atrasado_dia_2");
    expect(lembreteDevido(vence, em(48 * H))).toBe("atrasado_dia_3");
    expect(lembreteDevido(vence, em(72 * H))).toBeNull();
  });

  it("vencimento à 00:05 e rotina às 09:00 do mesmo dia: o 1º dia não se perde", () => {
    const madrugada = new Date("2026-12-10T03:05:00Z"); // 00:05 em Brasília
    const nove = (d: number) => new Date(Date.parse("2026-12-10T12:00:00Z") + d * D);
    expect(lembreteDevido(madrugada, nove(0))).toBe("atrasado_dia_1");
    expect(lembreteDevido(madrugada, nove(1))).toBe("atrasado_dia_2");
    expect(lembreteDevido(madrugada, nove(2))).toBe("atrasado_dia_3");
    expect(lembreteDevido(madrugada, nove(3))).toBeNull();
  });

  it("1º, 2º e 3º dia de atraso; depois, nenhum (vira Vitrine)", () => {
    expect(lembreteDevido(vence, em(0))).toBe("atrasado_dia_1");
    expect(lembreteDevido(vence, em(23 * H))).toBe("atrasado_dia_1");
    expect(lembreteDevido(vence, em(1 * D + H))).toBe("atrasado_dia_2");
    expect(lembreteDevido(vence, em(2 * D + H))).toBe("atrasado_dia_3");
    expect(lembreteDevido(vence, em(3 * D + H))).toBeNull();
  });

  it("os prazos são os decididos", () => {
    expect(CARENCIA_DIAS).toBe(3);
    expect(AVISO_ANTES_DIAS).toBe(2);
  });
});

describe("texto do lembrete", () => {
  it("antes do vencimento: data e o que continua funcionando", () => {
    const t = textoDoLembrete("vence_em_2_dias", vence, "Studio X", em(-2 * D));
    expect(t.assunto).toBe("Sua assinatura do Brizu vence em 2 dias");
    expect(textoDoLembrete("vence_em_2_dias", vence, null, em(-20 * H)).assunto).toBe(
      "Sua assinatura do Brizu vence amanhã",
    );
    expect(textoDoLembrete("vence_em_2_dias", vence, null, em(-1 * H)).assunto).toBe(
      "Sua assinatura do Brizu vence hoje",
    );
    // dia civil: 25 h antes, mas no dia anterior do calendário → "amanhã"
    expect(textoDoLembrete("vence_em_2_dias", vence, null, em(-25 * H)).assunto).toBe(
      "Sua assinatura do Brizu vence amanhã",
    );
    // 47 h antes, dois dias antes no calendário → "em 2 dias"
    expect(textoDoLembrete("vence_em_2_dias", vence, null, em(-47 * H)).assunto).toBe(
      "Sua assinatura do Brizu vence em 2 dias",
    );
    expect(t.mensagem).toContain("10/12/2026");
    expect(t.mensagem).toContain("Studio X");
  });

  it("na carência: agenda continua, online pausado e quanto falta", () => {
    const dia1 = textoDoLembrete("atrasado_dia_1", vence, null).mensagem;
    expect(dia1).toContain("a agenda no painel continua");
    expect(dia1).toContain("agendamento online está pausado");
    expect(dia1).toContain("Faltam 2 dias");
    // o horário exato do corte (vencimento 10/12 09:00 de Brasília + 3 dias)
    expect(dia1).toContain("em 13/12/2026 às 09:00");
    expect(textoDoLembrete("atrasado_dia_2", vence, null).mensagem).toContain("Falta 1 dia");
  });

  it("último dia avisa que amanhã vira Vitrine", () => {
    const t = textoDoLembrete("atrasado_dia_3", vence, null);
    expect(t.assunto).toContain("Último dia");
    expect(t.mensagem).toContain("Último dia da carência: em 13/12/2026 às 09:00");
  });
});

/*
 * Regras do BANCO: as funções e permissões vivem nas migrações e só podem ser
 * provadas lendo o SQL (aqui) ou executando-o — a verificação executável é
 * supabase/verificacoes/carencia-3-dias.sql e estado-assinatura-atomico.sql.
 * O comportamento do código TypeScript tem teste próprio (correção 11):
 *   - webhook da Stripe: tests/unit/stripe-webhook-comportamento.test.ts
 *   - envio dos lembretes: tests/unit/lembretes-cobranca-envio.test.ts
 *   - Sofia na carência: tests/unit/sofia-carencia.test.ts
 *   - rotina diária: tests/integration/billing-reconciliation.test.ts
 *   - override administrativo: tests/unit/billing-override-comportamento.test.ts
 */
describe("banco: carência e gravação do estado", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124001350_brizu_carencia_3_dias_e_lembretes.sql",
    "utf8",
  );
  const atomico = readFileSync(
    "supabase/migrations/20261124001370_brizu_estado_assinatura_atomico.sql",
    "utf8",
  );
  const origem = readFileSync(
    "supabase/migrations/20261124001380_brizu_origem_do_plano.sql",
    "utf8",
  );

  it("carência de 3 dias, também para o vencido ainda não marcado", () => {
    expect(sql).toContain("s.plan_expires_at > now() - interval '3 days'");
    expect(sql).not.toContain("interval '7 days'");
  });
  it("na carência só o agendamento online pausa", () => {
    expect(sql).toContain("(st.access = 'GRACE' AND _feature <> 'link_agendamento')");
  });
  it("atraso sem data de vencimento não ganha carência infinita", () => {
    expect(sql).toContain("WHEN s.plan_expires_at > now() - interval '3 days' THEN 'GRACE'");
    expect(sql).not.toContain(
      "s.plan_expires_at IS NULL OR s.plan_expires_at > now() - interval '3 days'",
    );
  });
  it("atraso dentro do período pago = completo; sem pagamento não ganha acesso de teste", () => {
    expect(sql).toContain("THEN CASE WHEN s.plan_expires_at > now() THEN 'FULL'");
    expect(sql).toContain("IN ('unpaid', 'incomplete', 'paused') THEN 'RESTRICTED'");
  });
  it("o vencimento do atraso ancora no início do período e nunca avança", () => {
    expect(atomico).toContain(
      "CASE WHEN _inicio_periodo IS NULL THEN coalesce(s.plan_expires_at, now())",
    );
    expect(atomico).toContain("ELSE least(");
    expect(atomico).toContain("CASE WHEN s.plan_expires_at <= now() THEN s.plan_expires_at END");
  });
  it("gravação condicional e versionada (retrato mais antigo é recusado)", () => {
    // a rotina só grava se a loja não mudou desde a leitura
    expect(atomico).toContain("s.plan_expires_at = _esperado_vencimento");
    // consultas simultâneas fora de ordem: o retrato mais antigo é recusado
    expect(atomico).toContain("s.plan_estado_versao <= _versao");
  });
  it("origem do plano: atraso de um gateway não apaga plano pago por outro", () => {
    expect(origem).toContain("OR s.plan_origem = _rebaixar_so_da_origem");
    // origem desconhecida só é rebaixável quando nenhum Pix cobre hoje
    expect(origem).toContain(
      "OR (s.plan_origem IS NULL AND NOT public.brizu_pix_cobre_hoje(_shop_id))",
    );
    // duas evidências (Stripe e Pix): origem ambígua fica NULL (protegida)
    expect(origem).toContain("AND (u.stripe_em IS NULL) <> (u.pix_em IS NULL)");
    // espelho Stripe vencido não é evidência
    expect(origem).toContain("ss.current_period_end IS NULL OR ss.current_period_end > now()");
    // loja com ajuste manual ativo fica com origem manual (o ajuste prevalece)
    expect(origem).toContain("UPDATE public.shops s SET plan_origem = 'manual'");
    // Pix histórico não prova origem: só o que ainda cobre hoje
    expect(origem).toContain("só o Pix que ainda COBRE hoje");
  });
  it("override administrativo numa transação só (registro + loja + auditoria)", () => {
    expect(origem).toContain("CREATE FUNCTION public.brizu_criar_override(");
  });

  it("lembrete reservado tem marca de entregue (retomável)", () => {
    expect(sql).toContain("entregue boolean NOT NULL DEFAULT false");
  });
  it("lembrete único por loja, tipo e vencimento; tabela só do servidor", () => {
    expect(sql).toContain("PRIMARY KEY (shop_id, tipo, vencimento)");
    expect(sql).toContain(
      "REVOKE ALL ON TABLE public.brizu_lembretes_cobranca FROM PUBLIC, anon, authenticated",
    );
  });
  it("a rotina diária roda e está na verificação obrigatória do deploy", () => {
    expect(sql).toContain("'brizu-rotina-cobranca'");
    const deploy = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(deploy).toContain("jobname = 'brizu-rotina-cobranca'");
  });
  it("a reivindicação por vertical grava o motor único (barbearia) exigido pelo banco", () => {
    const teste7 = readFileSync(
      "supabase/migrations/20261124001360_brizu_teste_gratis_7_dias.sql",
      "utf8",
    );
    expect(teste7).toContain("v_business_type := 'barbearia';");
    expect(teste7).not.toContain("ELSE 'salao'");
  });

  it("a reivindicação recriada parte da versão vigente (nenhuma migração posterior a altera)", () => {
    const outras = readdirSync("supabase/migrations").filter(
      (f: string) =>
        f > "20261124000000_brizu_schema_inicial.sql" &&
        f !== "20261124001360_brizu_teste_gratis_7_dias.sql" &&
        readFileSync(`supabase/migrations/${f}`, "utf8").includes("redeem_pre_registration_claim"),
    );
    expect(outras).toEqual([]);
  });
});

/*
 * PENDENTE da correção 11: estes arquivos estão sendo editados agora pelo
 * orquestrador (correção 2a/9a) — a conversão em comportamento fica para
 * depois que o lote dele fechar, para não testar um alvo em movimento.
 */
describe("pendente: gravação única do estado nos demais caminhos (texto)", () => {
  // override administrativo: tests/unit/billing-override-comportamento.test.ts
  it("Pix/manual e checkout usam a mesma gravação atômica", () => {
    const estado = readFileSync("src/lib/billing/subscription-state.server.ts", "utf8");
    expect(estado).not.toContain('.from("shops")\n      .update(');
    expect(estado).toContain("const regra = update.atomico ?? {");
    // Pix/manual não carimbam a versão das consultas à Stripe
    expect(estado).not.toContain("versao: new Date().toISOString()");
    // Pix em dia: checkout de cartão recusado (os dois caminhos)
    expect(readFileSync("src/lib/stripe-checkout.functions.ts", "utf8")).toContain(
      "await pixEmDiaAte(data.shop_id)",
    );
    expect(readFileSync("src/lib/quest/billing.server.ts", "utf8")).toContain(
      'if (await pixEmDiaAte(shopId)) throw new Error("PIX_EM_DIA");',
    );
  });
});
