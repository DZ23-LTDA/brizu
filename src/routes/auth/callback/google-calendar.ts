/**
 * NOTA (2026-08-23): esta rota espelha o handler endurecido de
 * `api/public/google-calendar/callback.ts`, mudando SÓ o caminho e o
 * `redirect_uri` para `/auth/callback/google-calendar` — que é o
 * `redirect_uri` que o authorize (`getGoogleAuthUrl`) envia e o que está
 * registrado no Google Cloud. Sem esta rota o retorno do Google caía em 404.
 * Toda a lógica de state/HMAC/token continua vindo da mesma lib (uma fonte da verdade).
 */
/**
 * Callback do OAuth do Google Calendar (§4).
 *
 * Fica atrás de DOIS fluxos, e ambos assinam o `state` pela MESMA função da lib
 * (`signOAuthState`): o profissional logado (`connect.ts`, kind="pro") e o
 * convite sem login (`invite.ts`, kind="invite"). Nos dois o `refId` é o
 * professionalId.
 *
 * Este arquivo trazia uma cópia própria da verificação de state e da gravação
 * de token, e as duas estavam DESALINHADAS da lib endurecida:
 *   • `state` era exigido com 3 partes (`pid.ts.sig`), mas a lib assina 4
 *     (`kind.refId.ts.sig`). Resultado: TODO retorno do Google caía em
 *     `invalid_state` — ninguém jamais conseguia conectar.
 *   • o HMAC era conferido só com `GOOGLE_OAUTH_CLIENT_SECRET`; a lib assina com
 *     `getGoogleEnv().clientSecret`, que prefere `GOOGLE_CLIENT_SECRET`. Bastava
 *     ter só uma das duas variáveis para a assinatura nunca bater.
 *   • o token era gravado em PLAINTEXT (`access_token`/`refresh_token` crus),
 *     furando o §4 — e, como as colunas `*_enc` ficavam nulas, o refresh
 *     posterior (`getValidAccessToken`) não achava o refresh_token e a conexão
 *     morria no primeiro vencimento.
 *
 * Agora delega tudo à lib: state com nonce, HMAC, TTL e cookie de correlação, e
 * `storeGoogleTokens` (criptografa e zera o plaintext). Uma fonte da verdade.
 */
import { logger } from "@/lib/infra/logger";
import { createFileRoute } from "@tanstack/react-router";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";

/**
 * Redirect com cabeçalhos editáveis. `Response.redirect` cria cabeçalhos
 * imutáveis e o servidor não consegue anexar o Set-Cookie (apagar/gravar o
 * cookie do OAuth) — a resposta virava erro 500.
 */
function redirecionar(destino: string, status = 302): Response {
  return new Response(null, { status, headers: { Location: destino } });
}

export const Route = createFileRoute("/auth/callback/google-calendar")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const errParam = url.searchParams.get("error");
        const gcal = await import("@/lib/quest/google-calendar-api.server");
        // Origem só da lista do servidor (nunca o Host cru da requisição).
        const origin = gcal.origemGoogleConfiavel(url.origin);
        // O cookie do navegador é lido e apagado ANTES de qualquer resposta,
        // inclusive cancelamento/erro do Google: um state não serve duas vezes,
        // e só volta ao assistente quem iniciou o fluxo neste navegador.
        // Só o cookie DESTE fluxo (outra aba conectando não é afetada).
        const nomeCookie = gcal.nomeCookieOAuth(state);
        const stateCookie = getCookie(nomeCookie);
        deleteCookie(nomeCookie, { path: "/" });
        const back = gcal.destinoDoRetornoGoogle(origin, state, stateCookie);

        if (errParam) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=${encodeURIComponent(errParam)}`,
            302,
          );
        }
        if (!code || !state) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=missing_code`,
            302,
          );
        }

        const { clientId, clientSecret } = gcal.getGoogleEnv();
        if (!clientId || !clientSecret) {
          return new Response("Google OAuth não configurado", { status: 500 });
        }

        const v = gcal.verifyOAuthStateCookie(state, stateCookie);
        if (!v.ok || !v.refId) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=invalid_state`,
            302,
          );
        }
        // Quem iniciou ainda pode gerir esta agenda? (a autorização pode ter
        // mudado nos minutos do consentimento; falha fechada)
        if (!(await gcal.iniciadorAindaPodeConectar(v))) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=forbidden`,
            302,
          );
        }
        const professionalId = v.refId;

        const redirectUri = gcal.redirectUriDoRetorno(origin, "/auth/callback/google-calendar");
        // Prazo de 10 s; Google fora do ar volta para a tela com erro (não trava).
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
          }).toString(),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (!tokenRes) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=google`,
            302,
          );
        }
        if (!tokenRes.ok) {
          // só status, o código "error" e um id de correlação (nunca o corpo);
          // o mesmo id vai para a tela, para o suporte achar este registro
          const resumo = await gcal.resumoErroTokenGoogle(tokenRes);
          logger.error("[gcal callback] token exchange failed", undefined, { extra: resumo });
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=token_exchange&ref=${resumo.correlacao}`,
            302,
          );
        }
        const tok = (await tokenRes.json()) as {
          access_token: string;
          refresh_token?: string;
          expires_in?: number;
          scope?: string;
          id_token?: string;
        };

        let email: string | null = null;
        if (tok.id_token) {
          try {
            const payload = JSON.parse(
              Buffer.from(tok.id_token.split(".")[1], "base64").toString("utf8"),
            );
            email = payload.email ?? null;
          } catch {
            /* ignore */
          }
        }

        // De novo logo antes de gravar: a troca do código esperou o Google, e a
        // gerência pode ter sido retirada nesse meio tempo.
        if (!(await gcal.iniciadorAindaPodeConectar(v))) {
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=forbidden`,
            302,
          );
        }
        try {
          // Criptografa e zera o plaintext; upsert por (professional_id, provider).
          await gcal.storeGoogleTokens({
            professionalId,
            // só a última tentativa iniciada grava (nonce deste state)
            tentativa: state.split(".")[3]!,
            accessToken: tok.access_token,
            refreshToken: tok.refresh_token ?? null,
            expiresIn: tok.expires_in ?? null,
            scope: tok.scope ?? null,
            email,
          });
        } catch (e) {
          logger.error("[gcal callback] store tokens failed", e as Error);
          return redirecionar(
            `${back}${back.includes("?") ? "&" : "?"}gcal=error&reason=${e instanceof Error && /(sem_refresh_token|obsoleta|sem_email)$/.test(e.message) ? "reconsent" : "db"}`,
            302,
          );
        }

        try {
          const sync = await import("@/lib/google/google-calendar.server");
          // Canal primeiro, releitura depois (a troca marca a releitura como
          // pendente e só uma releitura iniciada depois a consome).
          const watch = await sync.watchProfessionalCalendar(professionalId);
          if (!watch.ok) {
            logger.warn("[gcal callback] push channel was not registered", {
              extra: { professionalId, reason: watch.reason },
            });
          }
          const result = await sync.reconcileCalendarEvents(professionalId);
          // pendente/adiada: o pedido ficou gravado e a rotina relê — não é final
          if (result.ok && !result.pendente && !result.adiada && watch.ok)
            await gcal.markGoogleCalendarSynced(professionalId);
        } catch (e) {
          logger.warn("[gcal callback] initial sync failed; connection remains available", {
            extra: {
              professionalId,
              reason: e instanceof Error ? e.message : "unknown",
            },
          });
        }

        try {
          // Clientes que já existiam também vão para os Contatos (uma vez).
          await gcal.enfileirarContatosDaLoja(professionalId);
        } catch (e) {
          logger.warn("[gcal callback] contacts backfill was not queued", {
            extra: { professionalId, reason: e instanceof Error ? e.message : "unknown" },
          });
        }

        return redirecionar(`${back}${back.includes("?") ? "&" : "?"}gcal=ok`, 302);
      },
    },
  },
});
