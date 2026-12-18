/**
 * Opções (flags) da Sofia no lançamento — a DECISÃO, escrita num lugar só
 * (I1/F1, decisão do orquestrador de 2026-12-17; a dona pode mudar).
 *
 * Nenhuma fica ligada. A Sofia responde só com o núcleo que roda sem opção
 * (intenção, jornada, estado da conversa, hidratação, qualidade). As que gravam
 * perfil ou relação de cliente são inferência sobre pessoa: precisam de base
 * legal e de decisão da dona antes de ligar.
 *
 * Quem lê: a prontidão e a saúde do painel (desligada por decisão é estado bom;
 * QUALQUER opção ligada fora da decisão chama atenção, inclusive o diagnóstico: o
 * app não sabe se é homologação, então em homologação o aviso é esperado) e o teste
 * que confere esta tabela contra o
 * `.env.example` e contra a tabela do roteiro de deploy (5.1). Ao criar uma opção
 * nova, ela entra aqui, no `.env.example` e no roteiro.
 */

export type GrupoDeOpcao =
  | "contexto"
  | "persistencia"
  | "comercial"
  | "cache"
  | "diagnostico"
  | "ponte";

export type OpcaoDaSofia = {
  readonly nome: string;
  /** o que a opção liga, em uma frase */
  readonly liga: string;
  readonly grupo: GrupoDeOpcao;
  /** valor no lançamento (produção): nenhuma fica ligada */
  readonly lancamento: false;
  /** pode ficar ligada em homologação (só diagnóstico); em produção segue valendo a decisão */
  readonly emHomologacao: boolean;
};

export const FLAGS_DA_SOFIA = [
  {
    nome: "SOFIA_BRIEFING_ENABLED",
    liga: "Monta um resumo estável da loja (dados básicos, profissionais, serviços) e o registra no rastro.",
    grupo: "contexto",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_BRIEFING_INJECT_PROMPT",
    liga: "Entrega esse resumo ao modelo de IA como contexto da conversa.",
    grupo: "contexto",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_BRIEFING_SHADOW_PROMPT",
    liga: "Monta o prompt com o resumo só para comparar, sem enviar ao modelo.",
    grupo: "contexto",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_DECISION_HINTS_ENABLED",
    liga: "Gera dicas de decisão (só observação, nunca executa nada).",
    grupo: "contexto",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_PROMPT_GUIDANCE_ENABLED",
    liga: "Gera um bloco de orientação auxiliar a partir das dicas de decisão.",
    grupo: "contexto",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_TURN_CACHE",
    liga: "Guarda por pouco tempo dados estáveis da loja entre as mensagens da mesma conversa.",
    grupo: "cache",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_TRACE_MODE",
    liga: "Emite eventos de diagnóstico da conversa. Ligar só em homologação.",
    grupo: "diagnostico",
    lancamento: false,
    emHomologacao: true,
  },
  {
    nome: "SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED",
    liga: "Calcula e GRAVA um perfil do cliente a partir das conversas.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED",
    liga: "GRAVA a saúde da relação com cada cliente.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED",
    liga: "GRAVA dicas de relacionamento por cliente.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED",
    liga: "GRAVA ações recomendadas de relacionamento por cliente.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_RETURN_PREDICTION_PERSISTENCE_ENABLED",
    liga: "GRAVA a previsão de retorno de cada cliente.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED",
    liga: "GRAVA retratos periódicos da carteira de clientes para o painel.",
    grupo: "persistencia",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_RELATIONSHIP_ENGINE_ENABLED",
    liga: "Calcula a saúde da relação e uma dica por cliente durante a conversa.",
    grupo: "comercial",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_OPPORTUNITY_ENGINE_ENABLED",
    liga: "Detecta oportunidades comerciais por cliente.",
    grupo: "comercial",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_SALES_HINTS_ENABLED",
    liga: "Mostra ao modelo uma dica de oportunidade comercial.",
    grupo: "comercial",
    lancamento: false,
    emHomologacao: false,
  },
  {
    nome: "SOFIA_CENTRAL_ADAPTER_ENABLED",
    liga: "Ponte para a Sofia central do DZ23 Beleza (não usada no Brizu).",
    grupo: "ponte",
    lancamento: false,
    emHomologacao: false,
  },
] as const satisfies readonly OpcaoDaSofia[];

export type NomeDaOpcao = (typeof FLAGS_DA_SOFIA)[number]["nome"];
export type Decisoes = Readonly<Partial<Record<NomeDaOpcao, boolean>>>;

/** nome → valor decidido para o lançamento (false = desligada) */
export const DECISAO_DE_LANCAMENTO: Decisoes = Object.fromEntries(
  FLAGS_DA_SOFIA.map((f) => [f.nome, f.lancamento]),
) as Decisoes;

/** a opção está desligada E isso foi decidido (então é estado bom) */
export function desligadaPorDecisao(
  nome: NomeDaOpcao,
  ligada: boolean,
  decisoes: Decisoes,
): boolean {
  return !ligada && decisoes[nome] === false;
}

/** as opções que estão ligadas apesar da decisão de deixá-las desligadas (só os nomes) */
export function opcoesLigadasForaDaDecisao(
  decisoes: Decisoes,
  lerLigada: (nome: NomeDaOpcao) => boolean,
): NomeDaOpcao[] {
  return FLAGS_DA_SOFIA.filter((f) => decisoes[f.nome] === false && lerLigada(f.nome)).map(
    (f) => f.nome,
  );
}
