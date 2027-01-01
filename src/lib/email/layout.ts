/**
 * Casca acessível dos e-mails HTML do Brizu. Regras (conferidas por
 * tests/unit/textos-dos-emails.test.ts):
 *
 *  - `lang="pt-BR"` e `<title>`: o leitor de tela lê na língua certa e anuncia o assunto;
 *  - `viewport`: lê no celular sem ampliar;
 *  - claro E escuro: contraste AA nos dois modos do aplicativo de e-mail. As cores
 *    do modo claro vão no próprio elemento (todo aplicativo respeita); as do escuro
 *    num bloco `prefers-color-scheme`, com `color-scheme` declarado para o
 *    aplicativo não inverter por conta própria;
 *  - o link principal é um BOTÃO com área de toque de 44 px ou mais, com rótulo que
 *    diz para onde vai ("Escolher uma nova senha"), e o endereço aparece por extenso
 *    logo abaixo, para quem o aplicativo não deixa tocar;
 *  - todo e-mail sai também em texto puro (a versão que o leitor de tela e os
 *    aplicativos simples usam), com os mesmos links por extenso;
 *  - sem imagem que carregue sentido (se houver, `alt` descreve; decorativa leva alt="").
 */

/** Modo claro (fundo branco). */
export const CORES_CLARAS = {
  fundo: "#ffffff",
  texto: "#0f172a",
  apoio: "#475569",
  link: "#1d4ed8",
  fundoDoBotao: "#1d4ed8",
  textoDoBotao: "#ffffff",
} as const;

/** Modo escuro do aplicativo de e-mail. */
export const CORES_ESCURAS = {
  fundo: "#0f172a",
  texto: "#f1f5f9",
  apoio: "#cbd5e1",
  link: "#93c5fd",
  fundoDoBotao: "#93c5fd",
  textoDoBotao: "#0f172a",
} as const;

export function escapeHtml(input: unknown): string {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Botão-link ("Redefinir senha") e o endereço por extenso logo abaixo. `url` vai
 * CRU: o escape é daqui. 12 px de respiro + 22 px de linha = 46 px de altura.
 */
export function blocoDeLink(url: string, rotulo: string): string {
  return `<p style="margin:20px 0 8px;"><a class="botao" href="${escapeHtml(url)}" style="display:inline-block;padding:12px 24px;line-height:22px;border-radius:8px;background:${CORES_CLARAS.fundoDoBotao};color:${CORES_CLARAS.textoDoBotao};font-weight:600;text-decoration:none;">${escapeHtml(rotulo)}</a></p>
    <p class="apoio" style="font-size:14px;color:${CORES_CLARAS.apoio};margin:0 0 16px;word-break:break-all;">Se o botão não abrir, copie este endereço no navegador: ${escapeHtml(url)}</p>`;
}

/** Versão em texto puro do mesmo bloco de link. */
export function linhaDeLinkEmTexto(url: string, rotulo: string): string {
  return `${rotulo}: ${url}`;
}

/** Trecho citado (a resposta da loja a uma avaliação). `textoHtml` já escapado. */
export function blocoDeCitacao(textoHtml: string): string {
  return `<blockquote class="texto" style="border-left:4px solid #94a3b8;margin:0 0 16px;padding-left:12px;color:${CORES_CLARAS.texto};">${textoHtml}</blockquote>`;
}

const ESTILO_DO_MODO_ESCURO = `@media (prefers-color-scheme: dark) {
  .fundo { background: ${CORES_ESCURAS.fundo} !important; }
  .texto { color: ${CORES_ESCURAS.texto} !important; }
  .apoio { color: ${CORES_ESCURAS.apoio} !important; }
  a { color: ${CORES_ESCURAS.link} !important; }
  .botao { background: ${CORES_ESCURAS.fundoDoBotao} !important; color: ${CORES_ESCURAS.textoDoBotao} !important; }
}`;

export function layoutDoEmail(entrada: {
  titulo: string;
  /** HTML já escapado do corpo */
  corpo: string;
  /** rodapé; o padrão identifica o remetente */
  rodape?: string;
}): string {
  const titulo = escapeHtml(entrada.titulo);
  const rodape = escapeHtml(entrada.rodape ?? "Brizu — gestão para beleza, estética e bem-estar");
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${titulo}</title>
<style>
${ESTILO_DO_MODO_ESCURO}
</style>
</head>
<body class="fundo" style="background:${CORES_CLARAS.fundo};margin:0;">
  <div class="texto" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;color:${CORES_CLARAS.texto};line-height:1.6;max-width:560px;margin:0 auto;padding:24px;">
    <h1 class="texto" style="font-size:22px;line-height:1.3;margin:0 0 16px;color:${CORES_CLARAS.texto};">${titulo}</h1>
    ${entrada.corpo}
    <hr style="border:none;border-top:1px solid #94a3b8;margin:24px 0;">
    <p class="apoio" style="font-size:14px;color:${CORES_CLARAS.apoio};margin:0;">${rodape}</p>
  </div>
</body>
</html>`;
}
