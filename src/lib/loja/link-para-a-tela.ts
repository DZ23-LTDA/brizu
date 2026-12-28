/**
 * Todo endereço do painel que sai do app (e-mail, WhatsApp, push, volta do provedor) passa por /escolher-contexto, que
 * deixa ativo o estabelecimento do aviso e segue para a tela: direto em /admin/..., quem está sem sessão terminaria no
 * Início, e quem é gestão em dois veria o que estivesse aberto por último.
 */
export type BuscaDoContexto = { loja?: string; tela?: string };

/**
 * Uma tela do painel, com até três parâmetros simples: o endereço nunca leva para fora dele. Entre os parâmetros vai ";"
 * no lugar do "&": o login decodifica o destino uma vez, e um "&" cortaria a tela ao meio.
 */
const UMA_TELA =
  /^[a-z][a-z-]{0,40}(?:\/[A-Za-z0-9_-]{1,64}){0,3}(?:\?[a-z]{1,20}=[A-Za-z0-9_-]{1,64}(?:;[a-z]{1,20}=[A-Za-z0-9_-]{1,64}){0,2})?$/;

export type LinkDoPainel = `/escolher-contexto?loja=${string}&tela=${string}`;

export const linkParaATelaDaLoja = (shopId: string, tela: string): LinkDoPainel =>
  `/escolher-contexto?loja=${encodeURIComponent(shopId)}&tela=${encodeURIComponent(tela)}`;

/** O destino de um link: sem estabelecimento, a pessoa escolhe e segue para a tela. Fora do formato, não há destino. */
export function lerBuscaDoContexto(busca: Record<string, unknown>): BuscaDoContexto {
  const { loja, tela } = busca;
  if (typeof tela !== "string" || !UMA_TELA.test(tela)) return {};
  return typeof loja === "string" ? { loja, tela } : { tela };
}

/** O endereço do painel que alguém sem estabelecimento ativo tentou abrir, para não se perder na escolha. */
export function buscaDoEnderecoDoPainel(pathname: string, busca = ""): BuscaDoContexto {
  const tela = pathname.replace(/^\/admin\/?/, "");
  const inteira = lerBuscaDoContexto({ tela: tela + busca.replaceAll("&", ";") });
  return inteira.tela ? inteira : lerBuscaDoContexto({ tela });
}

/** Para onde ir naquele contexto. O profissional não abre o painel: do aviso da agenda, ele vai à agenda dele. */
export function destinoNoContexto(contexto: { kind: string; path: string }, tela?: string) {
  if (!tela || (contexto.kind !== "admin" && contexto.kind !== "professional"))
    return { to: contexto.path };
  const [caminho, busca] = tela.split("?");
  if (contexto.kind === "professional" && caminho !== "agenda") return { to: contexto.path };
  const to = `/${contexto.kind}/${caminho}`;
  // tipo solto: a busca é a da rota de destino, que só se sabe aqui
  return busca
    ? { to, search: Object.fromEntries(new URLSearchParams(busca.replaceAll(";", "&"))) as never }
    : { to };
}

/** O horário de que o aviso fala, com o início que ele tinha: a agenda sabe dizer se mudou depois. */
export type HorarioDoAviso = { id: string; inicio: number };

export const telaDoHorario = (id: string, inicio: string) =>
  `agenda?aviso=${id}_${Math.floor(Date.parse(inicio) / 1000)}`;

export function lerHorarioDoAviso(aviso: unknown): HorarioDoAviso | null {
  const m = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})_(\d{9,11})$/i.exec(String(aviso ?? ""));
  return m ? { id: m[1]!, inicio: Number(m[2]) } : null;
}
