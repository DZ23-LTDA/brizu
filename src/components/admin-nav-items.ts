import {
  NAV_DADOS,
  isGroupDados,
  type NavLeafDados,
  type NomeDoIcone,
} from "@/components/admin-nav-dados";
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
  Target,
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
import type { TextoDoRamo } from "@/lib/loja/ramos";

export type NavLeaf = { to: string; label: string; icon: typeof LayoutDashboard; exact?: boolean };
type NavGroup = {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  children: NavLeaf[];
};
export type NavEntry = NavLeaf | NavGroup;

export const isGroup = (n: NavEntry): n is NavGroup => "children" in n;

/** O componente de cada ícone que os dados do menu citam pelo nome. */
const ICONES: Record<NomeDoIcone, typeof LayoutDashboard> = {
  Banknote,
  BarChart3,
  Bell,
  BellRing,
  Bot,
  CalendarDays,
  ClipboardList,
  Clock,
  CreditCard,
  Crown,
  DollarSign,
  FileBox,
  Gift,
  ImageIcon,
  Inbox,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  Megaphone,
  MessageSquare,
  Package,
  Percent,
  QrCode,
  Receipt,
  Repeat,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Star,
  Tag,
  Target,
  Ticket,
  TrendingUp,
  Truck,
  UserSquare2,
  Users,
  UsersRound,
  Wallet,
  Wrench,
};

function comIcone(leaf: NavLeafDados): NavLeaf {
  const { icone, ...resto } = leaf;
  return { ...resto, icon: ICONES[icone] };
}

export const NAV: NavEntry[] = NAV_DADOS.map((entry) => {
  if (!isGroupDados(entry)) return comIcone(entry);
  const { icone, children, ...resto } = entry;
  return { ...resto, icon: ICONES[icone], children: children.map(comIcone) };
});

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

/** O menu com os nomes na palavra do ramo ("Pacientes" numa clínica). */
export function menuDoRamo(nav: NavEntry[], doRamo: TextoDoRamo): NavEntry[] {
  const rotulo = <T extends { label: string }>(item: T): T => ({
    ...item,
    label: doRamo(item.label),
  });
  return nav.map((e) =>
    isGroup(e) ? { ...rotulo(e), children: e.children.map(rotulo) } : rotulo(e),
  );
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
