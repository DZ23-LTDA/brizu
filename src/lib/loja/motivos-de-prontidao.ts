import { CARENCIA_DIAS } from "@/lib/financeiro/billing/trial";
import type { EstadoDoPlano } from "@/lib/financeiro/billing/rotulo-do-plano";
import { diaNaLoja } from "@/lib/shop-clock";

/**
 * AVISO DE PRONTIDÃO — o dono precisa saber o que falta para receber agendamento.
 *
 * Por que existe (GOAL-NEXT-01 · §10.2.1): "o dono chega ao primeiro agendamento
 * lendo só o que a tela mostra". Medido em produção: três barbearias tinham
 * serviço ativo, profissional ativo e horário aberto, e continuavam fora da
 * projeção pública porque o vínculo `professional_services` estava zerado. A
 * tela dizia "Salvo" em cada cadastro e nunca dizia o que ainda faltava — a
 * única pista era o link público responder "não está recebendo agendamentos".
 *
 * A autoridade é a RPC `shop_ready_for_bookings`, a mesma que decide a projeção
 * pública. Aqui ela é só traduzida para ações.
 */
type MotivoDeProntidao = { texto: string; para: string; acao: string };

export const MOTIVOS: Record<string, MotivoDeProntidao> = {
  business_not_configured: {
    texto: "Faltam dados do negócio (nome com 2+ letras)",
    para: "/admin/configuracoes",
    acao: "Completar dados",
  },
  no_location: {
    texto: "Endereço ou cidade não informados",
    para: "/admin/configuracoes",
    acao: "Informar endereço",
  },
  plan_not_active: {
    texto: "O plano da conta não está ativo",
    para: "/admin/assinaturas",
    acao: "Ver plano",
  },
  plan_no_online_booking: {
    texto: "O plano da conta não libera o agendamento online",
    para: "/admin/assinaturas",
    acao: "Ver plano",
  },
  bookings_disabled: {
    texto: "Agendamento online está desligado",
    para: "/admin/configuracoes",
    acao: "Ligar agendamento",
  },
  invalid_slug: {
    texto: "O endereço público (link) está inválido",
    para: "/admin/configuracoes",
    acao: "Corrigir link",
  },
  no_public_active_service: {
    texto: "Nenhum serviço ativo e visível no link público",
    para: "/admin/servicos",
    acao: "Cadastrar serviço",
  },
  no_active_professional: {
    texto: "Nenhum profissional ativo cadastrado",
    para: "/admin/profissionais",
    acao: "Cadastrar profissional",
  },
  no_bookable_service_professional: {
    texto: "Serviço sem profissional vinculado: é isto que deixa a loja fora do link",
    para: "/admin/profissionais",
    acao: "Vincular serviço ao profissional",
  },
  business_contact_incomplete: {
    texto: "Faltam telefone, endereço, cidade, estado ou fuso da empresa",
    para: "/admin/configuracoes",
    acao: "Completar dados",
  },
  no_bookable_service_assignment: {
    texto: "Nenhum serviço ativo e visível está ligado a um profissional ativo",
    para: "/admin/profissionais",
    acao: "Vincular serviço ao profissional",
  },
  shop_not_found: {
    texto: "Não encontramos esta empresa. Atualize a página ou entre de novo",
    para: "/admin/configuracoes",
    acao: "Conferir a empresa",
  },
  no_valid_schedule: {
    texto: "Nenhum dia de atendimento aberto nos horários",
    para: "/admin/configuracoes",
    acao: "Abrir horários",
  },
};

/** Os dois motivos de plano que a RPC pode devolver juntos; o estado de acesso diz qual é a causa de verdade. */
const MOTIVOS_DE_PLANO = ["plan_not_active", "plan_no_online_booking"] as const;

/**
 * Textos por ESTADO DE ACESSO (o mesmo do selo do cabeçalho, dz23_plan_state), com as frases que o produto
 * já usa: "Pagamento pendente" e "Modo de leitura" (rotulo-do-plano.ts), "carência" e "a conta passa a perfil
 * Vitrine (sem agenda)" (lembretes-cobranca.server.ts), "agendamento online pausado" (decisão da carência,
 * migração 20261124001350). Sem data nem valor: os lembretes de cobrança é que dizem o prazo.
 */
const TEXTO_DA_CARENCIA_SEM_DATA =
  "Pagamento pendente: o agendamento online está pausado; a agenda no painel continua. Se o pagamento não for regularizado, passada a carência a conta passa a perfil Vitrine (sem agenda).";

/**
 * O dia (DD/MM, no fuso da loja) em que a carência acaba e a conta passa a perfil Vitrine: o vencimento
 * (plan_expires_at) mais os dias de carência, a MESMA conta dos lembretes de cobrança
 * (lembretes-cobranca.server.ts: vencimento + CARENCIA_DIAS). Sem data válida, null (a frase sem data).
 */
export function fimDaCarencia(
  planExpiresAt: string | null | undefined,
  fuso: string | undefined,
): string | null {
  if (!planExpiresAt) return null;
  const vencimento = new Date(planExpiresAt);
  if (Number.isNaN(vencimento.getTime())) return null;
  const corte = new Date(vencimento.getTime() + CARENCIA_DIAS * 86_400_000);
  const [, mes, dia] = diaNaLoja(corte, fuso).split("-");
  return mes && dia ? `${dia}/${mes}` : null;
}

function textoDaCarencia(fim: string | null): string {
  return fim
    ? `Pagamento pendente: o agendamento online está pausado; a agenda no painel continua. Se o pagamento não for regularizado, em ${fim} a conta passa a perfil Vitrine (sem agenda).`
    : TEXTO_DA_CARENCIA_SEM_DATA;
}
const TEXTO_DO_MODO_DE_LEITURA = "Modo de leitura: a conta está em perfil Vitrine (sem agenda).";

type ItemDeProntidao = MotivoDeProntidao & {
  /** o botão leva ao plano: só a gestão da loja o vê (a recepção e o profissional não gerenciam o plano) */
  ehDePlano: boolean;
};

/**
 * Traduz os motivos da RPC em linhas do aviso do Início. Na carência e no modo de leitura os DOIS motivos de
 * plano têm a mesma causa e viram UMA linha, com o texto do estado; nos outros estados (teste, plano em dia,
 * estado que esta tela não conhece, ou ainda sem leitura) cada motivo mantém o seu texto, sem palpite.
 * Motivo desconhecido aparece com o próprio código (nunca some em silêncio).
 */
export function itensDeProntidao(
  faltas: readonly string[],
  estado: EstadoDoPlano | null | undefined,
  /** shops.timezone, para o dia do fim da carência */
  fuso: string | undefined,
  /** o vencimento do plano (shops.plan_expires_at), para dizer até quando vai a carência */
  planExpiresAt?: string | null,
): ItemDeProntidao[] {
  const acesso = String(estado?.access ?? "")
    .trim()
    .toUpperCase();
  const textoDoEstado =
    acesso === "GRACE"
      ? textoDaCarencia(fimDaCarencia(planExpiresAt, fuso))
      : acesso === "RESTRICTED"
        ? TEXTO_DO_MODO_DE_LEITURA
        : null;
  const itens: ItemDeProntidao[] = [];
  let planoJaDito = false;
  for (const f of faltas) {
    const ehDePlano = (MOTIVOS_DE_PLANO as readonly string[]).includes(f);
    if (ehDePlano && textoDoEstado) {
      if (planoJaDito) continue;
      planoJaDito = true;
      itens.push({ ...MOTIVOS.plan_not_active!, texto: textoDoEstado, ehDePlano: true });
      continue;
    }
    const m = MOTIVOS[f] ?? { texto: f, para: "/admin", acao: "Abrir" };
    itens.push({ ...m, ehDePlano });
  }
  return itens;
}
