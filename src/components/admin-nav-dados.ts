import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";

/*
 * Os DADOS do menu do painel (endereço, nome, grupo e o nome do ícone), sem os
 * componentes de ícone. O head da rota do admin (que nunca vai para pedaço
 * próprio) só precisa do nome da tela; importando daqui, o menu com os ~40
 * ícones do lucide sai do JS de entrada de todo visitante (dimensão 5, G0 F1).
 * Os componentes ficam em admin-nav-items.ts, que mapeia cada nome no ícone.
 */

export type NomeDoIcone =
  | "Banknote"
  | "BarChart3"
  | "Bell"
  | "BellRing"
  | "Bot"
  | "CalendarDays"
  | "ClipboardList"
  | "Clock"
  | "CreditCard"
  | "Crown"
  | "DollarSign"
  | "FileBox"
  | "Gift"
  | "ImageIcon"
  | "Inbox"
  | "KeyRound"
  | "LayoutDashboard"
  | "ListOrdered"
  | "Megaphone"
  | "MessageSquare"
  | "Package"
  | "Percent"
  | "QrCode"
  | "Receipt"
  | "Repeat"
  | "Settings"
  | "Shield"
  | "ShieldCheck"
  | "Sparkles"
  | "Star"
  | "Tag"
  | "Target"
  | "Ticket"
  | "TrendingUp"
  | "Truck"
  | "UserSquare2"
  | "Users"
  | "UsersRound"
  | "Wallet"
  | "Wrench";

export type NavLeafDados = { to: string; label: string; icone: NomeDoIcone; exact?: boolean };
type NavGroupDados = {
  id: string;
  label: string;
  icone: NomeDoIcone;
  children: NavLeafDados[];
};
type NavEntryDados = NavLeafDados | NavGroupDados;

export const isGroupDados = (n: NavEntryDados): n is NavGroupDados => "children" in n;

export const NAV_DADOS: NavEntryDados[] = [
  { to: "/admin", label: "Visão geral", icone: "LayoutDashboard", exact: true },
  { to: "/admin/hoje", label: "Hoje", icone: "Clock" },
  { to: "/admin/agenda", label: "Agenda", icone: "CalendarDays" },
  {
    id: "cadastros",
    label: "Cadastros",
    icone: "FileBox",
    children: [
      { to: "/admin/clientes", label: "Clientes", icone: "Users" },
      { to: "/admin/grupos", label: "Grupos de clientes", icone: "UsersRound" },
      { to: "/admin/profissionais", label: "Profissionais", icone: "UserSquare2" },
      { to: "/admin/servicos", label: "Serviços", icone: "Sparkles" },
      { to: "/admin/pacotes", label: "Pacotes (catálogo)", icone: "Package" },
      { to: "/admin/pacotes-vendidos", label: "Pacotes vendidos", icone: "Package" },
      { to: "/admin/tipos", label: "Tipos / Categorias", icone: "Tag" },
      { to: "/admin/estoque", label: "Produtos / Estoque", icone: "FileBox" },
      { to: "/admin/fornecedores", label: "Fornecedores", icone: "Truck" },
      { to: "/admin/equipamentos", label: "Equipamentos", icone: "Wrench" },
      { to: "/admin/marketplace", label: "Marketplace", icone: "TrendingUp" },
    ],
  },
  {
    id: "operacao",
    label: "Operação",
    icone: "ClipboardList",
    children: [
      { to: "/admin/comandas", label: "Comandas", icone: "ClipboardList" },
      { to: "/admin/caixa", label: "Abrir e fechar caixa", icone: "Banknote" },
      { to: "/admin/fila", label: "Lista de espera", icone: "ListOrdered" },
      { to: "/admin/funcionamento", label: "Horário de funcionamento", icone: "Clock" },
      { to: "/admin/horarios-da-equipe", label: "Horário da equipe", icone: "Clock" },
      { to: "/admin/automacoes", label: "Automações", icone: "Bot" },
    ],
  },
  {
    id: "financeiro",
    label: "Financeiro",
    icone: "DollarSign",
    children: [
      { to: "/admin/financeiro", label: "Entradas e saídas", icone: "Receipt" },
      // o título da tela é "Total por forma de pagamento": inteiro, quebraria em duas linhas aqui
      { to: "/admin/financeiro/cartoes", label: "Formas de pagamento", icone: "CreditCard" },
      // As comandas pagas, pendentes e canceladas. COMO o estabelecimento recebe é outra tela:
      // /admin/configuracoes/recebimentos, no grupo Configurações.
      {
        to: "/admin/financeiro/recebimentos",
        label: "Pagamentos dos clientes",
        icone: "Banknote",
      },
      { to: "/admin/comissoes", label: "Comissões", icone: "Percent" },
      { to: "/admin/metas", label: "Metas da equipe", icone: "Target" },
      // "Assinatura DZ23" saiu daqui: e configuracao da conta, nao lancamento
      // do salao. Foi para o grupo Configuracoes (mesmo padrao do Beleza).
      { to: "/admin/protecao", label: "Proteção de receita", icone: "Shield" },
    ],
  },
  {
    id: "marketing",
    label: "Marketing & Fidelidade",
    icone: "Gift",
    children: [
      { to: "/admin/fidelidade", label: "Clube de Clientes", icone: "Gift" },
      { to: "/admin/clubes", label: "Clubes de Assinatura", icone: "Crown" },
      { to: "/admin/cupons", label: "Cupons de Desconto", icone: "Ticket" },
      { to: "/admin/promocoes", label: "Notícias / Promoções", icone: "Megaphone" },
      { to: "/admin/mensagens", label: "Mensagens p/ Usuários", icone: "Bell" },
      { to: "/admin/lembretes", label: "Lembretes", icone: "BellRing" },
      { to: "/admin/satisfacao", label: "Pesquisa de Satisfação", icone: "Star" },
      { to: "/admin/pedidos-lgpd", label: "Pedidos LGPD", icone: "ShieldCheck" },
    ],
  }, // Relatórios, Barbearias, Growth Advisor e Automações estavam SOLTOS no meio
  // da navegação, entre Marketing e Comunicação. Cada um agora está no grupo do
  // seu assunto:
  //   Relatórios + Growth Advisor -> grupo "Análise"
  //   Barbearias (marketplace)    -> grupo "Cadastros"
  //   Automações                  -> grupo "Operação"
  //   Proteção de receita         -> grupo "Financeiro"
  // Regra do proprietário (06/11/2026): cada coisa no seu lugar, nada solto.
  {
    id: "analise",
    label: "Análise",
    icone: "TrendingUp",
    children: [
      { to: "/admin/relatorios", label: "Relatórios", icone: "BarChart3" },
      { to: "/admin/growth", label: "Consultor de crescimento", icone: "Sparkles" },
    ],
  },
  {
    id: "comunicacao",
    label: "Comunicação",
    icone: "MessageSquare",
    children: [
      { to: "/admin/atendimento", label: "Central de Atendimento", icone: "Inbox" },
      // /admin/sofia NÃO existe: o único arquivo de rota é sofia.$threadId, que
      // gera /admin/sofia/$threadId e não tem índice nem lista de conversas.
      // O item apontava para 404. A tela de Sofia que existe de verdade no
      // admin é o painel de impacto — o destino agora é ele, e o rótulo diz isso.
      // fechada até o I1 fechar (sofia-telas-internas.ts)
      ...(TELAS_INTERNAS_DA_SOFIA_LIBERADAS
        ? [
            {
              to: "/admin/sofia-impacto",
              label: "Sofia (IA) · Impacto",
              icone: "Bot",
            } satisfies NavLeafDados,
          ]
        : []),
      // O blog do produto e INSTITUCIONAL, nao da loja: `blog_posts` nao tem
      // shop_id — e uma tabela unica, separada por `brand`, que alimenta o site
      // de marketing. O item vivia no menu de cada barbearia, e as policies
      // aceitavam papel de dono, entao qualquer lojista podia publicar no blog
      // do produto inteiro. A partir da migration 244 so `super_admin` escreve
      // ali, e a tela pertence a area de plataforma — deixar o item aqui daria
      // uma pagina que o dono abre e nao consegue usar.
    ],
  },

  {
    id: "config",
    label: "Configurações",
    icone: "Settings",
    children: [
      { to: "/admin/configuracoes", label: "Geral", icone: "Settings" },
      { to: "/admin/configuracoes/integracoes", label: "Integrações", icone: "Sparkles" },
      // A conta que recebe (Stripe). O que os clientes pagaram está em /admin/financeiro/recebimentos.
      { to: "/admin/configuracoes/recebimentos", label: "Como receber", icone: "Wallet" },
      // fora de /admin/configuracoes porque a administração também configura (rbac-matrix)
      { to: "/admin/nota-fiscal", label: "Nota fiscal", icone: "Receipt" },
      // WhatsApp é CONFIGURAÇÃO do salão, não comunicação: conectar número,
      // escanear QR, conferir número ativo, mensagem de teste e templates.
      // Antes estava dividido -- "WhatsApp Unificado" em Comunicação e
      // "WhatsApp · Templates" aqui. Regra do proprietário: cada coisa no seu
      // lugar, nada duplicado. Os dois agora ficam juntos, aqui.
      { to: "/admin/whatsapp", label: "WhatsApp", icone: "QrCode" },
      { to: "/admin/whatsapp-templates", label: "WhatsApp · Modelos", icone: "MessageSquare" },

      { to: "/admin/galeria", label: "Galeria & Localização", icone: "ImageIcon" },
      { to: "/admin/acessos", label: "Acessos / Equipe", icone: "KeyRound" },
      // Vem do grupo Financeiro. Assinar o DZ23 e CONFIGURACAO da conta, nao
      // lancamento do salao: quem procura "meu plano" abre Configuracoes.
      // Mesma regra aplicada no Beleza (PR #57) -- pedido do proprietario:
      // os dois verticais com o mesmo padrao.
      { to: "/admin/assinaturas", label: "Assinatura Brizu", icone: "Repeat" },
      // Estava dentro de um comentário (nunca aparecia no menu): a tela existe e é de
      // cada pessoa (avisos que ela recebe), não da loja.
      { to: "/admin/preferencias", label: "Minhas preferências", icone: "Bell" },
    ],
  },
];

function folhas(nav: NavEntryDados[]): NavLeafDados[] {
  return nav.flatMap((e) => (isGroupDados(e) ? e.children : [e]));
}

/** Telas do painel que não têm item de menu, para o título e o anúncio. */
const TELAS_FORA_DO_MENU: { to: string; label: string; soAbaixo?: boolean }[] = [
  { to: "/admin/blog", label: "Blog" },
  // sem o identificador do agendamento não há tela
  { to: "/admin/checkin-qr", label: "Chegada por QR", soAbaixo: true },
  // abre pela tela Nota fiscal
  { to: "/admin/nota-fiscal/notas", label: "Notas do mês" },
  { to: "/admin/sofia", label: "Sofia" },
  // fechada até o I1 fechar: sem item de menu, mas com nome próprio para o título e o anúncio
  // (ao reabrir, o item volta ao menu e esta entrada sai, para a rota ter uma fonte só)
  ...(TELAS_INTERNAS_DA_SOFIA_LIBERADAS
    ? []
    : [{ to: "/admin/sofia-impacto", label: "Sofia (IA) · Impacto" }]),
];

/** Nome da tela pelo endereço: o item de menu mais específico que o cobre. */
export function rotuloDaTela(pathname: string): string {
  const caminho = pathname.replace(/\/+$/, "");
  const [item] = [...folhas(NAV_DADOS), ...TELAS_FORA_DO_MENU]
    .filter((l) =>
      caminho === l.to
        ? !("soAbaixo" in l && l.soAbaixo)
        : !("exact" in l && l.exact) && caminho.startsWith(`${l.to}/`),
    )
    .sort((a, b) => b.to.length - a.to.length);
  return item?.label ?? "Painel";
}
