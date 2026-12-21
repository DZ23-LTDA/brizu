/**
 * Cor da barra do sistema (barra de endereço no Android, barra de status do app
 * instalado) em cada tema. Têm de ser o mesmo `--background` de src/styles.css:
 * qualquer diferença vira uma faixa de outra cor no topo da tela.
 */
export const COR_DA_BARRA = { light: "#F7F4EF", dark: "#0E1320" } as const;

export type TemaResolvido = keyof typeof COR_DA_BARRA;

/** O `media` de cada marca no HTML do servidor: vale o tema do aparelho. */
export const MEDIA_DA_BARRA = {
  light: "(prefers-color-scheme: light)",
  dark: "(prefers-color-scheme: dark)",
} as const;

/** Marca desligada: o navegador ignora a `theme-color` cujo `media` não casa. */
export const MEDIA_DESLIGADA = "not all";

/**
 * Faz valer a cor do tema em uso na barra do sistema.
 *
 * O servidor manda as DUAS marcas `theme-color`, uma por tema, cada uma com o seu
 * `media` (vale a do aparelho). Quando a pessoa escolhe um tema, a escolha vence
 * pelo `media`, nunca pelo `content`: a marca do tema escolhido fica sem `media`
 * (vale sempre) e a outra fica com `media="not all"` (desligada). Isso importa na
 * hidratação: o React 19 reconhece a marca do servidor pelo `content` (e pelo
 * `name`), não pelo `media`; trocar a cor no script de pré-pintura faria o React
 * não reconhecê-la e criar uma segunda. Quem chama: o script de tema do
 * __root.tsx (com a mesma regra, antes da primeira pintura) e o ThemeProvider,
 * quando a pessoa troca o tema ou o aparelho muda com o tema "sistema".
 *
 * Numa página sem as marcas (fora do documento raiz), cria a do tema em uso.
 */
export function aplicarCorDaBarra(tema: TemaResolvido, doc: Document = document): void {
  const cor = COR_DA_BARRA[tema];
  const marcas = Array.from(doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  let achou = false;
  for (const marca of marcas) {
    if (marca.content === cor && !achou) {
      marca.removeAttribute("media");
      achou = true;
    } else marca.setAttribute("media", MEDIA_DESLIGADA);
  }
  if (achou) return;
  const nova = doc.createElement("meta");
  nova.name = "theme-color";
  nova.content = cor;
  doc.head.appendChild(nova);
}
