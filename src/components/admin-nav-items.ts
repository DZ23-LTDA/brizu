import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";
import {
  CalendarDays,
  DollarSign,
  LayoutDashboard,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Users,
  UserSquare2,
  Package,
  Tag,
  Bell,
  Megaphone,
  Star,
  MessageSquare,
  BellRing,
  Gift,
  Ticket,
  Crown,
  ClipboardList,
  BarChart3,
  FileBox,
  CreditCard,
  Receipt,
  Inbox,
  Bot,
  Truck,
  Wrench,
  UsersRound,
  Clock,
  ListOrdered,
  Percent,
  Repeat,
  KeyRound,
  Banknote,
  Wallet,
  ImageIcon,
  QrCode,
  TrendingUp,
} from "lucide-react";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";

export type NavLeaf = { to: string; label: string; icon: typeof LayoutDashboard; exact?: boolean };
export type NavGroup = {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  children: NavLeaf[];
};
export type NavEntry = NavLeaf | NavGroup;

export const isGroup = (n: NavEntry): n is NavGroup => "children" in n;

export const NAV: NavEntry[] = [
  { to: "/admin", label: "Visão geral", icon: LayoutDashboard, exact: true },
  { to: "/admin/hoje", label: "Hoje", icon: Clock },
  { to: "/admin/agenda", label: "Agenda", icon: CalendarDays },
  {
    id: "cadastros",
    label: "Cadastros",
    icon: FileBox,
    children: [
      { to: "/admin/clientes", label: "Clientes", icon: Users },
      { to: "/admin/grupos", label: "Grupos de clientes", icon: UsersRound },
      { to: "/admin/profissionais", label: "Profissionais", icon: UserSquare2 },
      { to: "/admin/servicos", label: "Serviços", icon: Sparkles },
      { to: "/admin/pacotes", label: "Pacotes (catálogo)", icon: Package },
      { to: "/admin/pacotes-vendidos", label: "Pacotes vendidos", icon: Package },
      { to: "/admin/tipos", label: "Tipos / Categorias", icon: Tag },
      { to: "/admin/estoque", label: "Produtos / Estoque", icon: FileBox },
      { to: "/admin/fornecedores", label: "Fornecedores", icon: Truck },
      { to: "/admin/equipamentos", label: "Equipamentos", icon: Wrench },
      { to: "/admin/marketplace", label: "Marketplace", icon: TrendingUp },
    ],
  },
  {
    id: "operacao",
    label: "Operação",
    icon: ClipboardList,
    children: [
      { to: "/admin/comandas", label: "Comandas", icon: ClipboardList },
      { to: "/admin/caixa", label: "Sessões de caixa", icon: Banknote },
      { to: "/admin/fila", label: "Lista de espera", icon: ListOrdered },
      { to: "/admin/funcionamento", label: "Horário de funcionamento", icon: Clock },
      { to: "/admin/automacoes", label: "Automações", icon: Bot },
    ],
  },
  {
    id: "financeiro",
    label: "Financeiro",
    icon: DollarSign,
    children: [
      { to: "/admin/financeiro", label: "Caixa & Lançamentos", icon: Receipt },
      { to: "/admin/financeiro/cartoes", label: "Cartões / Pagamentos", icon: CreditCard },
      // Recebimentos dos CLIENTES: os registros de pagamento que entraram.
      // NAO confundir com /admin/configuracoes/recebimentos, que configura COMO o
      // salao recebe (provedores). Sao dois assuntos distintos com nomes parecidos:
      // aquele usa listProviders, este usa listCustomerReceipts. Cada um no seu grupo.
      { to: "/admin/financeiro/recebimentos", label: "Recebimentos dos Clientes", icon: Banknote },
      { to: "/admin/comissoes", label: "Comissões", icon: Percent },
      // "Assinatura DZ23" saiu daqui: e configuracao da conta, nao lancamento
      // do salao. Foi para o grupo Configuracoes (mesmo padrao do Beleza).
      { to: "/admin/protecao", label: "Proteção de receita", icon: Shield },
    ],
  },
  {
    id: "marketing",
    label: "Marketing & Fidelidade",
    icon: Gift,
    children: [
      { to: "/admin/fidelidade", label: "Clube de Clientes", icon: Gift },
      { to: "/admin/clubes", label: "Clubes de Assinatura", icon: Crown },
      { to: "/admin/cupons", label: "Cupons de Desconto", icon: Ticket },
      { to: "/admin/promocoes", label: "Notícias / Promoções", icon: Megaphone },
      { to: "/admin/mensagens", label: "Mensagens p/ Usuários", icon: Bell },
      { to: "/admin/lembretes", label: "Lembretes", icon: BellRing },
      { to: "/admin/satisfacao", label: "Pesquisa de Satisfação", icon: Star },
      { to: "/admin/pedidos-lgpd", label: "Pedidos LGPD", icon: ShieldCheck },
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
    icon: TrendingUp,
    children: [
      { to: "/admin/relatorios", label: "Relatórios", icon: BarChart3 },
      { to: "/admin/growth", label: "Consultor de crescimento", icon: Sparkles },
    ],
  },
  {
    id: "comunicacao",
    label: "Comunicação",
    icon: MessageSquare,
    children: [
      { to: "/admin/atendimento", label: "Central de Atendimento", icon: Inbox },
      // /admin/sofia NÃO existe: o único arquivo de rota é sofia.$threadId, que
      // gera /admin/sofia/$threadId e não tem índice nem lista de conversas.
      // O item apontava para 404. A tela de Sofia que existe de verdade no
      // admin é o painel de impacto — o destino agora é ele, e o rótulo diz isso.
      // fechada até o I1 fechar (sofia-telas-internas.ts)
      ...(TELAS_INTERNAS_DA_SOFIA_LIBERADAS
        ? [{ to: "/admin/sofia-impacto", label: "Sofia (IA) · Impacto", icon: Bot }]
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
    icon: Settings,
    children: [
      { to: "/admin/configuracoes", label: "Geral", icon: Settings },
      { to: "/admin/configuracoes/integracoes", label: "Integrações", icon: Sparkles },
      // Recebimentos do salao: COMO o salao recebe (provedores de pagamento).
      // Usa listProviders. NAO e a mesma tela de /admin/financeiro/recebimentos,
      // que lista os recebimentos dos clientes (listCustomerReceipts) e fica no
      // grupo Financeiro. Nomes parecidos, assuntos diferentes.
      { to: "/admin/configuracoes/recebimentos", label: "Recebimentos", icon: Wallet },
      // WhatsApp é CONFIGURAÇÃO do salão, não comunicação: conectar número,
      // escanear QR, conferir número ativo, mensagem de teste e templates.
      // Antes estava dividido -- "WhatsApp Unificado" em Comunicação e
      // "WhatsApp · Templates" aqui. Regra do proprietário: cada coisa no seu
      // lugar, nada duplicado. Os dois agora ficam juntos, aqui.
      { to: "/admin/whatsapp", label: "WhatsApp", icon: QrCode },
      { to: "/admin/whatsapp-templates", label: "WhatsApp · Modelos", icon: MessageSquare },

      { to: "/admin/galeria", label: "Galeria & Localização", icon: ImageIcon },
      { to: "/admin/acessos", label: "Acessos / Equipe", icon: KeyRound },
      // Vem do grupo Financeiro. Assinar o DZ23 e CONFIGURACAO da conta, nao
      // lancamento do salao: quem procura "meu plano" abre Configuracoes.
      // Mesma regra aplicada no Beleza (PR #57) -- pedido do proprietario:
      // os dois verticais com o mesmo padrao.
      { to: "/admin/assinaturas", label: "Assinatura Brizu", icon: Repeat },
      // Estava dentro de um comentário (nunca aparecia no menu): a tela existe e é de
      // cada pessoa (avisos que ela recebe), não da loja.
      { to: "/admin/preferencias", label: "Minhas preferências", icon: Bell },
    ],
  },
];

/**
 * Menu do papel: só os itens que a trava das rotas deixa abrir (`podeAbrirRotaAdmin`, a
 * mesma decisão do `assertAdminAccess`). Antes havia uma lista própria da recepção (que
 * escondia telas que ela abre) e o gerente via itens só da dona que redirecionavam.
 * Grupo que fica sem filho some.
 */
export function filtrarNavPorAcesso(nav: NavEntry[], roles: AppRoleStr[]): NavEntry[] {
  const keepLeaf = (leaf: NavLeaf) => podeAbrirRotaAdmin(roles, leaf.to);
  return nav
    .map((entry) => {
      if (!isGroup(entry)) return keepLeaf(entry) ? entry : null;
      const children = entry.children.filter(keepLeaf);
      return children.length ? { ...entry, children } : null;
    })
    .filter((entry): entry is NavEntry => entry !== null);
}

/**
 * Reordena favoritos quando só parte deles está à vista (os outros valem em outra loja).
 * Move `de` para `para` na lista EXIBIDA (mesma regra de sempre: remove e insere no índice
 * do alvo) e devolve a lista inteira com os escondidos parados no mesmo lugar.
 */
export function reordenarFavoritosVisiveis(
  favs: string[],
  visiveis: string[],
  de: number,
  para: number,
): string[] {
  if (de === para || de < 0 || para < 0 || de >= visiveis.length || para >= visiveis.length) {
    return favs;
  }
  const exibida = [...visiveis];
  const [movido] = exibida.splice(de, 1);
  exibida.splice(para, 0, movido);
  const aVista = new Set(visiveis);
  let proximo = 0;
  return favs.map((to) => (aVista.has(to) ? exibida[proximo++] : to));
}

export function flatten(nav: NavEntry[]): NavLeaf[] {
  const out: NavLeaf[] = [];
  for (const e of nav) {
    if (isGroup(e)) out.push(...e.children);
    else out.push(e);
  }
  return out;
}

const FLAT_ALL = flatten(NAV);
const BY_PATH = new Map(FLAT_ALL.map((l) => [l.to, l]));

export function findLeaf(to: string): NavLeaf | undefined {
  return BY_PATH.get(to);
}

/** Telas do painel que não têm item de menu, para o título e o anúncio. */
const TELAS_FORA_DO_MENU: { to: string; label: string; soAbaixo?: boolean }[] = [
  { to: "/admin/blog", label: "Blog" },
  // sem o identificador do agendamento não há tela
  { to: "/admin/checkin-qr", label: "Check-in por QR", soAbaixo: true },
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
  const [item] = [...flatten(NAV), ...TELAS_FORA_DO_MENU]
    .filter((l) =>
      caminho === l.to
        ? !("soAbaixo" in l && l.soAbaixo)
        : !("exact" in l && l.exact) && caminho.startsWith(`${l.to}/`),
    )
    .sort((a, b) => b.to.length - a.to.length);
  return item?.label ?? "Painel";
}
