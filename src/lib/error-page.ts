import { MARCA } from "./marca";

/**
 * Página de erro 500 do servidor (SSR que falhou antes de o React montar).
 * HTML autossuficiente, com a marca Brizu e texto neutro. Nunca mostra a
 * mensagem nem a pilha do erro (elas vão só para o log do servidor). Sem
 * JavaScript: "Tentar de novo" é um link para a própria página (href vazio),
 * então não depende de script-src. O <style> inline usa o 'unsafe-inline' de
 * style-src da CSP do app (src/server.ts). Só importa ./marca (constantes, sem
 * dependências), para não falhar quando o resto do app falhou.
 */
export function renderErrorPage(): string {
  const { marinho, coral, coralEscuro, creme } = MARCA.cores;
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>Página indisponível · ${MARCA.nome}</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <style>
      body { font: 15px/1.5 system-ui, -apple-system, sans-serif; background: ${creme}; color: ${marinho}; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 1.5rem; }
      .card { max-width: 28rem; width: 100%; text-align: center; padding: 2rem; }
      .marca { display: inline-flex; align-items: center; gap: 0.5rem; font-weight: 700; font-size: 1.25rem; margin-bottom: 1.5rem; color: ${marinho}; text-decoration: none; }
      .marca img { width: 40px; height: 40px; border-radius: 24%; }
      h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
      p { color: #4b5563; margin: 0 0 1.5rem; }
      .actions { display: flex; gap: 0.5rem; justify-content: center; flex-wrap: wrap; }
      .actions a { padding: 0.625rem 1rem; min-height: 44px; box-sizing: border-box; display: inline-flex; align-items: center; border-radius: 0.5rem; font: inherit; text-decoration: none; border: 1px solid transparent; }
      .actions .primary { background: ${marinho}; color: #fff; border-bottom: 3px solid ${coral}; }
      .actions .primary:hover { border-bottom-color: ${coralEscuro}; }
      .actions .secondary { background: #fff; color: ${marinho}; border-color: #d1d5db; }
    </style>
  </head>
  <body>
    <main class="card">
      <a class="marca" href="/"><img src="/brand/brizu-icon.svg" alt="" aria-hidden="true" />${MARCA.nome}</a>
      <h1>Não foi possível carregar esta página</h1>
      <p>Tivemos um problema do nosso lado. Tente de novo em instantes ou volte para o início.</p>
      <div class="actions">
        <a class="primary" href="">Tentar de novo</a>
        <a class="secondary" href="/">Ir para o início</a>
      </div>
    </main>
  </body>
</html>`;
}
