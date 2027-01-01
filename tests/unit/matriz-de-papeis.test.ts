import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { UserContext } from "@/lib/loja/active-context";
import { gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { lerAtendimentosDoPeriodo, opcoesDoPeriodoPara } from "@/lib/loja/inicio-periodo";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { assertAdminAccess, getContextualAdminRoles } from "@/lib/plataforma/rbac-matrix";

/**
 * A matriz de permissão por papel (PLANO-BRIZU R59 itens 11 a 15, R24) é uma só:
 * tests/fixtures/matriz-de-papeis.json. As ações de camada 'api' são provadas pela API em
 * tests/sql/matriz-de-papeis.sql, que carrega uma cópia delas; aqui se confere que a cópia
 * é igual ao arquivo, que as de camada 'tela' valem chamando a função que a tela usa, e que
 * a régua de rotas (src/lib/plataforma/rbac-matrix.ts) diz o mesmo nas ações que são uma
 * tela inteira. As de camada 'servidor' são provadas em tests/unit/matriz-de-papeis-servidor.test.ts
 * (a função do servidor chamada direto); as 'declaradas' dizem onde a regra já é provada.
 */
type Acao = {
  acao: string;
  item: number;
  rota?: string;
  prova?: "api" | "tela" | "servidor" | "declarada";
  provado_em?: string[];
  regra: string;
  permitido: string[];
};
const matriz = JSON.parse(readFileSync("tests/fixtures/matriz-de-papeis.json", "utf8")) as {
  papeis: string[];
  acoes: Acao[];
};

// cada pessoa como o painel a vê: os papéis da conta e o contexto ativo, e o
// papel do painel derivado como a aplicação deriva (getContextualAdminRoles).
// O profissional de outra loja aqui é o caso mais duro para o painel: papéis
// owner/admin na conta e contexto de profissional da loja B (no .sql ele é só
// profissional da loja B; o banco decide pela loja da linha, não pela conta).
// A conta sem papel e o anônimo não têm contexto.
const contexto = (
  kind: UserContext["kind"],
  role: UserContext["role"],
  shopId: string,
): UserContext => ({ key: `${kind}:${shopId}:${role}`, kind, role, shopId, label: "", path: "" });
const PESSOA: Record<string, { conta: AppRoleStr[]; ativo: UserContext | null }> = {
  dona: { conta: [], ativo: contexto("admin", "owner", "loja-a") },
  // a sócia tem o mesmo contexto: papel owner em shop_members
  dona_socia: { conta: [], ativo: contexto("admin", "owner", "loja-a") },
  admin: { conta: [], ativo: contexto("admin", "admin", "loja-a") },
  gerente: { conta: [], ativo: contexto("admin", "manager", "loja-a") },
  recepcao: { conta: [], ativo: contexto("admin", "reception", "loja-a") },
  profissional: { conta: [], ativo: contexto("professional", "professional", "loja-a") },
  profissional_outra_loja: {
    conta: ["owner", "admin"],
    ativo: contexto("professional", "professional", "loja-b"),
  },
  // a ex-dona guarda o papel global owner, sem contexto na loja que trocou de dona
  ex_dona: { conta: ["owner"], ativo: null },
  sem_papel: { conta: [], ativo: null },
  anonimo: { conta: [], ativo: null },
};
const PAPEL_DO_PAINEL: Record<string, AppRoleStr[]> = Object.fromEntries(
  Object.entries(PESSOA).map(([nome, p]) => [nome, getContextualAdminRoles(p.conta, p.ativo)]),
);
const contextosDa = (papel: string) => (PESSOA[papel]!.ativo ? [PESSOA[papel]!.ativo!] : []);

const camada = (a: Acao) => a.prova ?? "api";

/**
 * As ações de camada 'tela', cada uma provada pela função que a tela chama. true = a pessoa
 * recebe o que a ação diz.
 */
const PROVAS_DE_TELA: Record<string, (papel: string) => Promise<boolean>> = {
  // o Início lê o período com as opções da pessoa; o servidor (falso) devolve a linha COM
  // preço, e só quem tem comValores fica com ele
  async receber_totais_de_periodo(papel) {
    const linha = {
      id: "a1",
      starts_at: "2026-12-20T13:00:00.000Z",
      price: 80,
      status: "completed",
    };
    let paginas = 0;
    const q = {
      select: () => q,
      eq: () => q,
      gte: () => q,
      lte: () => q,
      or: () => q,
      order: () => q,
      // a linha na 1ª página e a vazia depois: a leitura paginada só termina na vazia
      limit: () => Promise.resolve({ data: paginas++ === 0 ? [linha] : [], error: null }),
    };
    const lidas = await lerAtendimentosDoPeriodo(
      "loja-a",
      new Date("2026-11-21T03:00:00.000Z"),
      new Date("2026-12-20T15:00:00.000Z"),
      { from: () => q } as never,
      opcoesDoPeriodoPara(contextosDa(papel), "loja-a"),
    );
    return lidas.length === 1 && Number(lidas[0]!.price) === 80;
  },
  // a Agenda passa o desfazer ao cartão só com gerenciaALoja (useGerenciaDaLoja), a régua de
  // brizu_gerencia_da_loja que brizu_desfazer_chegada e brizu_desfazer_falta conferem
  async desfazer_chegada(papel) {
    return gerenciaALoja(contextosDa(papel), "loja-a");
  },
  async desfazer_falta(papel) {
    return gerenciaALoja(contextosDa(papel), "loja-a");
  },
};

describe("matriz de papéis", () => {
  it("cada ação nomeia só papéis conhecidos e diz de onde vem a regra", () => {
    for (const a of matriz.acoes) {
      expect(a.regra.length, a.acao).toBeGreaterThan(10);
      for (const p of a.permitido) expect(matriz.papeis, `${a.acao}: ${p}`).toContain(p);
    }
    expect(Object.keys(PAPEL_DO_PAINEL).sort()).toEqual([...matriz.papeis].sort());
    // piso: nenhuma ação some da matriz sem este teste mudar junto
    expect(matriz.acoes.map((a) => a.acao).sort()).toEqual([
      "abrir_e_movimentar_caixa",
      "alterar_sessoes_usadas_direto",
      "analisar_conversa_pela_ia",
      "apagar_estabelecimento_direto",
      "apagar_pacote_vendido",
      "apagar_profissional_com_historico",
      "apontar_conexao_do_whatsapp_direto",
      "bloquear_a_propria_agenda",
      "bloquear_agenda_de_colega",
      "cancelar_atendimento_do_colega",
      "cancelar_e_devolver",
      "cancelar_o_proprio_atendimento",
      "cancelar_pacote_pago",
      "cancelar_pacote_vendido",
      "conceder_plano_direto",
      "concluir_atendimento_de_colega",
      "concluir_atendimento_proprio",
      "confirmar_atendimento_de_colega",
      "confirmar_atendimento_proprio",
      "criar_estabelecimento_direto",
      "dar_cancelar_e_descontar_adiantamento",
      "desfazer_chegada",
      "desfazer_falta",
      "desfazer_suspensao_direto",
      "devolver_no_balcao_e_desfazer",
      "devolver_o_pacote",
      "devolver_valor_pago_online",
      "dizer_quem_fez_depois",
      "editar_catalogo_de_pacotes",
      "encerrar_bloqueio_semanal",
      "encerrar_clube_e_devolver",
      "encerrar_clube_no_fim",
      "fechar_caixa",
      "ficar_com_o_valor_que_falhou",
      "ficha_gravar",
      "ficha_ler_conteudo",
      "ficha_liberar_leitura_da_recepcao",
      "ficha_ver_sinal_de_alerta",
      "gravar_atendido_direto",
      "gravar_dado_fiscal",
      "gravar_fotos_do_estabelecimento",
      "gravar_no_bucket_de_fotos",
      "gravar_tabela_interna",
      "incluir_e_receber_no_clube",
      "incluir_membro_direto",
      "lancar_a_sangria_como_despesa",
      "lancar_bloqueio",
      "lancar_bloqueio_avulso",
      "lancar_bloqueio_semanal",
      "lancar_corrigir_e_cancelar",
      "ler_a_propria_comissao",
      "ler_atendidos_da_ficha",
      "ler_cartao_do_cliente",
      "ler_comissoes_de_outro_profissional",
      "ler_concessao_de_plano",
      "ler_convites_de_equipe",
      "ler_dado_fiscal",
      "ler_dado_interno_do_estabelecimento",
      "ler_eventos_de_falta",
      "ler_fila_de_eventos",
      "ler_financeiro_do_mes",
      "ler_lancamentos_financeiros",
      "ler_observacao_da_ficha",
      "ler_percentual_de_comissao_do_colega",
      "ler_recebimentos",
      "ler_receita_pela_sofia",
      "ler_relatorio",
      "ler_tabela_interna",
      "marcar_conversa_como_lida",
      "marcar_falta_de_colega",
      "marcar_falta_do_proprio",
      "marcar_quem_fez_o_servico",
      "pagar_comissoes",
      "passar_e_conferir_o_caixa",
      "pedir_avaliacao_de_colega",
      "pedir_avaliacao_do_proprio",
      "por_mensagem_na_fila_direto",
      "previa_de_voz",
      "previa_do_esperado_em_caixa_confere",
      "receber_totais_de_periodo",
      "reenviar_avaliacao",
      "registro_gravar",
      "registro_ler",
      "remover_bloqueio",
      "remover_membro",
      "salvar_ficha_com_observacao",
      "teste_de_voz_por_whatsapp",
      "tirar_a_propria_folga",
      "trocar_papel_direto",
      "vender_pacote",
      "ver_a_propria_meta",
      "ver_atendido_no_proprio_horario",
      "ver_bloqueios_lancados_pela_equipe",
      "ver_devolucao_que_falhou",
      "ver_devolucoes_da_comanda",
      "ver_diferenca_do_caixa_dos_colegas",
      "ver_e_definir_metas_da_equipe",
      "ver_pagamento_contestado",
      "ver_preco_de_hoje",
      "ver_preco_de_outro_dia",
      "ver_precos_diferentes_do_cadastro",
      "ver_valor_pago_online_de_colega",
      "ver_valor_pago_online_do_proprio",
      "voltar_atendimento_a_pendente",
    ]);
    // e nenhuma muda de camada calada
    expect(matriz.acoes.filter((a) => camada(a) === "tela").map((a) => a.acao)).toEqual([
      "receber_totais_de_periodo",
      "desfazer_chegada",
      "desfazer_falta",
    ]);
    expect(matriz.acoes.filter((a) => camada(a) === "servidor").map((a) => a.acao)).toEqual([
      "concluir_atendimento_proprio",
      "concluir_atendimento_de_colega",
      "pedir_avaliacao_do_proprio",
      "pedir_avaliacao_de_colega",
      "reenviar_avaliacao",
      "teste_de_voz_por_whatsapp",
      "previa_de_voz",
      "cancelar_e_devolver",
      "ver_valor_pago_online_do_proprio",
      "ver_valor_pago_online_de_colega",
      "marcar_conversa_como_lida",
      "analisar_conversa_pela_ia",
    ]);
    expect(matriz.acoes.filter((a) => camada(a) === "declarada").map((a) => a.acao)).toEqual([
      "abrir_e_movimentar_caixa",
      "passar_e_conferir_o_caixa",
      "ver_diferenca_do_caixa_dos_colegas",
      "ver_precos_diferentes_do_cadastro",
      "incluir_e_receber_no_clube",
      "encerrar_clube_no_fim",
      "encerrar_clube_e_devolver",
      "dar_cancelar_e_descontar_adiantamento",
      "ver_e_definir_metas_da_equipe",
      "ver_a_propria_meta",
      "confirmar_atendimento_proprio",
      "confirmar_atendimento_de_colega",
      "voltar_atendimento_a_pendente",
      "marcar_falta_do_proprio",
      "marcar_falta_de_colega",
      "devolver_valor_pago_online",
      "devolver_no_balcao_e_desfazer",
      "devolver_o_pacote",
      "ver_devolucoes_da_comanda",
      "ver_devolucao_que_falhou",
      "ficar_com_o_valor_que_falhou",
      "ver_pagamento_contestado",
      "marcar_quem_fez_o_servico",
      "dizer_quem_fez_depois",
    ]);
  });

  it("a ação declarada diz onde a regra já é provada, e o arquivo existe", () => {
    for (const a of matriz.acoes) {
      if (camada(a) !== "declarada") {
        expect(a.provado_em, `${a.acao}: provado_em só na declarada`).toBeUndefined();
        continue;
      }
      expect(Array.isArray(a.provado_em), a.acao).toBe(true);
      for (const arquivo of a.provado_em!) expect(existsSync(arquivo), arquivo).toBe(true);
    }
  });

  it("a prova SQL carrega a mesma matriz do arquivo", () => {
    const arquivo = readFileSync("tests/sql/matriz-de-papeis.sql", "utf8");
    const ini = arquivo.indexOf("-- início da matriz");
    const fim = arquivo.indexOf("-- fim da matriz");
    expect(ini, "marcas da matriz no .sql").toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(ini);
    const sql = arquivo.slice(ini, fim);
    const linhas = [
      ...sql.matchAll(/\('([a-z_]+)', (\d+), ARRAY\[([^\]]*)\](?:::text\[\])?\)/g),
    ].map((m) => ({
      acao: m[1],
      item: Number(m[2]),
      permitido: [...m[3]!.matchAll(/'([a-z_]+)'/g)].map((p) => p[1]),
    }));
    // toda linha de dados do trecho entra na comparação (nenhuma fora do formato)
    expect(sql.split("\n").filter((l) => l.startsWith("    ('")).length).toBe(linhas.length);
    expect(linhas).toEqual(
      matriz.acoes
        .filter((a) => camada(a) === "api")
        .map((a) => ({ acao: a.acao, item: a.item, permitido: a.permitido })),
    );
    // e exatamente os mesmos papéis
    const cruzamento = sql.slice(sql.indexOf("CROSS JOIN"));
    expect([...cruzamento.matchAll(/\('([a-z_]+)'\)/g)].map((m) => m[1])).toEqual(matriz.papeis);
  });

  it("as ações de camada 'tela' valem pela função que a tela usa, papel a papel", async () => {
    const telas = matriz.acoes.filter((a) => camada(a) === "tela");
    expect(Object.keys(PROVAS_DE_TELA).sort()).toEqual(telas.map((a) => a.acao).sort());
    const divergencias: string[] = [];
    for (const a of telas) {
      for (const papel of matriz.papeis) {
        const recebe = await PROVAS_DE_TELA[a.acao]!(papel);
        if (recebe !== a.permitido.includes(papel))
          divergencias.push(
            `item ${a.item}, ${a.acao}, ${papel}: esperado ${a.permitido.includes(papel) ? "permitido" : "negado"}, a função ${recebe ? "entregou" : "negou"}`,
          );
      }
    }
    expect(divergencias).toEqual([]);
  });

  it("a régua de rotas das telas diz o mesmo que a matriz nas ações que são uma tela", () => {
    const divergencias: string[] = [];
    const telas = matriz.acoes.filter((x) => x.rota);
    // piso: tirar a rota de uma ação não pode calar a comparação dela
    expect(telas.map((x) => x.acao).sort()).toEqual([
      "dar_cancelar_e_descontar_adiantamento",
      "editar_catalogo_de_pacotes",
      "fechar_caixa",
      "incluir_e_receber_no_clube",
      "lancar_a_sangria_como_despesa",
      "lancar_corrigir_e_cancelar",
      "ler_comissoes_de_outro_profissional",
      "ler_eventos_de_falta",
      "ler_financeiro_do_mes",
      "ler_lancamentos_financeiros",
      "ler_observacao_da_ficha",
      "ler_recebimentos",
      "ler_relatorio",
      "pagar_comissoes",
      "previa_do_esperado_em_caixa_confere",
      "salvar_ficha_com_observacao",
      "vender_pacote",
      "ver_e_definir_metas_da_equipe",
    ]);
    for (const a of telas) {
      // a rota é uma tela que existe (um erro de digitação não passa calado); a subtela é tela.subtela.tsx
      const arquivo = a.rota!.replace(/^(\/admin\/[^/]+)\//, "$1.");
      expect(existsSync(`src/routes/_authenticated${arquivo}.tsx`), a.rota).toBe(true);
      for (const papel of matriz.papeis) {
        const abre = assertAdminAccess(PAPEL_DO_PAINEL[papel]!, a.rota!).ok;
        if (abre !== a.permitido.includes(papel))
          divergencias.push(
            `item ${a.item}, ${a.rota}, ${papel}: a matriz ${a.permitido.includes(papel) ? "permite" : "nega"}, a tela ${abre ? "abre" : "não abre"}`,
          );
      }
    }
    expect(divergencias).toEqual([]);
  });
});
