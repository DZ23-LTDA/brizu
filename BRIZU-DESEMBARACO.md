# Brizu — diagnóstico de emaranhamento (skill untangle-codebase)

Data: 2026-11-25. Etapa: **passos 2 e 3** do método (catálogo + redesenho). **Nenhum código foi alterado
por este diagnóstico.** Estado da evidência: **PARTIAL** — lista completa, correções propostas, nada aplicado.

Pergunta única aplicada ao código inteiro (~150 mil linhas: `src/` 109 mil, migrações 39 mil, testes 22 mil):
**estas peças deveriam mudar juntas?** Fontes: quatro varreduras somente leitura (cobrança; agenda/Sofia/
integrações; telas; banco/testes) e um grafo de imports gerado por script.

## Grafo de imports (script)

- 26 arquivos que nada importa (fora de rotas): 10 componentes `ui/*` sem uso, `admin/caixa-view`,
  `admin/comissoes-view`, `agenda/google-busy-block`, `lib/contracts/*`, `lib/email/index.ts`,
  `customers-core`, `ledger`, `services-core`, `verticals-core`, `sofia.functions`, `sofia-actions`,
  `sofia-audit`, `whatsapp-inbound.functions`, `integrations/lovable/index.ts`.
- Ciclos: `integrations/supabase/client.ts` importa a si mesmo; `router.tsx ↔ routeTree.gen.ts` (normal do
  TanStack).
- Direção invertida: `lib/contracts/ecosystem.contract.ts` (estável) importa `components/ui/BrandIdentity.tsx`
  (tela).
- Tela importando servidor: `components/catalog/barber-catalog.tsx → lib/barber-catalog.server.ts`.

## Correções (cada uma acima dos problemas que resolve), por alavanca

### 1. Um módulo de catálogo de planos (fonte única)
`billing/catalog.ts` derivado de `data/stripe-catalog.ts`: `PlanTier`, um `BillingCycle` só, `planCode`,
`parsePlanCode`, `resolveStripePrice` (id e lookup_key, sem cair calado), duração de cada ciclo, valor sempre
lido de `amountCents`. Apagar `lib/plans.ts` (marcado `@deprecated`).
- `routes/webhook/stripe.ts:33,91,95` tier e ciclo resolvidos por caminhos diferentes (um cai em "starter", o
  outro em "monthly").
- Ciclo em dois vocabulários (`annual` × `yearly`) traduzido à mão em `stripe-checkout.functions.ts:49`,
  `webhook/stripe.ts:96`, `routes/planos.tsx:455`, `quest/billing.server.ts:34`.
- União de ciclos e lista de tiers redigitadas em `woovi-checkout.functions.ts:7-20` (falta `enterprise`),
  `stripe-checkout.functions.ts:8-10`, `quest/billing.server.ts:30-36,426`.
- `lib/plans.ts:39` preço anual derivado por desconto arredondado, em vez de lido do catálogo.
- `quest/billing.server.ts:434` duração do Pix mágica (366/183/31 dias).
- `quest/billing.server.ts:110` supõe que `stripe_subscriptions.price_id` é lookup_key; o webhook grava `price.id`.
- **Já corrigido neste lote:** `quest/billing.server.ts:50,64` intervalos trocados (mensal "sixMonth",
  semestral "month").

### 2. Um serviço único de checkout e uma fábrica `getStripe()`
- Dois checkouts com regras diferentes: `stripe-checkout.functions.ts:49-72` (allow-list, confere valor) ×
  `quest/billing.server.ts:160-163` (lookup_keys sem conferir).
- Posse da loja checada de três jeitos (`is_shop_primary_owner`, `assertShopOwner`, `owner_id !== userId`).
- Escolha de ambiente/chave Stripe copiada em `stripe-checkout.functions.ts:34`, `quest/billing.server.ts:73`
  e `quest/payments.server.ts:145` (outra precedência e `apiVersion` redigitado).
- `SITE_ORIGIN ?? "https://brizu.com.br"` repetido 4×; `SITE_URL` fixo em `blog.index.tsx:10`,
  `blog.$slug.tsx:19`.

### 3. Uma tabela única de estados de assinatura e de agendamento
- Status Stripe/Woovi mapeado em `webhook/stripe.ts:213`, `quest/billing.server.ts:80,258,492`; SQL aceita
  `canceled` e `cancelled` porque o TS usa as duas grafias.
- `billing-override.functions.ts:98` grava `trialing`, que o banco não libera (override "trial" sem efeito).
- Status que ocupam horário: lista negativa (`availability.server.ts:178`, `feriados.functions.ts:126`,
  `sofia-barber.server.ts:352`), positiva (`sofia-actions.functions.ts:44`, `barber-reminders.ts:98,133,193`,
  `api/sofia/chat.ts:1519`) e uma terceira (`google-calendar.server.ts:735` conta `no_show`), sem contrato com
  o SQL do schema inicial.

### 4. Comandos únicos de agendamento (`book`/`cancel`/`reschedule`) e um só motor de horários
Um módulo `appointments` envolve as RPCs (usando `parseBookRpcResponse`) e dispara Google/outbox/n8n num lugar
só; `computeShopAvailability` passa a ser o único gerador de sugestões.
- Horários livres calculados em 3 lugares: `availability.server.ts:116` (oficial),
  `realtime/booking-core.server.ts:256` e `realtime/whatsapp-booking.server.ts:252` (ignoram expediente e
  feriados).
- O prompt da Sofia monta a agenda à parte (`sofia-barber.server.ts:342-358`) sem holds nem bloqueios do Google.
- RPCs de agendamento chamadas de 15 pontos, inclusive telas (`components/agenda/week-view.tsx:102`,
  `components/app/appointment-actions.tsx:171,276`), cada um desembrulhando a resposta do seu jeito.
- Efeitos pós-escrita dependem de quem chama: a Sofia sincroniza o Google, o admin sincroniza pelo navegador,
  o cancelamento pelo link (`agenda-v2.functions.ts:341`) não sincroniza.
- Seis `syncAppointmentToGoogle(...).catch(() => {})` nas telas (`admin/agenda.tsx:246,250`,
  `agenda/quick-booking-dialog.tsx:203,217,230`, `agenda/week-view.tsx:127`).
- Duas Sofias com ferramentas de agenda paralelas: `sofia-barber.server.ts` (1.687 linhas) e
  `routes/api/sofia/chat.ts` (1.828 linhas).
- A Sofia usa o `sofia_audit_log` como estado (`sofia-barber.server.ts:614-659`).

### 5. Um relógio da loja (`shop-clock`): fuso, dia local e formatação
- Fuso vindo de 4 fontes (`shops.timezone`, `datetime.ts:14`, `business-hours.ts:17` com `-03:00` fixo, e o
  literal `America/Sao_Paulo` em ~20 lugares).
- "Hoje na loja" calculado pelo truque `toLocaleString` + `toISOString` em `sofia-barber.server.ts:105` e
  `api/sofia/chat.ts:1678` (só funciona se o servidor rodar em UTC).
- `lib/format.ts:6-17` formata data/hora **sem fuso** (bug real fora de UTC).
- Regra "dia aberto" copiada 4× (`availability.server.ts:203,267`, `business-hours.ts:37,55`,
  `dias-fechados.functions.ts:36`); `shops.business_hours` (jsonb) ainda gravado como 2ª fonte do expediente.

### 6. Formatação e contatos num lugar só (`lib/format.ts` + `lib/phone.ts` + `lib/brand.ts`)
- Moeda em centavos recriada em 11 telas (3 delas com `toFixed(2)`, sem milhar).
- Telefone normalizado de 7 formas; `evolution.functions.ts:167` descarta `@lid` enquanto
  `evolution-message-parse.ts:25` resolve; links `wa.me` montados à mão (`human-alert-center.tsx:567`,
  `platform.customer-success.tsx:57`).
- Distância formatada 2× (`barber-catalog.tsx:31`, `geo.ts:17`).
- Marca do blog `"DZ23_BARBER"` solta em 7 arquivos (existe `PUBLIC_BLOG_BRAND`); `contato@brizu.com.br` em 7.
- Chaves de armazenamento soltas (`sem-acesso.tsx:59` repete a do login; `__root.tsx:225` repete a do tema,
  com `catch {}` vazio).

### 7. Uma camada de leitura por domínio para as telas
`lib/shop/*.functions.ts` + hook `useActiveShop()`.
- 67 telas fazem `supabase.from(...)` direto (`appointments` 19×, `shops` 17×, `clients` 15×).
- O ritual `useAuth + useUserContexts + useCurrentShop` repetido em 44 arquivos; caminho "legacy fallback"
  de `use-current-shop.ts:84` nunca usado.
- Filtro `business_type = "barbearia"` repetido em 6 lugares (existe `CURRENT_VERTICAL.businessTypes`).
- `agendar.$shopSlug.tsx` busca a loja por dois caminhos (server fn + view direto).
- Páginas de pagamento duplicadas (`checkout.return.tsx`, `app/pagamento.sucesso.tsx`).
- Duas centrais de aviso de atendimento humano (`notification-center.tsx`, `human-alert-center.tsx`) montadas
  juntas → dois avisos para o mesmo pedido.
- Server functions em arquivos `.server.ts` importados por telas (quebra a convenção `*.functions.ts`).

### 8. Uma página de marketplace por cidade/UF
- `buscar.$uf.$cidade.tsx`, `sou-cliente.$cidade.tsx`, `sou-cliente.uf.$uf.tsx` com loader, head e JSX iguais.
- Duas buscas com cards diferentes (`components/catalog/barber-catalog.tsx` × `ShopCard`).
- Rotas legadas de redirecionamento com regras diferentes (`buscar*`, `barbearia.$slug`, `esteticas`, `saloes`).

### 9. Banco aplicado no CI e tipos gerados (contratos testados contra o que vale)
- `tests/support/schema-brizu.ts:40-55` lê só o schema inicial: 12 funções recriadas depois são testadas na
  versão MORTA (ex.: `shop_ready_for_bookings`, `brizu_plano_acesso`, `redeem_pre_registration_claim`).
- `src/integrations/supabase/types.ts` sem ~46 objetos novos → 418 `as never` em 86 arquivos.
- `tests/unit/db-rpcs-existem.test.ts` com ~380 nomes digitados à mão.
- 21 verificações em `supabase/verificacoes/` e `tests/sql/*` que nenhum CI executa; `test:db-contracts` fora
  do `ci.yml`.
- `tests/integration/ensure-shop-defaults.test.ts:22` pulado em silêncio no CI sem as variáveis.

### 10. Prazos de cobrança com fonte única (TS × SQL)
- Carência `interval '3 days'` (migração 001350) × `CARENCIA_DIAS`; teste grátis `interval '7 days'` × `TRIAL_DAYS`,
  "sincronizados" por regex sobre o texto da migração (`trial.test.ts:12-22`).
- Acesso por plano escrito em 3 lugares que se contradizem (`lib/plans.ts:44`, `data/planos.ts:53`,
  `entitlements.ts:76` × `plan_entitlements` no banco).

### 11. Testes de comportamento e mock único do Supabase
- 52 de 165 arquivos de teste leem código/migração e conferem TEXTO (maiores: `carencia-lembretes` 62
  asserções, `configurar-loja` 58, `whatsapp-human-operations` 52, `barber-catalog-contract` 47).
- 41 arquivos mockam o Supabase cada um do seu jeito; só 5 usam `tests/setup/supabase-mock.ts`.
- Esperas fixas: `evolution-webhook-async.test.ts:104` (5 s), 67 `waitForTimeout` em `e2e/*.mjs`.

### 12. Poda do que não tem razão para mudar
- `routes/b.$shopSlug.tsx`: 987 linhas mortas atrás de um redirect + 6 componentes `shop/*` só dele.
- Componentes órfãos (`google-busy-block`, `caixa-view`, `comissoes-view`, `cliente-app-view`), logos
  `DZ23Beleza*`, chaves `selected_plan/cycle/shop_id` lidas e nunca gravadas.
- `lib/realtime/`: `cancel-reschedule`, `google-calendar-hardening` (2ª sincronização do Google),
  `correlation-middleware`, `offline-reconnect` sem uso em produção; `ai-gateway.server.ts`; stub
  `dispatchPushToUser`; campo `hoursSource` sempre "configured".
- Código morto de cobrança: `tierHasFeature`, `getConsolidatedSubscription`, `hasFeature`, `featureLimit`,
  `canWrite`, `formatBRLCents`.
- Schema: 47 objetos `dz23_*`, 9 `beauty_*`, 1 `cx22_*` e ~34 tabelas sem uso no app (confirmar cron/gatilho
  antes); `supabase/migrations-legado/` (312 arquivos); `e2e/*.mjs` fora do Playwright e do CI.

## Casos especiais que ficam (o sistema precisa deles)
- `retries: 0` no envio imediato (`appointment-delivery.server.ts:73`) — correto, só precisa ficar explícito.
- Retry com espera no gateway de pagamento (`quest/payments.server.ts:201,243`) — rede externa.
- A reconferência do webhook depois de rebaixar (`webhook/stripe.ts`) — corrida real com a Stripe.

## Bugs reais achados no caminho (corrigir mesmo sem o refactor)
1. `quest/billing.server.ts:50,64` intervalos trocados — **corrigido** (teste `tests/unit/planos-intervalos.test.ts`).
2. `quest/billing.server.ts:429` Pix pago com `plan_code` inválido: cobrança marcada como paga, plano não ativado,
   só um log.
3. `lib/format.ts:6-17` datas sem fuso.
4. `quest/booking-guard.server.ts:61` falha do Google tratada como "horário livre".
5. Avisos de atendimento humano duplicados (duas centrais).
6. `evolution.functions.ts:167` descarta remetentes `@lid`.

## Ordem sugerida de aplicação
9 (rede de segurança: banco no CI + tipos) → 1 → 3 → 10 → 4 → 5 → 6 → 7 → 8 → 11 → 12.
Cada correção vira um commit local rastreável a estes itens, com CI + Codex + Qwen.

## Aplicado — lote B4a (2026-11-26): bugs reais

| Bug | Situação | Evidência |
|---|---|---|
| 1. intervalos trocados | já corrigido antes | `tests/unit/planos-intervalos.test.ts` |
| 2. Pix com plan_code inválido | já corrigido no B1 | `quest/billing.server.ts` → `plano_invalido_manual` |
| 3. datas sem fuso | corrigido | `format.ts` no fuso da plataforma; `tests/unit/format-fuso.test.ts` |
| 4. Google com falha = livre | corrigido | erro de leitura dos bloqueios recusa (`check_failed`); `tests/unit/booking-guard.test.ts` |
| 5. aviso humano duplicado | corrigido | toast só na HumanAlertCenter; `tests/dom/notification-center-sem-toast-duplicado.test.tsx` |
| 6. `@lid` descartado | corrigido | parser único de telefone (mensagem e contato); `tests/unit/evolution-message-parse.test.ts` |

Achados das auditorias tratados no mesmo lote:
- WhatsApp: instante do pedido no fuso da loja (`shops.timezone`, o mesmo do motor de horários), mensagens no fuso da loja, falha temporária sem expor código interno, "qualquer profissional" com conferência falha = falha temporária.
- Sincronização retroativa: erro ao ler conversas não vira sucesso; contagens de não importadas (limite, sem id, sem telefone, sem conversa) e aviso de parcial na tela; `tests/unit/evolution-sync-history.test.ts`.
- Idempotência da reserva: `check_idempotency` com erro recusa; falha do `save_idempotency` vai para o log. A chave já é gravada na MESMA transação da reserva por `book_appointment_guest` (advisory lock + `idempotency_keys` FOR UPDATE + INSERT), conferido em `pg_get_functiondef`; assinatura de `save_idempotency` (6 argumentos, inclusive `p_request_hash`) conferida e chamada real executada no Postgres local.
- Fuso único: migração `20261124001480` (gatilho que recusa fuso novo fora de America/Sao_Paulo + CHECK validado quando não há divergência; com divergência, WARNING e conciliação no deploy, risco R9). Nenhum código, seed ou script grava `shops.timezone`.
- Correção 12 (parcial): removido `src/lib/realtime/cancel-reschedule.server.ts`, código morto — `grep` em `src`, `scripts` e `e2e` sem nenhum import; `tsc` e `vite build` passam sem ele.

Ficam para as próximas fatias: correção 4 (comandos únicos de agendamento: "qualquer profissional" que tenta o próximo quando o primeiro está ocupado), correção 5 (fuso por loja nas telas) e paginação da sincronização retroativa acima de 1000 mensagens.
