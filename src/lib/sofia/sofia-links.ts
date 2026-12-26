/**
 * Links na resposta da Sofia ao cliente. O modelo pode ser levado a escrever um
 * endereço de golpe, que sairia do WhatsApp do próprio estabelecimento. Só passam
 * o Brizu e os endereços do cadastro; o resto é trocado por LINK_REMOVIDO.
 */
export const LINK_REMOVIDO = "[link removido]";

const ROTULOS = String.raw`(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+`;
const FINAIS =
  "com|net|org|br|app|dev|io|me|co|ai|link|site|online|store|shop|xyz|info|biz|top|club|live|page|gg|ly|tv|cc|pt|us|ru|cn|click|vip|bio";
const INICIO = String.raw`(?<![\p{L}\p{N}@._-])`;
const FIM = String.raw`(?!\.?[\p{L}\p{N}@-])`;
const RESTO = String.raw`(?::\d+)?(?:[/?#][^\s<>"']*)?`;
const ENDERECO = new RegExp(
  [
    String.raw`https?:\/\/[^\s<>"']+`,
    // sem "https://" o WhatsApp também transforma em link; e-mail (com @ antes) fica
    String.raw`${INICIO}${ROTULOS}(?:${FINAIS})${FIM}${RESTO}`,
    String.raw`${INICIO}${ROTULOS}\p{L}{2,}\/[^\s<>"']+`,
    // outro final, sem caminho: pode ser link ou só falta de espaço ("certo.vamos")
    String.raw`${INICIO}${ROTULOS}\p{L}{2,}${FIM}`,
  ].join("|"),
  "giu",
);
/** Só rótulos e um final desconhecido: ver o último padrão de ENDERECO. */
const TALVEZ_FRASE = new RegExp(`^${ROTULOS}(?!(?:${FINAIS})$)\\p{L}{2,}$`, "iu");
/** Invisíveis que partiriam o endereço aos olhos do filtro. */
const INVISIVEIS = /[\u00ad\u200b\u2060\ufeff]/g;
const PONTUACAO_FINAL = /[.,;:!?)\]*_~]+$/;

type Endereco = { host: string; caminho: string };

function ler(bruto: string): Endereco | null {
  try {
    const url = new URL(/^https?:\/\//i.test(bruto) ? bruto : `https://${bruto}`);
    // o que vem antes da arroba é usuário: o link abre o site escrito depois dela
    if (url.username || url.password) return null;
    return {
      host: url.hostname.replace(/^www\./, ""),
      caminho: url.pathname.toLowerCase().replace(/\/+$/, ""),
    };
  } catch {
    return null;
  }
}

/** Mesmo host e o mesmo caminho cadastrado (ou dentro dele): só o perfil da casa, não a rede toda. */
const dentroDe = (alvo: Endereco, base: Endereco): boolean =>
  alvo.host === base.host &&
  (alvo.caminho === base.caminho || alvo.caminho.startsWith(`${base.caminho}/`));

/** `permitidos`: endereços do Brizu e do cadastro; vazios e inválidos são ignorados. */
export function soLinksPermitidos(
  texto: string,
  permitidos: ReadonlyArray<string | null | undefined>,
): string {
  const bases = permitidos.flatMap((p) => {
    const base = p?.trim() ? ler(p.trim()) : null;
    return base ? [base] : [];
  });
  return texto.replace(INVISIVEIS, "").replace(ENDERECO, (achado) => {
    const fim = PONTUACAO_FINAL.exec(achado)?.[0] ?? "";
    const alvo = ler(achado.slice(0, achado.length - fim.length));
    if (alvo && bases.some((b) => dentroDe(alvo, b))) return achado;
    // com espaço depois do ponto deixa de ser link, e a frase continua legível
    return TALVEZ_FRASE.test(achado) ? achado.replaceAll(".", ". ") : LINK_REMOVIDO + fim;
  });
}
