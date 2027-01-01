/**
 * Aceite de convite Google (§3) — profissional SEM login.
 *
 * GET  /api/public/google-calendar/invite?t=<token CSPRNG>
 *      Só MOSTRA uma página com o botão "Conectar com Google". NÃO gasta o
 *      convite: o WhatsApp, o e-mail e antivírus abrem links sozinhos (prévia,
 *      verificação) e gastariam o convite antes da pessoa clicar.
 * POST /api/public/google-calendar/invite   (form: t=<token>)
 *      Clique da pessoa, vindo da própria página do Brizu (Origin conferida).
 *      Abre a tentativa ligada ao convite e leva ao consentimento do Google.
 *      O convite só é gasto quando a conexão é gravada (cancelar no Google
 *      não queima o link). Não cria usuário nem membership.
 */
import { createFileRoute } from "@tanstack/react-router";
import { setCookie } from "@tanstack/react-start/server";
import { checkRateLimit, getClientIp, tooManyRequests } from "@/lib/infra/rate-limit.server";

/** Token do convite: só caracteres de URL seguros (nunca vai cru para HTML). */
const TOKEN_VALIDO = /^[A-Za-z0-9_-]{16,200}$/;

const SEGURANCA = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // same-origin (não no-referrer): com no-referrer o navegador manda
  // "Origin: null" no formulário e o clique legítimo seria recusado. O token
  // continua sem vazar para outros sites.
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  // form-action vale também para o redirecionamento depois do envio: o
  // formulário leva ao consentimento do Google.
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'",
};

function pagina(titulo: string, corpo: string, status = 200): Response {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${titulo} | Brizu</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;background:#f6f5f8;color:#1d1b22;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
main{max-width:420px;width:100%;background:#fff;border-radius:16px;padding:28px;box-shadow:0 4px 24px #0000000f}
h1{font-size:1.25rem;margin:0 0 8px}p{line-height:1.5;color:#4a4652;margin:0 0 20px}
button{width:100%;padding:14px;border:0;border-radius:10px;background:#6d28d9;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid #1d1b22;outline-offset:2px}
@media (prefers-color-scheme:dark){body{background:#141217;color:#f1eff5}main{background:#1f1c24}p{color:#c9c4d3}button{background:#8b5cf6}}
</style></head><body><main>${corpo}</main></body></html>`;
  return new Response(html, { status, headers: SEGURANCA });
}

const expirado = () =>
  pagina(
    "Convite indisponível",
    "<h1>Convite expirado ou já utilizado</h1><p>Peça um novo link ao responsável pelo estabelecimento.</p>",
    410,
  );

/**
 * Redirect com cabeçalhos editáveis. `Response.redirect` cria cabeçalhos
 * imutáveis e o servidor não consegue anexar o Set-Cookie (gravar o cookie do
 * OAuth) — a resposta virava erro 500.
 */
function redirecionar(destino: string, status = 303): Response {
  return new Response(null, { status, headers: { Location: destino } });
}

export const Route = createFileRoute("/api/public/google-calendar/invite")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const token = new URL(request.url).searchParams.get("t") ?? "";
        if (!TOKEN_VALIDO.test(token)) return expirado();
        // Só a página com o botão: abrir o link (prévia do WhatsApp, antivírus
        // do e-mail) não gasta o convite.
        return pagina(
          "Conectar Google",
          `<h1>Conectar sua agenda do Google</h1>
<p>Seus horários marcados no Brizu vão aparecer na sua Agenda do Google, e os clientes ficam salvos nos seus Contatos.</p>
<form method="post" action="/api/public/google-calendar/invite">
<input type="hidden" name="t" value="${token}">
<button type="submit">Conectar com Google</button>
</form>`,
        );
      },

      POST: async ({ request }) => {
        const url = new URL(request.url);
        const ip = getClientIp(request);
        const rl = await checkRateLimit(`gcal-invite-accept:${ip}`, 20, 3600);
        if (!rl.allowed) return tooManyRequests(rl.retryAfter);

        const gcal = await import("@/lib/quest/google-calendar-api.server");
        // O clique tem de vir da página do próprio Brizu: impede outro site de
        // enviar o formulário em nome da pessoa (ligaria a agenda dela ao
        // profissional de quem tem o link).
        const origem = request.headers.get("origin");
        if (!origem || gcal.origemGoogleConfiavel(origem) !== origem) {
          return pagina(
            "Link inválido",
            "<h1>Não foi possível continuar</h1><p>Abra o link do convite de novo e toque em Conectar com Google.</p>",
            403,
          );
        }

        let token = "";
        try {
          const form = await request.formData();
          token = String(form.get("t") ?? "");
        } catch {
          return expirado();
        }
        if (!TOKEN_VALIDO.test(token)) return expirado();

        // Confere a configuração ANTES de gastar o convite (uso único): com o
        // Google mal configurado o link continua valendo para quando corrigir.
        if (!gcal.getGoogleEnv().clientId || !gcal.getGoogleEnv().clientSecret) {
          return pagina(
            "Indisponível",
            "<h1>Google indisponível agora</h1><p>Tente o mesmo link mais tarde.</p>",
            503,
          );
        }

        // Abre a tentativa ligada ao convite (transação no banco). O convite
        // só é gasto quando a conexão gravar; se falhar, o link continua valendo.
        let aceito: Awaited<ReturnType<typeof gcal.aceitarConviteGoogle>>;
        try {
          aceito = await gcal.aceitarConviteGoogle(token);
        } catch {
          return pagina(
            "Tente de novo",
            "<h1>Não foi possível abrir o Google agora</h1><p>Tente o mesmo link de novo.</p>",
            503,
          );
        }
        if (!aceito) return expirado();
        const state = aceito.state;
        setCookie(
          gcal.nomeCookieOAuth(state),
          state.split(".")[3]!,
          gcal.oauthStateCookieOptions(),
        );
        return redirecionar(gcal.buildAuthorizationUrl(state, url.origin), 303);
      },
    },
  },
});
