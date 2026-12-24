/**
 * Texto sobre foto, degradê ou textura: o fundo real não sai do código, então o
 * contraste é medido com pixels reais no navegador, por BLOCO.
 *
 * - tests/unit/contraste-tokens.test.ts acha cada bloco com camada de foto/
 *   textura (assinatura = arquivo + markup das camadas + bytes das imagens) e cada cor de
 *   texto sobre ele (própria ou herdada, chave "texto|"; ou "texto|fundo/NN"
 *   para um fundo translúcido sobre a foto). Só passa se o bloco e a cor
 *   estiverem registrados aqui: trocar a foto, a textura, a opacidade ou pôr
 *   uma cor nova sobre a foto exige conferir de novo.
 * - tests/e2e/contraste-foto.spec.ts mede, em desktop e celular, nos dois
 *   temas: no modo "bloco", cada texto visível do bloco (4,5:1 para texto
 *   comum, 3:1 para texto grande); no modo "elemento", cada elemento do
 *   seletor com hover (botões, atalhos), com o mínimo da entrada. Toda camada
 *   precisa de uma entrada "bloco": o elemento da camada leva data-conferido="id"
 *   e o e2e mede todo texto dele (inclusive um texto novo sobre a foto).
 *
 * Rodar a conferência (dev server de pé):
 *   E2E_BASE_URL=http://localhost:3100 npx playwright test tests/e2e/contraste-foto.spec.ts --project=desktop-chromium
 */
export type Conferido = {
  /** modo bloco: o data-conferido do elemento da camada (seletor `[data-conferido="id"]`) */
  id?: string;
  /** assinatura da camada de foto/textura do bloco (sha1, 10 hex) */
  camada: string;
  /** cores de texto ("texto|") e pares ("texto|fundo/NN") conferidos neste bloco */
  chaves: string[];
  /** "bloco": todo texto do seletor; "elemento": cada elemento, com hover */
  modo: "bloco" | "elemento";
  /** mínimo no modo elemento (4,5 texto, 3 ícone); no bloco vem do tamanho da fonte */
  minimo?: number;
  /** pior razão medida no tema claro e no escuro, em cada tamanho de tela */
  medidas: Record<"desktop" | "celular", { claro: number; escuro: number }>;
  pagina: string;
  seletor: string;
  /**
   * Prazo próprio do caso no e2e contraste-foto, só para mais (nunca abaixo do
   * padrão de 30 s do Playwright). Para blocos com muitas unidades, medidas uma
   * a uma com rolagem até cada foto carregar.
   */
  prazoMs?: number;
};

const m = (dc: number, de: number, cc: number, ce: number) => ({
  desktop: { claro: dc, escuro: de },
  celular: { claro: cc, escuro: ce },
});

/**
 * Medidas SÓ PARA REGISTRAR: o e2e mede e IMPRIME o pior valor de cada seletor, sem comparar com nada
 * (o caso passa mesmo abaixo do mínimo, e a linha ganha "ABAIXO DO MÍNIMO: …"; um seletor que não casa nada, ou um elemento
 * que não pôde ser medido, ainda reprova). Serve para um
 * elemento que ainda não tem registro: com os quatro valores do log (desktop e celular, claro e escuro),
 * a entrada sai daqui e vira uma de CONFERIDOS_NA_TELA com `medidas`. Linha do log:
 * "A_REGISTRAR <página> <seletor> <tamanho> <tema>: pior N,NN (mínimo M)".
 */
export type ARegistrar = Pick<Conferido, "pagina" | "seletor" | "minimo"> & {
  modo: "elemento";
  motivo: string;
};

export const A_REGISTRAR: ARegistrar[] = [
  {
    // o rodapé público está em toda página pública; o link "Falar com Consultor" dele mediu 5,79 no
    // desktop escuro (qa/, 23/12) e nunca teve registro. Todos os links do rodapé têm a mesma cor sobre o
    // mesmo fundo: o pior deles é a medida honesta do bloco. Fora o link do logotipo (sem texto
    // próprio: o e2e exige texto em cada elemento medido) e o botão de cookies (não é link)
    modo: "elemento",
    minimo: 4.5,
    pagina: "/faq",
    seletor: "footer ul a, footer a[href^='mailto:'], footer a[href^='https://wa.me/']",
    motivo: "links do rodapé público (sem registro até aqui)",
  },
];

export const CONFERIDOS_NA_TELA: Conferido[] = [
  // FAQ, bloco final: bg-primary com textura carbon-fibre a 10%
  {
    camada: "9063dfe387",
    id: "faq-final",
    chaves: [
      "primary-foreground|",
      "primary-foreground|primary-foreground/10",
      "gold-foreground|gold/90",
    ],
    modo: "bloco",
    medidas: m(6.12, 5.4, 6.12, 5.4),
    pagina: "/faq",
    seletor: '[data-conferido="faq-final"]',
  },
  {
    camada: "9063dfe387",
    chaves: ["primary-foreground|primary-foreground/10"],
    modo: "elemento",
    minimo: 3, // ícone
    medidas: m(12.5, 4.52, 12.5, 4.52),
    pagina: "/faq",
    seletor: "div.bg-primary-foreground\\/10",
  },
  {
    camada: "9063dfe387",
    chaves: ["gold-foreground|gold/90"],
    modo: "elemento",
    minimo: 4.5,
    medidas: m(5.15, 6.51, 6.12, 6.62),
    pagina: "/faq",
    // só o botão do bloco final: o rodapé de toda página pública também tem um link "Falar com
    // Consultor" (outro fundo, outra medida), que um seletor solto passava a medir junto
    seletor: "[data-conferido='faq-final'] a:has-text('Falar com Consultor')",
  },
  // /funcionalidades, hero: bg-primary com textura cubes a 10%
  {
    camada: "59a888a866",
    id: "funcionalidades-hero",
    // "gold-foreground|gold/90": o botão "Testar grátis" entrou no hero. No tema
    // claro o pior texto do bloco passou a ser o do botão: 6,12 medido na qa/
    // (run 51249136641, 2026-12-23). No escuro o bloco ficou a menos de 0,5 de
    // 4,95 (o caso passou; o log não imprime o valor de quem passa).
    chaves: ["primary-foreground|", "primary-foreground/80|", "gold-foreground|gold/90"],
    modo: "bloco",
    medidas: m(6.12, 4.95, 6.12, 4.95),
    pagina: "/funcionalidades",
    seletor: '[data-conferido="funcionalidades-hero"]',
  },
  // o botão, com o ponteiro em cima: os quatro valores são os do botão dourado
  // do /faq, confirmados aqui a menos de 0,5 pelo mesmo run (os quatro casos
  // passaram, sem valor exato impresso); o menor possível é 4,65, acima de 4,5
  {
    camada: "59a888a866",
    chaves: ["gold-foreground|gold/90"],
    modo: "elemento",
    minimo: 4.5,
    medidas: m(5.15, 6.51, 6.12, 6.62),
    pagina: "/funcionalidades",
    seletor: "[data-conferido='funcionalidades-hero'] a:has-text('Testar grátis')",
  },
  // home, hero: foto sob degradê marinho (mais escuro no celular). O meio do
  // degradê no desktop foi de 80% a 90% quando o balance dos títulos públicos
  // (reservas métricas, CLS) levou "perto de você." ao meio da foto (3,22), medido
  // de novo (2026-12-17)
  {
    camada: "8ce4600de6",
    id: "home-hero",
    chaves: ["white|", "gold|", "white/80|", "white/90|", "white/90|white/10"],
    modo: "bloco",
    medidas: m(4.43, 4.43, 3.8, 3.8),
    pagina: "/",
    seletor: '[data-conferido="home-hero"]',
  },
  {
    camada: "8ce4600de6",
    chaves: ["white/90|white/10"],
    modo: "elemento",
    minimo: 4.5,
    medidas: m(8.3, 8.3, 9.02, 9.02),
    pagina: "/",
    seletor: "ul[aria-label='Buscas populares'] a",
  },
  // home, cartões de segmento: foto com degradê preto (85% → 60% → transparente)
  {
    // G6 item 9: fotos de 928 px reduzidas a 600x745 e medidas de novo (2026-12-09)
    // 23/12: a grade passou de 12 para 7 cartões (só atendimento individual) e o primeiro,
    // Cabelo, é o destaque de duas colunas; o texto continua branco sobre o mesmo degradê.
    // Medido na qa/ (run 51307331754, e6637809): desktop 7,41 (o pior dos 7 cartões; o pior
    // antigo, 5,11, era de um cartão que saiu) e celular 5,08 (inalterado). O e2e mede TODOS
    // os cartões e registra o pior. Tema escuro = claro: texto branco sobre o mesmo degradê
    // preto e as mesmas fotos (antes também eram iguais nos dois temas).
    camada: "d451df40b0",
    id: "home-segmento",
    chaves: ["white|", "white|black/60", "white|black/85"],
    modo: "bloco",
    medidas: m(7.41, 7.41, 5.08, 5.08),
    pagina: "/",
    seletor: '[data-conferido="home-segmento"]',
    // a grade inteira de segmentos, rolada e medida foto a foto: com um worker só
    // levou de 19 a 91 s por caso no PC (estourou 30 s em 3 de 6 vezes e 90 s em
    // 1 de 24). 120 s: acima do pior medido e, com o retry do CI nos 4 casos,
    // 16 min no pior caso, dentro dos 20 min do passo Contrast e2e (dimensão 5, 21/12)
    prazoMs: 120_000,
  },
  // /contato, /planos e /sobre, hero: foto clara a 10–20% sob degradê do fundo
  {
    id: "contato-hero",
    camada: "fafa2efb4f",
    chaves: ["foreground|", "gold-ink|", "muted-foreground|", "foreground|gold/5"],
    modo: "bloco",
    medidas: m(5.13, 7.73, 5.12, 7.73),
    pagina: "/contato",
    seletor: '[data-conferido="contato-hero"]',
  },
  {
    id: "planos-hero",
    // G6 item 9: fundo de 320 px no celular (srcSet 320/960/original).
    camada: "cfc9ce8428",
    // sem "gold-ink|": a segunda frase do título perdeu a cor e os três selos saíram do hero
    // (hierarquia editorial, 2026-12-22). Medido de novo na qa/ (run 51223920696, 2026-12-22),
    // já sem os selos: o contraste subiu porque o pior texto do bloco era o dourado.
    chaves: ["foreground|", "muted-foreground|"],
    modo: "bloco",
    medidas: m(5.92, 8.15, 5.83, 8.08),
    pagina: "/planos",
    seletor: '[data-conferido="planos-hero"]',
  },
  {
    id: "sobre-hero",
    camada: "ea0313cfba",
    chaves: ["foreground|", "gold-ink|", "muted-foreground|"],
    modo: "bloco",
    medidas: m(5.09, 7.73, 5.09, 7.8),
    pagina: "/sobre",
    seletor: '[data-conferido="sobre-hero"]',
  },
];
