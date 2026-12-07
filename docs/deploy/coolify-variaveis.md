# Variáveis do Brizu no Coolify (ambiente production)

Conferência feita pelo claude em 2026-11-25 com o código atual. **Este arquivo
tem só nomes, nunca valores.** Os valores ficam apenas no Coolify.

Legenda: **[build]** = marcar "Build Variable" (vai para o navegador, só valor
público) · **[run]** = só em execução (servidor) · ✅ já está na sua lista ·
❌ falta · ✏️ nome errado.

## 1. Corrigir antes do deploy

| Situação | Variável | Por quê |
|---|---|---|
| ✏️ | `TURNSTILE_SECRET` **[run]** | o código lê `TURNSTILE_SECRET`, não `TURNSTILE_SECRET_KEY`. Renomeie (mesmo valor) |
| ❌ | `TURNSTILE_SITE_KEY` **[run]** | o servidor entrega a chave do site à tela em tempo de execução; `VITE_TURNSTILE_SITE_KEY` não é lida. **Em produção, sem as DUAS, o agendamento e o login por WhatsApp ficam recusados** (configuração perdida não vira "desligado") |
| opcional | `TURNSTILE_DESLIGADO` = `1` **[run]** | só se quiser desligar o "não sou robô" de propósito em produção |
| ❌ | `TURNSTILE_SUPABASE` = `0` **[run]** | só mude para `1` depois de ligar o captcha (Turnstile) no Supabase Auth com o mesmo widget |
| opcional | `TURNSTILE_HOSTNAMES` **[run]** | vazio = usa o domínio de `SITE_ORIGIN` (+ www) |
| ❌ | `CRON_SECRET` **[run]** | sem ela as rotas de cron (cobrança, reconciliação do Pix, lembretes) recusam tudo. Use o MESMO valor do segredo `CRON_SECRET` no Vault do Supabase (32 caracteres ou mais, sem espaço; gere com `openssl rand -hex 32`); a trava `supabase/verificacoes/deploy-rotinas-agendadas.sql` confere o do Vault. **Depois de trocar `CRON_SECRET` ou `BARBER_HOOK_BASE_URL` no Vault**, rode a trava `supabase/verificacoes/deploy-rotinas-agendadas.sql`; se ela falhar, veja qual rotina ela apontou; se for a renovação do Google (ou um segredo), corrija o segredo e rode, como `postgres` no editor SQL do Supabase (a função não é executável por `anon` nem `authenticated`), `select public.brizu_reparar_rotina_renovacao_google();`. Ela devolve `agendada` (tudo certo), `desagendada:<motivo>` (a rotina existia e foi tirada; o motivo diz o que corrigir) ou `sem_rotina:<motivo>` (não havia rotina para tirar; corrija o motivo e rode de novo). As rotinas releem o segredo do Vault a cada execução: valor inválido gravado depois do agendamento quebra a rotina até essa correção (risco R12 do PLANO) |
| ❌ | `STRIPE_ENV` **[run]** | defina SEMPRE (`live` ou `sandbox`). Sem ela o ambiente é deduzido das chaves, e chaves de produção e de teste juntas recusam todos os pagamentos (correção 2b) |
| depois | `HSTS_ENABLED` = `true` **[run]** | só depois de confirmar que o domínio abre apenas em https (redirect de http para https no proxy). Liga o cabeçalho HSTS |
| ❌ | `OTP_HMAC_SECRET` **[run]** | login por código no WhatsApp |
| ❌ | `WOOVI_WEBHOOK_AUTHORIZATION` **[run]** | sem ela o webhook da Woovi é recusado (o Pix pago não ativa sozinho) |
| ❌ | `EVOLUTION_API_URL`, `EVOLUTION_API_KEY` **[run]** | o código lê `EVOLUTION_API_URL` (o seu `SERVER_URL` não é lido) |
| ➖ | `EVOLUTION_WEBHOOK_BASE_URL` **[run]** (opcional) | base que a Evolution usa para chamar o webhook; vazia = origem do site. Só quando a Evolution não alcança a origem pública (no PC: `http://host.docker.internal:3100`; http só para host local ou da rede Docker, fora disso https). Depois de mudar, clique em "Status" no painel do WhatsApp para regravar o webhook |
| ❌ | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` **[run]** | notificações push (você só tem `VAPID_SUBJECT`) |
| ❌ | `WHATSAPP_WEBHOOK_SECRET` **[run]** | webhook do WhatsApp |
| ❌ | `GOOGLE_CALENDAR_WEBHOOK_SECRET` **[run]** | avisos da agenda do Google |
| removida | `CHECKOUT_GATEWAY` | desde 2026-11-27 só Stripe; o código novo não lê a variável. Só a versão ANTIGA a lia: mantenha-a diferente de `woovi` enquanto alguma instância antiga estiver no ar |
| opcional | `PAYMENTS_SANDBOX_WEBHOOK_SECRET` **[run]** | só se usar `STRIPE_ENV=sandbox` |

## 2. Tirar das variáveis do app (o app não usa)

Não são lidas pelo código do site. Deixá-las no contêiner só aumenta o estrago
se o app for invadido. Guarde-as fora do app (no seu cofre ou no próprio painel
de cada serviço):

`GITHUB_TOKEN`, `COOLIFY_API_TOKEN`, `COOLIFY_API_URL`, `CLOUDFLARE_API_TOKEN`,
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `UPTIMEROBOT_API_KEY`,
`QWEN_TOKEN_PLAN_API_KEY`, `OLLAMA_API_KEY`, `DATABASE_URL`,
`DATABASE_ENABLED`, `DATABASE_PROVIDER`, `LOGDEV_PUBLISHABLE_KEY`,
`LOGDEV_SECRET_KEY`, `R2_*` (7 variáveis), `MELHOR_ENVIO_*` (4), `FAL_KEY`,
`META_ACCESS_TOKEN`, `META_APP_ID`, `META_BUSINESS_ID`, `META_CLIENT_TOKEN`,
`META_PHONE_NUMBER`, `META_PHONE_NUMBER_ID`, `META_WABA_ID`, `META_WEBHOOK_URL`,
`STRIPE_PRICE_*` (12) e `STRIPE_PRODUCT_*` (4) — os preços vêm do catálogo do
código —, `VITE_PAYMENTS_CLIENT_TOKEN`, `VITE_TURNSTILE_SITE_KEY`,
`AI_ENABLE_FALLBACKS`, `AI_PRIMARY_PROVIDER`, `AI_TIMEOUT_MS`,
`CACHE_LOCAL_ENABLED`, `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES`.

Observação: `CLOUDFLARE_ZONE_ID` está com o mesmo valor de `CLOUDFLARE_ACCOUNT_ID`.
Normalmente são diferentes; confira no painel da Cloudflare (o app não usa).

## 3. Já está certo (manter)

**[build]** (públicas): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
`VITE_PUBLIC_APP_URL`, `VITE_PUBLIC_SITE_URL`.

**[run]**: `NODE_ENV=production` (só em execução, não como build — no build ela
pode impedir a instalação das dependências de compilação), `SITE_ORIGIN`,
`PUBLIC_APP_URL`, `PUBLIC_SITE_URL`, `PUBLIC_APP_HOST`, `SUPABASE_URL`,
`SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_ENV`,
`STRIPE_LIVE_API_KEY`, `STRIPE_SANDBOX_API_KEY`, `PAYMENTS_LIVE_WEBHOOK_SECRET`,
`STRIPE_CONNECT_WEBHOOK_SECRET`, `WOOVI_APP_ID`, `RESEND_API_KEY`, `EMAIL_FROM`,
`EMAIL_REPLY_TO`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_REDIRECT_URI`, `META_APP_SECRET`, `META_VERIFY_TOKEN`,
`DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`,
`AI_ALLOW_LOVABLE_FALLBACK`, `BLOG_GENERATION_ENABLED`, `BLOG_GENERATION_TIME`,
`BLOG_GENERATION_TIMEZONE`, `BLOG_IMAGE_PROVIDER`, `PLATFORM_FEE_MODE`,
`PLATFORM_FEE_PERCENTAGE`, `PLATFORM_FEE_FIXED_CENTS`, `VAPID_SUBJECT`.

`TRUSTED_IP_HEADER`: deixe **vazio** (o código usa o último salto do
`x-forwarded-for`, que o Traefik do Coolify escreve). Só preencha com
`cf-connecting-ip` se o tráfego passar SEMPRE pela Cloudflare (proxy laranja).

## 4. Atenção no dia do deploy

- **Sem sobrepor versões (migração 20261124001740):** a chave de idempotência das
  rotas /api passou a incluir o usuário (`escopo:usuário:chave`). O código novo
  reconhece as reservas antigas, mas o código ANTIGO não enxerga as novas: se as
  duas versões atenderem ao mesmo tempo, a repetição de um pedido (ex.: reembolso)
  que cair na versão antiga executaria de novo. No Coolify, faça a troca parando
  a versão antiga antes de subir a nova (sem rolling update nem duas réplicas
  durante a troca). Depois que só a versão nova estiver no ar, não há risco.
- `STRIPE_ENV=live`: o checkout passa a cobrar de verdade.
- Antes de ligar o código novo, expirar as sessões de checkout abertas na
  Stripe (risco R7 do PLANO-BRIZU.md).
- Depois da migração, rodar a reconciliação uma vez (rota de cron com
  `CRON_SECRET`) para invalidar QR codes antigos da Woovi.

- **Não remova `WOOVI_APP_ID`** enquanto houver QR antigo marcado para
  invalidação: a loja fica bloqueada nos dois meios até a Woovi confirmar que ele
  não vale mais. Para conferir: `select id, shop_id from pix_charges where invalidar_na_woovi`.
  Liberação manual, só depois de ver no painel da Woovi que o QR não pode mais ser
  pago: `update pix_charges set invalidar_na_woovi = false where id = '<id da linha>'`.

A lista completa e comentada de todas as variáveis está em `.env.example`.
