/**
 * Cor da barra do sistema (barra de endereço no Android, barra de status do app
 * instalado) em cada tema. Têm de ser o mesmo `--background` de src/styles.css:
 * qualquer diferença vira uma faixa de outra cor no topo da tela.
 */
export const COR_DA_BARRA = { light: "#F7F4EF", dark: "#0E1320" } as const;

export type TemaResolvido = keyof typeof COR_DA_BARRA;

/**
 * Põe a cor do tema em uso na marca `theme-color` da página, criando-a se faltar.
 *
 * A marca NÃO vem do servidor: o servidor não sabe o tema (fica no navegador), e
 * uma marca renderizada por ele e depois trocada antes da hidratação faz o React
 * duplicá-la. Quem a cria é o script de tema do __root.tsx, antes da primeira
 * pintura; este código só a ajusta quando a pessoa troca o tema (ou o aparelho
 * muda de claro para escuro, com o tema "sistema").
 */
export function aplicarCorDaBarra(tema: TemaResolvido, doc: Document = document): void {
  let marca = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!marca) {
    marca = doc.createElement("meta");
    marca.name = "theme-color";
    doc.head.appendChild(marca);
  }
  marca.content = COR_DA_BARRA[tema];
}
