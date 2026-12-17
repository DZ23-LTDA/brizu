import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contatosDaLoja, telefoneBrasileiro } from "@/lib/loja/contato-loja";

/*
 * Plano Vitrine: loja sem plano pago nem teste ativo não recebe agendamento
 * (10-decisoes/2026-11-24-brizu-modelo-gratis-e-pago.md). A regra vive no banco
 * (migração 20261124001340); a verificação real fica em
 * supabase/verificacoes/vitrine-sem-agendamento.sql.
 */
const sql = readFileSync(
  "supabase/migrations/20261124001340_brizu_vitrine_sem_agendamento.sql",
  "utf8",
);

describe("regra no banco", () => {
  it("a prontidão do agendamento confere o recurso do plano", () => {
    expect(sql).toContain(
      "IF NOT private.brizu_recurso_liberado(_shop_id, 'link_agendamento') THEN",
    );
    expect(sql).toContain("'plan_no_online_booking'");
  });

  it("a reserva temporária de horário também confere", () => {
    expect(sql).toMatch(
      /private\.shop_is_bookable[\s\S]*AND private\.brizu_recurso_liberado\(_shop_id, 'link_agendamento'\)/,
    );
  });

  it("nenhum agendamento novo sem agenda no plano (Sofia, painel e demais portas)", () => {
    expect(sql).toContain("BEFORE INSERT OR UPDATE OF");
    expect(sql).toContain("IF NOT private.brizu_recurso_liberado(NEW.shop_id, 'agenda') THEN");
  });

  it("remarcação (horário/profissional) também exige agenda; mudar situação não", () => {
    expect(sql).toContain(
      "BEFORE INSERT OR UPDATE OF starts_at, ends_at, professional_id, shop_id ON public.appointments",
    );
    expect(sql).toContain("AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at");
  });

  it("assinatura parada não tira a loja do catálogo (vira Vitrine)", () => {
    const visoes = sql.slice(sql.indexOf("-- 6) Catálogo"));
    expect(visoes).toContain(
      "CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles_scoped",
    );
    expect(visoes).not.toContain("plan_status = 'active'::text) AND (s.claim_status");
    expect(visoes).not.toContain("public_shop.plan_status = 'active'");
  });

  it("a tabela de planos incompleta para a migração (não bloqueia loja pagante)", () => {
    expect(sql).toContain("plan_entitlements incompleta para o plano Vitrine");
    // e confere as lojas reais (plano legado, cortesia, outra vertical)
    expect(sql).toContain("lojas com acesso ficariam sem agenda");
    // e lista no deploy as lojas que passam a Vitrine (efeito pretendido)
    expect(sql).toContain("Lojas que passam a Vitrine (sem agendamento online)");
  });

  it("dz23_plan_state usa a mesma conta e mantém quem pode ler", () => {
    expect(sql).toContain("FROM private.brizu_plano_acesso(_shop_id) a");
    expect(sql).toContain("member.user_id = auth.uid()");
  });

  it("a resposta real só para o servidor (sem a exceção do service_role)", () => {
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_recurso_liberado\(uuid, text\) FROM PUBLIC, anon, authenticated/,
    );
  });
});

describe("Sofia e agenda no servidor", () => {
  it("não atende pelo WhatsApp em loja Vitrine (mesma regra da agenda)", () => {
    const sofia = readFileSync("src/lib/sofia/sofia-barber.server.ts", "utf8");
    expect(sofia).toContain('(["whatsapp", "agenda", "link_agendamento"] as const)');
    expect(sofia).toContain('skipped: "plan_vitrine"');
  });

  it("o chat da Sofia confere o plano antes de qualquer ferramenta", () => {
    const chat = readFileSync("src/routes/api/sofia/chat.ts", "utf8");
    const confere = chat.indexOf('_feature: "agenda"');
    expect(confere).toBeGreaterThan(0);
    expect(confere).toBeLessThan(chat.indexOf("prepararAcaoDaSofia("));
    // e a execução pelo botão confere o plano de novo antes de agendar
    const acao = readFileSync("src/lib/sofia/sofia-acao-agenda.server.ts", "utf8");
    const confereNoClique = acao.indexOf('_feature: "agenda"');
    expect(confereNoClique).toBeGreaterThan(0);
    expect(confereNoClique).toBeLessThan(acao.indexOf('"book_appointment_admin_authorized"'));
  });

  it("recorrência confere o plano no banco antes de criar ou marcar qualquer atendimento", () => {
    // A recorrência é da função do banco brizu_criar_recorrencia (hoje na migração
    // 20261124002470, tela Repetir; antes 20261124001940). O comportamento (loja sem
    // agenda no plano recebe PLANO_SEM_AGENDA, sem filhos e sem marcar o pai) é
    // provado no banco por tests/sql/agenda-recorrencia-equipe-e-plano.sql, com
    // quebra de propósito; aqui, a ordem: a conferência do pai (com o plano antes da
    // trava) vem antes das reservas e da marca da série, na prévia e na criação.
    const migracao = readFileSync(
      "supabase/migrations/20261124002470_brizu_repetir_com_previa.sql",
      "utf8",
    );
    // só o código executável: comentários (de linha e de bloco, aninhados como no
    // Postgres) saem, e o texto literal ($tag$...$tag$ ou frase entre aspas simples)
    // vira '' — um marcador escondido num comentário ou num texto não conta
    const soCodigo = (sql: string) => {
      let saida = "";
      let i = 0;
      while (i < sql.length) {
        const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
        if (sql[i] === "'") {
          let fim = i + 1;
          while (fim < sql.length && !(sql[fim] === "'" && sql[fim + 1] !== "'")) {
            fim += sql[fim] === "'" ? 2 : 1;
          }
          const literal = sql.slice(i, fim + 1);
          // uma palavra só ('agenda') é argumento do código e fica; frase vira ''
          saida += /^'[a-z_]+'$/.test(literal) ? literal : "''";
          i = fim + 1;
        } else if (tag) {
          const fim = sql.indexOf(tag, i + tag.length);
          saida += "''";
          i = fim === -1 ? sql.length : fim + tag.length;
        } else if (sql.startsWith("--", i)) {
          const fimDaLinha = sql.indexOf("\n", i);
          i = fimDaLinha === -1 ? sql.length : fimDaLinha;
        } else if (sql.startsWith("/*", i)) {
          // o Postgres aceita comentário de bloco dentro de outro: conta a profundidade
          let profundidade = 1;
          i += 2;
          while (i < sql.length && profundidade > 0) {
            if (sql.startsWith("/*", i)) {
              profundidade++;
              i += 2;
            } else if (sql.startsWith("*/", i)) {
              profundidade--;
              i += 2;
            } else {
              i++;
            }
          }
        } else {
          saida += sql[i];
          i++;
        }
      }
      return saida;
    };
    /** o código de UMA função: do "AS $$" depois da assinatura ao "$$;" que o fecha */
    const corpo = (assinatura: string) => {
      const comeco = migracao.indexOf(assinatura);
      expect(comeco, assinatura).toBeGreaterThan(0);
      const abre = migracao.indexOf("\nAS $$\n", comeco);
      const fimDoCorpo = migracao.indexOf("\n$$;", comeco);
      expect(abre, assinatura).toBeGreaterThan(comeco);
      expect(fimDoCorpo, assinatura).toBeGreaterThan(abre);
      return soCodigo(migracao.slice(abre + "\nAS $$\n".length, fimDoCorpo));
    };
    /** cada marcador existe uma vez só no corpo e na ordem dada */
    const emOrdem = (texto: string, marcadores: string[]) => {
      const posicoes = marcadores.map((m) => {
        const i = texto.indexOf(m);
        expect(i, m).toBeGreaterThan(0);
        expect(texto.indexOf(m, i + 1), `${m} aparece duas vezes`).toBe(-1);
        return i;
      });
      for (let k = 1; k < posicoes.length; k++) {
        expect(posicoes[k - 1], `${marcadores[k - 1]} antes de ${marcadores[k]}`).toBeLessThan(
          posicoes[k]!,
        );
      }
    };
    const CONFERE_PAI = "_pai := private.brizu_recorrencia_pai(_parent_id, _uid);";
    emOrdem(corpo("CREATE OR REPLACE FUNCTION private.brizu_recorrencia_pai("), [
      "public.brizu_recurso_liberado(_shop, 'agenda') IS NOT TRUE",
      "FOR UPDATE",
    ]);
    emOrdem(corpo("CREATE FUNCTION public.brizu_criar_recorrencia("), [
      CONFERE_PAI,
      "public.book_appointment_admin(",
      "SET recurrence_rule",
    ]);
    const prever = corpo("CREATE OR REPLACE FUNCTION public.brizu_prever_recorrencia(");
    const conferenciaNaPrevia = prever.indexOf(CONFERE_PAI);
    expect(conferenciaNaPrevia).toBeGreaterThan(0);
    expect(prever.indexOf(CONFERE_PAI, conferenciaNaPrevia + 1)).toBe(-1);
    const reservaNaPrevia = prever.indexOf("public.book_appointment_admin(");
    expect(reservaNaPrevia).toBeGreaterThan(conferenciaNaPrevia);
    // o servidor traduz a recusa do banco para o erro de antes
    const agenda = readFileSync("src/lib/agenda-v2.functions.ts", "utf8");
    expect(agenda).toContain('if (code === "PLANO_SEM_AGENDA") return new Error("plan_no_agenda")');
    const prova = readFileSync("tests/sql/agenda-recorrencia-equipe-e-plano.sql", "utf8");
    expect(prova).toContain("loja sem agenda no plano deveria receber PLANO_SEM_AGENDA");
  });
});

describe("contato direto na página da loja", () => {
  it("normaliza telefone brasileiro", () => {
    expect(telefoneBrasileiro("(61) 98100-3000")).toBe("5561981003000");
    expect(telefoneBrasileiro("+55 61 3333-4444")).toBe("556133334444");
    expect(telefoneBrasileiro("061 98100-3000")).toBe("5561981003000");
    expect(telefoneBrasileiro("+55 61 3333-4444 ramal 2")).toBe("556133334444");
    expect(telefoneBrasileiro("0800 123 4567")).toBeNull();
    for (const servico of [
      "+55 0800 123 4567",
      "55 0300 123 4567",
      "+55 0500 123 4567",
      "+55 0900 123 4567",
    ]) {
      expect(telefoneBrasileiro(servico)).toBeNull();
    }
    expect(telefoneBrasileiro("123")).toBeNull();
    expect(telefoneBrasileiro(null)).toBeNull();
  });

  it("WhatsApp só para celular; telefone fixo vira só ligação", () => {
    const celular = contatosDaLoja({ name: "Studio X", phone: "61981003000" });
    expect(celular.whatsapp).toMatch(/^https:\/\/wa\.me\/5561981003000\?text=/);
    expect(celular.telefone).toBe("tel:+5561981003000");
    const fixo = contatosDaLoja({ phone: "6133334444" });
    expect(fixo.whatsapp).toBeNull();
    expect(fixo.telefone).toBe("tel:+556133334444");
  });

  it("rota pelo mapa usa coordenadas válidas ou o endereço", () => {
    expect(contatosDaLoja({ latitude: -15.8, longitude: -47.9 }).rota).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=-15.8%2C-47.9",
    );
    expect(
      contatosDaLoja({ latitude: 999, longitude: 0, address: "SQS 308", city: "Brasília" }).rota,
    ).toContain(encodeURIComponent("SQS 308, Brasília"));
    expect(contatosDaLoja({}).rota).toBeNull();
  });

  it("a página da loja mostra o contato direto quando não há agendamento", () => {
    const pagina = readFileSync("src/routes/$slug.tsx", "utf8");
    expect(pagina).toContain("<ContatoDireto profile={profile} />");
  });
});
