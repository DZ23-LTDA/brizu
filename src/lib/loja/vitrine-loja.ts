/**
 * Regras puras da página pública da loja (/<slug>): serviços com preço e
 * duração, comodidades, redes sociais e a vitrine de fidelidade e clubes.
 * Tudo a partir do que a projeção pública e a função
 * `brizu_vitrine_da_loja` já entregam; nada é inventado aqui.
 */
import { AMENITY_DEFS } from "@/components/shop/amenity-defs";

type ServicoBruto = {
  nome?: string;
  name?: string;
  categoria?: string | null;
  category?: string | null;
  valor_exibicao?: string;
  valor_centavos?: number | null;
  /** "a_partir_de" ou "a_combinar"; ausente = preço fixo */
  preco_tipo?: string;
  duracao_min?: number | null;
};

export type ServicoDaLoja = {
  nome: string;
  categoria: string | null;
  centavos: number | null;
  /** Texto do preço já pronto ("R$ 60,00", ou o texto livre do pré-cadastro). */
  preco: string | null;
  minutos: number | null;
};

export type OrdemDosServicos = "nome" | "menor-preco" | "maior-preco" | "duracao";

/** A partir de quantos serviços a busca e a ordenação aparecem. */
export const SERVICOS_PARA_BUSCA = 7;

export function formatarReais(centavos: number): string {
  return (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function formatarDuracao(minutos: number): string {
  if (minutos < 60) return `${minutos} min`;
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function inteiroPositivo(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function servicosDaLoja(lista: unknown): ServicoDaLoja[] {
  if (!Array.isArray(lista)) return [];
  return lista.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const s = item as ServicoBruto;
    const nome = texto(s.nome) ?? texto(s.name);
    if (!nome) return [];
    const centavos = inteiroPositivo(s.valor_centavos);
    return [
      {
        nome,
        categoria: texto(s.categoria) ?? texto(s.category),
        centavos,
        preco:
          s.preco_tipo === "a_combinar"
            ? "a combinar"
            : centavos === null
              ? texto(s.valor_exibicao)
              : s.preco_tipo === "a_partir_de"
                ? `a partir de ${formatarReais(centavos)}`
                : formatarReais(centavos),
        minutos: inteiroPositivo(s.duracao_min),
      },
    ];
  });
}

/** Busca sem acento e sem diferença de maiúsculas. */
function normalizar(valor: string): string {
  return valor.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function filtrarEOrdenarServicos(
  servicos: ServicoDaLoja[],
  busca: string,
  ordem: OrdemDosServicos,
): ServicoDaLoja[] {
  const termo = normalizar(busca);
  const filtrados = termo
    ? servicos.filter(
        (s) =>
          normalizar(s.nome).includes(termo) ||
          (s.categoria ? normalizar(s.categoria).includes(termo) : false),
      )
    : [...servicos];
  const porNome = (a: ServicoDaLoja, b: ServicoDaLoja) => a.nome.localeCompare(b.nome, "pt-BR");
  // Sem preço ou sem duração vai para o fim, em qualquer direção.
  const comFimVazio =
    (campo: "centavos" | "minutos", sinal: 1 | -1) => (a: ServicoDaLoja, b: ServicoDaLoja) => {
      const va = a[campo];
      const vb = b[campo];
      if (va === null && vb === null) return porNome(a, b);
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * sinal || porNome(a, b);
    };
  switch (ordem) {
    case "menor-preco":
      return filtrados.sort(comFimVazio("centavos", 1));
    case "maior-preco":
      return filtrados.sort(comFimVazio("centavos", -1));
    case "duracao":
      return filtrados.sort(comFimVazio("minutos", 1));
    default:
      return filtrados.sort(porNome);
  }
}

/**
 * Comodidades marcadas em Configurações. A tela grava um mapa
 * `{ wifi: true, parking: false }`; o pré-cadastro pode trazer uma lista de
 * chaves. Só entram chaves conhecidas (com rótulo e ícone).
 */
export function comodidadesDaLoja(valor: unknown): typeof AMENITY_DEFS {
  let marcadas: Set<string>;
  if (Array.isArray(valor)) {
    marcadas = new Set(valor.filter((v): v is string => typeof v === "string"));
  } else if (valor && typeof valor === "object") {
    marcadas = new Set(
      Object.entries(valor as Record<string, unknown>)
        .filter(([, v]) => v === true)
        .map(([k]) => k),
    );
  } else {
    return [];
  }
  return AMENITY_DEFS.filter((a) => marcadas.has(a.key));
}

export type RedeSocial = { rotulo: string; url: string };

/** Só link https de verdade (sem usuário/senha no endereço); o resto fica de fora. */
export function urlSegura(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  try {
    const url = new URL(valor.trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.hostname.includes(".") ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Domínios aceitos por rede. Um link só ganha o rótulo "Instagram" se for
 * mesmo do Instagram (ou subdomínio dele): `instagram.golpe.com` fica de fora.
 */
const DOMINIOS_DA_REDE: Record<string, string[]> = {
  Instagram: ["instagram.com"],
  Facebook: ["facebook.com", "fb.com"],
  TikTok: ["tiktok.com"],
};

function hostDaRede(host: string, dominios: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return dominios.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Rótulo pelo domínio do link: rede conhecida ou "Site". */
function rotuloPeloDominio(url: string): string {
  const host = new URL(url).hostname;
  for (const [rotulo, dominios] of Object.entries(DOMINIOS_DA_REDE)) {
    if (hostDaRede(host, dominios)) return rotulo;
  }
  return "Site";
}

/**
 * Links do pré-cadastro (`social_links`, JSON da importação): aceita texto com
 * a URL ou objeto com `url`/`href`. O rótulo sai do DOMÍNIO, nunca do texto
 * do dado (um "instagram" apontando para outro site vira "Site").
 */
function linksDoPreCadastro(valor: unknown): string[] {
  if (!Array.isArray(valor)) return [];
  return valor.flatMap((item) => {
    const bruto =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? ((item as Record<string, unknown>).url ?? (item as Record<string, unknown>).href)
          : null;
    const url = urlSegura(bruto);
    return url ? [url] : [];
  });
}

export function redesDaLoja(perfil: {
  instagram_url?: string | null;
  facebook_url?: string | null;
  tiktok_url?: string | null;
  website_url?: string | null;
  social_links?: unknown;
}): RedeSocial[] {
  const candidatos: Array<[string, unknown]> = [
    ["Instagram", perfil.instagram_url],
    ["Facebook", perfil.facebook_url],
    ["TikTok", perfil.tiktok_url],
    ["Site", perfil.website_url],
  ];
  const diretos = candidatos.flatMap(([rotulo, valor]) => {
    const url = urlSegura(valor);
    if (!url) return [];
    const dominios = DOMINIOS_DA_REDE[rotulo];
    if (dominios && !hostDaRede(new URL(url).hostname, dominios)) return [];
    return [{ rotulo, url }];
  });
  const doPreCadastro = linksDoPreCadastro(perfil.social_links).map((url) => ({
    rotulo: rotuloPeloDominio(url),
    url,
  }));
  // sem repetir o mesmo link; no máximo 8 (lista de contato, não diretório)
  const vistos = new Set<string>();
  return [...diretos, ...doPreCadastro]
    .filter((r) => (vistos.has(r.url) ? false : (vistos.add(r.url), true)))
    .slice(0, 8);
}

/** Telefone para exibir e copiar: "(61) 90000-0099". */
export function telefoneParaExibir(valor: string | null | undefined): string | null {
  const d = (valor ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return null;
}

type NivelDeFidelidade = "bronze" | "silver" | "gold" | "vip";

const ROTULO_DO_NIVEL: Record<NivelDeFidelidade, string> = {
  bronze: "Bronze",
  silver: "Prata",
  gold: "Ouro",
  vip: "VIP",
};

export type RecompensaPublica = {
  nome: string;
  descricao: string | null;
  custoPontos: number | null;
  custoCashbackCentavos: number | null;
  /** Nível mínimo para trocar; null = sem restrição conhecida. */
  nivelMinimo: NivelDeFidelidade | null;
};

export type PlanoPublico = {
  nome: string;
  descricao: string | null;
  precoCentavos: number;
  ciclo: "monthly" | "quarterly" | "yearly" | null;
};

export type PacotePublico = {
  nome: string;
  descricao: string | null;
  precoCentavos: number;
  sessoes: number | null;
  validadeDias: number | null;
  /** Nomes dos serviços; null quando a loja não mostra todos publicamente. */
  servicos: string[] | null;
};

export type PromocaoPublica = {
  nome: string;
  tipo: "percent" | "fixed";
  /** Percentual (percent) ou reais (fixed), como a loja cadastrou. */
  valor: number;
  /** Dias da semana (0=domingo..6); vazio = todos os dias. */
  dias: number[];
  todosServicos: boolean;
  /** Nomes só dos serviços públicos; null quando vale para todos. */
  servicos: string[] | null;
};

export type VitrineDaLoja = {
  recompensas: RecompensaPublica[];
  planos: PlanoPublico[];
  pacotes: PacotePublico[];
  promocoes: PromocaoPublica[];
};

const NIVEIS = new Set(["bronze", "silver", "gold", "vip"]);
const CICLOS = new Set(["monthly", "quarterly", "yearly"]);

function numero(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function objetos(lista: unknown): Record<string, unknown>[] {
  return Array.isArray(lista)
    ? lista.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    : [];
}

/** Lê o JSON de `brizu_vitrine_da_loja`; qualquer coisa fora do formato é descartada. */
export function lerVitrine(valor: unknown): VitrineDaLoja {
  if (!valor || typeof valor !== "object")
    return { recompensas: [], planos: [], pacotes: [], promocoes: [] };
  const v = valor as {
    recompensas?: unknown;
    planos?: unknown;
    pacotes?: unknown;
    promocoes?: unknown;
  };
  const recompensas = objetos(v.recompensas).flatMap((o): RecompensaPublica[] => {
    const nome = texto(o.nome);
    if (!nome) return [];
    return [
      {
        nome,
        descricao: texto(o.descricao),
        custoPontos: numero(o.custo_pontos),
        custoCashbackCentavos: numero(o.custo_cashback_centavos),
        nivelMinimo: NIVEIS.has(o.nivel_minimo as string)
          ? (o.nivel_minimo as NivelDeFidelidade)
          : null,
      },
    ];
  });
  const planos = objetos(v.planos).flatMap((o): PlanoPublico[] => {
    const nome = texto(o.nome);
    const preco = numero(o.preco_centavos);
    if (!nome || preco === null) return [];
    return [
      {
        nome,
        descricao: texto(o.descricao),
        precoCentavos: Math.round(preco),
        ciclo: CICLOS.has(o.ciclo as string) ? (o.ciclo as PlanoPublico["ciclo"]) : null,
      },
    ];
  });
  const pacotes = objetos(v.pacotes).flatMap((o): PacotePublico[] => {
    const nome = texto(o.nome);
    const preco = numero(o.preco_centavos);
    if (!nome || preco === null) return [];
    const servicos = Array.isArray(o.servicos)
      ? o.servicos.filter((s): s is string => typeof s === "string" && !!s.trim())
      : null;
    return [
      {
        nome,
        descricao: texto(o.descricao),
        precoCentavos: Math.round(preco),
        sessoes: numero(o.sessoes),
        validadeDias: numero(o.validade_dias),
        servicos: servicos && servicos.length ? servicos : null,
      },
    ];
  });
  const promocoes = objetos(v.promocoes).flatMap((o): PromocaoPublica[] => {
    const nome = texto(o.nome);
    const tipo = o.tipo === "percent" || o.tipo === "fixed" ? o.tipo : null;
    const valor = numero(o.valor);
    if (!nome || !tipo || valor === null) return [];
    const servicos = Array.isArray(o.servicos)
      ? o.servicos.filter((s): s is string => typeof s === "string" && !!s.trim())
      : null;
    const dias = Array.isArray(o.dias)
      ? o.dias.filter(
          (d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6,
        )
      : [];
    return [
      {
        nome,
        tipo,
        valor,
        dias,
        todosServicos: o.todos_servicos === true,
        servicos: servicos && servicos.length ? servicos : null,
      },
    ];
  });
  return { recompensas, planos, pacotes, promocoes };
}

/** O desconto por extenso, em percentual ou em reais. */
export function descontoDaPromocao(p: PromocaoPublica): string {
  const quanto = p.tipo === "percent" ? `${p.valor}%` : formatarReais(Math.round(p.valor * 100));
  return `${quanto} de desconto`;
}

const DIAS_DA_SEMANA = [
  "domingos",
  "segundas",
  "terças",
  "quartas",
  "quintas",
  "sextas",
  "sábados",
];

/** "nas quartas e sextas"; null quando vale todos os dias. */
export function diasDaPromocao(p: PromocaoPublica): string | null {
  if (!p.dias.length) return null;
  const nomes = [...p.dias].sort((a, b) => a - b).map((d) => DIAS_DA_SEMANA[d]!);
  if (nomes.length === 1) return `nas ${nomes[0]}`;
  return `nas ${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
}

/** "em todos os serviços" ou "em Corte, Barba". */
export function servicosDaPromocao(p: PromocaoPublica): string {
  if (p.todosServicos || !p.servicos || !p.servicos.length) return "em todos os serviços";
  return `em ${p.servicos.join(", ")}`;
}

export function custoDaRecompensa(r: RecompensaPublica): string | null {
  const partes: string[] = [];
  if (r.custoPontos) partes.push(`${r.custoPontos.toLocaleString("pt-BR")} pontos`);
  if (r.custoCashbackCentavos) partes.push(`${formatarReais(r.custoCashbackCentavos)} de cashback`);
  return partes.length ? partes.join(" ou ") : null;
}

/** "A partir do nível Ouro"; nada para Bronze (o nível de entrada). */
export function nivelDaRecompensa(r: RecompensaPublica): string | null {
  return r.nivelMinimo && r.nivelMinimo !== "bronze"
    ? `A partir do nível ${ROTULO_DO_NIVEL[r.nivelMinimo]}`
    : null;
}

/** "4 sessões · validade de 90 dias" */
export function detalhesDoPacote(p: PacotePublico): string | null {
  const partes: string[] = [];
  if (p.sessoes) partes.push(p.sessoes === 1 ? "1 sessão" : `${p.sessoes} sessões`);
  if (p.validadeDias)
    partes.push(p.validadeDias === 1 ? "validade de 1 dia" : `validade de ${p.validadeDias} dias`);
  return partes.length ? partes.join(" · ") : null;
}

export const ROTULO_DO_CICLO: Record<NonNullable<PlanoPublico["ciclo"]>, string> = {
  monthly: "por mês",
  quarterly: "por trimestre",
  yearly: "por ano",
};

/** "4,8" com uma casa, vírgula. */
export function notaMedia(media: number): string {
  return media.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Exatamente um perfil publicado com o slug; zero ou mais de um = nenhum. */
export function perfilUnico<T>(linhas: T[] | null | undefined): T | null {
  return Array.isArray(linhas) && linhas.length === 1 ? (linhas[0] ?? null) : null;
}
