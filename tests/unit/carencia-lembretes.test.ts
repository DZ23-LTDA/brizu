import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AVISO_ANTES_DIAS,
  CARENCIA_DIAS,
  lembreteDevido,
  textoDoLembrete,
} from "@/lib/financeiro/billing/lembretes-cobranca.server";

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
 * Regras do BANCO: provadas EXECUTANDO o banco em vigor (npm run test:db-local),
 * não lendo o texto das migrações — a definição em vigor de
 * private.brizu_plano_acesso já não é a da migração 001350, então conferir o
 * texto dela não provava nada:
 *   - supabase/verificacoes/carencia-3-dias.sql: carência de 3 dias (inclusive
 *     o vencido ainda não marcado), só o agendamento online pausa, atraso sem
 *     data, atraso dentro do período pago, unpaid sem acesso de teste,
 *     lembrete único;
 *   - supabase/verificacoes/estado-assinatura-atomico.sql: vencimento ancorado
 *     no início do período e que nunca avança, gravação condicional e
 *     versionada, origem do plano (atraso de um gateway não apaga o outro),
 *     override numa transação só, guarda das colunas do plano;
 *   - tests/sql/carencia-lembretes-comportamento.sql: incomplete/paused sem
 *     acesso de teste, reserva de lembrete nasce não entregue, chave (loja,
 *     tipo, vencimento), tipo fora da lista recusado, tabela e rotina só do
 *     servidor.
 * O comportamento do código TypeScript tem teste próprio (correção 11):
 *   - webhook da Stripe: tests/unit/stripe-webhook-comportamento.test.ts
 *   - envio dos lembretes: tests/unit/lembretes-cobranca-envio.test.ts
 *   - Sofia na carência: tests/unit/sofia-carencia.test.ts
 *   - rotina diária: tests/integration/billing-reconciliation.test.ts
 *   - override administrativo: tests/unit/billing-override-comportamento.test.ts
 *   - gravação do estado (updateSubscriptionState) e barreiras de checkout:
 *     tests/unit/subscription-state-comportamento.test.ts
 *   - Pix em dia recusa o cartão nos dois checkouts: tests/unit/checkout-cartao-comportamento.test.ts
 *
 * Ficam aqui só o que não é comportamento do banco em vigor: a migração de
 * DADOS de uma vez só (preenchimento da origem do plano nas lojas que já
 * existiam), a lista da verificação de deploy e a cadeia de migrações.
 */
describe("migrações e deploy (o que não dá para executar de novo)", () => {
  it("preenchimento único da origem do plano: ambígua fica NULL, ajuste manual prevalece", () => {
    const origem = readFileSync(
      "supabase/migrations/20261124001380_brizu_origem_do_plano.sql",
      "utf8",
    );
    // duas evidências (Stripe e Pix): origem ambígua fica NULL (protegida)
    expect(origem).toContain("AND (u.stripe_em IS NULL) <> (u.pix_em IS NULL)");
    // espelho Stripe vencido não é evidência
    expect(origem).toContain("ss.current_period_end IS NULL OR ss.current_period_end > now()");
    // loja com ajuste manual ativo fica com origem manual (o ajuste prevalece)
    expect(origem).toContain("UPDATE public.shops s SET plan_origem = 'manual'");
  });
  it("a rotina diária está na verificação obrigatória do deploy", () => {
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

  it("a reivindicação recriada parte da versão vigente: a 3340 só muda se a equipe entra ativa", () => {
    const comReivindicacao = readdirSync("supabase/migrations").filter(
      (f: string) =>
        f > "20261124000000_brizu_schema_inicial.sql" &&
        /FUNCTION public\.redeem_pre_registration_claim/.test(
          readFileSync(`supabase/migrations/${f}`, "utf8"),
        ),
    );
    expect(comReivindicacao).toEqual([
      "20261124001360_brizu_teste_gratis_7_dias.sql",
      "20261124003340_brizu_teste_gratis_por_responsavel.sql",
      "20261124003451_brizu_ramo_sem_chute.sql",
    ]);
    const corpo = (arquivo: string, funcao: string) => {
      const sql = readFileSync(`supabase/migrations/${arquivo}`, "utf8").replaceAll("\r", "");
      const inicio = sql.indexOf("$$", sql.indexOf(`FUNCTION public.${funcao}(`));
      return sql.slice(inicio, sql.indexOf("$$", inicio + 2));
    };
    const teto = "private.brizu_teto_de_profissionais(v_shop_id) IS NULL";
    for (const funcao of [
      "redeem_pre_registration_claim",
      "redeem_pre_registration_claim_scoped",
    ]) {
      const nova = corpo(comReivindicacao[1], funcao);
      expect(nova.split(teto)).toHaveLength(2);
      expect(nova.replace(teto, "true").replace(/\s+/g, "")).toBe(
        corpo(comReivindicacao[0], funcao).replace(/\s+/g, ""),
      );
    }
    // a 3451 só acrescenta a pergunta do ramo e o ramo no INSERT
    const comRamo = corpo(comReivindicacao[2], "redeem_pre_registration_claim");
    const pergunta = / {2}-- sem ramo, nada é gravado[\s\S]*?END IF;\n\n/;
    expect(comRamo).toMatch(pergunta);
    expect(
      comRamo
        .replace(pergunta, "")
        .replace("  v_ramos text[];\n", "")
        .replace("bookings_enabled,ramos", "bookings_enabled")
        .replace("false,v_ramos", "false")
        .replace(/\s+/g, ""),
    ).toBe(corpo(comReivindicacao[1], "redeem_pre_registration_claim").replace(/\s+/g, ""));
  });
});
