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

describe("banco e rotina", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124001350_brizu_carencia_3_dias_e_lembretes.sql",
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
    const stripe = readFileSync("src/routes/webhook/stripe.ts", "utf8");
    expect(stripe).toContain('case "past_due":');
    // estado ATUAL buscado na Stripe (evento antigo/repetido não regride)
    expect(stripe).toContain("await stripeClient.subscriptions.retrieve(subId, {");
    // vencimento decidido e gravado de uma vez no banco
    // atraso: início do período da fatura não paga (renovação pode falhar antes do fim do pago)
    expect(stripe).toContain('expand: ["latest_invoice"]');
    expect(stripe).toContain("return fatura == null ? null : Math.max(fatura, periodStart ?? 0);");
    expect(
      readFileSync(
        "supabase/migrations/20261124001370_brizu_estado_assinatura_atomico.sql",
        "utf8",
      ),
    ).toContain("CASE WHEN _inicio_periodo IS NULL THEN coalesce(s.plan_expires_at, now())");
    // proração não puxa o vencimento para o passado
    expect(stripe).toContain("linha.parent?.subscription_item_details?.proration");
    // reconfere depois de rebaixar (consultas sobrepostas)
    expect(stripe).toContain("if (rebaixou) {");
    // atraso dentro do período pago = completo
    expect(sql).toContain("THEN CASE WHEN s.plan_expires_at > now() THEN 'FULL'");
    const atomico = readFileSync(
      "supabase/migrations/20261124001370_brizu_estado_assinatura_atomico.sql",
      "utf8",
    );
    // atraso ancora no início do período e nunca avança
    expect(atomico).toContain("ELSE least(");
    expect(atomico).toContain("CASE WHEN s.plan_expires_at <= now() THEN s.plan_expires_at END");
    // a rotina só grava se a loja não mudou desde a leitura
    expect(atomico).toContain("s.plan_expires_at = _esperado_vencimento");
    // consultas simultâneas fora de ordem: o retrato mais antigo é recusado
    expect(atomico).toContain("s.plan_estado_versao <= _versao");
    expect(stripe).toContain("versao: consultadoEm");
    // incomplete/paused não liberam o plano
    expect(stripe).toContain('status = "unpaid";');
    // e o banco não dá acesso de teste a quem está sem pagamento
    expect(sql).toContain("IN ('unpaid', 'incomplete', 'paused') THEN 'RESTRICTED'");
    // reprocessar evento é permitido (nova tentativa da Stripe completa o que falhou)
    expect(stripe).not.toContain("if (existingEvent) return;");
    expect(stripe).toContain('throw new Error("stripe_webhook_espelho_falhou")');
    // assinatura antiga não rebaixa a loja com outra em dia
    expect(stripe).toContain('.neq("stripe_subscription_id", sub.id)');
    // ...e confirmada na Stripe, não só no espelho
    expect(stripe).toContain("atualOutra = await stripeClient.subscriptions.retrieve(outraId)");
    // o checkout grava shop_id (não shopId) na metadata
    expect(stripe).toContain("sub.metadata?.shop_id || sub.metadata?.shopId");
    // loja de outro usuário não é tocada
    expect(stripe).toContain("metaUserId !== dono");
    // metadata inválida: nada gravado; candidatas do mesmo ambiente
    expect(stripe).toContain("loja da metadata não existe — evento ignorado");
    expect(stripe).toContain('.eq("environment", env)');
    // retrato velho: nem loja nem espelho regridem
    expect(stripe).toContain("(resultado as { skipped?: boolean }).skipped");
    // override administrativo usa a mesma gravação
    const override = readFileSync("src/lib/billing-override.functions.ts", "utf8");
    expect(override).not.toContain(".update({ plan: data.new_plan, plan_status: newStatus })");
    // checkout abandonado não muda a loja (teste grátis segue)
    expect(stripe).toContain('sub.status === "incomplete_expired") {');
    // todo caminho (Pix/manual) usa a mesma gravação atômica e versionada
    const estado = readFileSync("src/lib/billing/subscription-state.server.ts", "utf8");
    expect(estado).not.toContain('.from("shops")\n      .update(');
    expect(estado).toContain("const regra = update.atomico ?? {");
    // Pix/manual não carimbam a versão das consultas à Stripe
    expect(estado).not.toContain("versao: new Date().toISOString()");
    // assinatura ativa antiga não sobrepõe a mais recente
    expect(stripe).toContain("(atualOutra.created ?? 0) > (sub.created ?? 0)");
    // candidatas direto na Stripe (cliente), não só no espelho
    expect(stripe).toContain("stripeClient.subscriptions.list({");
    // atraso da Stripe não apaga plano pago por Pix
    expect(stripe).toContain('rebaixarSoDaOrigem: "stripe" as const');
    // teste (trialing) da Stripe também não toma o lugar de plano pago por Pix
    expect(stripe).toContain('...(sub.status !== "active" ? { rebaixarSoDaOrigem');
    const origem = readFileSync(
      "supabase/migrations/20261124001380_brizu_origem_do_plano.sql",
      "utf8",
    );
    expect(origem).toContain("OR s.plan_origem = _rebaixar_so_da_origem");
    // origem desconhecida não libera rebaixamento; lojas antigas recebem origem
    // origem desconhecida só é rebaixável quando nenhum Pix cobre hoje
    expect(origem).toContain(
      "OR (s.plan_origem IS NULL AND NOT public.brizu_pix_cobre_hoje(_shop_id))",
    );
    // duas evidências (Stripe e Pix): origem ambígua fica NULL (protegida)
    expect(origem).toContain("AND (u.stripe_em IS NULL) <> (u.pix_em IS NULL)");
    // espelho Stripe vencido não é evidência; ativar override desativa os demais
    expect(origem).toContain("ss.current_period_end IS NULL OR ss.current_period_end > now()");
    // override administrativo numa transação só (registro + loja + auditoria)
    expect(origem).toContain("CREATE FUNCTION public.brizu_criar_override(");
    // Pix em dia: checkout de cartão recusado (os dois caminhos)
    expect(readFileSync("src/lib/stripe-checkout.functions.ts", "utf8")).toContain(
      "await pixEmDiaAte(data.shop_id)",
    );
    expect(readFileSync("src/lib/quest/billing.server.ts", "utf8")).toContain(
      'if (await pixEmDiaAte(shopId)) throw new Error("PIX_EM_DIA");',
    );
    // loja com ajuste manual ativo fica com origem manual (o ajuste prevalece)
    expect(origem).toContain("UPDATE public.shops s SET plan_origem = 'manual'");
    // Pix histórico não prova origem: só o que ainda cobre hoje
    expect(origem).toContain("só o Pix que ainda COBRE hoje");
    // override sem estado gravado é desfeito
    const ov = readFileSync("src/lib/billing-override.functions.ts", "utf8");
    expect(ov).toContain('"brizu_criar_override" as never');
    const rotina = readFileSync("src/routes/api/public/hooks/billing-reconcile.ts", "utf8");
    expect(rotina).toContain('esperado: { status: "active", vencimento: shop.plan_expires_at! }');
  });

  it("lembrete reservado é retomado se não foi entregue (nunca se perde)", () => {
    expect(sql).toContain("entregue boolean NOT NULL DEFAULT false");
    const lembretes = readFileSync("src/lib/billing/lembretes-cobranca.server.ts", "utf8");
    expect(lembretes).toContain('.eq("entregue" as never, false as never)');
    expect(lembretes).toContain("entregue: true");
    // só a própria reserva é solta e marcada
    expect(lembretes.split('.eq("reservado_em" as never, reservaEm as never)').length - 1).toBe(3);
    // revalida a loja antes de enviar (renovou no meio: não avisa)
    expect(lembretes).toContain("Date.parse(ainda.plan_expires_at) === vencimento.getTime()");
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

  it("a rotina registra o atraso depois da carência e envia os lembretes", () => {
    const rota = readFileSync("src/routes/api/public/hooks/billing-reconcile.ts", "utf8");
    expect(rota).toContain("CARENCIA_DIAS * 24 * 3600 * 1000");
    expect(rota).toContain("enviarLembretesCobranca()");
  });
  it("a Sofia pausa com clientes na carência (agendamento online)", () => {
    const sofia = readFileSync("src/lib/sofia-barber.server.ts", "utf8");
    expect(sofia).toContain('(["whatsapp", "agenda", "link_agendamento"] as const)');
  });
});
