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
- Correção 8 — os dois cards de loja (`components/catalog/barber-catalog.tsx` × `ShopCard`) ficam separados: (1) são duas funções com fontes de dados diferentes (catálogo com pré-cadastro e reivindicação × marketplace com nota e destaque); (2) `shop-card.tsx` é compartilhado byte a byte com o repositório Beleza.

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

## Aplicado — lote C4a (2026-11-26): correção 4, parte 1 — "qualquer profissional" no WhatsApp

- Tenta os profissionais ATIVOS do serviço um por vez, em ordem estável (`professional_id`), lidos em páginas de 50, até reservar, acabar a lista ou estourar o prazo de 20 s do pedido. Passam ao próximo: `slot_taken`, `google_busy`, `blocked`, e `book_failed` com `check_failed`, `professional_busy_google_calendar`, `professional_required` ou `professional_service_mismatch`. Fora do expediente da LOJA (`outside_business_hours`, de `business_hours.shop_id`) encerra a busca.
- Precedência no fim, sem reserva: chave já usada por outra entrega do mesmo pedido (reconhece a reserva da conversa) > falha temporária (algum `check_failed` ou prazo esgotado) > ninguém livre.
- Tentativas intermediárias não calculam sugestões de horário (`semSugestoes`).
- **Prova na RPC real** `book_appointment_guest` (Postgres local, transação desfeita; roteiro no scratchpad da sessão, `prova-chave.sql`): com a mesma chave K, (1) Júlia ocupada -> `slot_taken`; (2) a chave NÃO foi gravada; (3) Ana Paula -> reservou; (4) a chave foi gravada; (5) Júlia de novo -> `idempotency_key_reused`, sem reservar; (6) Ana de novo -> devolve a reserva gravada; (7) uma única reserva criada.
- Testes: `tests/unit/whatsapp-qualquer-integracao.test.ts` (createBooking e parser reais) e `tests/unit/whatsapp-booking-emissao-unica.test.ts`.
- Paginação por cursor (`professional_id > último lido`, não offset): mudança na lista entre páginas não pula ninguém; conferido no PostgREST local (junção com `professionals!inner(active)` + `gt` + `order` + `limit`). O prazo de 20 s é conferido antes de cada página e de cada tentativa.
- Correção 4b (aplicada no mesmo lote): prazo com corte garantido. Cada leitura de página e cada tentativa roda com o tempo que resta dos 20 s (`comPrazo`: corrida + AbortController). O sinal chega à guarda do Google (`fetch` com `signal` e consulta aos bloqueios com `abortSignal`) e às RPCs (`check_idempotency`, `book_appointment_*`). Prazo esgotado sem reserva = falha temporária, também para profissional específico; se a RPC abortada tiver gravado mesmo assim, o retry recebe a mesma reserva pela chave. Conferido no Supabase local: RPC com sinal abortado devolve `AbortError`. Teste: RPC pendurada é cortada em ~50 ms (prazo de teste), sinal abortado, sem tentar outros profissionais.
- A mesma prova repetida na RPC que o fluxo de fato chama, `book_appointment_whatsapp` (roteiro versionado em `scripts/provas/prova-chave-whatsapp.sql`; a da guest em `scripts/provas/prova-chave.sql`; rodar com `psql -f` no Postgres local, tudo em transação desfeita): resultados idênticos nos 7 passos (`slot_taken`; chave não gravada; reservou; chave gravada; `idempotency_key_reused`; resposta gravada; 1 reserva). No `booking-core`, `check_idempotency` só lê e `save_idempotency` roda apenas depois de uma reserva bem-sucedida (`booking-core.server.ts`, passo 6).
- O sinal também chega à leitura das páginas de profissionais, a `findNextAvailableSlots` (que para ao abortar) e à leitura e renovação do token do Google (`getCalendarTokenRow` com `abortSignal`; refresh com `AbortSignal.any` entre os 10 s próprios e o prazo de quem chama). Com o prazo esgotado, a checagem durável da conversa confirma uma reserva gravada no limite do prazo, em vez de pedir nova tentativa. Testes: leitura da lista pendurada (sinal entregue e abortado) e reserva gravada no limite (confirma).
- Prazo total na entrada: `executeWhatsAppBooking` envolve o fluxo inteiro num corte de 25 s (`limites.totalMs`; 20 s para tentativas contados desde a entrada + folga para confirmar). O sinal do corte chega às consultas de pré-verificação (fuso da loja, `check_idempotency` da repetição, situação da reserva) e à checagem durável. A guarda devolve `check_failed` (não "livre") quando a consulta ao Google foi abortada pelo prazo. Testes: fuso da loja pendurado -> corte total, falha temporária, nenhuma reserva; guarda com Google abortado -> `check_failed`.
- Sinais compostos: o corte total (sinal-pai) também aborta a leitura de página e a tentativa em voo (`comPrazo` com `pai`). Reserva gravada pela RPC depois do corte (estado ambíguo) é reconciliada de forma determinística: o reenvio do cliente usa a mesma chave e a checagem durável/`book_appointment_*` devolvem a reserva gravada, sem criar outra. Teste: RPC grava e responde 150 ms depois do corte de 80 ms -> 1ª resposta é falha temporária; o reenvio confirma a mesma reserva.
- O sinal do corte total também chega à gravação do pedido no histórico (`WHATSAPP_BOOKING_REQUESTED`) e ao reparo do marcador de origem (`registrarOrigemWhatsApp`: leitura, consulta da reserva e gravação).
- Rodadas 15–16 (Codex e Qwen): prazo único desde a entrada da rota (`executeWhatsAppBooking(…, { inicio })`): tentativas até 20 s, fluxo até 22 s e 3 s finais para a **conferência depois do corte** — com sinal próprio, confere a cada 0,5 s se uma reserva em voo gravou (reserva e marcador na mesma transação) e confirma; senão, falha temporária. Leitura da duração do serviço dentro do mesmo orçamento; erro do banco = 503, só ausência da linha = 404; `internal_error` do fluxo = 503 (o conector reenvia), recusa do pedido = 400. `save_idempotency` roda com orçamento próprio de 10 s, fora do sinal do pedido (gravação redundante: a RPC já gravou a chave). Guarda do Google: abortado em qualquer ponto da consulta ao vivo = `check_failed`. Teto de tentativas por pedido segue só por tempo (decisão anterior: paginação exaustiva com prazo).
- Rodadas 17–19: a saída por prazo das tentativas usa a mesma conferência depois do corte (com novas checagens, abortada pelo corte total, que assume); a conferência nunca passa do prazo total; o relógio do prazo começa na primeira linha da rota (`performance.now`, monotônico) e a leitura da duração só usa o que resta. Falha temporária: só erro transitório do banco (sem código, 08/40/53/57/58, 55P03) ou resposta vazia; erro permanente (22, 23, 42501, P0001) é recusa. Roteiros `scripts/provas/prova-chave*.sql` com asserção (falham se um dos 7 passos mudar). `professional_services` tem PK (profissional, serviço): a página de candidatos não repete profissional.
- Rodada 20: recusa definitiva da LOJA (`outside_business_hours` vem de `business_hours` da loja em `dz23_validate_public_booking`; vale para todos) prevalece sobre a conferência falha de um profissional anterior; sem nenhuma reserva enviada, o corte não espera conferência; teste de erro transitório do Postgres no "qualquer" (= falha temporária, não lotação).
- Rodada 21: o corpo HTTP também é lido dentro do prazo total (corpo lento/incompleto = 503); erro permanente na leitura do serviço = 400 (`erroTransitorio` por código); `client_create_failed` volta a ser recusa (pode ser dado do cliente); roteiros de prova herméticos (a própria prova ocupa a Júlia num dia útil futuro, com `\set ON_ERROR_STOP on`). Lição: sem a barra, `set ON_ERROR_STOP on` vira SQL e engole o `begin;` seguinte — o roteiro roda sem transação e grava; os dados gravados assim no banco local foram apagados.
- Rodada 22: o corpo é lido por stream e CANCELADO no corte (`lerCorpoComPrazo`; teto de 16 KB); o corte total só confere a reserva se alguma chegou a ser enviada à RPC (marca de envio real, não intenção); roteiros de prova só rodam com `-v prova_local=1` (guarda explícita).
- Rodada 23: recusa da LOJA/pedido por lista positiva de códigos (`RECUSA_DA_LOJA`, de `dz23_validate_public_booking` e das RPCs); corpo com sub-orçamento de até 5 s; provas exigem `-v prova_local=1` E a marca de banco `app.ambiente = local` (só o banco local tem; produção recusa antes de tocar em dado). Política mantida: busca do "qualquer" limitada por tempo (sem teto de tentativas) — um teto faria perder profissional livre além dele; lojas de beleza raramente passam de dezenas de profissionais.
- Rodada 24: `save_idempotency` só roda para `book_appointment_admin` (a única RPC que não grava a chave); guest e WhatsApp gravam a chave na transação da reserva, então nada mais espera depois dela, fora do prazo. Guarda das provas lida do catálogo `pg_db_role_setting` (marca por ALTER DATABASE): SET/PGOPTIONS na sessão não a forjam (verificado: sem a marca, recusa mesmo com PGOPTIONS).

## Aplicado — lote C5 (2026-11-27): correção 5 — relógio da loja e expediente com fonte única

- **Relógio da loja** (`src/lib/shop-clock.ts`): `hojeNaLoja`, `diaNaLoja`, `diaDaSemana`, `somarDias`, `horaNaLoja`, `instanteNaLoja`, `dataValida` — por `Intl.formatToParts` e aritmética de calendário em UTC, sem depender do fuso do processo. Substitui o truque `toLocaleString` + `toISOString` (Sofia, chat), o `-03:00` fixo (business-hours), o `new Date().toISOString().slice(0, 10)` (Agenda, bloqueios, pacotes, cobranças, painéis da Sofia, CSV) e os literais `America/Sao_Paulo` (agora `DEFAULT_TZ`). A Agenda abre no dia da loja e consulta o dia inteiro da loja (antes, depois das 21h de Brasília, abria no dia seguinte).
- **Expediente com fonte única**: a tabela `business_hours` é a fonte; `shops.business_hours` (página pública, SEO, busca) é espelho. O gatilho do schema inicial já recalculava o espelho; a migração `20261124001490` fecha o outro lado (gatilho BEFORE em `shops` que sempre deriva o JSON da tabela; gravação direta é ignorada), recalcula a loja antiga e a nova quando uma linha muda de loja, materializa por dia o expediente que só existia no JSON (hora válida e `closed` booleano) e verifica zero divergências.
- **Tela Configurações**: deixou de gravar o JSON e de apagar o expediente (antes, salvar qualquer campo fazia DELETE + INSERT com o horário velho do JSON e zerava o intervalo). Grava só os dias mexidos, numa RPC transacional `salvar_expediente_cas` (compare-and-swap por minuto; qualquer conflito desfaz tudo e diz quais dias mudaram em outra tela). Verificado na tela local: conflito real mostra o aviso e o banco fica intacto; salvar o Instagram não toca no expediente.
- **Regra única de dia aberto**: `diaTemExpediente` (motor de horários, grade da Agenda, dias fechados). O motor de horários com data inválida devolve vazio com `invalid_date` antes de qualquer cálculo.
- **Provas**: `scripts/provas/prova-expediente-espelho.sql` (7 passos: gravação direta ignorada, tabela reflete, troca de loja, zero divergentes, tudo-ou-nada da RPC, segundos na tabela, entradas inválidas). Guarda: `-v prova_local=1` e marca de banco `app.ambiente=local` lida do catálogo (só o banco local tem).
- Visão de Dia da Agenda: posição na grade e bloqueios do dia contados no relógio da loja; painel da Sofia agrupa por dia da loja.
- Fica para depois: a visão de Semana da Agenda ainda posiciona pelo calendário do navegador (correto para quem está no fuso da loja, o caso de toda loja hoje).

## Aplicado — correção 8 (2026-11-30): uma página de marketplace por cidade/UF

- **Páginas de lugar com fonte única**: `src/lib/marketplace/lugar.ts` (tipo `Lugar` = uf-cidade | cidade | uf; `carregarLugar`, `textosDoLugar`, `headDoLugar`) e `src/components/marketplace/pagina-de-lugar.tsx` (`PaginaDeLugar`). As três rotas (`buscar.$uf.$cidade.tsx`, `sou-cliente.$cidade.tsx`, `sou-cliente.uf.$uf.tsx`) ficaram finas: só dizem qual lugar é. Chaves de cache, títulos, descrições, canonical, JSON-LD, trilha "voltar", travas de cidade/UF e o `noindex` de `/sou-cliente/:cidade` continuam iguais.
- **Redirecionamentos legados numa tabela**: `src/lib/marketplace/redirecionamentos-legados.ts` (`REDIRECIONAMENTOS_LEGADOS`); `buscar.index.tsx`, `barbearia.$slug.tsx`, `esteticas.tsx` e `saloes.tsx` só chamam a entrada. Teste: `tests/unit/redirecionamentos-legados.test.ts` (destino, parâmetros, busca e status de cada um; e que nenhuma rota tem `redirect(` próprio).
- **Pendente (sem mudar nada agora)**: status diferentes entre os redirecionamentos — 301 em `/buscar/` e `/barbearia/:slug` × padrão do router 307 em `/esteticas` e `/saloes`. Mantido exatamente como estava; torná-los 301 é decisão separada.
- **Cards fora do lote**: ver "Casos especiais que ficam".
- **Provas**: retrato antes/depois de 19 URLs (status, Location, title, description, canonical, robots, h1, JSON-LD, links das lojas, voltar): 190 campos, 0 diferenças. CI no contêiner com flock: tsc 0 erros, eslint 0, vitest 14 arquivos/99 testes. Tela conferida em 390 px e desktop, nos dois temas.
- **Auditorias**: Codex adversarial aprovou sem achados; Qwen `--adversarial` aprovou sem bloqueio (nota `DZ23-Memoria/60-auditorias/2026-11-30-092056-848-0dbfad-brizu-qwen-adversarial.md`); os dois achados médios do Qwen não se confirmam (o formato de `redirect()` é o da versão instalada, com os testes passando; o `<title>` não mudou no retrato).

## Aplicado — correção 6, parte de marca e chaves (2026-11-30, commit f810deb)

- **Marca do blog num lugar só**: `"DZ23_BARBER"` repetido em blog, RSS, os dois sitemaps e o admin do blog passa a vir de `PUBLIC_BLOG_BRAND` (`src/lib/contracts/blog.contract.ts`). Valor efetivo igual ao gravado no banco (troca mecânica).
- **Chave do "lembrar e-mail"**: `CHAVE_LEMBRAR_EMAIL` (`src/lib/chaves-locais.ts`) no login e na tela sem-acesso; valor salvo inalterado.
- **Fica de propósito**: o literal em `src/lib/quest/payments.server.ts` (metadados de conta na Stripe, que é compartilhada com outros sites).
- **Provas**: eslint e tsc limpos; vitest 2164 ok. Codex adversarial e Qwen aprovaram.

## Aplicado — correção 10, parte do acesso por plano (2026-11-30, commit 69c52c5)

- **Página de preços = banco**: decisão da dona (2026-11-24): todo plano pago tem todas as funções; muda só a quantidade de profissionais. Os cards e a tabela "Compare os Planos" diziam o contrário. Agora `FUNCOES_DE_TODO_PLANO` é igual nos 4 planos; cada promessa aponta para as chaves de `plan_entitlements` (`FUNCOES_DA_PROMESSA`, tipada por `FeatureKey`); `FUNCOES_NAO_ANUNCIADAS` diz, com motivo, o que o banco libera mas a página não vende (app do cliente, clube, multi-unidades, API, cupons, pacotes, Google Agenda: ainda não conferidos na tela para venda); a tabela vem de `COMPARACAO_DE_PLANOS`, derivada de `PLANS`.
- **Teste** `tests/unit/planos-mesmas-funcoes.test.ts`: lê o COPY de `plan_entitlements` falhando fechado (um bloco, terminador, colunas pelo cabeçalho, sem duplicata), confere funções e limites (1/5/15/sem limite) nos dois ramos, cobertura reversa, a tabela, termos proibidos nos textos, e falha se qualquer migração (inclusive o resto do schema inicial) gravar em `plan_entitlements`.
- **Limite conhecido**: edição manual do super_admin no banco (RLS permite só a ele) não é vista pelo teste estático.
- **Pendente (fora desta correção)**: o FAQ da página promete boleto, parcelamento em 12x e migração de dados só a partir do Pro — nada disso foi conferido.
- **Prazos (TS × SQL)**: já travados por `tests/unit/prazos-cobranca-banco.test.ts` (commit 0fda2de: carência, reivindicações e padrão de `trial_ends_at` pela definição vigente); faltava o override de teste grátis do painel (`brizu_criar_override`), travado no commit c871bc6 (ramo isolado, uma só atribuição, `coalesce(_expires_at, now() + TRIAL_DAYS)`). Correção 10 concluída.
- **Provas**: 8 testes ok, tsc e eslint limpos; tela em 390 px e desktop, contraste AA nos dois temas (texto 6,3 a 15,8; ícone 5,4 a 7,8). Codex adversarial: 5 rodadas, a última aprovada sem achados (o alto da tabela comparativa foi corrigido). Qwen adversarial: 3 rodadas, aprovado, achados médios aplicados (notas em `DZ23-Memoria/60-auditorias/2026-11-30-*-brizu-qwen-adversarial.md`).

## Aplicado — correção 12 (código) (2026-11-30)

A parte de schema (objetos `dz23_*`/`beauty_*`/`cx22_*`, tabelas sem uso) e `supabase/migrations-legado/` ficam fora: apagar do banco passa antes por conferir cron e gatilho, com o orquestrador.

- **Já feito antes**: C12a (3bf9b39) — `b.$shopSlug.tsx` reduzido ao redirect e os componentes `shop/*` só dele, `google-busy-block`, `caixa-view`, `comissoes-view`, `cliente-app-view`, `ai-gateway.server.ts`, `correlation-middleware`. C12b (635680d) — `getConsolidatedSubscription`, `canWrite`, `hasFeature`, `featureLimit` e as chaves `selected_plan/cycle/shop_id`. `tierHasFeature` saiu na C1 (be2a98e). `cancel-reschedule` já não existia.
- **C12c (83d779e)**: `/b/:slug` usa a tabela única (`REDIRECIONAMENTOS_LEGADOS.perfilCurto`), mesmo 301 para `/:slug`, com teste; saem `DZ23BelezaLogo`/`DZ23BelezaWordmark`, `ecosystem.contract.ts` (o índice de contratos não o exportava) e `public/brand/dz23-beleza-logo.webp`. Os testes `link-curto` e `barber-catalog-contract` passam a conferir a tabela (o de `link-curto` quebrou na C8 e só aparece na suíte completa).
- **C12d (731757b)**: saem `lib/realtime/google-calendar-hardening.server.ts` e `offline-reconnect.server.ts` (só testes os importavam) e os testes deles. A privacidade do Google vale na gravação viva (`reconcileCalendarEvents`), testada em `tests/integration/google-sync.test.ts` (título fixo; agora também sem `summary`/`description`/`location`). Saem o stub `dispatchPushToUser`, `buildPushPayload`, `PushNotificationPayload` e `getActiveTokenCount`; fica o registro de tokens, com a regra de privacidade para o envio futuro.
- **C12e**: sai o campo `hoursSource` (sempre `"configured"`, ninguém lia), também do resultado da ferramenta de horários da Sofia (`hours_source`).
- **Fica (caso especial)**: `formatBRLCents` em `src/data/stripe-catalog.ts` — o arquivo é byte a byte igual ao do repositório Beleza.
- **Nota para a parte de schema**: `calendar_busy_blocks` não tem mais quem grave no código (o gravador era o módulo apagado); só é lida em `availability.server.ts` e `quest/booking-guard.server.ts`.
- **Provas**: git grep de cada símbolo em `src`, `scripts`, `e2e`, `tests`, `public`, `supabase` = 0 (a pasta `supabase/functions` não existe; o grep pega `import("...")` também), listado em cada commit. CI no contêiner com flock: tsc 0; eslint sem erro nos arquivos da correção (os erros restantes são de arquivos de outras sessões); vitest completo 2189 passando — as 3 falhas são de `origem-do-site.test.ts` e `payments-authz.test.ts`, trabalho em andamento de outra sessão; `NITRO_PRESET=node-server vite build` passou. No app: `/b/studio-bela-forma` 301 → `/studio-bela-forma` (200, com `#avaliar`); `/barbearia/...` 301; `/esteticas` e `/saloes` 307; tela de horários do agendamento mostra os horários do dia.
- **Auditorias**: Codex adversarial aprovou sem achados; Qwen `--adversarial` aprovou (1ª rodada bloqueou só por não receber o binário apagado; 2ª rodada sem bloqueio, nota `DZ23-Memoria/60-auditorias/2026-11-30-103242-661-becba5-brizu-qwen-adversarial.md`). Os médios do Qwen pediam provas de ausência de chamador; estão no grep acima.

## Aplicado — correção 2, parte a: origem do site (2026-11-30, commit e5ba123)

- **Regra única**: SEO (canonical, og:url, sitemaps, RSS, llms) usa sempre `MARCA.origem` (`siteOrigin()` devolve a marca; `head()` roda nos dois lados). URL operacional (retorno do Checkout, Connect, cobrança, lembretes, link de avaliação, webhook da Evolution) usa `origemDoSite()` (`src/lib/origem-do-site.ts`): `PUBLIC_SITE_URL` → `SITE_ORIGIN` → `PUBLIC_APP_URL` → `PUBLIC_APP_HOST`; só https (http só em localhost); recusa host de um rótulo e preview do Lovable; avisa divergência; **falha fechado** (lança) se há variável configurada e nenhuma válida; nada configurado = marca.
- **Achado no caminho**: o link de avaliação (`review-requests.ts`) era montado com `PUBLIC_APP_HOST` cru; o webhook da Evolution priorizava `PUBLIC_APP_URL` sozinho e, no fallback, reabria o preview do Lovable.
- **Ficam de fora (listas de hosts aceitos, com regra própria)**: Turnstile, passkeys, Google Agenda, templates de e-mail, consentimento, canonical-host, PWA, `__root`. O teste `origem-do-site.test.ts` trava a contagem exata do domínio por arquivo: nova ocorrência à mão quebra.
- **Premissas**: app servido na raiz do domínio; no deploy as quatro variáveis valem o mesmo; preview do Lovable precisa de `PUBLIC_SITE_URL` válido.
- **Provas**: 40 arquivos / 637 testes afetados ok; eslint limpo; tsc sem erro nos arquivos do lote. Codex adversarial: 5 rodadas, as duas últimas aprovadas sem achados. Qwen adversarial: 4 rodadas, a última numa worktree só com este lote (o diff da árvore passava de 200 KB por outras sessões), aprovada sem bloqueio.
- **Falta da correção 2**: (b) feita, ver abaixo; (c) checkout único (allow-list e conferência de valor) e posse da loja checada de um jeito só.

## Aplicado — correção 2, parte b: uma regra só para a chave e o ambiente da Stripe (2026-11-30, commit 47ea59a)

- **Uma fábrica**: `createStripeClient(env)` + `chaveDaStripe(env)` + `ambienteStripe()` em `src/lib/stripe.server.ts`, com a versão da API num lugar só. Checkout, webhook, Connect, cobrança do cliente final, estorno, varredura e cobrança por falta usam a mesma regra; o payload nunca escolhe o ambiente. O gateway Stripe da Lovable saiu (era ligado pela simples presença de `LOVABLE_API_KEY`, que é a chave da IA).
- **Códigos estáveis**: `STRIPE_NOT_CONFIGURED` = só "nenhuma chave". `STRIPE_ENV_INVALID` (valor inválido, ou chaves live e test sem `STRIPE_ENV`), `STRIPE_KEY_INVALID` (qualquer variável preenchida que não seja `sk_`/`rk_`), `STRIPE_KEY_ENV_MISMATCH` (chave de outro ambiente, inclusive só na variável do outro), `STRIPE_KEY_CONFLICT` (chave do ambiente ≠ `STRIPE_SECRET_KEY`).
- **Regra de dinheiro**: só a ausência de chave vira "indisponível". Configuração errada e credencial recusada (401/403) são erro real: o checkout responde 500 `CONFIG_INVALID`; portal, Pix Automático e cobrança por falta lançam erro; a cobrança do cliente final responde "tente de novo", que mantém a reserva e nunca orienta pagar no local. Assim nada oferece outro meio com uma sessão da Stripe ainda viva (cobrança em dobro).
- **Mantido de propósito**: chave de produção fora de `NODE_ENV=production` vira recusa definitiva (pagar no local) ANTES de qualquer chamada à Stripe. Decisões da dona: falhar fechado com configuração ambígua ou errada; saída do gateway da Lovable.
- **Ação de deploy**: definir `STRIPE_ENV` sempre. Deploy com chaves live e test e sem `STRIPE_ENV` passa a recusar pagamentos (de propósito).
- **Provas**: CI no contêiner com flock: eslint 0 e tsc 0; testes da 2b 66/66, cobrança 97/97, `pagar-agendamento-recusa` 7/7 (resposta final ao cliente), `env-example-sync` verde. Codex adversarial: 9 rodadas, a última aprovada (o ALTO da cobrança do cliente final caiu com a evidência da lista branca de recusas). DeepSeek adversarial aprovado (`DZ23-Memoria/60-auditorias/2026-11-30-171952-946-03093b-wt-c2b-qwen-adversarial.md`).
- **Falta da correção 2**: (c) checkout único (allow-list e conferência de valor) e posse da loja checada de um jeito só.

## Aplicado — correção 11, esperas fixas dos e2e (2026-11-30)

- **e2e/*.mjs sem credenciais nem host fixo**: havia credenciais de contas de QA em texto em alguns roteiros e o host de produção como padrão; saíram. Base e credenciais vêm do ambiente via `e2e/_ambiente.mjs` (padrão `http://localhost:3100`; host não local exige `E2E_CONFIRMA_PRODUCAO=sim` e `E2E_CONFIRMA_HOST=<host>`; sem a variável de credencial o roteiro falha dizendo só o nome dela). Uso em `e2e/README.md`.
- **Esperas**: os 67 `waitForTimeout` viraram espera de condição (URL, seletor, texto, valor, rede ociosa, resposta da escrita). Rodados contra o app local: `mobile.mjs` (PASS) e `errorstates.mjs` (`CORRUPT_SESSION` PASS; `OFFLINE_LOAD` CHECK, igual ao original: o app não tem tela offline). Não rodados (criam loja/gastam cupom ou são do produto Beleza): `barber-coupon`, `barber-journey`, `barber-cnpj-e2e`, `beauty-journey`, `beauty-cnpj-e2e`, `beauty-modules`, `onb-valid` (conferidos com `node --check` e leitura).
- **Pendência de segurança para a dona**: as credenciais que estavam nos roteiros continuam no histórico do git; trocá-las fica com a dona (nenhuma ação feita em contas ou produção). `e2e/mkuser.sh` aponta para o auth de produção e apaga o usuário antes de recriar (não mexido).

## Aplicado — correção 9 (2026-11-30): banco aplicado no CI e tipos gerados (tudo no PC)

- **9a — verificações que ninguém rodava**: `npm run test:db-local` (`scripts/test-db-local.mjs`) roda no Supabase LOCAL `supabase/verificacoes/*.sql` e os `tests/sql` fora do `test-booking-readiness`. Garantias: só roda com as duas marcas de banco local (`private.ambiente_local` e `app.ambiente=local`); cada `.sql` precisa de `BEGIN … ROLLBACK` e não pode ter `COMMIT`; prova de "não deixou dado" por contagem de linhas de todas as tabelas + hash do conteúdo de `shops`, `shop_members`, `user_roles` e `storage.buckets`, reconferida 3 vezes (banco compartilhado); uma execução por vez (`pg_advisory_lock`); `.sh` só de lista fechada, só no contêiner que eles usam, com a guarda reconferida e sem `PG*` herdado. `deploy-rotinas-agendadas.sql` fica fora (checagem de deploy em produção). `estado-assinatura-atomico.sql` e `fila-espera-equipe.sql` rodam como `supabase_admin` (fazem `SET SESSION AUTHORIZATION authenticator`; como postgres dão falso positivo, porque os gatilhos e o `is_shop_staff` liberam `session_user = postgres`).
- **Paridade migrações × banco** (no mesmo executor, porque o banco local não é recriado a cada rodada): 352 funções corpo a corpo, nos dois sentidos, com `SECURITY DEFINER` e `search_path`; 354 políticas RLS; 187 tabelas de `public`/`private`.
- **`test:db-contracts`** (`supabase/tests`) também ganhou a guarda de banco local, exige asserção em cada arquivo e que cada `*_CHECK` declarado apareça na saída com `"confirmed": true` (antes um `false` só era impresso). Contratos corrigidos por mudança legítima: limites de storage 2/3 MB (migração 000210), `create_shop_with_owner` público é casca de `private.create_shop_with_owner` (as duas partes conferidas). Por decisão do orquestrador: as views públicas são DEFINER de propósito (anon não lê as tabelas-base) — o contrato trava `security_invoker=false`, a lista exata de colunas e, como anon, que serviço/profissional inativos, loja oculta e loja com plano fora de `active` não aparecem; e o cliente NÃO grava em `clients` direto (42501). Os dois jobs entraram no `ci.yml` local (job `banco-local`, grupo de concorrência único, não roda PR de fork).
- **9b — schema-brizu.ts**: `funcao()` agora acha `CREATE FUNCTION` sem "or replace", a recriação dentro de `EXECUTE $ddl$` (os testes liam a versão morta de `brizu_pix_cobre_hoje`), respeita `DROP FUNCTION` (sobrecarga apagada sai; tipos longos e `numeric(10,2)` normalizados), ignora comentários e leva o bloco até o `;` (atributos depois do corpo). `definicao()` usa a última `CREATE OR REPLACE VIEW` (o teste do catálogo lia a view morta). Testes em `tests/unit/schema-brizu-funcao.test.ts`.
- **9c — tipos gerados**: `npm run gen:types:local` (`scripts/gerar-tipos-supabase.mjs`) gera o `types.ts` pelo postgres-meta LOCAL, sem chave de nuvem, e reaplica do arquivo anterior o `| null` de argumentos e de retorno escalar (o gerador não sabe; ex.: `brizu_tentar_trava` devolve null quando não pega a trava). 65 `as never` removidos sem mudar comportamento (138 → 76 em `src`; os que ficam escondem argumento nulo que o gerador não enxerga; arquivos de outras sessões ficaram de fora).
- **9d — teste pulado em silêncio**: `tests/integration/ensure-shop-defaults.test.ts` (só rodava com chave de serviço) virou `supabase/verificacoes/ensure-shop-defaults.sql`, que roda sempre no `test:db-local` (e mostrou que `shops.owner_id` é obrigatório).
- **9e — bug de banco achado pelo contrato**: a política RESTRITIVA `waiting_list_admin_read` (só a dona lia `barber_waiting_list`) anulava as políticas da equipe; recepção e gerente não viam a fila e o UPDATE deles afetava 0 linhas. Migração `20261124001630_brizu_fila_espera_equipe_le.sql` (DROP idempotente), aplicada no banco local e no pré-voo. Prova por papel em `supabase/verificacoes/fila-espera-equipe.sql` (recepção lê e atualiza a própria loja; membro de outra loja e anon não). Não provado na tela: as credenciais de usuários de teste não podem ser lidas nesta sessão.
- **Provas**: `test:db-local` 31/31 com as paridades (352 funções por sobrecarga, com corpo, `SECURITY DEFINER` e `search_path`; 354 políticas; 187 tabelas); `test:db-contracts` 7/7, cada `*_CHECK` casado pelo nome, exatamente uma vez; CI no contêiner com flock (tsc, eslint dos arquivos da correção, vitest completo). Commit da 9c: 5db28bf.
- **Auditorias**: Codex adversarial em 4 rodadas — rodada 1: crítico (`.sh` do checkout no runner) e altos (guarda dos `.sh`, contrato vazio); rodada 2: atributos de função e CHECK não emitido; rodada 3: `skipped` aceito no release-gate, CHECK por nome, paridade por assinatura, `gen:types` duplicado — tudo corrigido. Segundo auditor (`qwen-review.mjs`): rodada 1 reprovou com 2 altos (corrigidos), rodada 2 aprovou. Notas em `DZ23-Memoria/60-auditorias/`.
- **Pendência conhecida, aceita pela dona (2026-11-30, "Aceitar e abrir tarefa")** — 2 altos da rodada 4 do Codex, de arquitetura de CI: (1) o job `banco-local` não recria o banco do zero aplicando as migrações em ordem (a paridade prova o estado atual, não o replay de uma migração nova); (2) PR de branch do mesmo repositório roda SQL privilegiado no banco persistente do runner self-hosted (as marcas de banco local identificam o alvo, não autorizam). Aceitos porque tudo é local, sem push, e o runner já executa o código dos PRs (`npm ci`, vitest, build no `quality-gate`). Tarefa futura no plano: "banco descartável por commit no CI", que resolve os dois.
- **Pendências registradas (fora desta correção)**: o COMMENT de `public.marketplace_shops` diz "SECURITY INVOKER" e é falso (exige migração); `MAX_PHOTO_BYTES` em `verticals-core.functions.ts` é declarado e nunca usado; `calendar_busy_blocks` não tem mais gravador no código (parte de schema da correção 12); recriar o banco das migrações do zero a cada CI (hoje a paridade substitui); o `quality-gate` também roda código de PR no runner self-hosted.

## Aplicado — página pública da loja completa (2026-11-30)

Pedido do orquestrador depois que a dona comparou com a página de loja de um concorrente. Só com dados que já existem no banco.

- **Texto de reivindicar**: "Esta barbearia é sua?" virou "Este negócio é seu? Reivindicar perfil". Vale para qualquer ramo e é o mesmo texto do catálogo.
- **Selo do cartão lateral**: a projeção dá `claim_state = VERIFIED` a toda empresa criada direto no Brizu (ramo `SHOP`), sem verificação nenhuma. A página agora diz "Perfil mantido pelo estabelecimento" nesse ramo. "Perfil verificado" fica só para o pré-cadastro com posse verificada (`ownership_verified_at`). Achado alto do Codex.
- **Serviços**: preço em reais e duração, que já vinham da projeção pública (`valor_centavos`, `duracao_min`). Com 7 ou mais serviços aparecem busca e ordenação. A busca ignora acento e maiúsculas e também procura na categoria. A ordenação tem nome, menor preço, maior preço e menor duração; serviço sem preço ou sem duração vai para o fim. A lista não é mais cortada em 16 serviços.
- **Nota média no topo**: "★ 5,0 (1 avaliação)", com link para `#avaliar`. Usa o mesmo cálculo que o `ShopReviews` já fazia (`onAggregateChange`) e só aparece com pelo menos uma avaliação.
- **Contato**: telefone formatado, com botão "Copiar telefone" e aviso acessível de copiado ou de falha. Links de Instagram, Facebook, TikTok e site, que já estavam na projeção (colunas `*_url` de `shops`).
  - Só entra `https` sem usuário no endereço.
  - Os rótulos Instagram, Facebook e TikTok exigem o domínio da própria rede ou um subdomínio dela. `instagram.golpe.com` fica de fora (achado do Codex).
  - No pré-cadastro, as redes vêm do JSON `social_links` da importação (achado do Codex, rodada 7). Aceita texto com a URL ou objeto com `url`/`href`; o rótulo sai do domínio, nunca do texto do dado; sem repetição e no máximo 8.
- **Seções novas, escondidas quando vazias**:
  - Profissionais, que já estavam na projeção: nome, especialidade e foto, esta só se for `https`.
  - Comodidades (`shops.amenities`): a tela de Configurações já dizia "Aparece no perfil público", mas a página não mostrava.
  - Fidelidade, Clubes de assinatura e Pacotes.
- **Fidelidade, clubes e pacotes (L3)**: `loyalty_rewards`, `subscription_plans` e `service_packages` continuam fechadas para anon.
  - A migração `20261124001640_brizu_vitrine_publica_da_loja.sql` cria a função `public.brizu_vitrine_da_loja(slug)`. É `SECURITY DEFINER`, com `search_path` fixo e `EXECUTE` só para anon e authenticated. Só responde para loja publicada na projeção pública; nos outros casos devolve NULL.
  - Ela devolve só o que está ATIVO, só com campos de vitrine:
    - recompensas: nome, descrição, custo em pontos ou cashback e nível mínimo;
    - planos: nome, descrição, preço e ciclo;
    - pacotes: nome, descrição, preço, sessões, validade e nomes dos serviços.
  - Os nomes dos serviços de um pacote só aparecem quando TODOS os serviços dele são públicos (ativos e `public_visible`). Senão a lista não aparece, para não revelar serviço oculto nem mostrar lista incompleta.
  - Nada de `client_packages`, id, `shop_id`, `service_id` ou datas.
  - A recompensa mostra "A partir do nível Ouro" (ou Prata, ou VIP) quando o nível mínimo não é Bronze (achado do Codex).
  - Clube e pacote aparecem só como informação ("fale com o estabelecimento"), sem botão, porque não existe compra pública. A fidelidade diz "Pergunte no atendimento como acumular pontos e quais condições valem para você."
- **Prova por papel**: `supabase/verificacoes/vitrine-publica-da-loja.sql`. Roda no `test:db-local` como supabase_admin, sob `SET SESSION AUTHORIZATION authenticator`, como anon e como logado sem vínculo. Ela mostra que:
  - só o que está ativo aparece, só com campos de vitrine;
  - o pacote com serviço oculto não lista serviços, e o nome do serviço oculto não aparece em lugar nenhum;
  - loja oculta, slug inexistente, pré-cadastro não publicado e pré-cadastro com loja oculta dão NULL;
  - slug com DOIS perfis publicados (um pré-cadastro e uma loja direta com o mesmo slug: a projeção junta os dois ramos e não tem unicidade entre eles) também dá NULL. A função falha fechada em vez de escolher uma loja ao acaso (achado alto do Codex, rodada 4). A busca do perfil da página (`getBarberCatalogProfile`) segue a mesma regra: lê até 2 linhas, e zero ou mais de uma vira 404, não erro 500 de `maybeSingle` (achado alto do Codex, rodada 5; regra em `perfilUnico`, com teste). E a página passa à função o `profile_id` que acabou de ler (`brizu_vitrine_da_loja(slug, profile_id)`, segundo argumento opcional): se o slug passar a apontar para outro perfil entre as duas leituras, a vitrine não sai. Nunca aparece o perfil de uma loja com a vitrine de outra (médio do Codex, rodada 6; provado com perfil certo e perfil trocado);
  - a leitura direta das três tabelas continua dando 0 linhas.

  A prova pega quatro quebras de propósito, cada uma tirando um filtro da função: serviço público, perfil publicado, plano ativo e perfil único. Todas acusaram.
- **390 px**: título, endereço, descrição, preço de serviço e custo de recompensa quebram palavra longa (`overflow-wrap:anywhere`; preço e custo limitados a 45% da linha). Conferido sem rolagem horizontal: `scrollWidth` é 390, igual à largura.
- **Conferência na tela**: feita em `/studio-bela-forma`, no banco local, com dados temporários marcados `[tela]` e apagados no fim.
  - Todas as seções aparecem.
  - A busca "hidratacao" acha "Hidratação capilar", e "Maior preço" ordena certo.
  - A nota "5,0 (1 avaliação)" aparece no topo.
  - Depois das correções: o cartão diz "Perfil mantido pelo estabelecimento", a recompensa mostra "A partir do nível VIP" e o pacote mostra "R$ 220,00 · 4 sessões · validade de 90 dias · Inclui: Design de sobrancelha, Manicure em gel".
  - O pior contraste dos textos das seções novas é 5,32 no tema claro e 8,09 no escuro.
  - O botão de copiar caiu no caminho de erro, porque o painel do app bloqueia a área de transferência, e mostrou o aviso previsto. O caminho de sucesso não foi visto na tela.
- **Pendências**:
  - `products` não é publicado: é o estoque, e não há marca de "mostrar no perfil". Decisão do orquestrador.
  - A projeção continua marcando `VERIFIED` para o ramo `SHOP`; a página já não repete isso. Corrigir na origem exige migração na projeção.
  - Decisão (médio do Codex, rodada 6): se a função da vitrine falhar, a página sai sem fidelidade, clubes e pacotes, em vez de dar erro. É de propósito, para a loja não ficar fora do ar por causa de uma seção secundária. A falha fica no log do servidor (`[vitrine-da-loja]`), e o pré-voo de deploy confere que a migração 20261124001640 existe. Falta alerta ou métrica: o projeto não tem telemetria no servidor (o `reportLovableError` só roda no navegador). O Codex repetiu este médio na rodada 8; fica como pendência ("métrica e alerta para falha da vitrine").
  - `getVitrineDaLoja` não tem limite de requisições próprio (observação baixa do DeepSeek); a leitura do perfil na mesma página segue a regra que já existia.
  - `types.ts`: a linha de `brizu_vitrine_da_loja` foi ajustada à mão, no formato do gerador, porque o postgres-meta local não conectava no banco na hora (500, timeout). Gerar de novo com `npm run gen:types:local` quando ele voltar.
  - Alto do Codex (rodada 3): a prova roda no banco local persistente, sem recriar o banco das migrações. É a mesma pendência de arquitetura que a dona aceitou na correção 9 ("banco descartável por commit no CI"); fica coberta por essa tarefa futura.

## Aplicado — correção 11, lote 2e: testes do Google no mock único (2026-11-30)

Seis testes do Google migrados para o mock único (`tests/setup/supabase-mock.ts`) e passando a conferir o que fica gravado, não qual método foi chamado: `google-sync-route-ack`, `google-contatos`, `google-token-renovacao`, `google-desconectar`, `google-reconexao` e `google-calendarios-paginacao`. Mais `google-agenda-rotas-idempotencia`, com a rota e a camada `auth-api` reais.

- **Prova de mutação** (no `src` de uma cópia, restaurado depois): 7 mutações das rotas e do módulo do Google, 5 da autorização real (`assertCanManageProfessional`), 2 da guarda de gravações de contatos e 1 da validação da `Idempotency-Key`. Todas pegas.
- **Autorização real**: `assertCanManageProfessional` não tinha teste próprio. Agora cobre o próprio profissional, um membro da loja, outra loja (403, perguntando pela loja DO profissional), profissional inexistente (403) e id que não é UUID (400).
- **Idempotência real** na rota de sincronização: chave ausente, vazia, com mais de 200 caracteres ou com caractere inválido dá 400 sem executar nada; uma resposta final não gravada faz a repetição executar de novo (comportamento documentado no `src`).
- **Limitação aprovada pela dona**: as funções SQL do Google têm stand-ins em JS nos testes. A prova transacional (atomicidade, travas, corrida) fica em `supabase/verificacoes/google-*.sql`, rodada por `npm run test:db-local`.
- **Falso positivo descartado** (DeepSeek, 1ª rodada): o achado ALTO dizia que o mock único "não existe". EVIDENCE: git ls-files tests/setup/supabase-mock.ts -> versionado (fc6f043). Na 2ª rodada, com foco, o DeepSeek aprovou (nota no vault `60-auditorias/2026-11-30-164434-789-0b39d1-aud2e-qwen-adversarial.md`).
- **Pendência — BUG NO SRC, ALTO do Codex, aceito pela dona em 2026-11-30 ("Sim, commit e pendência")**: em `src/lib/quest/auth-api.server.ts`, `requireIdempotencyKey` faz select e depois insert, e o claim em `idempotency_keys` não bloqueia a segunda chamada. Duas chamadas simultâneas com a mesma `Idempotency-Key` executam a operação duas vezes; na sincronização do Google, isso dá duas idas ao Google. Vale para toda rota com `withIdempotency`. Registrado no teste `it.fails` "corrida com a mesma chave: a sincronização roda UMA vez só" (em `google-agenda-rotas-idempotencia`). Correção sugerida: claim atômico com estado "em andamento", e a segunda chamada vira replay, espera ou 409 transitório. Quando corrigir, trocar o `it.fails` por `it`.
- **Observação, sem investigar**: o auth local devolveu 504 no endpoint de token durante os e2e; provável carga do contêiner.

## Aplicado — correção 11, item 3: carência e lembretes por comportamento no banco (2026-11-30)

`tests/unit/carencia-lembretes.test.ts` conferia o TEXTO das migrações 001350/001370/001380. A definição em vigor de `private.brizu_plano_acesso` já não é a da 001350, então esse texto não provava nada. As regras passam a ser provadas executando o banco em vigor (`npm run test:db-local`):

- Já provadas em `supabase/verificacoes/carencia-3-dias.sql` e `estado-assinatura-atomico.sql`: carência de 3 dias, só o agendamento online pausa, atraso sem data, atraso dentro do período pago, vencimento ancorado e que não avança, gravação versionada, origem do plano e override numa transação.
- Novo `tests/sql/carencia-lembretes-comportamento.sql`, em transação desfeita:
  - `unpaid`, `incomplete` e `paused` sem acesso de teste, comparado com um controle em `TRIAL`;
  - a reserva de lembrete nasce não entregue;
  - a chave é (loja, tipo, vencimento), e a recusa tem de vir da `pkey` ou do `tipo_check` pelo nome;
  - a tabela e a rotina são só do servidor;
  - a rotina diária: EXECUTA `brizu_agendar_rotina_cobranca()` com o job estragado antes e confere o job que ela deixa (ativo, `0 12,13 * * *`, comando exato `net.http_post` ao hook de cobrança). Sem os segredos no Vault, cria sentinelas na própria transação, sem ler valores reais.
- Ficam no teste TS só o que não dá para executar de novo: o preenchimento único da origem do plano, a lista da verificação de deploy e a cadeia de migrações.
- Prova de mutação no banco (cada uma em transação desfeita): 20 mutações, todas pegas pelo motivo certo. Entre elas, a função de agendamento que só devolve `true`, o comando no-op com as palavras certas, a chave trocada por outra única, e `unpaid`/`incomplete`/`paused` liberados.
- Auditorias: Codex aprovou na 6ª rodada; DeepSeek aprovou.
- **Pendência (fora do escopo, é `supabase/`)**: a verificação de deploy (`deploy-rotinas-agendadas.sql`) e a própria função só conferem que `CRON_SECRET` e `BARBER_HOOK_BASE_URL` EXISTEM no Vault. Segredo vazio ou URL inválida passam. Achado médio do Codex.
- **Observado no `test:db-local` desta rodada, sem relação com este lote**: `agendamento-web-com-reserva.sql` falha na "regra 7c: sinal fixo acima do preço sem reserva" (o arquivo é do cc7d736). `brizu-feriados-concorrencia.sh` acusou 2 funções a mais, criadas durante a execução (a migração de idempotência que entrou no meio).

## Aplicado — idempotência das rotas /api: reserva atômica (2026-11-30, commit d140e4f)

- **Bug (achado da C11, registrado como it.fails no lote 2e)**: `requireIdempotencyKey` fazia select e depois insert, e quem perdia o insert executava mesmo assim — duas chamadas simultâneas com a mesma `Idempotency-Key` rodavam a operação duas vezes (sync do Google, Evolution, Meta, blog, configurações de pagamento).
- **Desenho**: o INSERT na PK é a reserva, com `reserva_dono` (UUID da requisição). Quem perde o 23505 recebe replay ou 409 `IDEMPOTENCY_IN_PROGRESS` (`Retry-After: 2`). O dono renova a cada 30 s (`brizu_idempotencia_renovar`); reserva sem renovação há mais de 120 s é retomada por novo dono (`brizu_idempotencia_retomar`). Tempo sempre do banco (`clock_timestamp`). Só o dono grava ou solta; transitória, exceção e resposta não gravada soltam a reserva; banco que recusa a reserva = 503 (falha fechada). Migração 20261124001650 (SECURITY INVOKER, `search_path` fixo, só `service_role`).
- **Limite conhecido**: se o banco recusar todas as escritas depois de a operação acontecer, não há como registrar o resultado; a repetição executa de novo depois do prazo.
- **Provas**: Supabase local 11/11 (5 reservas simultâneas, 1 vence; 2 retomadas simultâneas, 1 pega; renovação com resposta perdida continua valendo; dono antigo sem efeito; anon 42501). Suíte completa 237/237, tsc 0, eslint 0. Codex adversarial 3 rodadas (última aprovada sem CRÍTICO/ALTO); DeepSeek adversarial aprovado (`DZ23-Memoria/60-auditorias/2026-11-30-210704-124-cf9f8d-wt-idem-qwen-adversarial.md`).
- **Pendências (médios, sem execução dupla)**: impressão digital do corpo e identidade do ator na chave; INSERT com resposta perdida segura a chave até 120 s.

## Aplicado — /funcionalidades com telas reais (2026-11-30, commit d97a986)

- Os 10 cards grandes mostravam telas desenhadas com dados inventados; agora são capturas reais do painel na loja de teste local, com nomes, telefones e e-mails mascarados. Promessas do inventário reescritas pelo que o código faz (sem "grupos" nas campanhas, sem assinatura online de clube, push só para quem ativar, sem lembrete por e-mail). Codex 3 rodadas (última aprovada), DeepSeek aprovou o código (`DZ23-Memoria/60-auditorias/2026-11-30-190040-244-1c06ee-wt-func-qwen-adversarial.md`).
- **Pendência**: a loja de teste tem pouco movimento (telas vazias, WhatsApp desconectado); popular uma loja de demonstração e recapturar.

## Aplicado — correção 11, item 3: assistente "Configure sua loja" por comportamento no banco (2026-11-30)

`tests/unit/configurar-loja.test.ts` conferia o TEXTO da migração 001100 para as regras das RPCs do assistente. Agora elas são provadas EXECUTANDO o banco em vigor em `tests/sql/assistente-comportamento.sql` (transação desfeita; roda no `npm run test:db-local`, que a CI chama em `.github/workflows/ci.yml:190`).

- **Quem chama.** As RPCs `brizu_assistente_servicos`, `_equipe` e `_publicar` são CHAMADAS de verdade:
  - como `anon`: recusa exigida é a de permissão da FUNÇÃO;
  - sem sessão: `nao_autenticado`;
  - como estranho, como ADMIN da equipe da própria loja e como dono de OUTRA loja: `so_o_dono`;
  - como o dono.
- **Recusas.** Um retrato completo da loja (linha da loja, serviços, profissionais, vínculos e membros) prova que nada muda depois das recusas.
- **Serviços.** Nome repetido é pulado. O serviço novo nasce ativo e público, com o preço arredondado. A lista ou o item inválido é recusado pela validação certa.
- **Vínculos.** Um retrato completo dos vínculos prova que só o que foi CRIADO ganha vínculo.
- **Equipe.**
  - Mais de 10 pessoas é recusado.
  - Nome repetido não vira outra pessoa.
  - A pessoa nova recebe os serviços ativos.
  - A contagem de vínculos agendáveis tem cada filtro (profissional ativo, serviço ativo, serviço público) isolado por um dado que só ele barra.
  - A falha por dentro não deixa ninguém gravado.
- **Publicar.** Com a loja PRONTA (escolhida pela própria `barber_onboarding_readiness`), liga a agenda e a vitrine. Com pendência, não muda nada.
- **Motor.** A restrição `shops_motor_brizu` recusa outro `business_type`, conferida pelo nome.
- **Prova de mutação.** 33 mutações no banco, cada uma em transação desfeita; 31 pegas. As 2 sobreviventes são equivalentes:
  - o `publicar` sem a 1ª conferência do dono: a 2ª, sob a trava, recusa igual;
  - uma escrita antes do `RAISE` de recusa: é desfeita junto com o erro.
- **Fica no teste TS.** As travas (lock por loja e ordem assistente → onboarding → linha da loja), que só uma corrida provaria, e a conferência extra do motor nas RPCs, que a própria restrição torna impossível de exercitar.
- **Auditorias.** DeepSeek aprovou. O Codex, na última rodada, deixou só os 2 MÉDIOS abaixo.
- **Pendências.**
  - ~~**ALTO do Codex, aceito pela dona em 2026-11-30 ("Commit e pendência"):** falta a prova de CORRIDA do `brizu_assistente_publicar`.~~ **Resolvida em ffbb7d5** (2026-12-01, orquestrador): `tests/sql/assistente-publicar-concorrencia.sh`, na lista `SH_PERMITIDOS`. Para as quatro tabelas de dependência, a publicação espera a escrita aberta (57014) e depois recusa citando a pendência; duas publicações paradas juntas atrás de uma barreira terminam publicadas e com o onboarding concluído; escritas esperam uma publicação aberta. Sem tempo fixo (porteiro de lock consultivo), trinco entre execuções, limpeza conferida. Mutações pegas: sem o lock, sem a prontidão, sem a conclusão. Codex (3 rodadas, a última sem achados) e DeepSeek aprovaram.
  - **MÉDIO do Codex:** a prova depende de uma loja pronta no banco local, como `carencia-3-dias.sql`. Uma fixture própria (usuários no auth, loja pronta com horário e contato) fica para um lote de fixtures.
  - **Restante deste arquivo:** as conferências de texto da tela `configurar.tsx` (precisam de teste de DOM) e as das políticas da pasta de fotos e da faxina no banco (gatilho de foto recente, `brizu_fotos_assistente_orfas`, URL do cron).
  - **Fora deste lote:** no `test:db-local` desta rodada, `contatos-google-recuperacao.sql` acusou +1 gatilho e +1 função criados durante a execução, de uma migração que entrou no meio.
- A pendência do lote 2e (corrida de idempotência, `it.fails`) foi **resolvida em d140e4f** pelo orquestrador.

## Aplicado — correção 7, parte a: uma só central de aviso de atendimento humano (2026-11-30)

- **Antes:** o pedido de atendente humano aparecia em duas centrais montadas juntas no cabeçalho do admin (`admin/route.tsx`): o botão "Humano" (`HumanAlertCenter`) e o sino (`NotificationCenter`). Elas usavam filtros diferentes; o sino contava até conversa já assumida, fechada ou arquivada.
- **Agora:**
  - **O botão "Humano" é a central única do pedido.** Ele cuida do aviso, do som, da voz, do escalonamento e do Assumir.
  - **O sino** não consulta, não conta e não lista pedidos humanos; fica só com mensagens novas, agenda do dia e avaliações. Vazio, ele diz onde estão os pedidos de atendente.
- **Endurecimentos da central humana, pedidos pelas auditorias:**
  - **Quais conversas entram:** só as em operação; ficam de fora as fechadas e as arquivadas, que não podem ser assumidas.
  - **Falha na leitura:** não aparece como "nenhum pedido". O botão sinaliza a falha, há um "Tentar de novo" e nenhuma fila desatualizada aparece para assumir.
  - **Marca de "já avisado":** é por loja e conversa. A cada leitura confirmada e já terminada, as marcas desta loja que não estão mais pendentes são apagadas. Assumir também apaga a marca. A marca no formato antigo é migrada.
  - **Sem reaviso indevido:** não há reaviso quando a leitura volta depois de um erro, nem ao trocar de loja.
  - **Primeira carga:** com mais de 3 pedidos sem marca, sai um aviso-resumo em vez de vários.
  - **Armazenamento bloqueado:** se o navegador bloqueia o `localStorage`, o aviso sai mesmo assim.
- **Provas:**
  - CI no lock: eslint 0, tsc 0, vitest 20/20 (13 testes DOM com as duas centrais montadas juntas, mais `whatsapp-human-operations`).
  - Na tela, na loja de teste local: um pedido gerou um único aviso, "Humano 1", e o sino ficou sem número. Conferido no desktop e em 390 px, no tema claro e no escuro.
- **Auditorias:**
  - DeepSeek adversarial aprovado, sem achados: `DZ23-Memoria/60-auditorias/2026-11-30-230944-437-b55fae-brizu-qwen-adversarial.md`.
  - Codex adversarial em 9 rodadas. Todos os achados altos foram corrigidos; a última rodada deixou só os 2 médios abaixo.
- **Pendências:**
  - **Banco** (`supabase/**`, fora desta sessão):
    - renovar `human_requested_at` a cada novo pedido; hoje, se assumir e pedir de novo acontecem com o painel fechado, a marca fica;
    - um novo pedido em conversa já assumida (`assigned_to` preenchido) não volta para a fila.
  - **Médios do Codex:**
    - o sino transforma erro das consultas dele em zero (comportamento antigo);
    - o botão Assumir segue ativo durante o refetch (o banco recusa se a conversa já tiver dono).
  - **UX:**
    - estado "verificando…" na primeira leitura;
    - duas abas do mesmo operador avisam cada uma.

## Aplicado — server-fn-validator sem estourar o tempo no contêiner (2026-12-01)

A guarda "nenhum arquivo usa o nome obsoleto `inputValidator`" (`tests/unit/server-fn-validator.test.ts`) percorria `src`, `tests` e `scripts` em Node, com um `stat` e uma leitura por arquivo. No volume montado do Windows, dentro do contêiner, isso levava de 82 a 285 s.

- **Como busca agora**, nesta ordem:
  1. `git grep`, só em `.ts`/`.tsx`, com `--untracked --no-exclude-standard`: pega também os arquivos novos e os ignorados, como a varredura antiga.
  2. `grep -rl` nativo, porque o contêiner não tem git.
  3. A varredura em Node, só quando os dois anteriores não existem.
- **Prova:** o arquivo inteiro roda em cerca de 0,3 s no contêiner. Um `.ts` novo com `inputValidator` faz o teste falhar, e um `.md` com o termo é ignorado.
- **Auditorias:** o Codex aprovou na 2ª rodada e o DeepSeek aprovou.

## Aplicado — correção 11, item 3: catálogo de pré-cadastros por comportamento no banco (2026-12-01)

`tests/integration/barber-catalog-contract.test.ts` conferia o TEXTO do schema para as regras do catálogo. Agora elas são provadas EXECUTANDO o banco em vigor em `tests/sql/catalogo-comportamento.sql`, que roda no `npm run test:db-local` da CI. Os dados são PRÓPRIOS: importação, pré-cadastros, convites e pedidos criados na transação e desfeitos no fim.

- **Visão do catálogo:**
  - só aparece o visível, aprovado e pronto. Um não pronto, sem procedência aprovada ou suspenso nem consegue ficar visível, e a recusa vem da restrição certa;
  - o não reivindicado fica `UNCLAIMED`, sem telefone e sem agendamento;
  - a capa pula mídia não elegível: caminho com appbarber, marca detectada, armazenamento não pronto, licença não aprovada e revisão de marca reprovada.
- **Busca, como visitante:**
  - texto, estado, cidade e serviço, cada filtro com um controle de que ele é o único que barra;
  - "com agendamento", com controle positivo;
  - página limitada a 48, página negativa vira 0, deslocamento entre páginas;
  - anon sem acesso às tabelas.
- **Reivindicação:**
  - mantém o slug, inclusive um com mais de 51 caracteres;
  - cria a loja do dono em teste de 7 dias e fora do ar, com o dono como membro `owner`;
  - os serviços chegam ocultos e sem nome repetido;
  - o convite fica usado e o perfil continua UM só no catálogo;
  - repetir a reivindicação, slug já ocupado e posse não verificada são recusados;
  - só o servidor reivindica, e uma loja não pode ser de dois pré-cadastros.
- **Pedidos de reivindicação:**
  - **produção como está:** o acesso direto do usuário logado falha fechado (ver a pendência);
  - **lógica das políticas:** com `is_super_admin` executável só dentro da transação, cada um lê e cria o seu, e ninguém cria, altera ou apaga o de outro. A recusa tem de vir da RLS;
  - uma guarda executável exige que nada nesse caminho dependa de `session_user`, para a emulação com `SET ROLE` ser fiel.
- **Prova de mutação:** 41 mutações no banco, cada uma em transação desfeita, todas pegas.
- **Fica no teste TS:** as telas, o servidor, o sitemap, a cadeia de migrações, a trava de reserva de slug (só uma corrida provaria) e a intenção das políticas.
- **Auditorias:** o DeepSeek aprovou. O Codex terminou com o ALTO abaixo; o outro ALTO da rodada não procedia (a CI roda o `test:db-local`, `.github/workflows/ci.yml:190`).
- **Pendência — ALTO do Codex, aceito pela dona em 2026-12-01 ("Commit e pendência"):** `public.is_super_admin` só tem `EXECUTE` para `postgres` e `service_role`. Mesmo assim, 7 políticas de RLS a chamam, entre elas as de `pre_registration_claim_requests`. Hoje todo acesso direto de um usuário logado a essas tabelas dá "permission denied for function is_super_admin": falha fechada, sem vazamento, e o app usa `supabaseAdmin`. A correção é uma migração em `supabase/` (por exemplo, `GRANT EXECUTE` a `authenticated`, já que a função é `SECURITY DEFINER`), e fica com o orquestrador. Quando ela entrar, o bloco "produção como está" passa a exigir que o usuário veja só o próprio pedido.

## Aplicado — correção 11, lote 2f do mock único e prova SQL da exclusão de conta (2026-12-01)

- **Mock único:** três testes trocam o mock próprio (uma fila de respostas pela ordem das chamadas) por tabelas de verdade, sempre com dados de OUTRA loja ou conta ao lado:
  - `tests/integration/outbox-channel-delivery.test.ts`. O canal do Realtime é pendurado no mesmo cliente. O Google recebe a loja DO EVENTO, e `upsertEventForAppointment` filtra por ela;
  - `tests/unit/platform-exclusoes.test.ts`;
  - `tests/unit/exclusao-de-conta.test.ts`.
- **Prova SQL nova** em `tests/sql/exclusao-de-conta-comportamento.sql` (transação desfeita, `npm run test:db-local`). As funções que APAGAM conta, `excluir_conta_de_cliente` e `concluir_pedido_de_exclusao`, rodam de verdade com usuários e pedidos criados ali. A prova confere:
  - a conta é apagada;
  - o pedido fecha sem dado pessoal;
  - sai UMA auditoria por pedido, com o ator, o usuário e o pedido certos;
  - um impedimento (loja, assinatura ativa, concessão, equipe, papel) não muda nada;
  - pedido de outra pessoa, pedido já fechado e pedido inexistente são tratados;
  - só o servidor executa as funções.
  Os testes TS ficam com a delegação.
- **Prova de mutação:** 15 no `src` dos três módulos e 17 nas duas funções SQL, todas pegas. Nas mutações "ignora loja" e "ignora concessão", quem segura é a chave estrangeira do banco.
- **Fica de fora:** `quest-secrets`, porque o mock dele confere de propósito o `this` do `rpc` e o mock único não reproduz isso (no supabase-js 2.110.7 o `rpc` destacado funciona); e `seo-google-ias`, que não usa o Supabase.
- **Auditorias:** DeepSeek aprovou. Codex: os ALTOs (Google e efeito das funções destrutivas) foram resolvidos; um MÉDIO ficou como pendência.
- **Pendência (MÉDIO do Codex):** falta uma corrida entre duas conexões nas funções que apagam conta. Um vínculo criado entre a conferência e o `DELETE` precisaria de um `.sh` na lista do executor (`scripts/test-db-local.mjs`), que é do orquestrador.

## Aplicado — correção 7, parte a2: pedido de atendente com regra única no banco, sino e Assumir (2026-12-01)

- **(1) Regra única do pedido humano (migração `20261124001680`).** Três escritores marcavam o pedido: o gatilho de palavra-chave `detect_human_handoff`, a função `enqueue_system_whatsapp_reply` e o webhook da Evolution. Dois deles mantinham o horário velho, e nenhum tirava o dono de uma conversa já assumida. A central mostrava pedido velho como novo ou sumia com pedido novo.
- **O gatilho `trg_wa_conv_pedido_humano`** (BEFORE INSERT OR UPDATE) aplica a regra a qualquer escrita, sem reescrever nenhum dos três escritores e sem mexer no webhook.
- **Decisão do orquestrador (opção A):**
  - **Pedido novo** = transição false → true, com horário renovado pelo relógio real (`clock_timestamp`). Volta para a fila (sem dono, `waiting_customer`) **só se o atendimento humano não estiver ativo**. Ativo = tem dono, `human_active` e pausa da IA não vencida (ou nula). Com atendimento ativo, o dono continua e a central avisa só ele.
  - **Motivo:** o gatilho dispara por palavra-chave ("atendente", "humano", "gerente"). Sem essa exceção, "o atendente me falou..." no meio de um atendimento derrubaria o operador para a fila.
  - **Pedido repetido** (true → true) mantém o horário original. **Motivo:** renovar na repetição zeraria o escalonamento 1/3/5 min e jogaria para o fim da fila quem espera há mais tempo.
  - **Comando que muda o dono** junto com o pedido: o gatilho respeita a posse que o próprio comando gravou.
  - **INSERT** já pedindo humano segue a mesma regra.
- **Saneamento na migração**, antes do gatilho:
  - pedido pendente com dono, fora de atendimento ativo, volta para a fila;
  - pedido pendente sem horário recebe o da última atualização.
  - O pré-voo ganhou o passo 3, só leitura, que conta as linhas tocadas (local: 0 e 0).
- **Central humana:** pendentes = sem dono **ou** dono = eu. Para o dono, o botão diz "Ciente". O `assume_conversation` aceita o próprio dono e zera o pedido; a mensagem de sucesso é "Pedido marcado como visto".
- **(2) Sino.** As três consultas (mensagens, agenda e avaliações) lançam o erro em vez de virar zero. O sino mostra o ícone de falha sempre que algo falhou, mesmo com número, junto com `aria-describedby` e um aviso "Não foi possível verificar tudo agora" com "Tentar de novo". Com falha, nunca diz "nada novo".
- **(3) Assumir/devolver.** `motivo-handoff.ts` traduz as recusas do banco, que vinham como texto técnico em inglês: "Outra pessoa já assumiu esta conversa.", "Esta conversa já foi encerrada." etc. Quando o estado mudou, a fila é atualizada. Vale na central humana e na tela de Atendimento.
- **Provas:**
  - **`tests/sql/pedido-humano-comportamento.sql`** (no `test:db-local`):
    - mensagem real dispara o gatilho de palavra-chave;
    - pedido novo, repetido (sem notificação nova) e escrita direta;
    - "atendente" com humano ativo, depois de `assume_conversation` real como a dona;
    - "Ciente";
    - sem pausa;
    - pausa vencida;
    - INSERT;
    - comando que tira ou dá o dono;
    - escrita como `service_role`;
    - prova por papel.
  - **Prova de mutação:** 9 mutações, todas pegas.
  - **Paridade:** 357 funções e 354 políticas OK.
  - **CI no lock:** eslint 0, tsc 0, vitest 29/29 (DOM 15, `motivo-handoff` 5, pré-voo 2, `whatsapp-human-operations` 7).
- **Auditorias:**
  - **DeepSeek adversarial:** APROVADO na versão final (`DZ23-Memoria/60-auditorias/2026-12-01-014414-323-6a892f-brizu-qwen-adversarial.md`); os 2 médios dele não procedem.
  - **Codex adversarial:** 7 rodadas, com todos os altos corrigidos. Na última, um alto veio do clone de revisão: a migração 001660 ainda não estava commitada e a 001690 já estava no HEAD; o commit leva só a 001680. Ficou um médio, abaixo.
- **Pendências:**
  - **Médio do Codex, já existia:** duas mensagens simultâneas podem criar duas `platform_notifications`. O `IF NOT EXISTS` do `detect_human_handoff` não é atômico.
  - **Infra:** o projeto não tem job que reaplique todas as migrações num banco limpo; a CI usa o banco local persistente.
  - **Ambiente:** o `test:db-local` completo falhou por causas de fora deste lote:
    - roteiros `.sh` sem bash no Windows;
    - "dado deixado" por outra sessão mexendo no banco compartilhado;
    - deadlocks com a reaplicação da migração.

## Aplicado — catálogo: pedidos de reivindicação com o privilégio de produção (2026-12-01)

- A pendência do `is_super_admin` sem `EXECUTE` para `authenticated` (C11s) foi **resolvida em ff857e4** pelo orquestrador (migração 20261124001690).
- `tests/sql/catalogo-comportamento.sql` deixa de aceitar a recusa como estado válido e deixa de conceder o privilégio na transação. Agora:
  - uma guarda reprova se `authenticated` perder o `EXECUTE` ou se o `anon` o ganhar;
  - a matriz de RLS roda com o privilégio de produção: cada um lê e cria o seu, e ninguém cria, muda ou apaga o de outro;
  - o super admin vê, revisa, cria em nome de outro e apaga;
  - o `anon` não tem nenhum privilégio de DML, e o `authenticated` não tem `TRUNCATE` (que passaria por cima da RLS).
- **Prova de mutação:** `REVOKE` do `authenticated`, `GRANT` ao `anon` (`EXECUTE`, `UPDATE`, `DELETE`), `TRUNCATE` ao `authenticated` e as mutações de política: todas pegas.
- **Auditorias:** o Codex pediu a cobertura de DML do `anon` e as mutações do super admin, e as duas foram feitas.

## Aplicado — correção 11, item 3: atendimento humano do WhatsApp por comportamento no banco (2026-12-01)

`tests/unit/whatsapp-human-operations.test.ts` conferia o TEXTO do schema para as funções do atendimento. Agora `tests/sql/whatsapp-atendimento-comportamento.sql` (transação desfeita, `npm run test:db-local`) as EXECUTA como cada papel — atendente que assumiu, outro atendente, gerente, dona, estranho, sem sessão e a equipe/dona de OUTRA loja —, com usuários e conversas criados ali:

- `enqueue_whatsapp_reply`:
  - a mensagem vai para a fila junto com o evento, o outbox do WhatsApp e o log;
  - é atômica: uma falha forçada no log, a última gravação, desfaz tudo;
  - é idempotente: a mesma chave devolve o mesmo evento, e outro texto com a mesma chave é conflito;
  - recusa texto vazio ou com mais de 4.000 caracteres;
  - só responde quem assumiu, é da equipe e está no atendimento humano.
- `assume_conversation` / `release_conversation`: ninguém rouba nem solta a conversa de outro, e o gerente pode soltar.
- `switch_whatsapp_provider`:
  - só a dona da loja troca, e para a Meta só com credenciais completas;
  - troca e audita juntos, sem mexer no status da Evolution.
- **Isolamento entre lojas:** a equipe e a dona da loja 1 não operam na loja 2, e o retrato da loja 2 fica intacto.
- **Emulação com `SET ROLE`:** as funções de papel liberam `session_user = postgres` só quando o usuário consultado não é o logado. Uma guarda estrutural exige que toda chamada `is_shop_*` dessas funções use `_uid`.
- **Prova de mutação:** 24 mutações nas funções, todas pegas. A guarda reprova chamada com outro usuário ou com variável intermediária e aceita a mesma chamada só formatada.
- **No teste TS:** as travas `FOR UPDATE` (uma conferência por função, já que só uma corrida provaria) e, como pendência, o texto das telas.
- **Auditorias:** DeepSeek aprovou. O Codex teve dois ALTOs (isolamento entre lojas e guarda frágil) e dois MÉDIOS (limite de tamanho e atomicidade), todos resolvidos.
- **Observação (não é defeito):** o papel `professional` não conta como equipe do atendimento. `is_shop_staff` só aceita `owner`, `admin`, `manager` e `reception`.

## Aplicado — aviso de atendente sem duplicar (migração 20261124001700, 2026-12-01)

- **Achado (médio do Codex):** duas mensagens simultâneas poderiam gerar 2 avisos `whatsapp.human_handoff`.
- **Gatilho `detect_human_handoff` (provado sem mudança):** o UPDATE da conversa trava a linha antes do `IF NOT EXISTS`. A segunda mensagem espera a primeira e, em READ COMMITTED, já enxerga o aviso. O orquestrador fechou essa parte como "não procede, provado".
- **Webhook (novo achado do Codex):** o `notifyHumanHandoff` (`evolution-webhook/$instanceId.ts:137-180`) também cria o aviso com SELECT e depois INSERT, sem trava. Duas requisições simultâneas podiam duplicar.
- **Correção no banco, para qualquer escritor:** gatilho BEFORE INSERT em `platform_notifications`, só para esse tipo de aviso com conversa. Ele faz três coisas:
  - pega uma trava consultiva por conversa;
  - confere se já existe aviso na **mesma janela do `detect_human_handoff`** (mesmo tipo, loja e conversa, nos últimos 10 min);
  - se existir, descarta a linha.

  Os dois escritores ficam iguais.
- **O webhook não depende da linha devolvida:** ele não faz `.select()`, então nada muda para ele.
- **Aviso sem conversa** não trava nem é descartado.
- **SECURITY INVOKER** de propósito: quem insere é o `detect_human_handoff` (SECURITY DEFINER, como dono da função) ou o webhook com `service_role`, e os dois enxergam a tabela inteira.
- **Prova:** `tests/sql/pedido-humano-concorrencia.sh`, na lista `SH_PERMITIDOS` do `test:db-local`.
  - **Formato:** padrão sem relógio (trinco, porteiro, espera por `wait_event`), ids gerados a cada execução e limpeza conferida.
  - **Casos:**
    - mensagem × mensagem: B espera a trava da linha de A, e fica 1 aviso;
    - webhook × webhook: W2 espera a trava consultiva de W1, e fica 1 aviso;
    - aviso sem conversa: os dois entram.
  - **Mutações, todas pegas e com as funções originais restauradas:**
    - checagem antes do UPDATE no `detect_human_handoff`: 2 avisos;
    - gatilho novo sem a trava: W2 não espera.
- **Auditorias:** Codex adversarial aprovou, sem achados. DeepSeek adversarial aprovou (`DZ23-Memoria/60-auditorias/2026-12-01-035404-896-b9b829-brizu-qwen-adversarial.md`); os dois médios dele não procedem (escritores e papéis conferidos acima).
- **Pré-voo:** a lista voltou a ter a 001680 e ganhou a 001700. Voltou também a consulta do passo 3 do pedido humano: um commit posterior ao a6ce49a tinha tirado as duas.
- **Pendência de infra (já registrada):** não há prova de instalação em banco limpo.

## Aplicado — correção 2, parte c: checkout único e dinheiro do cliente só com a gerência (2026-12-01)

L3 (dinheiro). O diagnóstico foi entregue antes de qualquer mudança. Decisões do orquestrador:
- (a) serviço único, sem apagar a rota da API;
- (c) dona + gerência para o cartão do cliente;
- (d) Stripe fora do ar antes da sessão vira "tentar de novo".

Desvio aceito pelo orquestrador: a regra de (c) usa uma função própria e estrita, sem o super_admin da plataforma.

- **Diagnóstico**: o item 2 deste documento estava desatualizado. Os dois checkouts de assinatura já tinham lista branca, conferência de valor e a mesma conferência de posse (`is_shop_primary_owner`). Sobravam ~100 linhas copiadas, com divergências de classificação e de ordem.
- **Um serviço só**: `abrirCheckoutDoPlano` (`src/lib/billing/checkout-do-plano.server.ts`) faz, na mesma ordem para os dois caminhos:
  1. posse: só a dona, conferida no serviço (erro de leitura vira "tentar de novo", não 403);
  2. ambiente da Stripe;
  3. app nativo;
  4. Pix pagável, assinatura em vigor e Pix pago em dia (erro de leitura vira "tentar de novo");
  5. preço do catálogo, lista branca, `prices.retrieve` e conferência de ativo, id, BRL e valor;
  6. sessão.

  A tela (`createStripeCheckoutForPlan`) e o contrato HTTP (`createStripeCheckout` + rota) viraram adaptadores. A rota continua e segue chamando `assertShopOwner` antes.
- **Mudanças de comportamento no checkout de plano**:
  - Antes da sessão, só `STRIPE_NOT_CONFIGURED` vira "indisponível". Conexão, 5xx, 429 e erro da API sem status viram "tentar de novo". 4xx, configuração errada e credencial recusada são erro real.
  - `falhaAntesDaSessao` (Pix Automático) NÃO mudou; o plano usa a classificação própria `falhaDoPlanoAntesDaSessao`.
  - O "indisponível" de `criarSessaoCartaoEPix` não é falta de chave: são estados que pedem conferência (sessão concluída sem assinatura, assinatura sem fim confirmado, sessão de outra conta). Vira "tentar de novo"; antes, a API dizia "chave ausente".
  - Preço inexistente ou inativo tem um status só: erro de configuração (500 `CONFIG_INVALID` na API, que antes respondia 503 `NOT_CONFIGURED`; erro na tela). Continua passageiro na idempotência.
- **Contrato**: `src/lib/contracts/billing.contract.ts` lista EXATAMENTE os códigos da rota, e o `requestType` foi corrigido. Um teste de paridade chama a rota em cada cenário e confere o código; ele também lê os códigos escritos na rota e nos ajudantes dela.
- **Cartão do cliente e cobrança de falta: dona + gerência (MUDANÇA DE PERMISSÃO)**:
  - Regra única `brizu_gerencia_da_loja(shop, user)` (migração `20261124001660`): dona ou membro `owner`/`admin`/`manager` DAQUELA loja, sem o super_admin. EXECUTE só para service_role.
  - `setupClientPaymentMethod`, `attachClientPaymentMethod` e `chargeNoShowEvent` passaram de `is_shop_member` (qualquer membro, inclusive recepção e profissional) para essa regra. Recusa com aviso claro (`SO_GERENCIA`); erro ao conferir pede para tentar de novo.
  - Hoje nenhuma tela chama essas três funções (a `/admin/protecao` só lista os eventos).
- **Banco (mesma migração, prova por papel com mutações)**:
  - `stripe_customer_id` e `default_payment_method_id` de `clients` só são gravados pela sessão do servidor; nem a dona grava direto pela API.
  - Cliente com cartão salvo não muda de loja.
  - Falta `pending` ou `paid` fica congelada para quem não é o servidor: não troca valor, loja, cliente, agendamento, status nem PaymentIntent, não se apaga e não volta a `registered`. Só o servidor leva uma falta para `pending` ou `paid`.
  - A prova `supabase/verificacoes/cartao-do-cliente-gerencia.sql` cobre recepção, gerente, dona, super_admin de fora, gerência das duas lojas tentando mover o cliente, falta em cobrança, falta paga e a posse como service_role. Cada proteção foi tirada de propósito e a prova acusou.
- **Cobrança de falta sem cobrança em dobro** (falhas que já existiam, achadas nas rodadas):
  - Reserva atômica `registered`/`failed` → `pending`, comparando valor, loja, cliente e agendamento. A reserva já grava a marca, com a chave de idempotência da tentativa.
  - Cliente e agendamento da mesma loja do evento, relidos depois da reserva.
  - Customer conferido na Stripe pela metadata (`dz23_client_id`/`dz23_shop_id`), e cartão conferido como sendo desse customer.
  - Recusa definitiva (cartão, 4xx, credencial, 429, `requires_payment_method`, `canceled`) volta para `failed`. Resultado incerto (rede, 5xx, `processing`...) fica `pending` para conferência e nunca vira cobrança nova.
  - Falta `failed` com PaymentIntent anterior ainda aberto não é cobrada de novo.
  - Se a gravação depois de cobrar falhar, o PaymentIntent fica no evento com a marca "conferir". Receita não lançada no razão também deixa a marca e devolve `financeiroPendente`.
  - O customer é criado com chave de idempotência por cliente, sem órfãos.
- **Pendências**:
  - fila durável (outbox) para o lançamento no razão;
  - ferramenta de reconciliação dos `pending` pela Stripe (hoje: marca no evento e log);
  - a função `is_shop_manager` segue incluindo o super_admin em outros usos (não mexida aqui).
- **Provas**: tsc e eslint limpos; 73 testes focados passando (checkout nos dois caminhos, paridade rota x contrato, cobrança de falta com 25 cenários, incluindo concorrência); `supabase/verificacoes/cartao-do-cliente-gerencia.sql` OK no banco local. As falhas do CI completo e do `test:db-local` vêm de outras sessões gravando no banco compartilhado e de varreduras em arquivos alheios (conferidas isoladamente).
- **Auditorias**: Codex adversarial em 11 rodadas, a última aprovou sem achados; DeepSeek adversarial em 8 rodadas, a última aprovou (pareceres em `DZ23-Memoria/60-auditorias/*-wt-2c-qwen-adversarial.md`).

## Aplicado — correção 11, lote 2g do mock único: fila de saída, Agenda do Google e mensagens de agendamento (2026-12-01)

`tests/integration/outbox-persistence.test.ts`, `gcal-sync.test.ts` e `appointment-delivery-jobs.test.ts` trocaram os mocks feitos à mão pelo mock único (`tests/setup/supabase-mock.ts`, modo estrito). As tabelas são de verdade, com o MESMO id em duas lojas:

- **Fila de saída (outbox):**
  - o recibo só marca a linha da loja reservada e em PROCESSING;
  - um recibo que não acha a linha não vira reenvio (ela continua DELIVERED);
  - a fila de mortos e o estado terminal precisam dos dois recibos;
  - um lote parcial termina as outras linhas antes de falhar;
  - as contagens de saúde recusam erro ou contagem nula em CADA uma das quatro consultas, e o teste confere a tabela e o status da consulta atingida.
- **Agenda do Google:**
  - um agendamento de outra loja não é lido nem enviado;
  - a função atômica recebe a loja e o profissional DO agendamento, e o ID fica gravado na linha certa;
  - `mudou` apaga o evento da conta antiga e a fila tenta de novo;
  - `ja_tem` apaga o duplicado sem gravar por cima;
  - o delete limpa o ID só da loja e só se o evento ainda for o mesmo;
  - uma chamada sem loja (funções do servidor e Sofia) lê só pelo id e grava na loja lida.
- **Mensagens de agendamento:**
  - a reserva é única por chave;
  - uma reserva de outro escopo ou não concluída bloqueia o envio;
  - um ACK vazio (liberar a reserva, gravar o recibo ou gravar o marcador) não conta como gravado;
  - o marcador só alcança o agendamento da loja; o mesmo id em outra loja fica intacto.
- **Prova nova no banco:** `tests/sql/google-gravar-evento-comportamento.sql` (`npm run test:db-local`) EXECUTA `brizu_gravar_evento_google`, com os próprios dados criados na transação. Cobre chave diferente e conexão desconectando (`mudou`, sem gravar), loja ou profissional trocados (`nao_encontrado`), `ok` grava, o segundo envio dá `ja_tem` sem sobrescrever, o agendamento vizinho fica intacto, e só o `service_role` executa (anon e authenticated são barrados, também na execução real). Complementa `supabase/verificacoes/google-evento-recibo.sql`.
- **Prova de mutação:**
  - no src (outbox, Agenda e entrega): 33 mutações pegas. As que sobreviveram são equivalentes: com `.single()`, a resposta vazia já volta como erro; com erro, o `count` vem nulo; um erro na RPC cai em "resultado ≠ ok"; e o estado 200 só existe com "sent";
  - na função SQL: 11 de 11 pegas.
- **Auditorias:**
  - o DeepSeek aprovou nas cinco rodadas;
  - o Codex teve um ALTO (a RPC só era modelada) e quatro MÉDIOS (contagens sem posição, chamadas sem loja, isolamento — não procedia, provado por mutação —, prova SQL dependente dos dados locais), todos resolvidos; aprovou na quinta rodada.
- **Pendência (src, para o orquestrador):** `syncAppointmentToGoogle`, `unsyncAppointmentFromGoogle` e os fluxos da Sofia chamam a Agenda sem `shopId`. Hoje a leitura é só por id, que é uuid global, e a gravação usa a loja lida. Exigir a loja em todos os chamadores é mudança de src.

## Aplicado — /admin/agenda mais rica (2026-12-01)

- **Cartão** (`timeline-day.tsx`):
  - cliente e selos, serviço, status em texto, duração e preço;
  - cancelado continua riscado;
  - `data-testid` e `data-status` mantidos.
- **Selos** (`selos-agendamento.ts`, só dado real):
  - **aniversário:** no dia, ou até 6 dias antes ou depois;
  - **frequente:** o MESMO critério do segmento de `client_intelligence`, ou seja, 5+ concluídos e o último há até 45 dias. A última visita concluída vem embutida na mesma consulta e é conferida em JS (status, passado, loja);
  - **clube:** só se o plano tem `clube_assinatura` e o cliente tem assinatura ativa DESTA loja.
- **Linha da hora atual** na visão Dia, no relógio da loja, atualizada a cada minuto (`grade-dia.ts`).
- **Intervalo (almoço):** sai de `business_hours.break_*`, hachurado como os bloqueios.
- **Topo:** "Hoje" e "+ Novo" em destaque, com 44 px. O "+ Novo" abre no próximo slot e respeita o fechamento real e o dia fechado.
- **Contagem do dia** ao lado de cada profissional, sem cancelados.
- **Consultas:**
  - os campos novos só entram na consulta única da visão Dia, com fallback sem selos se ela falhar;
  - o plano é lido uma vez por loja;
  - `loadBlocks` com `allSettled`;
  - a troca de loja zera dados, detalhe e reserva da loja anterior.
- **Prova na tela**, na loja de teste, com um cenário temporário desfeito no fim:
  - desktop no tema escuro e 390 px no tema claro, posições conferidas;
  - contraste AA medido: claro 5,09 e 9,45; escuro 9,83;
  - sem rolagem lateral.
- **Testes:** `selos-agendamento` e `agenda-linha-agora`, por comportamento. CI: eslint 0, vitest 28/28; tsc sem erro nos arquivos do lote.
- **Auditorias:** DeepSeek adversarial aprovado (`DZ23-Memoria/60-auditorias/2026-12-01-062356-341-3566ab-brizu-qwen-adversarial.md`). Codex adversarial em 5 rodadas, com todos os altos corrigidos; a última deixou só os 2 médios abaixo.
- **Pendências:**
  - **Recepção sem selo de clube:** a RLS de `subscriptions` só permite gerente. Exige política nova no banco.
  - **Custo da última visita:** a subconsulta é por agendamento. Medir com volume e, se preciso, criar índice composto `(client_id, shop_id, status, starts_at)` ou RPC.
  - **"+ Novo":** não confere a disponibilidade do profissional; quem valida é o banco.
  - **Card que termina no início da grade:** aparece colado no topo (comportamento anterior).

## Aplicado — correção 11, mock único: sincronização retroativa do WhatsApp (2026-12-01)

`tests/unit/evolution-sync-history.test.ts` trocou o mock feito à mão pelo mock único. `shops`, `whatsapp_conversations` e `whatsapp_messages` passam a ser tabelas de verdade, com as chaves únicas do banco (`shop_id+phone` e `shop_id+external_id`). Uma OUTRA loja tem uma conversa com o mesmo telefone, e o acesso passa pelo RPC `is_shop_primary_owner`.

- **Isolamento entre lojas:** a mensagem vai para a conversa desta loja, e a conversa da outra fica intacta, inclusive o nome do contato. A releitura das conversas criadas filtra pela loja; a ordem das linhas no banco não é garantida.
- **Acesso:** quem não é o dono principal não fala com o provedor nem grava nada.
- **Mensagem já gravada:** não é sobrescrita (o status "lida" não volta a "entregue"), e `messagesInserted` conta só as novas.
- **Retomada:** a página regravada não duplica nada.
- **Paginação:** os casos anteriores continuam valendo.
- **Mock único (`tests/setup/supabase-mock.ts`):**
  - upsert com `ignoreDuplicates` agora é `ON CONFLICT DO NOTHING`: a linha existente, ou repetida no mesmo lote, fica como está, sem 23505 e fora do `count`;
  - `whatsapp_conversations` ganha id padrão;
  - há casos novos em `tests/unit/supabase-mock.test.ts`.
- **Suíte completa:** 2438/2438.
- **Prova de mutação:** 12 mutações em `evolution.functions.ts`, todas pegas: acesso, loja nas leituras e gravações, conflito de contatos, erro de leitura e de gravação, mensagem sem id e `ignoreDuplicates`.
- **Auditorias:** o Codex teve um MÉDIO (duplicata dentro do lote), resolvido, e aprovou na 2ª rodada. O DeepSeek aprovou nas duas rodadas.
- **Observação sobre o mock (comportamento antigo, fora deste lote):** em upsert DO UPDATE com chave repetida no mesmo lote, o Postgres dá erro 21000, mas o mock só recusa se a tabela tiver `unicas` declaradas. O mock também não valida se `onConflict` corresponde a um índice único.
- **Pré-voo:** a falha do `pre-voo-migracoes` vinha da cópia antiga da CI; no HEAD limpo passa (2/2).

## Aplicado — correção 11, mock único: contatos do Google (2026-12-01)

`tests/unit/google-contatos-sincronizar.test.ts` trocou o mock feito à mão pelo mock único. Cliente, profissional, lojas, conexões do Google e vínculos de contato passam a ser tabelas de verdade. Há um OUTRO profissional com o mesmo e-mail e a mesma credencial cifrada. A reconexão "no meio" e a troca de reserva acontecem mudando a tabela dentro da resposta do Google, como no mundo real.

- **Conexão vencida:**
  - um 401 marca como vencida só a conexão deste profissional e desta credencial; o outro profissional fica conectado;
  - um 401 atrasado depois de reconectar não derruba a conexão nova;
  - uma conexão sem credencial também é marcada só para este profissional.
- **Vínculo:**
  - o vínculo é gravado só na reserva desta tentativa;
  - a reserva tomada por outro processador não é confirmada nem apagada;
  - um vínculo com contato salvo não é apagado;
  - se o contato sumiu do Google, ele é gravado, esquecido e recriado, nessa ordem.
- **Reserva:**
  - o caso de erro na reserva pede nova tentativa;
  - 401 com falha ao soltar a reserva: o servidor tenta soltar, a reserva fica sem contato e vence; a próxima tentativa busca pelo marcador antes de criar e não duplica.
- **Fila:** o caso que lia o TEXTO de `channel-handlers` virou comportamento em `tests/integration/outbox-channel-delivery.test.ts`. Um pedido inválido (sem cliente, sem profissional ou com cliente diferente do agregado) falha na fila sem sincronizar; um pedido coerente sincroniza com a loja do evento.
- **Prova nova no banco:** `tests/sql/contatos-reserva-comportamento.sql` (`npm run test:db-local`) EXECUTA `brizu_reservar_contato_google` e `brizu_renovar_reserva_contato` com dados próprios:
  - `negado` para cliente de outra loja; `criar` com conta normalizada;
  - `ocupado` sem estender o prazo;
  - `reconciliar` com senha nova e prazo renovado quando vence;
  - `atualizar` com contato salvo;
  - `reconciliar` esquecendo o contato ao trocar de conta ou de profissional;
  - renovar só com a senha certa, sem contato, estendendo o prazo;
  - só o `service_role` executa.
- **Prova de mutação:**
  - no src: 13 mutações pegas; 1 é equivalente (a loja da reserva = a do evento, que já é conferida contra a do cliente);
  - nas funções SQL: 15 de 15.
- **Auditorias:**
  - o Codex teve dois ALTOs: a RPC só era modelada, resolvido com a prova SQL; e a falha ao soltar a reserva, que ele mesmo rebaixou para MÉDIO. Aprovou na 3ª rodada;
  - o DeepSeek aprovou nas três rodadas.
- **Suíte completa:** 2451/2451.
- **Pendência (src, para o orquestrador):** `soltarReserva` em `src/lib/google-contatos.server.ts` não confere o erro nem as linhas do DELETE. No 401, o evento é confirmado mesmo se a reserva não foi solta. Não há perda nem duplicação: a reserva vence em 60 s e a próxima sincronização reconcilia. Mas não há nova tentativa automática até outra sincronização (ex.: reconectar reimporta).
- **Observação (src, baixa):** um `payload` nulo no evento `google_contacts` dá TypeError em vez de `google_contacts_payload_invalido`; o efeito na fila é o mesmo (falha).

## Aplicado — correção 11: fidelidade do mock único ao Postgres nas gravações (2026-12-01)

`tests/setup/supabase-mock.ts` passa a reproduzir o banco nos casos em que antes gravava estado impossível:

- **Upsert DO UPDATE com a mesma chave do `onConflict` duas vezes no lote:** dá `21000` ("cannot affect row a second time"), com ou sem `unicas`, e nada é gravado. A chave é conferida já com os DEFAULTs aplicados; chave nula nunca repete.
- **`onConflict` sem índice único correspondente:** dá `42P10` quando a tabela declara `unicas`, inclusive com `ignoreDuplicates`. O alvo é um conjunto de colunas: "a, a" vale como (a), como no Postgres (conferido no banco local). Sem `unicas`, o mock não conhece os índices e segue permissivo.
- **`unicas` com várias chaves por tabela** (`[["a"], ["b", "c"]]`). Com chaves declaradas, a chave primária `id` também é conferida.
- **Unicidade conferida linha a linha, na ordem do lote, numa cópia** (o Postgres confere os índices a cada linha):
  - um DO UPDATE que colide com OUTRA chave única dá `23505`, assim como uma atualização e uma inserção do mesmo lote que colidem entre si, ou uma troca de valores dentro do lote;
  - nada muda (atomicidade);
  - NULL nunca repete (NULLS DISTINCT);
  - `unicas` vazio não é chave.
- **Casos novos em `tests/unit/supabase-mock.test.ts`.** Suíte completa: 2458/2458.
- **Auditorias:**
  - o Codex teve um ALTO (DO UPDATE sem conferir as outras chaves) e dois MÉDIOS (21000 antes dos DEFAULTs; `id` aceito mas não conferido), todos resolvidos; aprovou na 3ª rodada;
  - o DeepSeek aprovou nas três; o MÉDIO dele (conferir linha a linha) também foi resolvido.
- **Limites que ficam:**
  - o mock supõe a chave primária `id` (é o alvo padrão do upsert);
  - quando uma violação de outra chave única e o 21000 acontecem no mesmo lote, o mock responde 21000 primeiro, enquanto o banco pode responder pela linha que vier antes.

## Aplicado — correção 11, mock único: renovação dos canais do Google Agenda (2026-12-01)

`tests/unit/google-agenda-renovar.test.ts` trocou o mock feito à mão pelo mock único. Profissionais, bloqueios e agendamentos passam a ser tabelas de verdade, com OUTRO profissional e OUTRA loja; as funções da fila e da trava respondem como as migrações.

**Releitura (casos novos):**
- remove só os bloqueios do Google deste profissional e desta loja, e regrava no mesmo id o bloqueio cujo evento continua na agenda;
- um agendamento deste profissional e desta loja não vira bloqueio; o de outra loja, de outro profissional ou cancelado vira.

**Textos que viraram comportamento:**
- **Rota:**
  - sem `CRON_SECRET`: 503;
  - sem o Bearer certo: 401, e o Bearer recebido passa pela comparação em tempo constante;
  - Bearer certo: 200;
  - erro do banco: 503;
  - sem o segredo do webhook: 503, a reserva volta sem espera e nada é gravado nem chamado.
- **Prova nova no banco, `tests/sql/google-renovacao-prioridade-comportamento.sql`** (`npm run test:db-local`, que também roda no banco descartável do CI do GitHub), com dados próprios. Complementa `supabase/verificacoes/google-renovacao-fila.sql`:
  - **Prioridade:** canal sem aviso, depois quem vence antes, depois a releitura pendente;
  - **Quem fica fora:** a releitura só pendente quando `_so_canal` está ligado; quem está esperando ou desconectado sempre;
  - **Limites:** limite mínimo de 1; a reserva segura a conexão por 15 min e marca a releitura de quem troca de canal;
  - **Liberar:** só a mesma reserva; espera 0 volta já; teto de 1 dia; `_reler_pendente` nulo mantém o valor;
  - **SKIP LOCKED:** `FOR UPDATE SKIP LOCKED` conferido na função EM VIGOR;
  - **Agendamento:** `brizu_agendar_renovacao_google` agenda às :15, com o comando INTEIRO conferido (um único POST na rota, com `Bearer ` e `CRON_SECRET` e a URL lidos do Vault na hora) e sem duplicar. Faltando um segredo, devolve false e o `cron.job` fica idêntico, linha completa (conferido apagando cada segredo num sub-bloco desfeito). Num banco sem configuração, confere só o "não agenda";
  - **Privilégios:** só o `service_role` executa as funções da fila, do agendamento, da releitura e da troca de canal.
- **Roteiro de deploy:** fica uma conferência de texto, porque ele roda só contra a produção.

**Rota corrigida pelo orquestrador:** `src/routes/api/public/hooks/google-agenda-renovar.ts` aceitava o segredo sem o esquema Bearer; agora o segredo puro dá 401.

**Mock único:** ganhou `like`/`ilike` (`%` ou `*`, `_` em modo unicode, `\` escapa, NULL nunca casa).

**Prova de mutação:**
- src e rota: 16 de 16;
- funções SQL: 28 pegas e 1 equivalente (o `cron.schedule` com o mesmo nome já atualiza o job, então o `unschedule` antes é redundante).

**Auditorias:**
- **Codex** (6 rodadas): os MÉDIOS dos testes foram resolvidos — privilégio do agendador, roteiro de deploy, comando do cron conferido inteiro, linha completa do `cron.job`, falta de cada segredo. O último é de src e fica pendente.
- **DeepSeek:** reprovou nas rodadas 1 e 3. O ALTO (provas fora do CI) foi refutado: o runner varre `tests/sql` e o CI do GitHub roda o `test:db-local`. Os demais pontos foram resolvidos, e ele aprovou nas rodadas 2, 4, 5 e 6.

**Pendências (para o orquestrador):**
- (a) `brizu_agendar_renovacao_google` aceita segredo VAZIO no Vault e agenda uma rotina que falha a cada hora; validar `nullif(trim(...), '')` antes de agendar (migração);
- (b) o roteiro `supabase/verificacoes/deploy-rotinas-agendadas.sql` poderia conferir o comando inteiro, como a prova nova;
- (c) as provas SQL novas desta sessão dependem de uma loja com profissional (e serviço) no banco; o banco descartável do CI começa vazio;
- (d) `whatsapp-qualquer-integracao` falhou uma vez na suíte completa por tempo (abort); sozinho passa 3/3.

## Aplicado — conferência na Stripe das faltas em cobrança (migração 20261124001710, 2026-12-01)

L3 (dinheiro). Pedido do orquestrador depois da correção 2c: uma ferramenta que tira da cobrança (`pending`) as faltas cuja cobrança ficou sem resultado gravado, sem nunca cobrar de novo.

- **Conferência** (`src/lib/cobranca-falta/conferencia.server.ts`):
  - só lê a Stripe;
  - procura as tentativas da falta de três jeitos: o PaymentIntent gravado, a lista de PaymentIntents de cada customer já usado na falta (listagem consistente) e a busca pela metadata `dz23_event_id`;
  - só aceita uma cobrança com vínculo PROVADO (`comVinculoProvado`): metadata de loja e cliente no PaymentIntent, customer entre os da falta, e customer na Stripe com a metadata desse cliente e dessa loja.
- **Desfechos**:
  - uma cobrança provada → `paid`, com a receita no razão;
  - nenhuma tentativa viva depois da carência (15 min pelo relógio do BANCO, `brizu_falta_parada_ha`) → `failed`;
  - cobrança dupla, valor divergente, cobrança sem prova de vínculo ou tentativa viva há mais de 24 h → conferência manual (a falta segue `pending`);
  - 3DS parado há mais de 24 h → cancelado na Stripe (cancelar só impede a cobrança).
- **Receita idempotente**:
  - `finance_entries.external_ref` com índice único (`shop_id, external_ref`); só o servidor grava a coluna (gatilho com prova por papel em `supabase/verificacoes/referencia-externa-so-servidor.sql`);
  - `paid` é gravado junto com a marca "receita a lançar", que só sai depois do lançamento;
  - o cron retoma o lançamento, e a data da receita é a do Charge.
- **Cobrança (`chargeNoShowEvent`)**:
  - cada tentativa fica registrada ANTES da Stripe, em `brizu_tentativas_cobranca_falta`; sem esse registro, a cobrança não acontece;
  - a gravação final e todas as gravações depois da Stripe fazem compara-e-troca pela marca da reserva;
  - só conta como recusa definitiva `StripeCardError`, ou `StripeInvalidRequestError` com 400/402/404; todo o resto é incerto e fica `pending`;
  - cobrar de novo uma falta `failed` exige 1 hora parada (relógio do banco) e nenhuma tentativa paga ou viva na Stripe; se aparecer uma, a falta volta para conferência.
- **Cron** (`/api/public/hooks/faltas-conferencia`, a cada 10 min, agendado pela 001710 no padrão da 001560):
  - `CRON_SECRET` comparado por SHA-256 em tempo constante; segredo com 32 ou mais caracteres no app e no Vault, uma linha só de cada segredo, https salvo host local;
  - a fila tem os alertas de dinheiro em rodízio, sem carência, e as demais faltas depois da carência;
  - reconfere por 7 dias as faltas liberadas, também em rodízio, e reabre a falta se aparecer cobrança tardia provada;
  - responde 500 se a rotina falhou ou ficou incompleta, 409 se houver dinheiro para alguém olhar (em toda rodada, enquanto não se resolver), e 200 se tudo se resolveu.
- **Tela**: botão "Conferir na Stripe" para a gerência em `/admin/protecao`. Não foi verificado na tela: o login de teste está num arquivo que esta sessão não pode ler.
- **Provas**:
  - 106 testes de unidade (conferência, cobrança e rota);
  - prova SQL por papel do `external_ref`, do caminho `service_role` e do gatilho de `updated_at`, com mutação conferida;
  - migração aplicada duas vezes no banco local (idempotente) e job agendado.
- **Pendências (não são de dinheiro, ou são decisão registrada)**:
  - sem vínculo provado, a cobrança fica em conferência manual (409 em toda rodada) e nunca vira `paid` sozinha (decisão; o Codex exigiu a prova);
  - a espera de 1 hora também vale para `failed` por recusa de cartão (decisão conservadora; a marca é editável pela loja);
  - aviso por WhatsApp ao cliente quando a conferência resolve a falta antes da cobrança;
  - categoria "Multa por falta" pode duplicar em corrida (só cosmético);
  - o índice único de `finance_entries` é criado sem `CONCURRENTLY` (janela de bloqueio no deploy; tabela pequena hoje);
  - customers criados antes da correção 2c, sem a metadata `dz23_*`, caem em conferência manual (não há em produção);
  - em produção, `auth.role()` precisa vir como `service_role` (formato novo de chaves do Supabase);
  - o botão não tem limite de frequência;
  - `brizu_tentativas_cobranca_falta` não está nos tipos gerados (o código usa conversão de tipo);
  - "falha da rotina" e "orçamento de tempo esgotado" ainda não se distinguem na marca de erro.
- **Auditorias**: Codex adversarial em 25 rodadas e DeepSeek adversarial em 25 rodadas (pareceres em `DZ23-Memoria/60-auditorias/*-wt-conf-qwen-adversarial.md`). A rodada 25 voltou sem crítico nem alto nos dois; os médios de dinheiro dela foram corrigidos antes do commit, conforme o critério do orquestrador.

## Aplicado — segredos das rotinas de cron e trava de deploy (migração 20261124001750, 2026-12-01)

Pedido do orquestrador, a partir de apontamentos da C11 (Codex).

- **Agendador da renovação do Google** (`brizu_agendar_renovacao_google`) usa a MESMA regra da 001710 e da trava de deploy:
  - `CRON_SECRET` com 32 ou mais caracteres e sem espaços;
  - `BARBER_HOOK_BASE_URL` `https://dominio`, com porta de 1 a 65535 e sem caminho, barra final, query, fragmento nem credencial (salvo `http` em host local de desenvolvimento);
  - uma linha só de cada; com o Vault ausente, devolve `false` sem falhar.
  
  O contrato não muda: com configuração inválida, devolve `false` e não toca rotina nenhuma.
- **Reparo** (`brizu_reparar_rotina_renovacao_google`, chamado no fim da migração): com a configuração válida, reagenda; inválida, DESAGENDA e diz o porquê (`desagendada:<motivo>`, mais um WARNING; nunca calado).
- **Trava de deploy** (`supabase/verificacoes/deploy-rotinas-agendadas.sql`): confere as 8 rotinas (única, ativa, no horário certo) e o comando de cada uma BYTE A BYTE, pelo MD5 do comando gravado com só a quebra de linha normalizada. Adulteração dentro de literal (ex.: `'Bearer '` virando `'Bearer  '`) é acusada. Quem mudar o comando de uma rotina numa migração atualiza o MD5 na trava no mesmo commit.
- **Decisão (orquestrador)**: a URL com barra final é recusada, como já faz a trava. Se a produção tiver barra final, o reparo desagenda dizendo `url_com_barra_final`.
- **Risco aceito (R12 do PLANO)**: um segredo trocado para valor inválido depois do agendamento quebra a rotina até alguém corrigir. Mitigação no `docs/deploy/coolify-variaveis.md`: rodar a trava depois de trocar segredo e, se falhar, o reparo.
- **Provas**:
  - `supabase/verificacoes/renovacao-google-segredo-vazio.sql` recusa 22 valores inválidos (5 de `CRON_SECRET`: vazio, só espaços, curto, espaço no meio, quebra de linha; 17 de URL: vazio, só espaços, esquema errado, http público, caminho, espaço, quebra de linha, barra final, query, fragmento, portas 0 e 99999 no https, credencial, portas 0 e 99999 em `localhost` e em `host.docker.internal`) e cobre o reparo: desagenda com o motivo, devolve `sem_rotina:<motivo>` sem rotina, e recria uma rotina ausente igual à de antes (horário, ativa, comando);
  - mutações acusadas: a função antiga é pega pela prova, e três adulterações do comando são pegas pela trava;
  - `tests/sql/google-renovacao-prioridade-comportamento.sql` (C11) segue passando.
- **Pendências**: a mesma regra ainda não foi levada aos outros agendadores (faxina, rotina de cobrança, varredura); o índice dos MD5 fica escrito à mão na trava.
- **Auditorias**: Codex adversarial e DeepSeek adversarial, 4 rodadas cada. Os dois altos da rodada 4 tiveram decisão do orquestrador (pendência R12 e igualdade com a trava).
- **Rodada 5 (2026-12-01, sobre o reparo e os textos)**: nenhum crítico nem alto. Correções por cima:
  - `docs/deploy/coolify-variaveis.md` agora traz os três retornos do reparo (`agendada`, `desagendada:<motivo>`, `sem_rotina:<motivo>`) e diz para rodar como `postgres`;
  - a prova cobre `http://host.docker.internal:99999`, o retorno `sem_rotina:<motivo>` e confere pelo hash que os dois segredos (não só o `CRON_SECRET`) voltaram iguais.
  - Segredo duplicado no Vault não acontece: há índice único no nome (`vault.secrets_name_idx`), então o `LIMIT 1` do reparo lê a única linha e o motivo é o verdadeiro.
  - **Pendências registradas** (sem dinheiro, sem nova rodada):
    - URL só com IP (sem domínio) é recusada, como na trava;
    - a migração só avisa (WARNING) quando desagenda, então rodar a trava depois do deploy segue obrigatório;
    - a mensagem de falha da trava não mostra o MD5 esperado e o obtido.
- **Rodadas 6 e 7**: a prova passou a desagendar de verdade e conferir que o reparo recria UMA rotina igual (horário, ativa, comando).
  - Na rodada 7, o Codex aprovou sem achados e o DeepSeek aprovou com baixos.
  - **Pendências de cobertura** (baixos):
    - a rotina recriada é comparada com a de antes, não com o literal da migração (o comando canônico é conferido pela trava de deploy, por MD5);
    - o retorno `agendada` com a rotina já presente não tem caso próprio.

## Aplicado — correção 11, mock único: autocorreção da instância Evolution (2026-12-01)

`tests/unit/evolution-instance-self-heal.test.ts` trocou o mock feito à mão pelo mock único. `shops`, com a unicidade real do nome da instância, e `whatsapp_audit_logs` passam a ser tabelas de verdade, e há OUTRA loja com instância própria.

**Modelo das funções da operação:** agora é por loja (pelo `_shop_id`, como `evolution_instance_operation_leases`) e espelha as funções reais:
- o finalize de um "disconnecting" exige o MESMO nome de instância (senão dá 40001 `instance_binding_changed`);
- o "present" exige nome;
- a liberação de um "disconnecting" vira "absent" quando a loja não tem mais instância;
- sem operação, finalizar e liberar devolvem nulos.

**O que os testes conferem:**
- Em todo caso, a outra loja (linha e operação) fica intacta e toda auditoria é desta loja.
- **Casos novos:**
  - um logout pendente numa loja não bloqueia o DELETE da outra, e cada chamada ao provedor vai com o nome da sua instância;
  - um vínculo trocado durante o logout é recusado, nada vira "desconectado" e a operação é liberada;
  - uma compensação que também falha sobe como `evolution_instance_compensation_failed`, sem auditoria de sucesso e com a operação liberada.

**Prova nova no banco:** `tests/sql/evolution-release-comportamento.sql`, com dados próprios e conferência de limpeza depois do ROLLBACK. EXECUTA `release_evolution_instance_operation`:
- sem operação, ou com token ou geração errados, não libera;
- com token e geração certos, libera mantendo a intenção;
- "disconnecting" volta a "present" se a loja ainda tem instância, ou vira "absent" se não tem;
- a operação da outra loja fica intacta;
- só o `service_role` executa.

Executa também a guarda real de `finalize_evolution_instance_operation`: vínculo trocado no meio dá 40001, a loja fica intacta e a operação é mantida; com o nome certo, desconecta.

**Prova de mutação:** 8 de 8 no src; 8 de 8 na liberação; 2 de 2 na guarda de vínculo.

**Auditorias:**
- **Codex:** quatro rodadas. Resolvidos os ALTOs do modelo global, do finalize sem guarda e das lojas homônimas. O ALTO final é de política de CI, não destas provas: o job `banco-descartavel`, que roda o `test:db-local`, é informativo (`continue-on-error`) e não bloqueia o release. Fica como pendência do orquestrador, com aprovação da dona.
- **DeepSeek:** reprovou na 2ª rodada (nomes de instância iguais); resolvido, aprovou na 3ª.

**Suíte completa:** 2488/2488.

## Aplicado — selo de clube para toda a equipe da loja (migração 20261124001720, 2026-12-01)

Fecha as duas pendências do lote da `/admin/agenda`. Decisões do orquestrador: não abrir a RLS de `subscriptions`; índice só depois de medir e, por fim, fora da migração.

- **Função `brizu_clientes_com_clube(_shop_id, _client_ids)`** (SECURITY DEFINER, `search_path = pg_catalog, pg_temp`):
  - devolve só QUAIS clientes têm clube ativo NAQUELA loja; plano, preço e ciclo não saem;
  - exige `auth.uid()` da equipe da loja (`is_shop_staff`), senão 42501;
  - o cliente também tem de ser da loja (JOIN em `clients` por `shop_id`): uma assinatura antiga de um cliente que mudou de loja não confirma nada;
  - no máximo 500 ids por chamada (22023);
  - EXECUTE só para `authenticated`.
- **Prova por papel** (`supabase/verificacoes/clientes-com-clube.sql`, pelo `test:db-local`, como `authenticator`):
  - a recepção e a dona veem só o cliente ativo da loja; pausado, sem clube, de outra loja e o cliente movido ficam de fora;
  - a recepção continua lendo 0 assinaturas direto;
  - gerente de outra loja, usuário sem vínculo e anon recebem 42501; lista de 501 ids, 22023;
  - mutação sem o JOIN em `clients`: a prova falha.
- **Agenda:**
  - o selo de clube vem da função, em efeito próprio: a grade não espera nem recarrega por ele;
  - lotes de 500 ids; lote com erro, rejeitado ou sem dado = nenhum selo (nunca selo parcial);
  - agendamentos, bloqueios, profissionais, expediente, plano e clube ficam amarrados à loja que os leu: no render da troca de loja a grade sai vazia, nada da anterior.
- **Índice da "última visita concluída"** (`appt_cliente_loja_concluidos_idx`, `(client_id, shop_id, starts_at DESC) WHERE status = 'completed'`):
  - EXPLAIN na espaco-aurora (771 agendamentos; dia mais cheio, 26): sem o índice, 350 buffers e, no pior caso (cliente sem visita concluída), 785 linhas descartadas em 1,68 ms; com ele, 31 buffers, Index Only Scan, 0 descartadas, 0,107 ms;
  - fica FORA das migrações: `docs/deploy/indices-pos-deploy.sql`, com `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, só pelo psql (o SQL Editor roda em transação e o comando falha);
  - pós-voo, passo 2 + trava 2b: o índice existe, é da tabela certa, tem a definição esperada, tipada (`pg_get_indexdef`, só sem o prefixo `public.`) e está válido (`indisvalid`, `indisready`);
  - provado no banco local: sem o índice e com predicado errado, a trava dá ERRO; com o índice certo e com `search_path` sem `public`, ok;
  - `pre-voo.md`, seção "Depois do deploy", cita o arquivo; `tests/unit/pos-voo-migracoes.test.ts` amarra o passo 2 ao arquivo de índices (mesmo cálculo na trava, todo índice com CONCURRENTLY e definição igual).
- **CI:** eslint 0, tsc 0; vitest dos arquivos do lote verde; `test:db-local` completo 49/51, com `clientes-com-clube.sql` e as paridades (365 funções, 354 políticas) OK. Falharam `assistente-publicar-concorrencia.sh` e `pedido-humano-concorrencia.sh` (733 s e 555 s, com a limpeza não concluída e dados de teste deixados no banco local), ambos fora deste lote e verdes numa rodada anterior desta sessão; `brizu-feriados-concorrencia.sh` falhou uma vez em outra rodada e passou ao repetir. As três são pendências registradas para o plano.
- **Auditorias:** o Codex teve altos na 1ª e na 2ª rodadas (índice bloqueante, cliente movido, pós-voo sem definição, troca de loja), todos corrigidos, e aprovou na 3ª. O DeepSeek aprovou nas 5 rodadas; os médios (spinner preso no clube, dupla carga da grade, SQL Editor) foram corrigidos; o do cast no pós-voo ficou com a posição do Codex (comparação tipada: o tipo vem das migrações).
- **Pendente:** regenerar `types.ts` com a função nova (a chamada usa uma assinatura tipada local). Baixos do DeepSeek não corrigidos: o selo de clube da carga anterior da MESMA loja fica visível até a nova resposta (evita piscar; nunca de outra loja); a prova da definição do índice no pós-voo é manual no banco local, não do `test:db-local`.
## Aplicado — gerência da loja sem o super_admin da plataforma (migração 20261124001730, 2026-12-01)

Pedido do orquestrador, a partir do levantamento da correção 2c.

- **Regra nova de `is_shop_manager`:** dona da loja, ou membro `owner`/`admin`/`manager` DAQUELA loja.
  - Saiu o ramo "qualquer super_admin, em qualquer loja".
  - Ficaram iguais: nome, assinatura, `SECURITY DEFINER`, `search_path=pg_catalog` e a guarda de quem chama (servidor, sessão do banco ou o próprio usuário).
  - A migração normaliza o EXECUTE: nada para `PUBLIC` nem `anon`, que já não tinham EXECUTE antes; só `authenticated` e `service_role`, além do dono.
  - A migração termina numa checagem que falha se algo divergir: dono `postgres`, atributos, guarda, lista de papéis, ausência de papel de plataforma e grants.
  - Testada com violações desfeitas: grant para `anon` e para `PUBLIC`, `SECURITY INVOKER`, dono `supabase_admin` e revoke de `service_role` são todos acusados.
- **O que muda na prática:** pela API, o super_admin deixa de ler cupons, NPS, planos e assinaturas de clube de qualquer loja.
  - Também deixa de passar na guarda do `redeem_reward_safe` (resgate de prêmio).
  - O super_admin que é só recepção de uma loja passa a ter o acesso da recepção, e não mais o da gerência em tudo.
- **Quem segue igual:** dona, membro owner, admin, gerente, recepção, profissional e cliente. A comparação célula a célula da prova com a função antiga e com a nova mostrou que só os dois papéis de plataforma mudaram.
- **`redeem_reward_safe` (chamador `src/lib/loyalty.functions.ts`):**
  - não confia na loja enviada pelo usuário;
  - confere `is_shop_member` pela sessão do próprio usuário;
  - chama pelo servidor com `p_created_by = context.userId`, do token;
  - o banco refaz a conferência com `is_shop_manager`, agora estrita.
- **/platform:** nenhuma rota nem `platform-*.functions.ts` usa essas 13 tabelas ou as 4 funções pela API. As 19 políticas valem só para `authenticated`. Não há fluxo a migrar para `service_role`; se o suporte precisar mexer numa loja, será por rota própria do servidor com auditoria.
- **Prova:** `supabase/verificacoes/gerencia-sem-super-admin.sql`, registrada no `test-db-local`.
  - 12 papéis, incluindo token sem usuário, × 48 superfícies = 598 células esperadas.
  - Cobre leitura, alteração, inclusão e exclusão nas 13 tabelas, mover a linha para outra loja e as 4 funções.
  - Cobre a guarda contra usuário forjado: logado como X, perguntar pela dona ou pelo gerente.
  - Cada tentativa é desfeita.
  - O gatilho de validação do pacote fica desligado só dentro da prova, para a inclusão chegar à RLS.
  - Mutações acusadas: volta do super_admin, membro sem filtro de loja, dona sem filtro de loja, sem a guarda de quem chama e inclusão da recepção.
- **Auditorias:** Codex e DeepSeek adversariais, 3 rodadas cada.
  - **Rodada 1:** dono e guarda na checagem; prova contra usuário forjado; célula de pacote mascarada.
  - **Rodada 2:** ACL sem exigir entrada explícita do dono; normalização do EXECUTE.
  - **Rodada 3:** o Codex aprovou sem achados e o DeepSeek aprovou.
  - Os dois baixos da rodada 3 foram aplicados sem nova rodada: `position()` em vez de `LIKE`, e o token separado da execução.
- **Pendência (fora do lote):** `scripts/cutover/reconciliar-acl-funcoes.sql` concede `redeem_reward_safe` a `anon` e `authenticated`.
  - Se esse roteiro rodar depois das migrações, qualquer logado chama a função com `p_created_by` nulo, e a guarda de gerência é pulada.
  - Fica para o dono do corte decidir.

## Aplicado — roteiro de ACL do corte espelha as migrações (2026-12-01)

Pedido do orquestrador, a partir do aviso do lote 001730.

**Problema.** `scripts/cutover/reconciliar-acl-funcoes.sql` era uma foto do ACL do projeto de origem (dz23barber). Rodado depois das migrações, devolveria EXECUTE a `anon` e `authenticated` em cerca de 97 pares função/papel que as migrações tiraram, entre eles:
- `redeem_reward_safe`, que só o servidor pode executar; com `p_created_by` nulo, a guarda de gerência seria pulada;
- `hold_slot`, `cancel_appointment`, `has_role`, `consume_package_session`, `get_shop_sensitive_settings` e `list_services_admin`.

Ele também citava funções do `unaccent`, que não existem no banco migrado.

**Agora.** O roteiro é GERADO por `scripts/cutover/gerar-reconciliar-acl-funcoes.sql` a partir do banco com todas as migrações. Não se edita à mão.
- É uma transação só (`ON_ERROR_STOP`, `BEGIN`…`COMMIT`).
- Começa por um pré-voo que falha sem mudar nada se faltar `anon`, `authenticated` ou `service_role`.
- Tira o EXECUTE de todo papel, menos o dono, em toda rotina de `public` do banco alvo, inclusive nas que só existam nele.
- Devolve exatamente o EXECUTE das migrações (321 rotinas, `ON ROUTINE`, todos os tipos).
- Alinha o privilégio padrão de funções do `postgres` em `public` e no global, e confere no fim; se divergir, desfaz tudo.

**Prova.** `tests/sql/acl-corte-espelha-migracoes.sh`, na lista fechada do `test-db-local`. Ela confere quatro coisas:
- o arquivo é igual ao que o gerador produz;
- a cobertura é independente do gerador: as rotinas citadas no roteiro são exatamente as de `public` que não são de extensão;
- num banco ANTIGO simulado, o roteiro deixa tudo igual às migrações, inclusive GRANT OPTION, grantor e privilégio padrão. A simulação traz grants a mais para `anon`, `authenticated`, `PUBLIC` e um papel extra com GRANT OPTION, e o padrão aberto em `public` e no global;
- `anon` e `authenticated` não executam `redeem_reward_safe`; o servidor executa.

**Mutações acusadas:**
- `redeem_reward_safe` de volta a `anon`;
- grant de `is_shop_manager` tirado;
- `has_role` de volta a `anon`;
- rotina omitida;
- roteiro sem `BEGIN`.

O roteiro antigo também é acusado.

**Portão da CI.** `SUPABASE_DB_CONTAINER=<contêiner> sh scripts/cutover/conferir-acl-gerado.sh` regera o roteiro sobre o banco recriado só com as migrações (job `banco-descartavel`) e falha se houver qualquer diferença.

**Auditorias.** Codex e DeepSeek adversariais, 4 rodadas.
- Foram corrigidos:
  - na r1: prova autorreferente, roteiro sem transação, sintaxe de procedimento e papéis ausentes;
  - na r2: agregados e grantor;
  - na r3: privilégio padrão que só falhava fechado.
- Os falsos positivos foram mostrados com evidência: `CREATE ROLE` roda dentro de transação, e o grantor continua `postgres`.
- Na r4 o DeepSeek aprovou.
- **Alto do Codex na r4, aceito pelo orquestrador como R14:** o gerador lê o banco local. A mitigação é o portão acima no banco descartável da CI.

**Observações:**
- As migrações de feriados dão EXECUTE a `PUBLIC` em 4 funções: 3 de gatilho, que não podem ser chamadas direto, e `brizu_feriados_nacionais(integer)`, uma função de data sem SECURITY DEFINER. O roteiro só espelha isso.
- Uma rotina que só exista no banco alvo fica executável só pelo dono, sem aviso para os três papéis padrão (baixo do DeepSeek, registrado).

## Aplicado — componentes órfãos e páginas de erro (item 4 do backlog, 2026-12-01)

**(a) Componentes órfãos: 16 arquivos removidos.**

Como achei os órfãos:
- um script resolveu todos os `import` estáticos, `import()` dinâmicos, `lazy()`, `export from`, `require` e `vi.mock` de `src`, `tests`, `e2e`, `scripts` e `supabase/functions`;
- em seguida, um grep pelo nome de cada arquivo confirmou que não há uso.
- O grep apontou dois falsos alarmes: "pagination" só aparece num comentário de `clientes.tsx`, e "sidebar" só em classes CSS (`bg-sidebar`).

O que saiu:
- 9 primitivos do shadcn nunca usados: `input-otp`, `menubar`, `navigation-menu`, `pagination`, `radio-group`, `resizable`, `sidebar`, `toggle-group` e `toggle`;
- `ui/form-context.ts`: não existe `ui/form.tsx` e nada usa `useFormField`;
- `agenda/google-busy-format.ts`: `formatBusyRange` não é usada;
- os que ficaram órfãos por tabela: `navigation-menu-trigger-style`, `separator` (o `CommandSeparator` vem de `ui/command`), `sidebar-context`, `toggle-variants` e `hooks/use-mobile.tsx`, que só o `sidebar` usava.

Na volta final, zero órfãos. `npx tsc --noEmit` passa sem erro.

**(b) Páginas de erro.**
- **404 e erro da raiz** (`src/routes/__root.tsx`): já tinham texto neutro e não mostravam a mensagem nem a pilha do erro. Ganharam a marca Brizu (`BrizuLogo` e `BrizuWordmark`, que acompanha o tema) com link para o início, e o texto "Voltar para o início".
- **Página 500 do servidor** (`src/lib/error-page.ts`, usada por `src/server.ts` e `src/start.ts` quando o SSR falha): estava em INGLÊS e sem marca. Agora:
  - está em pt-BR, com a marca e as cores de `MARCA`, e com `noindex`;
  - não usa JavaScript: "Tentar de novo" é um link para a própria página;
  - nunca mostra a mensagem nem a pilha do erro;
  - os botões têm contraste AA e alvo de toque de 44 px.
- **Nenhuma rota de erro mostra detalhe do erro.** Em telas do app (não são páginas de erro), `error.message` aparece no aviso de falha do login social e na tela da Sofia no admin.

**Pendências:**
- **Manutenção:** o app não tem modo de manutenção. Uma página sem o mecanismo seria escopo novo; fica para decidir.
- **Dependências npm sem uso** depois da remoção: `input-otp`, `@radix-ui/react-menubar`, `-navigation-menu`, `-radio-group`, `-toggle`, `-toggle-group`, `-separator` e `react-resizable-panels`. Não foram tiradas do `package.json`, porque o lockfile é compartilhado.

**Testes:**
- `tsc` passou sem erro e o `eslint` dos arquivos mudados passou.
- Dos 5 testes que leem o `__root`, 4 passaram. O `origem-do-site` estourou o tempo (264 s com a máquina carregada) e não teve asserção falhando. O lote não muda o que ele conta: o `__root` tem as mesmas 2 ocorrências do domínio, e `error-page.ts` tem 0.
- A suíte completa travou na fila e foi encerrada pelo orquestrador.

**Auditorias:** Codex e DeepSeek adversariais, 2 rodadas.
- O Codex aprovou as duas, sem achados.
- **DeepSeek, rodada 1:** reprovou com um crítico e um alto, ambos falsos positivos. O `ls` de `ui/` não tem `form.tsx`; o grep de `use-mobile` só acha o `sidebar` removido; o `tsc` está limpo.
- **DeepSeek, rodada 2:** aprovou e repetiu o mesmo achado já refutado. Procedeu o médio de especificidade de CSS (a borda dos botões da página 500), que foi corrigido.

## Aplicado — correção 11, mock único: WhatsApp "qualquer profissional" (2026-12-01)

`tests/unit/whatsapp-qualquer-integracao.test.ts` trocou o mock feito à mão, que ignorava TODOS os filtros, pelo mock único. Agora os filtros do src valem de verdade:
- **lista de profissionais:** loja, serviço, profissional ativo, cursor e ordem;
- **histórico durável:** loja, tipo de evento, conversa e serviço;
- **reserva:** conferida pela loja.

**Dados-armadilha:** outra loja, outra conversa, outro serviço, evento de outro tipo, reserva cancelada, reserva em outro horário, profissional inativo e fixture fora de ordem. Cada um só aparece se um filtro faltar.

**Casos novos:**
- reserva da conversa já gravada com o registro de idempotência expirado (confirma pela checagem durável, no fuso da loja, sem reservar);
- conversa com espaços (acha a forma canônica);
- mais de 50 profissionais (segue pelo cursor, sem repetir nem pular);
- os argumentos enviados à RPC (loja, serviço, horário no fuso, 30 min, convidado, conversa canônica, mesma chave).

**Dublê da RPC:**
- recusa conversa vazia;
- compara o pedido inteiro por chave, como o `request_hash` real;
- grava a reserva e o marcador juntos.

**Mock único** (`tests/setup/supabase-mock.ts`) ganhou:
- **Coluna JSON:** `col->>chave` como texto e `col->chave` como valor, só escalares e um nível. Objeto ou array, caminho aninhado ou coluna escalar falham alto. JSON array com chave de texto dá NULL, como no Postgres.
- **Coluna de relação embutida** (`rel.col`):
  - só tira a linha-mãe com `!inner`, e aí UM MESMO item tem de casar todos os filtros;
  - sem `!inner`, a linha fica;
  - o embutido devolvido vem filtrado;
  - relação não embutida no select dá `PGRST108`;
  - falham alto: `or`/`not` com relação ou JSON, relação com apelido, relação aninhada e linha sem a chave da relação;
  - a coluna é conferida contra o esquema da tabela embutida, quando declarado.

**Prova nova no banco:** `tests/sql/whatsapp-reserva-atomica-comportamento.sql`, com dados próprios e limpeza conferida. EXECUTA `book_appointment_whatsapp`:
- conversa vazia é recusada sem gravar;
- reserva nova grava a reserva e o marcador (com a conversa canônica e os dados da reserva);
- a repetição com outros ids de rastreio devolve a mesma reserva;
- a mesma chave com outro horário dá `idempotency_key_reused`;
- **atomicidade:** com o marcador falhando (gatilho de teste), nem a reserva nem a chave ficam;
- só o `service_role` executa.

**Prova de mutação:**
- **src `whatsapp-booking`:** 15 de 15.
- **`booking-core`:** 4 de 5. A sobrevivente, tirar o `trim` da conversa, é equivalente, porque a entrada já normaliza; tirar o `trim` da entrada é pego.
- **Função SQL:** 7 de 7.

**Auditorias:**
- **Codex:** 7 rodadas. Resolvidos os ALTOs (dublê infiel à RPC; atomicidade sem prova) e todos os MÉDIOs de fidelidade do mock. Ficam fora:
  - o job `banco-descartavel` informativo no CI (R13, do orquestrador);
  - os casos de prazo com relógio real (R11, aceito antes).
- **DeepSeek:** reprovou na 1ª rodada (`rel.col` sem `!inner`); resolvido, aprovou da 2ª em diante.

**Suíte completa:** 244 arquivos, verde.

## Aplicado — correção 11: emissão única do WhatsApp e chave só com reserva viva (2026-12-02)

`tests/unit/whatsapp-booking-emissao-unica.test.ts` trocou o mock feito à mão pelo mock único, com o código real (`executeWhatsAppBooking` + `createBooking`).

**Dublês fiéis ao banco** (conferidos no Supabase local):
- `check_idempotency` lê `idempotency_records`, por loja;
- `book_appointment_whatsapp`/`book_appointment_guest` guardam a chave em `idempotency_keys` (global, 1 dia) e gravam numa transação só: reserva `pending`, chave, marcador `WHATSAPP_BOOKING_CREATED` e as três entradas do outbox do trigger.

**Prova de emissão única:**
- reentrega em sequência e simultânea: uma reserva, um marcador, uma entrada do outbox por canal, nenhum `emitEvent` nem outbox do app;
- armadilhas de outra loja, outro serviço e outro horário.

**DEFEITO ACHADO E CORRIGIDO.** A checagem inicial do WhatsApp nunca achava a chave: `check_idempotency` lê `idempotency_records`, que o WhatsApp não grava. Já a RPC devolvia a resposta gravada qualquer que fosse o destino da reserva. Efeitos:
- reservar, cancelar e pedir de novo o mesmo horário recebia a reserva CANCELADA como ok, e o app dizia "Agendamento confirmado";
- com a reserva apagada, virava "tente de novo" até a chave vencer.

Prova antes da correção: `{"ok":true,"appointment_id":<a cancelada>}`, com 1 reserva na loja.

**Migração `20261124001760_brizu_chave_so_com_reserva_viva.sql`:**
- **reserva viva:** a chave só devolve a resposta gravada se a reserva existe NESTA loja e está ativa;
- **reserva encerrada ou apagada desta loja:** a chave sai e o pedido vira reserva nova (a chave passa a apontar para ela). Essa conferência vem ANTES do hash: o "qualquer profissional" usa a mesma chave para todos os candidatos;
- **outra loja:** a chave é global e a de outra loja nunca é apagada nem reaproveitada (vale `idempotency_key_reused`, como antes), nem depois de vencida. A chave passa a gravar o `shop_id`; a migração preenche o `shop_id` das chaves antigas a partir da reserva que referenciam. Chave vencida só é reaproveitada com prova de ser desta loja: `shop_id` igual, ou o mesmo pedido, sempre no escopo `public_booking`;
- **corrida:** a leitura da reserva viva usa `FOR SHARE`, então um cancelamento concorrente espera a decisão;
- **web:** `book_appointment_guest_com_reserva` reconhece a repetição pelo sinal explícito `brizu.reserva_criada` (ligado só no INSERT, local à transação). Antes valia a existência da chave e, depois, `created_at = now()`. Assim a reserva nova de chave rebindada recebe a retenção de pagamento, e a repetição na mesma transação não recebe.
- Aplicada no banco local.

**src (`whatsapp-booking.server.ts`, `booking-core.server.ts`):**
- sai o código morto: pré-check por chave, chave derivada `|apos|`, cadeia de 21, reparo do marcador no app e `repeticaoDaReserva`;
- a repetição fica com o histórico durável (o marcador é gravado na mesma transação da reserva) e com a RPC;
- o núcleo (`createBooking`) não consulta mais `idempotency_records` quando a origem é o WhatsApp: a chave do canal é resolvida dentro da RPC, sob trava. Assim, uma chave igual gravada por outro fluxo (`save_idempotency` do admin) nunca confirma a reserva de outro pedido;
- o ramo `idempotent_replay` ficou só para o tipo e não confirma nada.

**Provas:**
- `tests/sql/whatsapp-reserva-atomica-comportamento.sql`:
  - as 3 entradas do outbox do trigger, inclusive na repetição e na falha do marcador;
  - cancelada, com falta e apagada viram reserva nova;
  - recompra do "qualquer" com outro profissional;
  - colisão de chave entre duas lojas;
  - retenção web nova e repetida.
- Mutações SQL: 13 de 13.
- Mutações no src: 15 de 16. A sobrevivente, o `trim` no núcleo, é equivalente.
- Mutação "trigger desligado": morre.

**Auditorias:** Codex e DeepSeek adversariais. Resolvidos:
- os ALTOs de fidelidade do dublê;
- a reserva viva antes do hash;
- a colisão de chave entre lojas;
- o `created_at = now()` (inclusive na guarda da retenção);
- o registro genérico de outro fluxo;
- a chave vencida ou antiga de outra loja;
- a lógica de três valores (`coalesce`).

Codex e DeepSeek aprovaram a rodada 4. O Codex fechou a rodada 8 sem crítico nem alto (o MÉDIO restante foi corrigido). O DeepSeek aprovou até a rodada 7; na rodada 8, a resposta veio truncada e a API falhou duas vezes (registrado como falha, não como aprovação).

Contestados e mantidos, com justificativa no código:
- **Confirmação pelo histórico fora da trava:** a leitura é um comando só; o cancelamento posterior a ela equivale ao cancelamento posterior à resposta da RPC.
- **Chave vencida:** a reserva ativa da mesma conversa, horário, serviço e profissional é a mesma reserva.

**Risco residual aceito pelo orquestrador.** O webhook reentrega a mesma mensagem DEPOIS de um cancelamento rápido. Com a regra nova, a mensagem viraria reserva nova. A barreira é a deduplicação por id da mensagem na entrada do Evolution:
- `src/routes/api/public/evolution-webhook/$instanceId.ts:233` (id da mensagem obrigatório no inbound) e `:291-306` (persistência com `p_external_id` e chave da Sofia `evolution:<instância>:<id>`; `duplicateMsg` = mensagem já gravada);
- no banco, `persist_whatsapp_message_with_sofia_outbox`: `ON CONFLICT (shop_id, external_id) DO NOTHING` (`supabase/migrations/20261124000000_brizu_schema_inicial.sql:10065`) e `ON CONFLICT (shop_id, idempotency_key) DO NOTHING` na fila da Sofia (`:10111`).

A mesma mensagem não entra duas vezes na fila. O risco fica para mensagens NOVAS iguais à anterior (o cliente pedindo de novo), que a regra trata como pedido novo, de propósito.

**Pendentes:**
- Fora deste lote: a repetição genérica do admin (`idempotency_records`) devolve a reserva gravada sem conferir o status (comportamento anterior, achado pelo DeepSeek).
- O sinal `brizu.reserva_criada` falha aberto se uma migração futura recriar `book_appointment_guest` sem ele. A prova SQL pega isso (a mutação "sinal não ligado" morre).
- A prova de concorrência `tests/sql/whatsapp-reserva-concorrencia.sh` (portão, sobreposição comprovada) entrou em `SH_PERMITIDOS`, no padrão R15 (ver "provas de concorrência da reserva na lista fechada").

## Aplicado — correção 11: ramos sem chamador fora do núcleo de reservas (2026-12-02)

O `createBooking` (`src/lib/realtime/booking-core.server.ts`) fica só com a reserva de convidado (web, PWA, WhatsApp). Os ramos sem chamador saíram (opção A do orquestrador):
- a consulta `check_idempotency` (`idempotency_records`);
- o caminho de cliente autenticado (`clientId`, `price`, `book_appointment_admin`);
- a gravação `save_idempotency`;
- a variante `idempotent_replay` do resultado, com as referências a ela no `whatsapp-booking.server.ts`.

Sem convidado, o pedido é recusado (`validation_error`) antes da guarda. A chave de idempotência é resolvida só dentro da RPC (`idempotency_keys`, 20261124001760).

**Evidência:**
- o único chamador de `createBooking` em `src/` é o `whatsapp-booking.server.ts:385`;
- não existe `supabase/functions`;
- `check_idempotency`/`save_idempotency` só eram chamadas no núcleo;
- `idempotency_records` tem 0 linhas no banco local.

Com isso, a pendência "repetição do admin pelo `idempotency_records` sem conferir o status" deixa de ter caminho.

**Testes:**
- `booking-core-whatsapp-atomico.test.ts`: mock estrito, com a lista exata de chamadas da web e do WhatsApp e a recusa sem convidado nos dois canais;
- `b9-contrato-banco.test.ts`: lê os parâmetros do convidado no lugar novo.

Mutações: 13 de 13. Suíte: 248 arquivos verdes.

**Sobra para depois** (exige migração): a tabela `idempotency_records` e as RPCs `check_idempotency`/`save_idempotency` continuam no banco, sem uso pelo app. Removê-las fica para uma migração própria.

## Aplicado — retorno de pagamento único e loja ativa sem adivinhar (7c e 7d, 2026-12-02)

**7c (commit 9efb621):**

- `/checkout/return` só redireciona (301, `replace`) para `/app/pagamento/sucesso`, a única tela de retorno do plano.
- `current-vertical.ts` confere a vertical ao carregar: lista não vazia, tipos na forma canônica e todos em `ALL_BUSINESS_TYPES`.

**Limite conhecido (aceito pelo orquestrador):** a trava de que nenhum `success_url`/`return_url` aponta para `/checkout/return` (`tests/unit/checkout-retorno.test.ts`) confere uma lista fixa de 4 arquivos produtores, e não o `src` inteiro. Varrer o `src` inteiro estoura o tempo no volume montado do contêiner (mais de 2 min, o mesmo que acontece com o `NO_SUPPRESSIONS`). Um produtor novo de URL de retorno precisa entrar nessa lista.

**7d, lote 1:**

- `useActiveShop()` (`src/hooks/use-active-shop.ts`) resolve a loja da tela:
  - o contexto escolhido no seletor, se a pessoa tem um contexto daquele tipo de tela na mesma loja;
  - sem escolha, a loja só se houver uma possível para aquele tipo de tela;
  - com várias, `null` (a pessoa escolhe). Nunca "a primeira loja".
  - na troca A→B, só entrega a loja quando ela é a B (nenhuma tela lê ou grava na anterior).
- A tela de sucesso do pagamento usa a loja do `?loja=` que o `success_url` agora leva, conferindo que quem está logado é dono/gestor dela (em `shop_members` ou como dona em `shops.owner_id`); senão, a loja ativa. Falha ao conferir vira "não conseguimos conferir agora", nunca a outra loja. Antes era `get_my_shop_id` (primeira loja do dono): quem tinha duas lojas pagava a B e via o estado da A.
- `SimpleCrud` e 10 telas do admin migradas para `useActiveShop`. As demais seguem em lotes; o fallback legado do `useCurrentShop` sai no último.
- Telas com carga própria (`SimpleCrud`, Comissões, Satisfação, Marketplace) descartam resposta atrasada e chamadas antigas na troca de loja (contador de geração + loja em vigor), e o `SimpleCrud` só exibe linhas da loja que as carregou. Comissões pagam pela RPC `dz23_pay_commissions`, só com ids da loja atual: o `authenticated` não tem `UPDATE` em `commissions` (só `SELECT`), então o `UPDATE` direto que a tela fazia antes sempre falhava.
- Migração `20261124001790`: `dz23_pay_commissions` só para a dona principal da loja (o mesmo grupo da política de escrita de `commissions` e do `request_refund`), sem o `super_admin` global; todos os ids têm de ser de UMA loja, senão recusa tudo; a trava vem depois da autorização. Prova por papel (com prova de mutação contra a função antiga): `supabase/verificacoes/pagar-comissoes-so-dona.sql`.
- **7d, lote 2:** mais 10 telas do admin no `useActiveShop` (assinaturas, recebimentos, integrações, financeiro, configurações, acessos, serviços, profissionais, galeria). Hook `useDadosDaLoja` (dados presos à loja que os carregou; só a carga mais recente da loja em vigor grava). Mutações por id filtram `shop_id` (acesso, foto, serviço: o payload do serviço leva `shop_id` e, sem o filtro, mudaria o serviço de loja). Formulários de configurações e galeria só gravam depois de carregados da loja atual; consultas da pessoa (CEP, CNPJ, upload, GPS, autocompletar) descartam resposta se a loja mudou. Instância do WhatsApp, CNPJ e razão social: só a dona vê e altera; para gerente/admin os campos ficam desabilitados e saem da gravação (antes iam como `null`). Testes `recebimentos-*` instáveis: era o tempo da 1ª renderização sob carga (5,4 s medidos com a máquina parada, prazo de 5 s); a 1ª espera ganhou 20 s.
- **7d, lote 3a:** mais 10 telas do admin no `useActiveShop` (agenda, hoje, painel, clientes, comandas, caixa, estoque, atendimento, automações, growth). Seleção, diálogos e detalhes fecham na troca de loja; mutações por id filtram `shop_id` e conferem se alguma linha mudou. Ação pedida na loja A vai inteira para A (loja capturada no clique). Caixa: fechamento passa a usar a RPC transacional `dz23_close_cash_session` (o UPDATE direto nem tinha permissão para `authenticated`); a prévia do esperado usa o mesmo critério e só libera o botão quando termina ou quando o valor é digitado. Atendimento: a conversa só é operada se estiver na fila da loja ou for conferida no banco; mídia confere de novo após o preparo do arquivo. Grupos de clientes: upsert + remoção com compensação (desfaz a inclusão se a remoção falhar). Agenda: sobreposição barrada pela `appointments_no_overlap` (23P01 traduzido). **Pendências:** grupos sem RPC atômica (precisa de migração); validação de loja nas server functions do WhatsApp (hoje só RLS); prévia do caixa sem paginação (>1.000 lançamentos numa sessão).
- **7d, lote 3b-1:** proteção, pacotes vendidos, WhatsApp, mensagens, templates do WhatsApp e Sofia no `useActiveShop`. Proteção usa `useDadosDaLoja` (a política da A nunca é salva na B); pacotes, mensagens e WhatsApp fecham venda, rascunho e confirmação só numa troca real de loja. **Sofia, conferência no servidor** (`src/lib/sofia-thread-escopo.server.ts`): histórico, chat, listar, criar e apagar só aceitam conversa da própria pessoa e da loja pedida, com vínculo pelos critérios do chat (membro, profissional ativo, cliente por `auth_user_id`); sem loja, só super_admin. O RLS de `sofia_threads` é mais largo (super_admin e `clients.user_id`) e fica como camada extra. Chat: conferência antes de plano, briefing, ferramentas e gravação; erro de banco vira 503. A tela `admin/sofia.$threadId` abre só conversa de loja e envia só com histórico carregado. **Pendências:** as consultas de vínculo derrubam a operação se uma delas falhar (sem atalho por membro); avisos de UX (papel não carregado, conferência em andamento).
- **7d, lote 3b-2:** o painel admin não adivinha mais a loja. AdminLayout, central de notificações, central humana e paleta de comandos usam `useActiveShop({ kind: "admin" })`. As telas de loja (`Outlet`) só montam com a loja resolvida; com várias lojas e nenhuma escolhida aparece o aviso com o seletor; erro ao ler a loja mostra falha com nova tentativa (nunca o link de cadastrar outra loja); sem loja nenhuma, link para `/configurar`. A central humana só monta com loja. O aviso de plano (`TrialBanner`) lê a loja ativa, não mais a primeira loja do dono. A busca global limpa os resultados na hora da troca. As 3 classes `/70` da barra lateral (c37147e) foram mantidas. **Pendências:** `fetchEntitlements` devolve `null` em falha do RPC (o aviso de plano some sem estado de erro); teste de renderização do AdminLayout (hoje contrato textual).
- **7d, lote 3c:** as 3 telas do profissional (agenda, comissões, painel) usam `useActiveShop({ kind: "professional" })`. Os dados ficam presos à loja que os carregou: na troca A→B, agenda, totais e histórico de comissões e números do painel da A somem no mesmo render, e "Concluir atendimento" só vale com a lista da loja em vigor. Várias lojas sem escolha: aviso com o seletor. Sem loja resolvida e sem escolha: aviso de que não há loja de profissional (decidido pela loja resolvida, não pelo objeto ainda carregando). **Pendências:** as cargas das 3 telas não têm `try/catch` (rejeição de rede ou erro da loja deixa "Carregando…"); teste DOM do painel; teste com o hook real em vez de mock.
- **7d, fim do fallback:** o `useCurrentShop` não adivinha mais loja. O caminho legado (sem `activeShopId`, "a primeira loja de que a pessoa é membro") saiu: sem loja escolhida devolve sem loja e não consulta. `activeShopId` virou parâmetro obrigatório (`string | null`), então chamador esquecido quebra na compilação. Único chamador: `useActiveShop`. Com a loja escolhida, confere o vínculo da pessoa com a loja em `shop_members` antes de ler (profissionais estão lá, papel `professional`). Todas as telas foram migradas nos lotes 7d anteriores.
- **Fidelidade (admin):** nível mínimo visível e editável em cada recompensa (bronze < prata < ouro < VIP); recusas do resgate (nível, pontos, agendamento, brinde de outro serviço) viram frase para a dona; desconto e serviço de brinde só resgatam com um agendamento ativo do cliente escolhido na tela (a RPC confere de novo). Criar recompensa e mudar o nível passam por `createLoyaltyReward` / `setRewardMinTier` (a equipe só tem SELECT em `loyalty_rewards`; o INSERT direto antigo falhava sempre): conferem `is_shop_manager` e validam por tipo no servidor (desconto 1 a 100%, serviço ativo da mesma loja, produto com algum custo, cashback com valor e sem pontos). Migração `20261124001860`: `loyalty_rewards.idempotency_key` com índice único parcial (loja, chave); a tela manda chave estável por intenção, o retry devolve a recompensa já criada e a mesma chave com outro conteúdo é recusada. Prova: `tests/sql/fidelidade-recompensa-chave-de-intencao.sql`.
- **Profissional, erro e retry; dinheiro:** painel, agenda e comissões do profissional mostram alerta com "Tentar de novo" quando a rede cai ou a consulta é recusada (antes ficavam em "Carregando…" ou mostravam zero); a falha é por loja e a troca de loja não pinta dado da carga anterior; na agenda, só os nomes falhando não derrubam a lista. `src/lib/dinheiro.ts` (`reaisParaCentavos`) lê reais digitados só com inteiros: aceita "1.234,56", "1234,56", "1234.56" e "R$ 1.234,56", recusa o ambíguo; a fidelidade usa esse leitor com o teto do servidor (R$ 1.000.000,00).
- **Dinheiro digitado no painel (B4, correção 6):** caixa, comandas, estoque, financeiro, pacotes vendidos, assistente e `simple-crud` leem reais com `reaisParaCentavos` (só inteiros) pelo `CampoDeReais`; antes, `parseFloat("1.234,56".replace(",", "."))` e os campos `type="number"` (Chromium pt-BR devolve "1.23456") gravavam R$ 1,23. Limite único = int4 (`MAX_CENTAVOS`); tetos de negócio iguais aos do servidor; vazio não vira R$ 0,00 onde zero tem significado.

## Aplicado — área do cliente: listas voltam a aparecer e regras de recompensa por ficha (2026-12-02)

**Commits 64bece5 e 94e9b62 (claude):**

- `/app`, `/app/pontos` e `/app/fidelidade` faziam embed `marketplace_shops(name)`. Nenhuma tabela do cliente tem chave estrangeira para essa view, então o PostgREST recusava a consulta inteira (`PGRST200`). O erro era ignorado e as três telas apareciam sempre vazias.
- `/app/historico`, pontos e fidelidade achavam a ficha só por `user_id`. No banco local, 3 clientes têm só `auth_user_id`, e para eles essas telas também ficavam vazias.
- Correção com regra num lugar só:
  - `src/lib/cliente/ids-de-cliente-do-usuario.ts`: os dois vínculos, mesmo predicado de `eh_cliente_do_usuario`, com UUID validado.
  - `src/lib/cliente/nomes-das-lojas.ts`: nome da loja numa 2ª consulta; erro, rejeição ou loja fora da vitrine viram aviso discreto e a lista fica.
  - `src/components/app/avisos-de-leitura.tsx`: falha nunca vira lista vazia; o aviso tem "Tentar de novo".
  - `src/lib/cliente/contas-de-fidelidade.ts`: nível pela hierarquia do `CHECK` (bronze < silver < gold < vip), com teste de contrato contra a migração.
    - Elegibilidade de recompensa por ficha da loja da recompensa, respeitando o `min_tier`, porque o resgate debita uma ficha só. A soma por loja fica só para exibição em `/app/pontos`.

**Em correção pela C11 (bloqueia a conclusão geral):** `redeem_reward_safe` não confere `loyalty_rewards.min_tier` contra o `tier` da conta antes de debitar. A tela agora esconde a recompensa acima do nível, mas o servidor ainda aceita o resgate. A falha já existia antes deste lote e não é risco aceito.

**Também em aberto, com a C11:** uma view `client_booked_shops` (como `client_booked_services`) daria ao cliente o nome da loja do agendamento mesmo quando a loja sai da vitrine. Feita na migração 20261124001870 (ver "nomes de loja, serviço e profissional nos agendamentos do cliente"); a troca da consulta nas telas fica com a sessão dos contatos.

**Áreas logadas, fase 2.4 (commits 9386303 e 3183e32):**

- Botão `sm`, links soltos do `/app`, abas do `RoleGuardLayout` e itens de menu suspenso com 44 px no toque; com mouse nada muda.
- Cabeçalho do `RoleGuardLayout`: a 390 px, "Comissões", "Perfil" e o seletor saíam da tela cortados. Agora usa grade no celular e uma linha só do `md` para cima, com a ordem do DOM igual à do desktop.
- Conferido na tela em `/app` e `/professional`.
- O `/platform` usa o mesmo componente, mas fica atrás do código da 2ª etapa da dona e não foi conferido na tela.

## Aplicado — correção 11: a Sofia não reserva duas vezes pela mesma mensagem (migração 20261124001770, 2026-12-02)

**Problema:** a fila `sofia_dispatch_outbox` entrega "pelo menos uma vez". Se o despacho caía depois de `create_appointment` reservar, o item voltava e o modelo rodava de novo sobre a MESMA mensagem. Com a reserva viva, a Sofia respondia `slot_taken`. Se o cliente tinha cancelado no meio-tempo, ela RECRIAVA a reserva e debitava o pacote de novo.

**Correção:** RPC `sofia_reservar_por_mensagem` (definer, só `service_role`), sob trava da mensagem, com o marcador durável `sofia_reserva_da_mensagem`. O marcador guarda o pedido (serviço, horário, profissional e pessoa), o ordinal e a execução.

- **Retry de outra execução:** devolve a reserva já feita e o status dela, mesmo cancelada ou apagada, sem reservar e sem debitar de novo. O casamento é pelo conteúdo e pela MESMA pessoa (nunca devolve a reserva de uma pessoa ao pedido de outra).
- **Pedido diferente numa mensagem já atendida:** não reserva (`pedido_diferente`, com a lista do que foi atendido). A Sofia confirma e pergunta. É a regra (2) do orquestrador.
- **Repetição na mesma execução (laço do modelo):** devolve a reserva com o aviso `repeticao`.
  - O 2º agendamento idêntico só sai com `outra_pessoa` ("eu e meu filho"). O nome é normalizado, e o nome do próprio cliente conta como o cliente.
  - Limite de 4 reservas por mensagem.
- **Pacote:** o débito saiu do TS e entrou na transação da reserva. O pacote escolhido é o desta loja, válido, com saldo e que cobre o serviço (`FOR UPDATE`). A nota é acrescentada, não sobrescrita.
- **Mensagem superada:** a reserva nova só sai para a mensagem de entrada mais recente da conversa. A RPC trava a linha da conversa (`FOR SHARE`) antes de conferir. Toda mensagem gravada faz `UPDATE` nessa linha pelo gatilho `trg_wa_msg_bump`, e a prova SQL falha se o gatilho sumir ou for desligado.
- **Modo só consulta (`_so_consultar`):** a ferramenta, ao ver o horário ocupado, pergunta antes ao marcador se é pela reserva desta mensagem.
- **TS:**
  - `src/lib/sofia-reserva.server.ts` (adaptador);
  - `create_appointment` e a confirmação rápida usam a RPC;
  - um id de execução novo por tentativa de provedor;
  - o despacho repassa o `message_id` do item, e `mensagem_superada` é um skip terminal;
  - o histórico desempata por `id`, como a RPC.
- **Efeito colateral bom:** `book_appointment_admin` só concedia `EXECUTE` ao `postgres`, então a Sofia com profissional escolhido falhava por permissão. Pela RPC definer, passa a funcionar.

**Provas:**
- `tests/sql/sofia-reserva-por-mensagem-comportamento.sql`: 32 mutações, 31 mortas; a sobrevivente, `marcador-da-mesma-execucao-conta`, é equivalente.
- `tests/unit/sofia-reserva.test.ts` e `tests/unit/sofia-mensagem-alvo.test.ts`: das mutações TS, só a equivalente sobreviveu.
- Duas provas de concorrência pontuais, cada uma com duas conexões e porteiro. A do pacote: reservas simultâneas usam pacotes diferentes. A da mensagem superada: mensagem nova chegando barra a reserva da antiga, e sem a trava a prova cai.
- Suíte completa: 2736 verdes.
- Codex: aprovou na rodada 8. DeepSeek: aprovou na rodada 8. A rodada 6 do DeepSeek falhou (API sem conteúdo) e não contou.

**Pendências:**
- **Provas de concorrência como `.sh` do repositório, no padrão R15:** entraram em `tests/sql/sofia-reserva-concorrencia.sh`, na lista `SH_PERMITIDOS` (ver "provas de concorrência da reserva na lista fechada").
- **Sem teste automatizado de ponta a ponta da `sofiaBarberReply`:** a renovação da execução por provedor, o modo consulta na ferramenta e a `outra_pessoa` igual ao cliente foram verificados por leitura e pelas provas da RPC.
- **Contestados, com motivo nos pareceres:**
  - a mensagem "já está registrado" reenviada no retry (entrega "pelo menos uma vez");
  - o pedido duplo perguntando de novo depois do fallback de provedor (lado seguro);
  - o Google no retry (`upsertEventForAppointment` faz PATCH quando já há `google_event_id`).

**Fora do escopo (registrado):** a rota `/api/whatsapp/booking` do conector externo e a Sofia Central.

**Achado à parte (não corrigido aqui):** em `src/lib/loyalty.functions.ts`, o passo 3 do resgate reaplica no agendamento o desconto ou o serviço que `redeem_reward_safe` já aplicou dentro da RPC. Parece desconto em dobro e precisa de confirmação.

## Aplicado — tokens de cor com contraste AA travado por teste (3.2, commit c37147e, 2026-12-02)

- `tests/unit/contraste-tokens.test.ts` calcula o contraste WCAG a partir dos tokens, convertendo oklch para sRGB, nos dois temas. Cobre:
  - os pares texto/fundo do tema;
  - os usos do vermelho com transparência (`bg-destructive/5`, `/10`, `/80` e `/90`);
  - a barra lateral.
  - O modelo foi conferido com pixels reais do Chromium. Cor sólida fora do gamut é recortada canal por canal (0/255 de diferença). Com transparência, o token tem de estar dentro do gamut (até 2/255).
- `--destructive`: claro `oklch(0.52 0.21 27)`; escuro `oklch(0.74 0.158 27)`, com `--destructive-foreground` escuro. `--success-foreground` passou a ser escuro.
- `--sidebar*` definidos (antes eram só mapeados no `@theme`). Por isso o `admin/route.tsx` trocou `text-sidebar-foreground` `/50` e `/60` por `/70`.

**3.2b (bloqueia a conclusão geral, próxima tarefa do claude):** há cerca de 40 combinações de token com opacidade no `src` que o teste ainda não mede.
- Exemplos: `gold/10` (47 usos), `muted/30`, `primary/5`..`/90`, `status-*/20`..`/40`.
- Vários desses tokens (gold, primary escuro, `status-*`) estão fora do gamut sRGB. Mudar valor de token global passa antes pelo orquestrador, com a lista.
- Não é risco aceito.

## Aplicado — correção 11: resgate de fidelidade com nível, uma aplicação e idempotência (migração 20261124001800, 2026-12-02)

**Problemas corrigidos:**

1. **ALTO de servidor:** `redeem_reward_safe` não conferia `loyalty_rewards.min_tier` contra o `tier` da ficha. Por chamada direta, levava-se recompensa acima do nível.
2. **Desconto em dobro:** `redeemReward` (`src/lib/loyalty.functions.ts`) reaplicava no agendamento o benefício que a RPC já tinha aplicado (`schema_inicial:11374` e `:11379`).
   - 10% sobre R$ 100 virava R$ 81, e o `applied_value_cents` era sobrescrito.
   - No brinde, o valor devolvido era 0.
3. **Resgate não idempotente:** um retry depois de resposta perdida, ou duplo envio, debitava e reaplicava de novo.

**Correção:**

- **Migração `20261124001800_brizu_resgate_confere_nivel.sql`** (`redeem_reward_safe`, definer, só `service_role`):
  - **Nível:** com a ficha da loja da recompensa travada e antes de qualquer débito, o nível da ficha tem de ser maior ou igual ao `min_tier`, na ordem do `CHECK` (bronze < silver < gold < vip). Nível fora da hierarquia é recusado (falha fechada).
  - **Consumo único por agendamento:** a mesma recompensa no mesmo agendamento devolve o resgate existente, sem debitar nem reaplicar. Se vier uma chave nova, ela é gravada nesse resgate.
  - **Chave de idempotência `p_idempotency_key`:** gerada pelo cliente por intenção, gravada em `loyalty_redemptions.idempotency_key` com índice único `(shop_id, client_id, idempotency_key)` e `CHECK` de 8 a 200 caracteres.
    - Sob trava consultiva, a mesma chave devolve o resgate existente.
    - A mesma chave usada em outro resgate é recusada.
    - Sem chave, o resgate segue como antes (compatibilidade).
  - **Ordem das checagens:** a repetição é decidida ANTES de recompensa ativa, nível e saldo, para o retry recuperar o resultado.
  - **Assinatura:** `DROP` da de 6 parâmetros e criação da de 7, para não haver sobrecarga ambígua no PostgREST.
  - **ACL do corte** regerada; `tests/sql/acl-corte-espelha-migracoes.sh` atualizado para a assinatura nova.
- **TS e tela:**
  - **`redeemReward`:** saiu o passo 3 (o valor aplicado devolvido é o da RPC) e saiu a pré-checagem de saldo, que barrava o retry. Aceita `idempotencyKey`.
  - **Banco sem a 001800 (`PGRST202`):** falha fechada, sem repetir sem a chave.
  - **Tela da dona (`admin/fidelidade.tsx`, único chamador):** gera a chave por intenção com o hook `src/hooks/use-chave-de-intencao.ts`. A chave nasce na 1ª tentativa, vale para o retry e zera no sucesso ou ao trocar cliente/recompensa.
  - **`types.ts`:** atualizado.

**ORDEM DO DEPLOY:** aplicar a migração 20261124001800 ANTES de publicar o código. Com o código novo e o banco antigo, o resgate pela tela é recusado ("atualização do banco pendente"). É indisponibilidade temporária, nunca débito duplo.

**Provas:**

- **`tests/sql/fidelidade-resgate-nivel.sql`** (cai sem a migração; 12 de 12 mutações mortas) cobre:
  - nível abaixo, igual e acima;
  - cliente e recompensa de outra loja;
  - saldo insuficiente;
  - vip;
  - consumo único;
  - mesma chave, chave em outro resgate, chave nova, sem chave e chave curta;
  - retry com saldo zerado e recompensa inativa;
  - cliente sem ficha (nasce bronze);
  - permissões.
- **`tests/unit/resgate-beneficio-uma-vez.test.ts`:** desconto R$ 90, brinde, cashback, chave, falha fechada no `PGRST202`, retry sem pré-checagem. Os casos de desconto e brinde falham no código antigo.
- **`tests/dom/chave-de-intencao.test.tsx`.**
- **Duas provas de concorrência pontuais**, com duas conexões e porteiro:
  - mesma recompensa no mesmo agendamento: 1 débito e R$ 90;
  - mesma chave sem agendamento: 1 débito.
  - Sem a correção, as duas caem.
- **Suíte completa:** 2753 verdes.
- **`test:db-contracts`** e **`test:db-local`:** OK para o lote.

**Auditorias:** rodada 6 sem crítico ou alto. DeepSeek: APROVADO. Codex: só o MÉDIO da tela.

**Pendências:**

- **Tela da dona sem filtro de nível** (`tier`/`min_tier` no seletor): vai para a sessão dos feriados, por decisão do orquestrador. Não há débito indevido, porque a RPC recusa.
- **Recompensa de desconto ou serviço resgatada SEM agendamento:** debita e não aplica nada. Pré-existente; pede decisão (exigir agendamento na RPC ou listar no painel só o aplicável).
- **Pré-existentes na RPC:**
  - preço nulo no agendamento;
  - `applied_value_cents` pode divergir em 1 centavo do preço arredondado;
  - `v_tx_kind` com pontos e cashback;
  - o retry devolve `o_kind`, `o_discount_pct` e `o_service_id` da recompensa atual, não congelados no resgate;
  - a hierarquia de níveis está escrita no código, junto com o `CHECK`.
- **Provas de concorrência como `.sh` do repositório:** esperam `SH_PERMITIDOS` (R15).

## Aplicado — correção 11: desconto ou serviço de fidelidade exige agendamento (migração 20261124001810, 2026-12-02)

**Problema (pré-existente):** `redeem_reward_safe` só aplica desconto ou serviço quando recebe um agendamento. Sem ele, que é o que o painel da dona faz, os pontos eram debitados e nada era aplicado. O cliente perdia saldo.

**Correção (decisão do orquestrador: a regra fica no servidor):** a RPC recusa recompensa `discount` ou `service` sem agendamento, com a mensagem "recompensa de desconto ou serviço exige um agendamento" (P0001), antes de qualquer débito.
- A repetição de um resgate já feito (mesma chave) é decidida antes e continua devolvendo o resgate.
- Assinatura, `SECURITY DEFINER` e ACL: iguais aos da 20261124001800. A ACL do corte ficou sem diferença.
- A tela da dona (escolher o agendamento ou listar só o aplicável) vai com a sessão dos feriados.

**Ordem do deploy:** como na 001800, a migração vem antes do código. Até a tela mudar, o resgate de desconto ou serviço pelo painel é recusado com essa mensagem. É indisponibilidade, não perda de saldo.

**Provas:**
- `tests/sql/fidelidade-resgate-exige-agendamento.sql`, que cai sem a migração. Cobre:
  - recusa sem agendamento, sem débito nem registro;
  - com agendamento, aplica;
  - produto e cashback seguem como antes;
  - a repetição de um resgate legado devolve esse resgate.
- Mutações: 4 de 4 mortas.
- Regressão: as provas de nível, de gerência e do corte passaram, e as duas concorrências também.
- Suíte completa: 2840 verdes.

**Auditorias:** DeepSeek APROVADO. Codex só com MÉDIO.

**Pendências:**
- **Replay devolve termos atuais da recompensa:** devolve `o_kind`, `o_discount_pct` e `o_service_id` atuais, não os da época do resgate (MÉDIO do Codex). Pede snapshot dos termos no resgate ou termos imutáveis depois do 1º resgate.
- **Agendamento cancelado ou concluído:** o resgate com agendamento não confere o status nem a data, então desconto em agendamento cancelado ou concluído debita (MÉDIO do DeepSeek, pré-existente).
- **Resgate de serviço substitui o serviço:** troca o `service_id` do agendamento pelo do brinde (pré-existente).
- **Gravação da chave no consumo único:** sem recheque dentro do `UPDATE`. O índice único barra a duplicata com erro `23505` (BAIXO).

## Aplicado — correção 11: resgate com agendamento ativo, brinde do mesmo serviço, snapshot e resgate só pela RPC (migração 20261124001820, 2026-12-02)

**Decisões do orquestrador:**
1. O resgate com agendamento só vale com o agendamento do cliente e da loja, em status `pending`/`confirmed` e que ainda não terminou.
2. O resgate grava um snapshot dos termos, e o replay devolve o snapshot.
3. O brinde só vale no agendamento do mesmo serviço, e o serviço do agendamento não é mais trocado.

**O que mudou em `redeem_reward_safe`** (mesma assinatura e mesma ACL; a ACL do corte ficou sem diferença):
- **Agendamento ativo.** Cancelado, concluído, falta ou já terminado recusa sem debitar: "o agendamento não está ativo (cancelado, concluído, falta ou já terminou)". O atendimento em andamento vale (`ends_at > now()`).
- **Brinde do mesmo serviço.** Brinde em outro serviço recusa sem debitar. No mesmo serviço, só zera o preço.
- **Agendamento sem valor.** Desconto ou brinde em agendamento já zerado (ou sem preço) recusa sem debitar. Antes, um 2º benefício cobrava pontos por nada.
- **Snapshot.** `loyalty_redemptions.reward_kind`, `reward_discount_pct` e `reward_service_id` são gravados no ato, e os dois replays devolvem esses valores.
- **Ordem da função.** Os replays (pela chave e pelo consumo único, com o agendamento travado) vêm ANTES das regras de estado atual: recompensa ativa, serviço disponível e as regras acima. Assim, o retry de um resgate já feito vale mesmo que algo tenha mudado depois.
- **Resgate só pela RPC.** `REVOKE ALL` + `GRANT SELECT` para `authenticated`, sem nada para `anon`. As políticas de INSERT, UPDATE e DELETE saíram. Antes, um membro da equipe podia forjar um resgate (0 pontos, snapshot adulterado) que o replay devolvia como benefício já concedido.
- **Marca de origem `pela_rpc`.** Coluna nova, `NOT NULL DEFAULT false`; a RPC grava `true`. Uma linha antiga (legítima ou forjada, indistinguíveis) nunca vale como benefício:
  - pela chave, é recusada;
  - no consumo único do mesmo agendamento e recompensa, falha FECHADA sem debitar ("já existe um resgate desta recompensa neste agendamento, registrado antes: confira antes de resgatar de novo").

**Provas:**
- `tests/sql/fidelidade-resgate-agendamento-ativo.sql` (cai sem a migração). Cobre:
  - status;
  - atendimento em andamento;
  - snapshot com a recompensa editada;
  - replay após concluir o agendamento e após desativar a recompensa e o serviço;
  - brinde em outro serviço e no mesmo serviço;
  - 2º benefício;
  - linha não gravada pela RPC (chave e consumo único);
  - privilégios, por consulta e pela dona logada tentando inserir e alterar.
- Mutações: 17 de 18 mortas. A sobrevivente, `troca-o-servico`, é equivalente.
- A prova da 001810 foi ajustada: brinde no mesmo serviço, e a linha não-RPC não é mais devolvida pela chave.
- Regressão: nível, gerência, as duas concorrências e o corte passaram. Suíte completa: 2840 verdes.

**Auditorias adversariais:** 5 rodadas.
- Os ALTOs foram todos corrigidos: confiança na linha forjável; linhas forjadas antes da migração; cobrança de novo de um resgate legítimo antigo.
- Rodada final: Codex e DeepSeek APROVADOS.

**Pendências (decisão do orquestrador):**
- **Regra de agendamento ativo em produto e cashback.** A regra também vale para esses tipos quando o pedido traz agendamento. Se a loja resgata depois de concluir o atendimento no caixa, recebe a recusa (DeepSeek MÉDIO).
- **Resgate sem agendamento gravado pela 001810 pouco antes do deploy.** Ele perde o replay pela chave e, com uma chave nova, debitaria de novo. É uma janela residual do deploy, e as migrações 001800 a 001820 ainda não estão em produção (DeepSeek MÉDIO).

## Aplicado — correção 12: agendamento ativo só para desconto e serviço (migração 20261124001830, 2026-12-02)

**Decisão do orquestrador:** a regra de agendamento ativo vale SÓ para desconto e serviço. Produto e cashback podem ser resgatados com o agendamento já concluído, fechado no caixa.

**O que mudou em `redeem_reward_safe`** (mesma assinatura, retorno, `SECURITY DEFINER`, `search_path` e ACL; a ACL do corte ficou sem diferença):
- **Desconto e serviço:** a regra "agendamento `pending`/`confirmed` e que não terminou" continua igual.
- **Produto e cashback com agendamento:** basta o agendamento ser do cliente e da loja. Concluído ou passado é aceito; o agendamento não é alterado.

**Provas:**
- `tests/sql/fidelidade-resgate-produto-agendamento-concluido.sql` (cai sem a migração). Cobre:
  - produto e cashback com o agendamento concluído: resgatam, debitam pontos e cashback, e o agendamento fica intacto;
  - desconto e serviço (o mesmo do agendamento) com o agendamento concluído: continuam recusados, sem débito;
  - produto com agendamento de outro cliente: continua recusado.
- Mutações: 8 de 8 mortas:
  - regra para todos os tipos;
  - sem a regra;
  - só desconto;
  - só serviço;
  - produto ou cashback exigindo ativo;
  - OU no lugar de E;
  - concluído valendo para desconto.
- Regressão: as provas do agendamento ativo (001820), de exigir o agendamento (001810) e do nível passaram, e também as duas concorrências do resgate.

**EXIGÊNCIA DE DEPLOY:** as migrações `20261124001800` a `20261124001830` vão **juntas, no mesmo deploy**, e **antes** do código que as acompanha (ver `docs/deploy/pre-voo.md`, "Exigências de ordem do deploy"):
- **Antes do código:** com o código novo e o banco sem a `001800`, o resgate pela tela é recusado ("atualização do banco pendente"). É indisponibilidade temporária, nunca débito duplo.
- **Juntas:** um resgate gravado pela `001800`/`001810` sem a `001820` não tem a marca `pela_rpc`. Depois da `001820`, ele deixaria de valer para o retry pela chave, e um retry com chave nova debitaria de novo.
- **Janela de manutenção:** aplicar o lote com o resgate parado e só liberar depois de conferir as quatro versões. Achado MÉDIO do Codex: a ordem é só operacional, nada no banco a impõe.

**Auditorias adversariais:** DeepSeek APROVADO na rodada 1. Codex em 2 rodadas: o ALTO da rodada 1 (a tela não envia o agendamento) foi contestado e a contestação aceita na rodada 2 (não é regressão; o retry reaproveita a chave). O MÉDIO restante virou a janela de manutenção acima.

**`types.ts`:** `loyalty_redemptions` ganhou `pela_rpc` e o snapshot (`reward_kind`, `reward_discount_pct`, `reward_service_id`).

## Aplicado — correção 13: produto e cashback recusam agendamento cancelado ou falta (migração 20261124001840, 2026-12-02)

**Decisão do orquestrador:** produto e cashback NÃO aceitam agendamento cancelado nem falta. Esses recusam sem debitar; concluído, pendente e confirmado aceitam.

**O que mudou em `redeem_reward_safe`** (mesma assinatura, retorno, `SECURITY DEFINER`, `search_path` e ACL; a ACL do corte ficou sem diferença):
- **Lista de aceitos:** com agendamento, só `pending`, `confirmed` e `completed` aceitam. Cancelado, falta, status nulo ou um status que venha a existir recusam sem debitar: "o agendamento foi cancelado ou o cliente faltou".
- **Desconto e serviço:** nada muda, porque a regra de agendamento ativo da 001830 já os recusava antes.
- **Retry:** fica antes da regra. A mesma intenção repetida depois do cancelamento devolve o resgate já feito, sem debitar.

**Provas:**
- `tests/sql/fidelidade-resgate-produto-cancelado-falta.sql` (cai sem a migração). Cobre:
  - produto com cancelado e cashback com falta: recusados, sem débito;
  - pendente e confirmado: resgatam;
  - repetição com a mesma chave depois do cancelamento: devolve o mesmo resgate;
  - novo resgate no agendamento já cancelado: recusado.
- Mutações: 7 de 7 mortas:
  1. sem a checagem;
  2. cancelado aceito;
  3. falta aceita;
  4. concluído recusado;
  5. pendente recusado;
  6. confirmado recusado;
  7. regra antes do retry.
- Regressão: as provas de concluído (001830), ativo (001820), exige agendamento (001810) e nível passaram, e também as duas concorrências do resgate.

**DEPLOY:** o lote de fidelidade passa a ser `20261124001800` a `20261124001840`: juntas, antes do código, em janela de manutenção com o resgate parado. As exigências de ordem em `docs/deploy/pre-voo.md` foram atualizadas, e o `pre-voo-migracoes.sql` inclui a 001840.

## Aplicado — correção 14: grupos do cliente numa transação só e lojas sempre coerentes (migração 20261124001850, 2026-12-02)

**Problema:**
- O diálogo "Grupos de <cliente>" fazia upsert e delete soltos em `client_group_members` e desfazia a inclusão no cliente quando a remoção falhava. Se o desfazer também falhasse, os grupos ficavam pela metade.
- Nada no banco conferia que o grupo e o cliente eram da loja do vínculo.
- Qualquer membro, inclusive profissional, gravava direto na tabela.

**O que mudou:**
- **RPC `brizu_atualizar_grupos_do_cliente(p_shop_id, p_client_id, p_incluir, p_remover)`:** `SECURITY INVOKER`, com a RLS valendo por baixo.
  - Inclui e remove numa chamada, que é uma transação, e devolve os grupos do cliente na loja.
  - É uma diferença, não a lista final: o que outra aba mexeu fica como está. Repetir não é erro.
  - Recusa, antes de gravar:
    - quem não é da equipe de gestão;
    - loja sem plano;
    - cliente ou grupo de outra loja;
    - grupo inativo;
    - o mesmo grupo para incluir e remover;
    - item nulo.
  - Vínculo antigo do mesmo par gravado em outra loja: dá erro em vez de "salvar" sem o vínculo.
- **Gatilho `brizu_grupo_do_cliente_mesma_loja`** (INSERT e UPDATE do vínculo): grupo e cliente têm de ser da loja do vínculo. Lê os dois com `FOR SHARE` para fechar a corrida com uma troca de loja simultânea.
- **Gatilho `brizu_loja_fixa_com_grupos`** (em `clients` e `client_groups`): a loja não muda enquanto houver vínculos.
- **Políticas de `client_group_members`:**
  - leitura para os membros;
  - escrita só para a equipe de gestão, com a loja liberada no plano (também no DELETE);
  - a migração para se sobrar outra política permissiva de escrita.
- **Legado:** a migração para se já houver vínculo misturando lojas. O passo 4 do pré-voo, que é BLOQUEADOR, lista esses vínculos.
- **ACL:** a RPC é executada por `authenticated` e `service_role`. Os gatilhos ficam só com `service_role`. A ACL do corte foi regerada: 6 linhas.
- **Tela:** uma chamada só, sem compensação. Na falha, mostra o erro e relê os vínculos.

**Provas:**
- `tests/sql/grupos-do-cliente-atomico.sql`: cai sem a migração e passa pelo `test:db-local`.
  - As recusas entre lojas, a escrita direta e a troca de loja são exercitadas por quem é gerente das duas lojas.
  - A atomicidade é provada com um gatilho que derruba a remoção depois da inclusão.
- Mutações: 22 de 22 mortas.
- Guarda de legado e passo 4 provados à parte: com um vínculo incoerente, a migração para e o passo 4 lista o vínculo.
- Concorrência com duas conexões (inclusão contra troca de loja, nas duas ordens): sem `FOR SHARE`, ficava 1 vínculo incoerente; com `FOR SHARE`, as duas ordens recusam e não sobra nenhum.
  - Pendência: esse roteiro `.sh` está no scratchpad. Ele só entra em `tests/sql` com o `SH_PERMITIDOS` do `test-db-local`.
- Teste da tela: `tests/dom/client-groups-salvamento.test.tsx`.

**DEPLOY:**
- Rodar os passos 4 e 5 do pré-voo, que são BLOQUEADORES:
  - o passo 4 (vínculos que misturam lojas) tem de vir vazio;
  - o passo 5 (políticas de escrita) só pode mostrar `client_group_members shop members`.
- Janela curta: a migração trava as três tabelas contra escrita (`lock_timeout` de 10 s). Se falhar por trava, conferir `pg_stat_activity` e aplicar de novo.
- A `20261124001850` vai antes do código. Sem ela, salvar os grupos dá erro e nada é gravado.
- O profissional deixa de gravar grupos, de propósito.

## Aplicado — provas de concorrência não deixam sobra (R15, 2026-12-02)

**Problema.** Sob carga, `assistente-publicar-concorrencia.sh` e `pedido-humano-concorrencia.sh` estouraram o tempo e deixaram lojas, usuários em `auth.users` e dados. Três causas:
- a limpeza do trap também falhava: 3 tentativas de 15 s;
- um processo morto à força (TerminateProcess no Windows) nem roda o trap;
- a sessão do "trinco" ficava segurando a exclusão mútua por 15 min.

**Agora: três camadas, com o auxiliar comum `tests/sql/lib/limpeza-comum.inc`.** A extensão `.inc` evita que o `test-db-local` o trate como prova.
1. **O trap de saída** limpa o que ESTA execução criou, com 5 tentativas de 120 s, e confere a limpeza (contagem 0) ANTES do "ok"; sobra é falha. Antes de apagar dado de id fixo, ele reconfere que o trinco ainda é desta execução; se caiu, não apaga nada e a prova falha.
2. **A prova começa em duas fases:**
   - encerra só as sessões REGISTRADAS sob execuções MORTAS da própria prova, inclusive um trinco órfão;
   - DEPOIS de pegar o trinco, apaga os dados que sobraram delas.
   - Sessão não registrada, ou de execução viva, nunca é derrubada: a limpeza espera até 60 s e recusa. Erro de consulta = recusa (falha fechada).
3. **`sh <prova> --limpar`** faz só a limpeza por marcador, segurando o trinco da prova do começo ao fim. O trinco é o mesmo das execuções; na `rate-limit`, as execuções o seguram em modo compartilhado e o `--limpar` em modo exclusivo. Com execução viva, o `--limpar` recusa e mostra quem segura o trinco. O `test-db-local` o roda:
   - ANTES do retrato;
   - DEPOIS do roteiro, tenha ele passado, falhado ou estourado o prazo (o roteiro tem 60 min; o `--limpar`, 30 min). A foto das sobras é tirada antes desse `--limpar` (sempre, inclusive em falha ou prazo estourado) e acusa "DADO DEIXADO PELO ROTEIRO".

   Falha do `--limpar`, ou roteiro sem esse modo, é FALHA.

**Posse por execução (decisão da dona na r8: nada de posse pelo PID no nome).**
- Esquema só de teste `provas_concorrencia` (versão `r15-v6`, migração coluna a coluna, conferida no catálogo). Tabelas: `execucoes(token, prova, criada_em, pulso_em, segredo_hash)`, `sessoes(token, pid, backend_start)` com chave `(pid, backend_start)`, e `usuarios(token, usuario_id)`. Linha legada sem posse verificável não é apagada sozinha: a migração falha e mostra o SQL manual.
- `execucao_registrar` sorteia um TOKEN de 12 hex e um SEGREDO. O segredo vai às conexões da execução por `PGOPTIONS` (`-c provas.segredo=...`), que outra sessão não lê; o registro guarda só o sha256 dele. `registrar_sessao` recusa conexão sem o segredo, token não registrado ou token morto.
- A sessão "vida" segura `pg_advisory_lock(1730015, hashtext(token))` e manda um pulso a cada 3 s (`pulso()` só aceita da própria vida). Ela vive enquanto o sh da prova existir, conferido pelo PID e pelo instante de início em `/proc/<pid>/stat` (PID reaproveitado não conta; sem `/proc`, falha fechada). Morto o sh, até com KILL, o lock cai em ~1 s. Se a vida cair com a prova no ar, a prova recebe TERM, limpa e FALHA.
- `viva(token)` = lock de uma sessão registrada sob o token, OU pulso há menos de 15 s, OU execução com menos de 30 s.
- Nada é derrubado pelo nome. Os traps, `execucao_encerrar` e as conferências só tratam sessões registradas sob o token (par `pid` + `backend_start`). Conexão com o nome copiado sobrevive, e a prova falha fechada.
- `execucao_encerrar` mantém o registro (token morto, para a limpeza seguinte) se sobrou sessão registrada, conexão com o token no nome, usuário marcado ou limpeza que falhou.
- Sessão e chave da versão anterior (PID decimal no lugar do token) contam como desconhecidas: o `--limpar` espera, recusa e explica como resolver à mão. Nunca são apagadas sozinhas.

**Marcadores (só apaga o que é da prova):**
- **assistente:** dona de id fixo com o e-mail da prova, sem outra loja, e a loja de slug fixo dela;
- **pedido-humano:** a dona é marcada no registro (`usuarios`) ANTES de ser criada, e a limpeza só apaga a dona marcada sob token morto desta prova, junto com a loja `handoff-corrida-<8 hex>` dela. Aviso órfão só sai com token REGISTRADO desta prova e morto. Usuário coincidente sem marca fica intacto;
- **exclusao-de-conta:** cada id fixo com o e-mail exato da prova, e pedidos do usuário fixo pendentes como ela cria ou concluídos e anonimizados;
- **rate-limit:** chaves `conc-teste-rate-limit:<token>:` de token morto;
- **feriados:** dona de id fixo com o e-mail da prova e a loja de slug fixo;
- **acl-corte-espelha-migracoes.sh:** só aceita `--limpar`, porque tudo nela roda numa transação desfeita.

**Para uma prova nova entrar em `SH_PERMITIDOS`:** trap que limpa e confere antes do "ok"; `--limpar` idempotente, só por marcador, que segura o trinco da prova (`trinco_limpar`) e recusa com execução viva; `execucao_registrar` com todas as sessões de trabalho registradas (`fundo`/`reg_db`, com `${PGSEG:-}`) e terminação só por `registrada_desta`; `PGAPPNAME` `<prefixo>-<token>-...` no `SESSOES_DA_PROVA`; marcador de id fixo com e-mail exato, ou marca no registro (`marcar_usuario`).

**Prova (mata no meio e confere).** Bateria final (2026-12-02, código final, `bateria-token.sh`), toda dentro do esperado e com registro restante 0:
- as cinco provas inteiras deram ok, sem deixar registro;
- as cinco provas mortas com KILL ficaram com marcador 0 e sessões 0 depois do `--limpar`, e 4 s depois não havia sessão de vida no ar;
- a `assistente` morta com TERM limpou pelo trap;
- **intruso** com o nome copiado de uma sessão de execução morta: o `--limpar` saiu com 1 e o intruso ficou intacto; sem ele, saiu com 0;
- `feriados` VIVA com `--limpar` no meio: ele recusa, ou espera a viva terminar e limpar sozinha. A viva passa e nada dela é apagado;
- sessão de vida derrubada no meio da `assistente`: a prova saiu com 130, avisou que a vida caiu e não deu "ok"; o `--limpar` seguinte saiu com 0;
- `registrar_sessao` sob token morto, sem o segredo ou com o segredo errado, e `pulso` de fora da vida: todos dão erro;
- trinco ocupado: o `--limpar` recusa em segundos; trinco livre: sai com 0, sem sessão de limpeza no ar;
- `rate-limit` VIVA com `--limpar` no meio: ele recusa, a viva passa e não sobra trinco.

Testes avulsos que também passaram:
- `--limpar` morto com KILL segurando o trinco: o lock cai em menos de 4 s;
- trinco derrubado por fora no meio da `feriados`: o trap não apaga e a prova falha;
- chave antiga da `rate-limit`, com 3 h, fica e o `--limpar` recusa;
- sessão antiga `pub-corrida-<PID>` viva: o `--limpar` recusa e não a derruba;
- intruso com o nome e o token de uma execução viva sobrevive ao fim dela;
- `node scripts/test-db-local.mjs <prova>` com o runner corrigido: as cinco deram OK.

**Auditorias:** Codex e DeepSeek adversariais, 27 rodadas.
- O Codex trouxe altos de borda em cada rodada, todos corrigidos e testados, menos o limite aprovado abaixo. Na r8 houve a posse pelo PID no nome: a dona recusou aceitar, e a posse passou a ser por execução registrada. Da r9 em diante, ele levou a:
  - registro autenticado por segredo;
  - trinco no `--limpar`;
  - terminação só por registro;
  - versões antigas que recusam em vez de apagar;
  - marca da dona da `pedido-humano` no registro;
  - registro mantido quando sobra algo;
  - identidade do processo por `/proc`;
  - porteiro derrubado só se registrado.
- O DeepSeek, com o diff inteiro, volta vazio. Rodando em partes, aprovou a r9, a r11 e as partes A (r21, r23, r25), b1 (r25) e b3 (r23, r27). Pareceres em `DZ23-Memoria/60-auditorias/`.
- **Altos do DeepSeek contestados, com evidência:**
  - "`${TOKEN:[REDACTED]` quebra o script" (r20, r22, r24, r26): o texto no arquivo é `${TOKEN:-sem-token}`, e o `[REDACTED]` vem da redação do próprio revisor. `sh -n` passa e a `rate-limit` roda ok na bateria;
  - "`vida_soltar` mata a vida, a execução parece morta no trap e outra execução entra" (r20, r21, r23, r24, r26): `vida_soltar` só apaga o arquivo `.vigia` e termina com `return 0`. A vida segue com o lock até `execucao_encerrar`, e `viva()` vale pelo lock;
  - "`execucao_encerrar` apaga o registro com sobra ou sessão viva" (r25, r27): ele mantém o registro nesses casos, conforme o teste com conexão de 240 s e o teste com `LIMPEZA_FALHOU`;
  - "trinco órfão do `--limpar` preso por 1 h" (r20, r24): o trinco só vive enquanto o sh do `--limpar` existir, como mostra o teste com KILL;
  - "dois jobs de CI no mesmo banco local" (r27): o `test-db-local` roda uma prova por vez num banco local de testes.

**Limites registrados:**
- **Alto do Codex na r27, aceito pela dona (2026-12-02):** entre achar a sessão morta pelo par (`pid`, `backend_start`) e chamar `pg_terminate_backend(pid)`, o PID poderia ser reaproveitado. A seleção e a terminação rodam na mesma instrução SQL, então a janela é de microssegundos. O PostgreSQL não tem uma primitiva atômica de "derrubar só se ainda for este `backend_start`". O banco é local, de testes.
- As provas de id fixo (`assistente`, `feriados`, `exclusao`) limpam por marcador fixo (id, e-mail exato e slug) sob o trinco, e não por marca no registro.
- A `feriados` da versão anterior não dava nome às sessões, então uma execução antiga dela no ar não é reconhecida durante a transição.
- Superusuário com acesso ao contêiner (docker, `ps`, `/proc`) não é defendido: o segredo passa na linha de comando do `docker exec`.
- O `test-db-local` reconhece o modo `--limpar` pelo texto `"${1:-}" = "--limpar"`, e o retrato dele é global: dado de outra sessão no mesmo banco, durante a prova, vira diferença. Isso aconteceu uma vez com a `assistente`, que sozinha passou.
- A `feriados` falha às vezes por tempo ("não esperou a trava") quando roda junto com outra carga no banco.
- Uma execução com mais de 2 h perde a vida e passa a contar como morta.
- Se o `docker exec` travar (Docker Desktop com erro 500), a prova fica parada até o prazo do `test-db-local`.

## Aplicado — provas de concorrência da reserva na lista fechada (R15, 2026-12-02)

Duas provas entraram em `SH_PERMITIDOS` (`scripts/test-db-local.mjs`), no contrato da R15 (`tests/sql/lib/limpeza-comum.inc`):
- **`tests/sql/whatsapp-reserva-concorrencia.sh`** (já existia, fora da lista). Passou ao contrato:
  - o segredo da execução (`PGSEG`) em todas as conexões;
  - o trap só derruba sessões registradas sob o token (`registrada_desta`), nunca pelo nome;
  - antes de apagar, o trap confere que o trinco ainda é desta execução;
  - o `--limpar` segura o trinco (`trinco_limpar`) e reconfere as sessões sob ele;
  - trinco e portão com `ON_ERROR_STOP` (registro que falha derruba a sessão).
  - chaves e gatilho de teste com o TOKEN no nome (`conc-wa-reserva:<token>:`, `prova_conc_wa_atraso_<token>`): a limpeza só apaga os de execução registrada desta prova que seja a própria ou esteja morta, nunca pelo prefixo.
- **`tests/sql/sofia-reserva-concorrencia.sh`** (nova). Junta as duas provas pontuais da Sofia (`sofia_reservar_por_mensagem`), antes no scratchpad, cada uma com duas conexões e porteiro:
  - **pacote:** duas reservas simultâneas do mesmo cliente usam os dois pacotes;
  - **superada:** mensagem nova chegando barra a reserva da antiga, sem reserva.
- **Marcadores:**
  - WhatsApp: dona de id fixo `...d1` com o e-mail da prova, loja de slug fixo, eventos e outbox da loja, chaves `conc-wa-reserva:` e o gatilho de atraso de teste;
  - Sofia: dona de id fixo `...e1` com o e-mail da prova e loja de slug fixo, com tudo o que a prova grava nela (reservas, pacotes, mensagens, eventos e outbox).

**Prova (mata no meio e confere), no banco local:**
- as duas inteiras: ok (Sofia em 50 s, WhatsApp em 74 s);
- Sofia morta com KILL com a transação de A aberta no porteiro (porteiro, A, B e trinco no ar): o `--limpar` saiu com 0 em 26 s, com marcador 0, sessões 0 e registro 0; um segundo `--limpar` também sai com 0;
- Sofia morta com KILL durante o trap: o `--limpar` saiu com 0, com marcador, sessões e registro 0;
- WhatsApp morta com KILL com as 6 chamadas dentro da RPC (transações abertas no gatilho de atraso): o `--limpar` saiu com 0 em 24 s, com marcador 0, sessões 0 e registro 0; o segundo `--limpar` também sai com 0;
- sentinelas alheios (chave `conc-wa-reserva:` de token não registrado, gatilho com o nome antigo e com token não registrado, função `conc_wa_atraso_<token alheio>`) sobrevivem a KILL + `--limpar`;
- `--limpar` com execução VIVA no meio, nas duas: ele espera a viva terminar (começou às 19:32:32 e terminou às 19:33:16, depois do fim da viva, às 19:33:12); a viva passa intacta;
- `node scripts/test-db-local.mjs reserva-concorrencia`: as duas OK, com o retrato de sobras.

**Pendentes:** as provas de concorrência do resgate de fidelidade e dos grupos do cliente (001850) continuam no scratchpad; entram pelo mesmo caminho.

## Aplicado — correção 6, parte do telefone num lugar só (2026-12-02)

- **`src/lib/phone.ts`** junta as regras de telefone que estavam soltas, cada uma com o comportamento que já tinha:
  - `soDigitos` e `temDddENumero`;
  - `comDdi55PeloTamanho`: lista de espera e pedido de avaliação; estrita, nulo lança;
  - `comDdi55PeloPrefixo`: login por WhatsApp; valor falso vira "";
  - `paraContatoGoogle`: contato do Google.
- **Pontos trocados:**
  - `format.ts`: `linkWhatsApp` (o `normalizePhone` fica com o corpo original, que lança com valor que não é string);
  - `auth-otp.functions.ts`;
  - `google-contatos.server.ts` (`montarContato` e `mesclarContato`);
  - `lista-espera.server.ts`;
  - `review-notifications.functions.ts`;
  - o gancho `review-requests.ts`;
  - a checagem do telefone em `login.tsx`.
- **Sem mudança de comportamento:** `tests/unit/phone-equivalencia.test.ts` compara cada ponto com a versão antiga, copiada literalmente, em 26 entradas: com e sem 55, nono dígito, fixo, máscara, ramal, "+", DDD 55, curto, vazio, nulo, indefinido e valores que não são string. Também cobre os telefones do Google x Brizu no `mesclarContato` e trava as divergências como estão.
- **Divergências encontradas** (mantidas; o orquestrador decide à parte se são bugs):
  1. o login põe o 55 pelo prefixo e a lista de espera e a avaliação pelo tamanho. Um número do DDD 55 (RS) digitado sem DDI fica sem o 55 no login (`55991234567` → 11 dígitos, recusado pela guarda `phone.length < 12`), e a lista de espera põe o 55;
  2. o login põe o 55 em qualquer tamanho, enquanto a lista de espera e a avaliação recusam menos de 10 dígitos;
  3. o gancho de avaliações (`review-requests`) entrega só os dígitos, sem o 55, enquanto a avaliação disparada pela tela (`review-notifications`) põe o 55;
  4. o contato do Google exige DDD sem zero e respeita o "+"; as outras regras não olham o DDD;
  5. o login confere 10 dígitos na tela, mas o servidor aceita a partir de 8 caracteres brutos (zod).
- **Fora do lote**: telefones do WhatsApp e da Sofia (`evolution*`, `sofia*`, `whatsapp-inbound`, `barber-notifications`), da cobrança (`revenue-*`) e da página pública (`contato-loja.ts`, `vitrine-loja.ts`).
- **Provas** (no contêiner):
  - 219 testes do lote e dos módulos tocados passaram;
  - no vitest completo, 3302 ok e 2 falhas em `contraste-tokens.test.ts`, arquivo de outra sessão;
  - tsc, eslint e `prettier --check` limpos.
- **Auditorias** em 5 rodadas, sem crítico nem alto.
  - DeepSeek: aprovou nas 5. Pareceres em `DZ23-Memoria/60-auditorias/2026-12-02-19*-brizu-qwen-adversarial.md`.
  - Codex: só médios e baixos, os aplicáveis corrigidos (contrato de nulo e de tipos, cobertura do `mesclarContato`).
  - Pendente, médio: um teste que rode o handler real do gancho `review-requests` com a entrega simulada. Hoje o teste compara a função isolada.

## Aplicado — login por WhatsApp e gancho de avaliações com o 55 (decisão do orquestrador, 2026-12-02)

- **Login** (`sendWhatsAppOtp`/`verifyWhatsAppOtp` e a tela): a mesma regra nos dois lados, `telefoneLoginBR` (`src/lib/phone.ts`):
  - menos de 10 dígitos é recusado;
  - 10 ou 11 dígitos ganham o 55. O DDD 55 (RS) digitado sem DDI agora entra: antes ficava com 11 dígitos e era recusado pela guarda `phone.length < 12`;
  - 12 ou mais começando com 55 ficam como vieram;
  - 12 ou mais sem o 55 seguem a regra antiga (55 na frente), porque o telefone é a identidade da conta (`wa_<telefone>@dz23.local`).

  O teste prova que toda entrada aceita antes dá a mesma identidade e que só o DDD 55 sem DDI passa a entrar.
- **Gancho de cron `review-requests`**: o número vai com o 55, pela mesma regra da avaliação disparada pela tela (`comDdi55PeloTamanho`). Antes ia só com os dígitos, e a Evolution recebe o número cru (`body: { number }`), então sem o DDI a mensagem não chegava. Teste novo, `tests/integration/review-requests-telefone.test.ts`, roda o handler real com a entrega simulada. Confere:
  - o número entregue com o 55, inclusive o DDD 55;
  - os números pulados (nulo, vazio, curto) sem chamar a entrega.
- **Mantido**: o contato do Google continua exigindo DDD válido.
- **Fora deste lote, para decisão**: o gancho e a avaliação da tela aceitam 12 ou mais dígitos sem o 55 como vieram (número estrangeiro ou malformado). O login também aceita estrangeiro, com o 55 na frente, como sempre aceitou. Endurecer essas regras é outra decisão.
- **Provas**:
  - 317 testes do lote e dos módulos tocados passaram, no contêiner;
  - tsc, eslint e `prettier --check` limpos.
- **Auditorias**:
  - Rodada 1: o Codex trouxe um alto, corrigido. As contas antigas de 12 ou mais dígitos sem 55 ficariam sem acesso; agora mantêm a mesma identidade.
  - Rodada 2: Codex e DeepSeek aprovaram; o Codex sem achados.
  - Pareceres do DeepSeek em `DZ23-Memoria/60-auditorias/2026-12-02-20*-brizu-qwen-adversarial.md`.

## Aplicado — nomes de loja, serviço e profissional nos agendamentos do cliente (migração 20261124001870, 2026-12-02)

**Defeito achado (provado no banco local):** `client_booked_services` e `client_booked_professionals` eram `security_invoker`. A RLS de `services` e `professionals` só deixa a equipe da loja ler (`Srv: members read`, `Pro: members read`). Por isso as duas voltavam **vazias** para o cliente que não é membro da loja: um cliente puro com 1 agendamento visível via 0 linhas nas duas, e o nome do serviço e do profissional ficava em branco em `/app` e `/app/historico`. O nome da loja vinha de `marketplace_shops`, que só traz loja na vitrine.

**Agora, por que as três são view definer** (`security_invoker=false`, `security_barrier=true`), como `marketplace_shops`, `public_services` e `public_professionals`:
- a RLS das tabelas de base só libera a equipe, então uma view `security_invoker` não serve ao cliente; a posse fica no filtro da view;
- só linhas ligadas a agendamentos do PRÓPRIO cliente: a consulta parte das fichas dele (`clients` por `auth_user_id` ou `user_id` = `auth.uid()`, com índice), confirma cada ficha com `eh_cliente_do_usuario` (predicado único), passa pelos agendamentos (`appt_client_idx`) e chega pela chave à loja, ao serviço ou ao profissional. O custo acompanha o histórico do cliente, não o volume global (plano conferido com `EXPLAIN`);
- ficha, agendamento e serviço/profissional têm de ser da MESMA loja: as chaves de `appointments` são independentes, e um agendamento incoerente (legado, importação) não pode levar ao cliente o nome de um recurso de outra loja;
- colunas: `client_booked_shops` (nova) com `id` e `name`; serviços e profissionais com `id`, `shop_id` e `name`. Nada de preço, telefone ou dado interno;
- `SELECT` só para `authenticated` e `service_role`; `anon` e `PUBLIC` sem acesso. Não abre a RLS das tabelas de base: o cliente continua sem ler `shops`, `services` e `professionals` direto.

**Prova:** `tests/sql/lojas-dos-agendamentos-do-cliente.sql`, pelo `test-db-local`:
- cliente A (vínculo `auth_user_id`) vê loja, serviço e profissional dos agendamentos dele, com a loja fora da vitrine e também só com agendamento cancelado; não vê nada do cliente B, nem filtrando pelo id ou nome do B;
- cliente B (legado `user_id`) vê só os dele;
- usuário com fichas em duas lojas, uma por vínculo, vê as duas;
- ficha sem agendamento, agendamento sem cliente, a dona e um profissional da loja (não clientes): nada;
- agendamento incoerente (serviço e profissional de outra loja, ou ficha de outra loja) não leva nome alheio ao cliente;
- `anon` recebe erro de privilégio nas três; ACL, colunas e opções das três conferidas.

Mutações: 25 de 25 mortas, inclusive a migração ausente (estado anterior). `psql -f` simples aplica com saída 0.

**Tipos:** `types.ts` ganhou só o que o gerador produz para `client_booked_shops` (a entrada da view e os relacionamentos inferidos pelo `shop_id`, no mesmo padrão que o HEAD já tinha para `client_booked_services`). Os relacionamentos de `sofia_reserva_da_mensagem` ficaram de fora porque a tabela ainda não está no `types.ts` do HEAD.

**Pendente:** a troca de `marketplace_shops` por `client_booked_shops` em `src/lib/cliente/nomes-das-lojas.ts` e nas telas fica com a sessão dos contatos (decisão do orquestrador).

## Aplicado — 3.2b: todo texto sobre fundo com opacidade medido no contexto real (commit 0b4a5c9, 2026-12-02)

- `tests/unit/contraste-tokens.test.ts` lê o `src` com o parser do TypeScript (árvore do TSX). Calcula o contraste de todo `bg-token/NN` e de cada parada de degradê `from-/via-/to-token/NN`, junto com a cor de texto do mesmo elemento. Não há lista à mão de pares com opacidade.
  - Contexto pela árvore JSX: página (background e card); bloco de fundo sólido de qualquer token, inclusive em ramos condicionais; bloco translúcido com filhos (mistura com o de fora); `dark:bg-*` só no escuro; cor de texto herdada (inclusive `dark:text-*`); paradas de degradê de token.
  - Pedaços de classe vêm de string, template, ternário (ramos que não coexistem), `&&`/`||`/`??` (lado opcional) e `s.prop` dentro de `[{...}].map((s) => ...)`. Estados (`hover:`, `dark:`) são casados com o fundo do mesmo estado.
  - Trava de template: reprova nome de classe montado (`bg-${x}`, `text-${x}`) e `text-white/black` sem fundo próprio completo (em template ou em `cn/clsx` com argumento variável).
- **Bloco sobre foto, degradê ou textura:** filho `absolute inset-0` com `img`, `ResponsiveImage`, `picture` ou `video`; fundo `bg-gradient/linear/radial/conic`, `bg-[url]` ou `bg-[...gradient]`; imagem própria ou pseudo-elemento. Nesse caso o fundo real não sai do código.
  - Cada cor de texto sobre esse bloco vira a chave `texto|` ou `texto|fundo/NN`. Fica de fora o que estiver dentro de `aria-hidden="true"`.
  - O teste só passa se o bloco estiver em `tests/support/contraste-na-tela.ts` com a mesma assinatura de camada (sha1 do arquivo, do markup das camadas e de cada fonte de imagem resolvida uma a uma — `src`, `srcSet`, `poster`, os AVIF/WebP do `ResponsiveImage`, a foto irmã de um degradê próprio — com nome e bytes em `public/`; fonte que não resolve falha alto) e a mesma chave. Trocar a foto, a textura ou a opacidade, ou pôr cor nova, exige conferir de novo.
  - `tests/e2e/contraste-foto.spec.ts` mede cada entrada com pixels reais: desktop 1280 px e celular 390 px DPR 3, nos dois temas.
    - Modo "bloco": todo texto visível; mínimo 3:1 para texto grande e 4,5:1 para o resto.
    - Modo "elemento": com hover, e o mínimo vem da entrada.
    - Alfa do texto composto com a opacidade dos ancestrais; transições e rolagem suave desligadas; espera `<img>` e fundos CSS.
    - Repete a medida se a página rolar ou a rolagem não assentar.
    - Reprova abaixo do mínimo ou a mais de 0,5 do registrado.
- **Tokens no gamut sRGB** (aprovados pelo orquestrador):
  - gold/accent/primary escuro;
  - `status-sucesso/aviso/erro/info/faltou` e seus `-fg`;
  - `--status-sucesso-fg` claro em 0,46 (croma 0,096);
  - `--gold-ink` claro voltou a 0,526.
- **Telas corrigidas:**
  - selo do Growth (`classify` leva fundo e texto);
  - cartão de nível da fidelidade (`TIERS` leva o texto);
  - ícone e texto do bloco final do FAQ (`text-primary-foreground` cheio);
  - botão WhatsApp do alerta humano (hover sem fundo translúcido);
  - confirmação do blog (`text-foreground`);
  - hero da home no celular (degradê marinho mais denso);
  - cartões de segmento da home (`from-black/85 via-black/60`);
  - hero de /planos (`via-background/80`).
- **Conferido na tela** (pior caso, claro/escuro):

  | Onde | Desktop | Celular |
  |---|---|---|
  | FAQ, bloco | 6,12 / 5,40 | 6,12 / 5,40 |
  | FAQ, ícone | 12,5 / 4,52 | 12,5 / 4,52 |
  | FAQ, botão | 5,15 / 6,51 | 6,12 / 6,62 |
  | /funcionalidades | 10,53 / 4,95 | 10,53 / 4,95 |
  | Hero da home (texto grande) | 4,05 | 3,80 |
  | Buscas do hero | 6,53 | 9,02 |
  | Segmentos | 5,34 | 5,19 |
  | /contato | 5,13 / 7,73 | 5,12 / 7,73 |
  | /planos (antes 3,91–4,24) | 4,86 / 7,48 | 4,94 / 7,64 |
  | /sobre | 5,09 / 7,73 | 5,09 / 7,80 |

**LIMITE DO TESTE ESTÁTICO (pedido do orquestrador):** a varredura supõe o fundo da página, do card ou de um bloco de token na árvore JSX. Ficam para conferência na tela:
- fundo desenhado por dentro de um componente (`<Card>`, `<Dialog>`, `<Badge>`): conta como página ou card;
- transparência sobre foto, degradê ou textura (registrar em `contraste-na-tela.ts` e rodar o e2e);
- fundo sólido sem `/NN` fora de bloco (os pares sólidos ficam em `PARES`);
- fundo vindo de variável (`${x}` com a classe dentro de x), que a trava de template barra;
- escurecimento por `opacity-NN` em elemento de texto (usos conhecidos em `TEXTOS_EM_BLOCO`);
- e2e de contraste no CI: **aplicado no commit 0d5277e** (achado ALTO do Codex na R16). O job `contraste-e2e` sobe o artefato node-server sem credenciais e roda o e2e. Ele exige que passados + instáveis = Total do `--list`, e o spec fixa a matriz. Em falha, anexa os prints. O `release-gate` exige o job em todo evento.
- Toda camada de foto/textura tem o elemento marcado com `data-conferido="id"`: o unit exige uma conferência em modo "bloco" com o mesmo id, a mesma assinatura e a cor, e o e2e mede todo texto desse elemento. Fica de fora: texto absoluto sobre uma `<img>` em fluxo, sem camada `absolute inset-0` nem degradê próprio.

Auditorias: Codex R1–R21 e DeepSeek R1–R21 (Codex e DeepSeek aprovaram a R21) (notas em `DZ23-Memoria/60-auditorias/`).

Pendências (médios e baixos, sem bloqueio):
- texto filho que declara outra cor dentro de um bloco translúcido não vira par próprio (DeepSeek R16);
- `dark:text-*` do contêiner também entra no tema claro dos filhos (falso alarme, não falso negativo; DeepSeek R16);
- a amostragem do e2e anda de 2 em 2 px CSS; uma faixa escura mais fina pode escapar (DeepSeek R16);
- string de classe fora do JSX (constante, `cva`) é medida contra a página, não contra o bloco onde é usada (DeepSeek R16);
- o contexto do e2e é montado à mão e não herda `storageState`, `extraHTTPHeaders` e afins (DeepSeek R16);
- elemento `fixed/absolute inset-0` sem cor de texto própria não emite par para os filhos (DeepSeek R17);
- `valorDeConstante` lê o `src` inteiro a cada uso, sem cache (DeepSeek R21);
- cobertura do teste de gamut: `--primary` claro e os `--status-*-fg` escuros (DeepSeek R21).

## Aplicado — avaliação só para número brasileiro válido (decisão do orquestrador, 2026-12-02)

- **Envio de avaliação** (gancho de cron `review-requests` e resposta da avaliação na tela, `review-notifications.functions.ts`): só número brasileiro válido, `telefoneEnvioBR` (`src/lib/phone.ts`). A regra põe o 55 pelo tamanho e depois aceita só 12 ou 13 dígitos começando com 55. Estrangeiro, malformado e curto são pulados.
- **Registro sem dado pessoal**:
  - no gancho, `logger.info` só com o id do atendimento e o motivo (`invalid_phone` ou `no_phone`);
  - na tela, o `reason` do `review_notifications` (`invalid_phone` ou `no_phone`).
- **Reprocessamento (solução C do orquestrador)**:
  - a consulta do cron usa `clients!inner` com `neq("clients.phone", "")`, que tira o nulo e o vazio, e pega os mais antigos primeiro. Quem está sem telefone não ocupa o lote de 50 e segue elegível se ganhar telefone dentro dos 14 dias;
  - o telefone presente e fora do padrão recebe `review_request_sent_at` como "tratado", e o motivo vai para o log, porque nunca vai dar certo.
- **Testes** (`tests/integration/review-requests-telefone.test.ts`, com o handler real e a entrega simulada):
  - 60 atendimentos sem telefone, mais antigos, e 1 válido: o válido sai na primeira execução;
  - 60 inválidos e 1 válido: os inválidos são tratados em lotes, nenhum volta, e o válido sai;
  - os mais antigos vêm primeiro;
  - quem ganha telefone dentro da janela é enviado;
  - cada formato fora do padrão é tratado e registrado sem o número.
- **Médios registrados, fora deste lote**:
  1. a resposta da avaliação na tela grava e mostra o telefone (`recipient`) nos registros de envio e de falha do `review_notifications`, que os membros da loja leem;
  2. a regra é pelo tamanho, então um número estrangeiro de 10 ou 11 dígitos (por exemplo, um dos EUA, `14155552671`) passa como brasileiro e recebe o 55.
- **Provas**:
  - 346 testes do lote e dos módulos tocados passaram, no contêiner;
  - tsc, eslint e `prettier --check` limpos.
- **Tela da resposta da avaliação** (`OwnerReplyEditor`, `src/components/shop/shop-reviews.tsx`):
  - lê o retorno real do servidor (`{ whatsapp, email }`) e só mostra "Cliente notificado no WhatsApp" com `whatsapp === "sent"`. Antes conferia `res.sent`, que não existe, e a confirmação nunca aparecia;
  - Salvar, Cancelar e o texto ficam travados até o aviso terminar, com prazo de 15 s; um segundo clique não envia de novo;
  - teste DOM em `tests/dom/resposta-avaliacao-aviso.test.tsx`.
- **BLOQUEANTE da sessão do WhatsApp (C11), decisão do orquestrador** — não é risco aceito: a resposta da avaliação pode ser reenviada num retry, num duplo clique ou depois de um timeout. O hub (`whatsapp-hub.server`) recebe `externalId: review-reply:<id>`, mas não o usa como trava nem reserva antes do POST, e o registro só é gravado depois do envio. A trava na tela reduz o duplo clique, mas não resolve retry nem timeout do servidor.
- **Aceito e registrado (decisão do orquestrador)**: um telefone presente e fora do padrão fica marcado como tratado. Se a loja corrigir o cadastro dentro dos 14 dias (por exemplo, `011987654321` → `11987654321`), o pedido de avaliação não é reenviado. A coluna `review_request_sent_at` passa a significar "pedido tratado"; só este cron a lê.
- **Pendências registradas, fora deste lote**:
  - o médio 1 acima (telefone em `recipient` nos registros de envio e de falha), que o Codex subiu para alto na última rodada;
  - um teste de integração do `notifyReviewReply` real (Supabase e hub simulados), que hoje só é coberto pela regra de telefone e pelo teste DOM com o servidor simulado.
- **Auditorias**, em 5 rodadas:
  - DeepSeek: aprovou a r1, a r2 e a r5; na r3 e na r4 reprovou. Na r3, o "alto" sobre o retorno `{ whatsapp, email }` não procede: ele existe em `review-notifications.functions.ts:200-203`, só estava fora do diff que o revisor recebeu. Na r4, o alto foi a marca de "tratado", que é a decisão C do orquestrador.
  - Codex: o alto da r2 (reenvio) ficou como bloqueante da C11; os médios aplicáveis foram corrigidos (contrato da tela, pulado contado mesmo com falha ao marcar, texto travado, prazo cancelado); na r3 aprovou. Na r5 subiu para alto o telefone em `recipient`, que segue como pendência registrada.

## Aplicado — WhatsApp e campanhas só para a gestão da loja, e disparo com consentimento (migração 20261124001890, 2026-12-02)

A recepção perdeu as telas `/admin/whatsapp` e `/admin/mensagens` no a3b3ae7. Agora o servidor também a recusa, mesmo chamando as server functions direto:
- **Status da conexão** (`getWhatsAppStatus`, `evolutionStatus`): exigem `is_shop_manager` (dono, admin ou gerente). Antes, `is_shop_staff` e `is_shop_member` deixavam passar a recepção e o profissional. O status não devolve QR.
- **Conectar (QR), desconectar, sincronizar histórico, trocar provedor e credenciais Meta:** continuam só com a dona principal (`is_shop_primary_owner`), por decisão do orquestrador: é o canal oficial da loja e vale o mais estrito.
- **Campanhas:** criar, listar e disparar exigem `is_shop_manager`, conferido antes de qualquer outra coisa. Antes, criar e listar passavam por qualquer membro (RLS) e disparar exigia `is_shop_owner`, que barrava o gerente. Falha na consulta do papel = recusa.

**Disparo de campanha (LGPD):** o `startCampaign` não funcionava para ninguém (a tabela de destinatários não tem política de INSERT e a troca de status era barrada pela RLS, com o erro ignorado), e o envio direto (`campaigns.server.ts`, agora apagado) mandaria marketing a TODO cliente com telefone, sem conferir consentimento. Agora o disparo chama a RPC do banco `dz23_start_whatsapp_campaign`, que já existia sem uso:
- trava a campanha (`FOR UPDATE`), exige plano liberado e status iniciável;
- grava SÓ os clientes com consentimento de marketing ATIVO (`private.dz23_has_active_marketing_consent`: aceito, não revogado, não vencido) e com telefone, sem duplicar a lista (`ON CONFLICT`; repetir é seguro);
- enfileira cada destinatário UMA vez pelo outbox (`WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED`).
- A migração 20261124001890 troca o portão da RPC de `is_shop_primary_owner` para `is_shop_manager` (decisão do orquestrador) e muda duas coisas nela:
  - o laço que enfileira confere o consentimento e o telefone DE NOVO: quem revogou depois de entrar na lista vira `skipped` (`sem_consentimento_de_marketing`) e não vai ao outbox;
  - campanha `completed` com zero destinatários (ninguém consentia) recalcula quem consente agora num novo disparo, em vez de ficar concluída para sempre.
- **RLS das campanhas** (mesma migração): a gestão da loja (`is_shop_manager`) lê, cria, altera e apaga rascunhos de `whatsapp_campaigns` e lê `whatsapp_campaign_recipients`. Antes, qualquer membro, inclusive a recepção e o profissional, fazia isso direto pelo PostgREST. A migração para se sobrar outra política permissiva nas duas tabelas.
- ACL do corte sem diferença (a função já existia, mesmo EXECUTE).

**Nada é enviado ainda:** o consumidor do outbox para campanhas não existe. A tela diz isso: o selo "Na fila; o envio automático ainda não está ativo" e o aviso do disparo (que distingue "entrou agora" de "já estava na fila"); o texto de `/admin/automacoes` também foi corrigido (dizia que o envio começava no disparo).

**Outbox: eventos de campanha estacionados.** O handler `whatsapp` já existente recebia o evento de campanha, não achava modelo de texto e voltava sem erro, e o consumidor marcava o evento como ENTREGUE sem enviar nada. Agora o handler lança `OutboxEstacionarError` para `WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED`, e o consumidor devolve o evento a `PENDING` para daqui a uma hora, com o motivo em `last_error`, sem gastar tentativa, sem lista de falhas e nunca como entregue. O consumidor de campanha, quando existir, troca esse estacionamento pelo envio.

**Provas:**
- `tests/sql/campanha-disparo-pela-gestao.sql` (passa pelo `test-db-local`): recepção e gerente de outra loja recusados sem mexer na campanha; gerente dispara e entra na fila só o cliente com consentimento ativo e telefone (fora: sem consentimento, revogado, vencido, telefone em branco); um evento no outbox por destinatário; repetir não duplica lista nem evento; a dona também dispara; `anon` sem EXECUTE; pela tabela, a recepção não lê, não cria, não altera e não apaga campanha nem lê destinatário, e a gerente sim; quem revogou depois de entrar na lista vira `skipped` sem evento; concluída com zero recalcula. Mutações: 14 de 14 mortas (só a dona, equipe toda, sem portão, sem consentimento, telefone em branco, reinserir sem `ON CONFLICT`, `anon` executa, laço sem consentimento, sem recálculo, RLS de membro para ler, criar, alterar e ler destinatários, gerente sem política de alteração). `psql -f` simples aplica com saída 0.
- `tests/integration/outbox-persistence.test.ts` e `outbox-channel-delivery.test.ts`: estacionar mantém a tentativa (0 e 4), deixa `PENDING` para daqui a uma hora sem lista de falhas e sem mexer na linha de outra loja; o evento de campanha no canal `whatsapp` estaciona sem enviar.
- `tests/unit/whatsapp-campanhas-gestao.test.ts`: RPCs de papel simuladas como no banco (o teste cai com a RPC errada); recepção e profissional recusados no status, na conexão e nas campanhas, sem gravar nem chegar à RPC de disparo; gerente lê o status, cria, lista e dispara pela RPC (portão antes dela, nenhuma escrita direta); dona conecta e desconecta; campanha de outra loja recusada; recusas da RPC viram frase.
- Testes antigos que codificavam a regra anterior (membro lê o status) foram ajustados. Suíte completa: 3515 verdes; `tsc`, `eslint` e `prettier` limpos.

**Pendentes:**
- **Consumidor do outbox das campanhas** (BLOQUEANTE para a conclusão, próxima tarefa): handler de `WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED` com `dz23_begin_whatsapp_campaign_delivery`, conferindo o consentimento de novo no envio, respeitando o opt-out, pela trava durável do hub e com limite de ritmo por loja.

## Aplicado — desfazer falta marcada por engano (migração 20261124001880, 2026-12-02)

L3 (dinheiro). Decisão do orquestrador depois do lote de faltas (d779ffa): uma falta marcada por engano tinha de poder voltar antes de virar cobrança.

- **Quem e quando:** `brizu_desfazer_falta(_appointment_id, _motivo)` (SECURITY DEFINER, EXECUTE só para `authenticated`; quem é vem do `auth.uid()` da sessão, nunca de parâmetro):
  - só a dona ou a gerência da loja do atendimento (`brizu_gerencia_da_loja`, a mesma regra de cobrar falta); recepção NÃO desfaz e recebe a mesma resposta de "não encontrado";
  - só antes da cobrança: evento `registered` ou `failed`, ou `waived` de valor zero, e sem rastro de pagamento (`stripe_payment_intent_id` e `charged_at` nulos). `pending`, `paid` e `failed` com PaymentIntent recusam com `COBRANCA_EM_ANDAMENTO` (estorno é na Stripe, fora da agenda). A cobrança reserva `registered` → `pending` com compara-e-troca ANTES de chamar a Stripe (`revenue-charges.functions.ts`), então não há cobrança em voo com o evento ainda `registered`;
  - motivo obrigatório (3 a 500 caracteres);
  - atendimento cancelado ou concluído que foi marcado como falta por fora não é ressuscitado: recusa com `STATUS_ANTERIOR_ENCERRADO`.
- **O que faz, numa transação, com o atendimento e o evento travados (`FOR UPDATE`):**
  - o status volta ao de antes da falta, guardado no momento em que virou `no_show` (coluna nova `appointments.status_antes_da_falta`, gravada pelo gatilho `brizu_guarda_status_antes_da_falta`); sem esse registro (falta antiga, ou criada já como falta) o desfazer recusa `ORIGEM_DESCONHECIDA`, sem inventar status. A coluna fica sem DEFAULT de propósito (um valor em todo atendimento diria "esteve em falta") e nada antigo é reescrito em massa. Ela é SÓ do gatilho: `authenticated` não tem UPDATE em `appointments` (nenhuma coluna) e, mesmo para quem grava a linha (servidor), o gatilho ignora valor escrito à mão; só `brizu_desfazer_falta` a limpa;
  - o evento vira `waived` com `desfeita_em`, `desfeita_por` e `motivo_desfeita` (colunas novas; CHECK `barber_no_show_events_desfeita_coerente`);
  - o cliente NÃO recebe WhatsApp de "confirmado" (`brizu.avisar_cliente = 'off'` só nessa transação);
  - idempotente (já desfeita responde `ja_desfeita`); horário ocupado depois da falta recusa com `HORARIO_OCUPADO` sem mudar nada; falta sem evento (registro falhou) também se desfaz.
- **Contador de faltas:** `clients.total_no_shows` (e `reliability_score`) já é recalculado pelo gatilho `trg_appt_reliability` a partir dos status. Voltar o status já desconta a falta. Por isso:
  - a RPC não mexe no contador (descontar à mão contaria em dobro);
  - o `recordNoShow` parou de somar +1 à mão (contava cada falta em dobro até o próximo recálculo). A "investigação" anterior ("o contador nunca desce") estava errada: ele é recalculado.
- **Evento de cobrança não é gravado pela API (Codex e DeepSeek, rodada 8):** `authenticated` tinha INSERT/UPDATE/DELETE em `barber_no_show_events` (política "owners write no_show"): a dona podia trocar valor, percentual e status (cobrar outro valor, dispensar sem o desfazer, apagar). A migração revoga INSERT/UPDATE/DELETE de `authenticated`, `anon` e PUBLIC nessa tabela. O app só LÊ a tabela pela sessão do usuário (conferido no código: toda escrita usa o admin ou as funções desta migração); a leitura ("members read no_show") segue. Com isso o valor só nasce em `brizu_gravar_evento_de_falta` (conferido contra o preço e a política vigentes) e a conferência na reserva protege contra mudança feita pelo próprio servidor. `no_show_percent` é `integer` (`schema_inicial.sql:14545`).
- **Trava das colunas do desfazer:** a política "owners write no_show" deixa a dona gravar o evento pela API. O gatilho `brizu_desfeita_so_pela_funcao` (INSERT e UPDATE) recusa (42501) gravar `desfeita_*` fora da função e do servidor: ninguém forja `desfeita_por`, apaga o histórico ou insere um evento "já desfeito".
- **Registro da falta com trava (achado ALTO do Codex):** o `recordNoShow` lia o status sem trava e gravava o evento depois; um desfazer no meio deixava cobrança `registered` para um atendimento já restaurado. Agora a gravação é da função `brizu_gravar_evento_de_falta` (só `service_role`), que trava o atendimento e o evento na MESMA ordem do desfazer: os dois se enfileiram. Lá:
  - falta já registrada devolve o evento e o valor GRAVADO (nunca um segundo evento);
  - só grava para atendimento em `no_show`, lido com a trava; recusa `NAO_ESTA_EM_FALTA` (o servidor registra no log só id e código);
  - falta desfeita e marcada de novo reabre a MESMA linha (índice único) como `registered`, com o valor de agora; o registro do desfazer vai para `notes`;
  - o valor continua decidido no servidor (`valorDaFalta`) e chega pronto; valor negativo recusa;
  - compara-e-troca do valor (achado ALTO do Codex, rodada 2): sob a trava, a função relê o preço do atendimento e a política (`FOR SHARE`); se mudaram desde a leitura do servidor, recusa `VALOR_MUDOU` e o servidor relê e tenta de novo (até 3 vezes; depois, erro e o aviso de "Registrar de novo" fica na tela). A criação da PRIMEIRA política da loja (linha que ainda não existe, que o `FOR SHARE` não trava; achado ALTO do Codex, rodada 3) é serializada por uma trava consultiva por loja, tomada pela função e pelo gatilho novo `brizu_politica_de_falta_serializa` (BEFORE INSERT em `barber_cancellation_policies`).
- **Só se cobra falta que ainda está em falta (achado ALTO do Codex, rodada 4):** há caminho que tira o atendimento de `no_show` sem o desfazer: o check-in do cliente pelo QR (`checkInByToken`, `src/lib/agenda-v2.functions.ts`, cliente admin) põe `confirmed` sem olhar o status, e o evento ficava `registered`. O gatilho novo `brizu_cobra_so_falta_em_aberto` (BEFORE UPDATE OF `charge_status` em `barber_no_show_events`) recusa (42501) a reserva da cobrança (→ `pending`) se o atendimento não está mais em `no_show`, para TODOS os papéis, inclusive o servidor: o cliente que estava na loja não é cobrado. A leitura do status é sem trava, de propósito (evita ciclo com o desfazer; a consistência vem da trava do evento). A recepção não tira o atendimento de falta pela API: `authenticated` só tem SELECT em `appointments` (`schema_inicial.sql:32190`, prova 42501).
- **Falta só sai pelo desfazer (Codex e DeepSeek, rodadas 5 a 7):** o gatilho `brizu_falta_so_sai_pelo_desfazer` (BEFORE UPDATE OF `status` em `appointments`) recusa (42501) tirar um atendimento de `no_show` por QUALQUER caminho que não seja `brizu_desfazer_falta`, para todos os papéis: equipe, servidor e o check-in do cliente pelo QR (`checkInByToken` põe `confirmed` sem olhar o status; agora dá erro para quem foi marcado como falta, e a gerência desfaz se for o caso). Só sessões de manutenção do banco (`postgres`, `supabase_admin`) ficam de fora. Assim nenhuma saída sem autorização dispensa a cobrança, nenhum evento fica órfão e não há janela entre a reserva da cobrança e a Stripe. Versões anteriores desta mesma migração (congelar só em `pending`; dispensar a falta automaticamente ao sair) foram trocadas por esta regra, mais simples e sem caminho lateral. Falta paga continua em falta (foi cobrada; estorno é na Stripe).
- **`failed` sem PaymentIntent se desfaz (DeepSeek, rodada 6):** cartão recusado antes de existir cobrança não moveu dinheiro; o desfazer aceita, como `registered`.
- **Origem desconhecida não vira `confirmed` (DeepSeek, rodada 7):** falta de antes desta migração ou criada já como falta (sem `status_antes_da_falta`) recusa `ORIGEM_DESCONHECIDA` no desfazer, em vez de virar `confirmed` (que é o status de pago) ou ressuscitar um cancelado.
- **O banco confere o valor (Codex e DeepSeek, rodadas 6 e 7):** `brizu_gravar_evento_de_falta` recalcula `round(round(preço × 100) × % / 100) / 100` (a regra de `valorDaFalta`, meio centavo para cima) e recusa se o valor recebido não confere; e a reserva da cobrança (gatilho `brizu_cobra_so_falta_em_aberto`) confere o valor GRAVADO pela mesma fórmula com o preço e o percentual do próprio evento, antes de ir à Stripe (evento antigo com valor errado não é cobrado).
- **Ajuste de dados na migração (DeepSeek, rodada 7; ainda não há produção):** falta ainda não cobrada cujo atendimento já não estava em falta (check-in antigo) vira desfeita pelo sistema (`desfeita_por` NULL = sistema, motivo "migração 20261124001880: …"); falta ainda não cobrada em falta com o valor da regra antiga passa ao valor da regra atual. Só `registered`/`failed` sem PaymentIntent e sem `charged_at`.
- **Ordem das checagens do desfazer:** o status decide primeiro. Fora de falta: "já desfeita" (idempotente) ou `NAO_ESTA_EM_FALTA`. Em falta com o evento já desfeito (marcada de novo e o registro ainda não reabriu): volta o status e o evento fica como está.
  A varredura `faltasSemRegistro` e a prévia não contam evento desfeito como registro.
- **Tela:** botão "Desfazer falta" no detalhe do atendimento na Agenda (falta), com motivo obrigatório e uma frase para cada recusa do banco. A confirmação de falta diz que depois só a dona ou a gerência desfaz.
- **Arredondamento da falta (critério):** arredondamento comercial em centavos inteiros, meio centavo para CIMA (`valorDaFalta`, decisão do orquestrador). 33,33 × 50% = 16,67.
- **Ajustes do lote anterior (pedido do orquestrador):** recusa `NAO_ESTA_EM_FALTA` do `recordNoShow` vai ao log (só id e status, sem dado pessoal); varredura de faltas sem registro pede teto + 1 (500 exatas não acusa "truncado"); ternário redundante do aviso removido. O "load() duplo" apontado pelo DeepSeek não existe: o `depois` do aviso só roda no clique de "Registrar de novo" (`src/lib/marcar-falta.ts`, `avisarRegistroDaFaltaFalhou`).
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` regerado (só as 7 funções novas: `brizu_desfazer_falta` para `authenticated`; `brizu_gravar_evento_de_falta` e os cinco gatilhos para `service_role`, pelo privilégio padrão); `tests/sql/acl-corte-espelha-migracoes.sh` OK.
- **Prova no banco local** (sessão de verdade: `authenticator` → `authenticated`, tudo em ROLLBACK): recepção recusada; sem motivo recusa; dona desfaz (status volta, evento `waived` com quem/motivo/quando); repetir é idempotente; `pending` recusa; horário ocupado recusa sem mudar nada; falta sem evento volta para `pending`; id inexistente = mesma resposta da recepção; dona não forja `desfeita_por`, não apaga o histórico e não insere evento "já desfeito" pela API (42501); contador = faltas reais depois do desfazer; nenhum WhatsApp; CHECK recusa desfeita sem quem/motivo; cancelado marcado como falta recusa `STATUS_ANTERIOR_ENCERRADO`; criado já como falta guarda `confirmed`; gravar evento: fora de falta recusa, em falta grava, reabre a desfeita com o histórico em `notes`, repetir devolve o valor gravado (não o pedido), valor negativo recusa, preço ou política diferentes do lido recusam `VALOR_MUDOU`, `authenticated` não executa; recepção não grava `status_antes_da_falta` (42501) e escrita à mão do servidor é ignorada; em falta com evento já desfeito, o desfazer volta o status. `psql -f` simples aplica.
- **Prova de concorrência** (duas conexões de verdade, dados criados e apagados no fim): desfazer segura a trava e o registro chega no meio → o registro espera e recusa `NAO_ESTA_EM_FALTA` (fica sem evento); registro segura a trava e o desfazer chega no meio → o desfazer espera, vê o evento e o desfaz (`waived`); criação da primeira política segura a trava e o registro (que leu "sem política") chega no meio → espera e recusa `VALOR_MUDOU`; registro segura a trava e a criação da política chega no meio → a política espera o registro; reserva da cobrança segura o evento e o desfazer chega no meio → o desfazer espera e recusa `COBRANCA_EM_ANDAMENTO`; desfazer segura e a reserva chega no meio → a reserva não casa (0 linhas). Sem impasse em nenhuma ordem. Prova sequencial com a sessão do servidor (`authenticator` → `service_role`): o check-in/servidor não tira de falta (42501), nem com a cobrança reservada; falta em aberto → reserva passa; reserva com valor gravado errado → recusada (22023); criada já como falta → `ORIGEM_DESCONHECIDA`; `failed` sem PaymentIntent → a dona desfaz; valor que não confere → erro; 33,33 × 50% = 16,67 no banco, igual ao TS. Ajuste de dados provado com linhas antigas criadas e apagadas: órfã → desfeita pelo sistema; 16,66 → 16,67.
- **Fica como pendência baixa (DeepSeek):** desfazer de falta SEM evento de cobrança (o registro tinha falhado) não guarda quem/quando/motivo (não há linha onde guardar) e repetir responde `NAO_ESTA_EM_FALTA` em vez de "já desfeita". Mexer no evento de cobrança pela API fica com a guarda existente `brizu_falta_em_cobranca_congelada` (falta em cobrança ou paga congelada).

## Aplicado — status e chegada por função do banco (migração 20261124001920, 2026-12-03)

- **Problema (bloqueante):** confirmar, voltar a pendente, marcar falta (Agenda e Hoje) e o "Chegou" do Hoje davam "permission denied for table appointments" para todo mundo. Causa: `authenticated` só tem SELECT em `appointments` (`schema_inicial.sql:32190`). As migrações antigas davam UPDATE (`20260620235334…:249`, `20260730201048…:197`); o squash `e42e366` ("Banco limpo: schema inicial único") gravou só o SELECT. Nenhuma migração revogou. Decisão do orquestrador: NÃO devolver o UPDATE amplo.
- **Funções novas** (SECURITY DEFINER, `search_path` fixo):
  - `brizu_mudar_status_atendimento(_appointment_id, _status)`, só `authenticated`: aceita `confirmed`, `pending`, `no_show` (cancelar e concluir têm caminhos próprios). Quem: dona ou membro `owner`/`admin`/`manager`/`reception` faz tudo; o profissional só CONFIRMA o próprio atendimento. Fora disso, ou id inexistente: `NAO_ENCONTRADO` (mesma resposta). Transições, com a linha travada: confirmar só de pendente; voltar a pendente só de confirmado; falta de pendente ou confirmado; concluído, cancelado e falta não reabrem (`ESTADO_INVALIDO`; falta só sai pelo `brizu_desfazer_falta`). Cliente com chegada registrada não vira falta nem volta a pendente (`JA_CHEGOU`, achado ALTO do Codex; o Hoje também esconde "Marcar falta" depois do "Chegou"; nas outras telas a recusa do banco vira a mensagem "O cliente já chegou…"). Mesmo status = idempotente.
  - `brizu_checkin_atendimento(_appointment_id)`, só `authenticated`: equipe operadora ou o profissional do atendimento. `EM_FALTA`, `ENCERRADO` (cancelado/concluído), já feito = idempotente.
  - `brizu_checkin_por_token(_token)`, só `service_role` (QR do cliente, `checkInByToken`): mesmas regras. Corrige um bug antigo: o QR punha `confirmed` em atendimento cancelado ou concluído.
  - `brizu_fazer_checkin` (interna, sem grant), `brizu_operador_da_agenda` e `brizu_profissional_do_atendimento` (só `service_role`).
- **Loja em modo leitura:** função SECURITY DEFINER passa por cima da política `dz23_write_gate`, então as duas funções de sessão conferem `dz23_can_write` e recusam `LOJA_SOMENTE_LEITURA` (o servidor devolve `READ_ONLY`; a tela diz "A loja está em modo leitura (plano vencido)…", `src/lib/loja-somente-leitura.ts`). O QR do cliente não é barrado (ação do cliente).
- **Histórico:** tabela `appointment_status_history` (evento `status`/`checkin`, de, para, quem, origem `equipe` (Agenda e Hoje)/`checkin_equipe`/`checkin_qr`/`desfazer_falta`/`servidor`/`sessao`/`sistema`), gravada pelo gatilho `brizu_registra_historico_status` em toda mudança de status ou chegada, por qualquer caminho. A equipe da loja lê; ninguém grava pela API (42501). Quem fez é SEMPRE `auth.uid()` da sessão (NULL = servidor/sistema): nenhum parâmetro de sessão define o ator nem o motivo (achado ALTO do Codex, rodada 2; provado com a recepção tentando gravar-se como a dona); a origem só aceita os rótulos das próprias funções (`equipe`, `checkin_equipe`, `checkin_qr`, este só na sessão do servidor), e só se foram marcados NA MESMA transação (`brizu.origem_status_tx` = `txid_current()`; valor deixado na conexão por outra transação é ignorado, achado ALTO do Codex, rodada 3); o desfazer falta tem precedência (`desfazer_falta`). Check-in que também confirma um pendente grava UMA linha (`checkin`), não uma "confirmação" separada.
- **Falta e evento de cobrança juntos (Codex, rodada 4; opção B do orquestrador):** ao marcar falta, `brizu_mudar_status_atendimento` grava o evento de cobrança NA MESMA transação, chamando a própria `brizu_gravar_evento_de_falta` (preço e percentual lidos com as mesmas travas: atendimento, trava consultiva da loja, política `FOR SHARE`). O valor tem um lugar só: `brizu_valor_da_falta(preço, %)` (centavos inteiros, meio centavo para cima), usada pelas duas; a `brizu_gravar_evento_de_falta` foi redefinida igual à da 001880, só trocando a fórmula pela função. Se o evento não for gravado, a transação inteira volta (nunca falta sem evento). Repetir a falta numa falta antiga sem evento grava o evento. A tela usa o valor devolvido e não chama mais o `recordNoShow`, que fica para rever/repetir (aviso de faltas sem registro, "Registrar de novo"). Resposta `ok` sem o evento é contrato quebrado: a tela avisa que não marcou e recarrega, SEM segunda gravação em outra transação (Codex, rodada 5); saiu o aviso "registro falhou" das faltas novas. Falta antiga com chegada registrada não ganha evento ao repetir (`JA_CHEGOU`, DeepSeek, rodada 5). Se a cobrança falhar depois, o evento já existe e fica em `failed`, como hoje. Provas: política de 50% → 25,00 (preço 50) e 16,67 (preço 33,33); falha forçada na gravação do evento → status continua pendente e sem evento; concorrência com o desfazer nas duas ordens (duas conexões de verdade): marcar segura e o desfazer chega no meio → o desfazer espera e desfaz (evento `waived`); desfazer segura e a nova marcação chega no meio → espera, marca de novo e reabre o mesmo evento (`registered`, histórico do desfazer em `notes`); nenhuma falta sem evento ao fim.
- **QR (Codex, rodadas 3 e 6):** `checkInByToken` não lê mais o atendimento pelo token antes da função; `brizu_checkin_por_token` devolve o id, a loja e o horário do atendimento que travou, e o aviso à loja (n8n) e a resposta usam isso. Só os nomes dependem de uma leitura depois; se ela falhar, a página confirma sem os nomes e o aviso sai mesmo assim.
- **Resposta sem o evento** (contrato quebrado, não deve acontecer): a tela mostra "Não deu para confirmar o registro da falta. A lista foi recarregada: confira o atendimento." e recarrega. O histórico de status é legível pela dona mesmo sem linha em `shop_members` (`is_shop_member` inclui `shops.owner_id`; médio do Codex, rodada 6, não procede).
- **Autorização refeita com a linha travada (DeepSeek r2, Codex r3):** depois do `FOR UPDATE`, as duas funções de sessão refazem a autorização inteira (loja igual, operador ou profissional dono do atendimento, modo leitura com `IS NOT TRUE`): membro removido, papel trocado ou atendimento arrastado para outro profissional enquanto esperava a trava = `NAO_ENCONTRADO`.
- **Servidor e telas:** `setAppointmentStatusServer` (fora o concluir) e `checkInPelaEquipe` chamam as funções pela sessão do usuário, depois de conferir que o atendimento é da loja; `checkInByToken` chama pela sessão do servidor. Mensagens novas no Hoje, na Agenda e na página do QR (`em_falta`, `encerrado`).
- **ACL do corte:** `reconciliar-acl-funcoes.sql` regerado INTEIRO pelo gerador sobre um banco descartável só com as migrações do commit (como o job `banco-descartavel`), não colado à mão; entram as 8 funções deste lote (as 7 de status/chegada e `brizu_valor_da_falta`). `db-rpcs-existem` e `pre-voo-migracoes.sql` atualizados.
- **Prova no banco local** (sessão de verdade, tudo em ROLLBACK): dona confirma, volta a pendente, marca falta, repete (idempotente); não tira de falta, não cancela por aqui, não reabre cancelado; chegada em confirmado, repetida, em falta (`EM_FALTA`) e em cancelado (`ENCERRADO`); recepção confirma; profissional confirma e registra chegada só no PRÓPRIO (falta e atendimento de outro: `NAO_ENCONTRADO`); usuário de outra loja: tudo `NAO_ENCONTRADO`, igual a id inexistente; loja em leitura: a dona recebe `LOJA_SOMENTE_LEITURA` e nada muda; sessão não chama a função do QR nem faz UPDATE direto (42501); QR não ressuscita cancelado; histórico com quem e origem certos; quem é de fora não lê o histórico.
- **Prova na tela** (loja de teste local): com o plano vencido, "Chegou" mostra o aviso de modo leitura; com o teste grátis estendido por alguns minutos (depois restaurado), "Chegou" no Hoje registra a chegada e "Confirmar" na Agenda confirma, com o histórico gravado (`checkin_equipe` e origem da equipe, pela dona). Atendimentos de teste apagados.
- **Mantidos de propósito (auditoria):** o QR do cliente responde "em falta" e "encerrado" de forma diferente de token inválido (Codex, médio): o token é credencial de alta entropia que só o cliente recebe, e a mensagem própria é útil para ele; não revela nada a quem não tem o token. O token já é único no banco (`appointments_check_in_token_key`), então o QR não pega atendimento errado (DeepSeek, médio, não procede); os tokens reais têm 64 caracteres, dentro do limite da função.
- **Pendências registradas (DeepSeek, rodada 2):** não há "desfazer chegada": "Chegou" no cliente errado impede marcar falta depois (a saída é cancelar); decisão de produto para o orquestrador. `appointment_status_history` ainda não está em `types.ts` (nenhuma tela lê o histórico por enquanto).
- **Outros UPDATE pela sessão que continuam quebrados (fora deste lote, para o orquestrador decidir):** arrastar/mover atendimento na Agenda (`src/routes/_authenticated/admin/agenda.tsx`, por volta da linha 716), regra de recorrência (`src/lib/agenda-v2.functions.ts`, por volta da linha 162, `context.supabase`) e preço/observações no agendamento rápido (`src/components/agenda/quick-booking-dialog.tsx`, por volta da linha 200). `brizu_desfazer_falta` (lote anterior) também não confere o modo leitura.

## Aplicado — criação de loja pela plataforma atômica e idempotente (migração 20261124002070, 2026-12-07)

- **Antes**: `platformCreateShopWizard` convidava o dono por e-mail e depois gravava perfil, papel, loja, membro, regra de falta, módulos e auditoria em passos soltos, ignorando quase todos os erros. Isso causava quatro problemas:
  - uma falha no meio deixava a loja pela metade;
  - repetir o envio criava outra loja;
  - o convite (efeito externo) saía antes de qualquer registro durável;
  - o dono era procurado em `listUsers(1000)`.
- **Agora**, com uma chave de idempotência por envio (gerada pela tela e trocada quando o formulário muda):
  1. `brizu_plataforma_iniciar_loja` grava a INTENÇÃO (`platform_shop_creations`) antes de qualquer efeito externo e acha o dono por e-mail em `auth.users`. A mesma chave com outros dados ou outro ator dá `idempotency_key_reused`; criação já concluída devolve a loja.
  2. O servidor convida SÓ se não há conta. Na nova tentativa, a conta convidada é achada e o convite não sai de novo.
  3. `brizu_plataforma_concluir_loja` faz tudo numa transação e marca CONCLUIDA:
     - confere que o dono é a conta do e-mail;
     - perfil sem sobrescrever nome e telefone existentes;
     - papel owner;
     - loja com slug único (slug reservado passa ao próximo candidato);
     - membro owner, regra de falta, módulos e auditoria.

  As duas funções são só `service_role` e conferem super_admin.
- **Dono com prova de posse** (auditoria, rodadas 1 e 2): só vira dono uma conta com e-mail confirmado, ou uma conta convidada SEM senha (`invited_at` é carimbado por quem convida, então uma conta com senha própria não passa). Uma conta de cadastro não confirmada com o e-mail dá `conta_nao_verificada`, sem convite, e a conclusão com ela é recusada.
- **Convite antes da loja** (rodada 2):
  - qualquer erro de envio do convite interrompe, sem concluir;
  - conta convidada que ainda não aceitou (`convite_pendente`) tem o convite REENVIADO antes de concluir;
  - reenvio que devolve outra conta é recusado.
- **Chave guardada** (rodada 2): a tela guarda a chave do envio no `sessionStorage`, presa ao conteúdo do formulário (`src/lib/chave-de-idempotencia.ts`). Recarregar a página depois de uma resposta perdida reenvia com a MESMA chave; depois do sucesso, a chave é esquecida. Sem `sessionStorage` (modo privado, bloqueado), a chave fica na memória da página: reenviar sem recarregar ainda usa a mesma chave (rodada 4).
- **Slug por produto** (rodada 4): a loja segue a regra do banco, `shops_vertical_slug_key` — o slug é único dentro de BARBER ou de BEAUTY, e o mesmo slug pode existir nos dois produtos. O código antigo exigia slug único no geral; a regra do índice é a que vale.
- **Outros ajustes da rodada 1:**
  - A loja e o dono podem ser apagados depois: a intenção não trava a exclusão (SET NULL, e o CHECK só exige a data de conclusão).
  - Convite que falha (inclusive porque outro envio já convidou ou a conta foi criada no meio): o servidor para SEM concluir e a intenção fica PENDENTE; não há retomada automática. Reenviar o mesmo formulário (mesma chave) refaz o início, que então acha a conta.
- **Provas**:
  - `tests/sql/plataforma-cria-loja-atomica.sql`, como a API: não super_admin dá 42501; mesma chave com outros dados ou outro ator é recusada; dono errado é recusado sem gravar nada; FALHA FORÇADA no meio não deixa loja, membro, auditoria nem perfil, e a intenção continua PENDENTE; a nova tentativa conclui; repetir não duplica; "Admin" vira `admin-1`.
  - `tests/unit/plataforma-cria-loja-atomica.test.ts`: o servidor só chama as RPCs e convida uma vez só, sem conta.
  - Quebras de propósito que derrubam o teste: sem o atalho de concluída, sem comparar o hash dos dados, sem conferir o e-mail do dono.
- **Comportamento do convite no Supabase Auth** (auditoria, rodada 3; fonte `supabase/auth` `internal/api/invite.go`; GoTrue local v2.197.0):
  - a conta é criada e o convite enviado na MESMA transação. Se o e-mail falha, a conta não fica (local, sem SMTP: 504/500 e nenhuma linha em `auth.users`);
  - conta existente NÃO confirmada: o convite é reenviado;
  - conta confirmada: `email_exists` (o assistente nem convida, porque usa a conta).

  Por isso o reenvio do `convite_pendente` é suportado pelo serviço.
- **Chave e erros terminais** (rodada 3): a chave sai dos dados NORMALIZADOS, os mesmos do hash do banco (espaço ou caixa do e-mail não geram outra loja). Também é esquecida nos erros terminais (loja removida depois, chave usada com outros dados). Sem `crypto.randomUUID` (contexto não seguro), a chave é montada com `getRandomValues`.

## Aplicado — condições para religar o push nativo (migração 20261124002120, PLANO-BRIZU R16, 2026-12-08)

- **Só a RPC grava em `device_tokens`:**
  - saem as políticas `device_tokens_insert_own` e `device_tokens_update_own` e o privilégio INSERT/UPDATE de `authenticated` (e de `anon`/PUBLIC);
  - ficam SELECT e DELETE da própria linha;
  - nada no app gravava direto: o registro é pela rota do servidor, e o logout passou para a RPC abaixo.
- **Logout com a mesma trava por token:**
  - `public.desativar_token_aparelho(p_token, p_user)`, SECURITY DEFINER, só `service_role`;
  - valida o token (`token_invalido`), pega `pg_advisory_xact_lock(hashtextextended(p_token, 0))`, a mesma do registro, e desativa só as linhas daquela conta;
  - devolve quantas linhas desativou;
  - `unregisterDeviceToken` (`src/lib/realtime/push-orchestration.server.ts`) chama a RPC.
- **Vínculo caiu, token desativado:**
  - gatilhos por COMANDO, com tabelas de transição (`zz_token_vinculo_exclusao` e `zz_token_vinculo_troca`), que chamam `private.token_aparelho_vinculo_caiu()`:
    - uma operação em massa junta os pares (loja, pessoa) afetados e trata cada um uma vez, em ordem fixa;
    - dois comandos em massa simultâneos pegam as travas na mesma ordem;
    - auditoria r1 do Codex: o gatilho por linha encarecia as operações em massa;
  - cobrem três tabelas:
    - `shop_members`: exclusão ou troca de loja/conta;
    - `clients`: exclusão ou troca de `shop_id`/`user_id`/`auth_user_id`;
    - `shops`: troca de `owner_id`;
  - desativa as linhas da pessoa naquela loja se ela não tem mais vínculo (membro, dono ou cliente com a conta);
  - o vínculo é conferido direto nas tabelas, em `private.pessoa_tem_vinculo_com_loja`, e não por `is_shop_member`: aquela função só responde para o próprio usuário ou para o servidor, e num gatilho disparado pela dona diria "não pertence" para quem ainda pertence;
  - a exclusão da loja já apagava os tokens pela FK em cascata;
  - a migração desativa também os tokens que já tinham perdido o vínculo antes dela.
- **Corrida registro × perda de vínculo:**
  - o registro, depois da trava do token, e o gatilho pegam a mesma trava por (loja, pessoa), `private.trava_token_vinculo`;
  - se o gatilho chega primeiro, o registro que esperou recusa (`forbidden_shop`);
  - se o registro chega primeiro, o gatilho que esperou desativa a linha recém-gravada;
  - não há ordem inversa: o gatilho só pega a trava do vínculo.
- **Provas:**
  - `tests/sql/token-aparelho-vinculo.sql`:
    - logout só da própria conta, repetido não faz nada, argumentos inválidos;
    - INSERT e UPDATE diretos de `authenticated` recusados (42501), com SELECT mantido;
    - equipe removida perde o token daquela loja e mantém o da outra; quem continua cliente mantém;
    - ficha desligada desativa; troca de dono desativa;
    - o registro depois recusa; só `service_role` executa.
  - `tests/sql/token-aparelho-vinculo-concorrencia.sh`, duas conexões:
    - registro × logout, nas duas ordens;
    - saída da equipe × registro, nas duas ordens;
    - registro × UPDATE direto do app, recusado na hora.
  - Quebras de propósito: logout sem a trava, registro sem a trava do vínculo, gatilho sem a trava, gatilho que não desativa, logout que desativa a linha de outra conta e "sem a revogação". Todas derrubam as provas.
  - `tests/unit/push-desativar-token.test.ts`: o logout chama a RPC e nunca grava direto.
- **Continua igual:**
  - a rota `POST /api/push/register-token` responde 503, e o `nativo: false` segue;
  - religar é outro passo, depois do envio FCM/APNs.

## Aplicado — troca atômica de dono do token de push (migração 20261124002110, 2026-12-08)

- **Por quê**: o mesmo aparelho (o mesmo token do FCM/APNs) troca de conta — outro login no mesmo celular. Gravar em passos soltos (desativar as linhas antigas, depois gravar a nova) deixava duas contas ativas no mesmo token numa corrida, e a notificação de uma pessoa chegava no aparelho de outra. Exigência do Codex antes de religar `POST /api/push/register-token`, que hoje responde 503 (lote PWA do orquestrador).
- **Invariante no banco**: no máximo UMA linha ativa por token — `device_tokens_token_ativo_unico`, índice único parcial `ON device_tokens(token) WHERE is_active`. A migração desativa TODAS as linhas ativas de um token que tenha mais de uma (nenhuma é escolhida: `updated_at` é gravável pelo dono da linha via RLS e não serve de desempate; o aparelho volta a registrar no próximo login). Depois do `CREATE UNIQUE INDEX IF NOT EXISTS`, a migração confere a definição efetiva no catálogo (único, válido, só `token`, predicado `is_active`, aceitas as formas equivalentes `(is_active = true)` e `is_active IS TRUE`) e falha se houver um índice homônimo diferente; confere também o índice único em `(tenant_id, user_id, token)`, alvo do `ON CONFLICT` da função. Tudo isso com a tabela travada (`LOCK ... SHARE ROW EXCLUSIVE`) para nenhuma gravação entrar entre a limpeza e o índice. No banco local não havia linhas.
- **`public.registrar_token_aparelho(p_tenant, p_user, p_token, p_platform) RETURNS boolean`** (SECURITY DEFINER, `search_path` fixo, só `service_role`): confere os argumentos (`token_invalido`: token vazio, com espaço nas pontas, acima de 4096, plataforma fora de web/android/ios). Depois, numa transação e com a trava do token (`pg_advisory_xact_lock(hashtextextended(p_token, 0))`), confere que a conta pertence à loja (`public.user_belongs_to_shop`: membro da equipe ou cliente; senão `forbidden_shop`, 42501) — depois da trava, para quem esperou a fila ver o vínculo de agora (auditoria 002110, rodada 1) —, desativa as outras linhas ativas desse token e grava (upsert) a linha (loja, conta, token) ativa. Devolve true.
- **Outros escritores** (auditoria 002110, rodada 1): no código, só o desregistro (`unregisterDeviceToken`, que desativa as linhas da própria pessoa), compatível com o índice. As políticas RLS de `authenticated` ainda permitem INSERT/UPDATE direto: não duplicam (o índice recusa a segunda ativa), mas o ideal é revogar e deixar só a RPC gravar — recomendação para a segunda fatia, decisão do orquestrador. Vínculo que cai depois (membro removido, cliente excluído) não desativa os tokens: também fica para a segunda fatia.
- **Consequência registrada**: um aparelho fica ativo para UMA loja por vez — a do último registro. A mesma conta noutra loja também desativa a linha anterior, porque o índice só admite uma ativa por token. Trocar de loja no app registra de novo.
- **Para a rota** (segunda fatia, quando o lote PWA entrar): `p_user` é a conta da SESSÃO, nunca um valor do corpo; a rota chama só esta RPC.
- **Provas**:
  - `tests/sql/registrar-token-aparelho.sql`, como a API: primeiro registro, repetido (uma linha só), troca de dono, volta para a primeira conta (reativa), a mesma conta noutra loja, conta fora da loja e cliente de outra loja (`forbidden_shop`), argumentos inválidos, falha forçada no meio (a gravação nova recusada depois de desativar a antiga: nada parcial), o índice recusando uma segunda linha ativa gravada direto, só `service_role`.
  - `tests/sql/registrar-token-concorrencia.sh` (duas conexões, o mesmo token): dona segura e cliente no meio, e o inverso. A segunda espera a trava, e no fim há exatamente uma linha ativa, a de quem chegou por último.
  - Quebras de propósito que derrubam as provas: sem a trava do token, sem o índice, sem conferir a loja, sem desativar as outras linhas.
- **ACL do corte**: +2 linhas (a função nova). `db-rpcs-existem` e tipos já têm a RPC, para a segunda fatia.

## Aplicado — convite do pré-cadastro: status esperado no banco e reemissão forçada (migração 20261124002080, 2026-12-07)

- **Status esperado dentro da função**: `brizu_emitir_convite_pre_cadastro` recebe `_status_esperado` (o status que a tela viu: READY_FOR_INVITE, INVITED ou LINK_OPENED) e confere com a linha do cadastro TRAVADA, depois da trava consultiva e das travas convite → cadastro. Se outra aba ou operador emitiu no meio, ou o dono abriu o link, recusa com `invite_state_changed` e nada muda. Fecha o risco residual temporário do lote de tela (ALTO do Codex, rodada 4): não sobra janela entre uma leitura do servidor de app e a função. O servidor não lê mais o cadastro antes; o banco decide tudo.
- **Versão do convite** (auditoria 002080, rodada 1, ALTO do Codex): a rotação de um cadastro INVITED não muda o status. Então dois operadores que viram INVITED, ou a tentativa que estourou o prazo de 20 s da tela e a nova, passavam os dois pela conferência do status, e o segundo matava o link do primeiro. Agora `pre_registered_businesses.invite_version` soma 1 a cada emissão; a tela manda a versão que viu (`_versao_esperada`, obrigatória) e o banco recusa com `invite_state_changed` se ela mudou. A lista do painel traz `invite_version`.
- **Reemissão forçada**: para o dono que perdeu um link já aberto (LINK_OPENED, ou convite ativo já aberto em qualquer status, inclusive a abertura antiga pela metade em READY_FOR_INVITE ou INVITED — nenhum link aberto morre sem motivo auditado), `_forcar = true` com `_motivo` de 5 a 500 caracteres (aparado). Revoga o aberto, grava o novo e volta o cadastro a INVITED passando por READY_FOR_INVITE (o gatilho não aceita LINK_OPENED → INVITED). Grava a auditoria em `platform_audit_log`: ação `pre_registration.invite_force_reissue`, quem (`actor_id`), o motivo (`reason`) e, no `metadata`, o cadastro, o status anterior, os revogados e o convite novo. Sem forçar, link aberto dá `invite_already_opened`; forçar sem link aberto dá `forcar_inaplicavel` (não existe "forçada" sem auditoria; auditoria 002080, rodada 5). A auditoria guarda também os ids dos convites revogados (`convites_revogados`).
- **Reivindicação começada** (convite ativo com `claim_started_at`): `invite_claim_in_progress`, nem forçada. O dono está na verificação de posse e o link dele seguiria morto.
- **Assinatura**: a versão de quatro argumentos sai (`DROP`); a nova tem oito (`_status_esperado`, `_versao_esperada`, `_forcar`, `_motivo`). Ninguém emite sem dizer o que viu. Argumentos inválidos: `convite_invalido`; forçar sem motivo válido: `motivo_obrigatorio`. **Deploy, nesta ordem: migração → ACL do corte (`reconciliar-acl-funcoes.sql`, que já cita a assinatura de oito argumentos) → servidor novo**, sem intervalo. Na ordem inversa, a lista do `/platform/activations` cai inteira (pede a coluna `invite_version`, que só existe depois da migração) e a ACL falha; entre a migração e o servidor novo, toda emissão falha com texto genérico (o servidor antigo chama a versão de quatro argumentos). Sem período de convivência, aceito porque o Brizu ainda não está em produção (MÉDIOs do DeepSeek, rodadas 1 e 3).
- **Tela** (`src/components/platform/emitir-convite.tsx`): LINK_OPENED mostra "Reemitir link", que abre a confirmação com o aviso de que o link aberto deixa de valer e o campo do motivo; "Reemitir mesmo assim" só liga com o motivo válido. O erro `invite_already_opened` (estado legado) oferece "Reemitir com motivo". CLAIM_STARTED mostra "Reivindicação em andamento", sem botão; link aberto num cadastro que voltou para revisão mostra "Link já aberto pelo dono (cadastro em revisão)". **Prazo da emissão**: sem resposta em 20 s, a tela mostra o erro e libera o botão. A resposta que chega depois é DESCARTADA (auditoria 002080, rodada 2, ALTO do Codex): no meio-tempo outro operador pode ter reemitido, e o link dela estaria revogado. O operador confere a lista e, se o convite aparece emitido, gera outro link; a versão do convite garante que isso não mata o link de ninguém (das tentativas com a mesma versão, o banco aceita só a primeira).
- **Provas**:
  - `tests/sql/convite-reemissao-forcada.sql`, como a API: argumentos inválidos, status esperado diferente, link aberto sem forçar, forçar sem motivo/curto/longo/só espaços, não super_admin forçando (42501), reemissão forçada de LINK_OPENED e de INVITED aberto com auditoria conferida campo a campo, `_forcar` numa rotação comum sem auditoria, reivindicação começada recusada, a versão de quatro argumentos inexistente, só `service_role` executa.
  - `tests/sql/convite-reemissao-concorrencia.sh` (duas conexões): duas abas que viram READY_FOR_INVITE (a segunda espera e vê `invite_state_changed`, o link da primeira fica); duas rotações de INVITED (a segunda viu a versão velha, espera e é recusada); abertura segurando × forçada que viu INVITED (espera e é recusada); forçada segurando × abertura do link revogado (espera e vê `invite_inactive`, auditada); reivindicação segurando × forçada (espera, sem impasse, recusada).
  - As provas da 002050 (`convite-pre-cadastro-atomico.sql` e `convite-pre-cadastro-concorrencia.sh`) passam a chamar a assinatura nova; link aberto agora é `invite_already_opened`, e a emissão que viu um status velho é `invite_state_changed`.
  - `tests/unit/convite-pre-cadastro-atomico.test.ts` e `tests/dom/emitir-convite.test.tsx`: o status esperado, o forçar e o motivo chegam ao banco; recusas do banco traduzidas; motivo validado; prazo de 20 s com resposta atrasada.
- **ACL do corte**: as 2 linhas da emissão trocam de assinatura.

## Aplicado — convite do pré-cadastro emitido numa transação só (migração 20261124002050, 2026-12-07)

- **Antes**: `issuePreRegistrationInvite` revogava o convite ativo, gravava o novo e marcava INVITED em três passos soltos, e ignorava os erros do primeiro e do último. Se a gravação do novo falhasse, o cadastro ficava sem convite válido.
- **Agora**: `brizu_emitir_convite_pre_cadastro` (só `service_role`) faz tudo numa transação:
  - confere `super_admin` (segunda barreira);
  - trava o cadastro e exige readiness READY e status READY_FOR_INVITE ou INVITED. Em INVITED é a ROTAÇÃO do convite, que também recupera a emissão cuja resposta se perdeu depois do commit (auditoria, rodada 2). Link aberto, reivindicação em curso e os demais estados são recusados;
  - revoga o convite ativo, grava o novo (só o hash) e marca INVITED.

  Qualquer erro desfaz tudo e o convite anterior continua ACTIVE. O servidor confere o erro e a resposta, e não escreve mais direto nas tabelas.
- **Abertura do link numa transação só** (auditoria, rodada 3): antes, `inspectPreRegistrationToken` marcava `opened_at` e LINK_OPENED em dois passos soltos, ignorando erros. Agora `brizu_abrir_convite_pre_cadastro` (só `service_role`) trava o cadastro e depois o convite, na mesma ordem da emissão, e faz as duas coisas juntas. Convite revogado ou vencido não muda nada. A emissão recusa rodar um convite ativo já aberto ou com reivindicação começada, mesmo com o status ainda INVITED.
- **Provas**:
  - `tests/sql/convite-pre-cadastro-atomico.sql`, como a API (authenticator + `service_role`): não super_admin dá 42501; hash inválido, hash repetido e vencimento no passado não mudam nada; a emissão válida revoga, grava e marca; a segunda emissão é rotação (revoga a primeira, segue INVITED); com o link aberto, e para cadastro inexistente, é recusada.
  - `tests/unit/convite-pre-cadastro-atomico.test.ts`: o servidor só chama a RPC (o token em claro não vai ao banco); se a gravação falhar, não há escrita solta.
  - `tests/sql/convite-pre-cadastro-concorrencia.sh` (duas conexões):
    1. Reemitir segurando: o link antigo, aberto no meio, espera e recebe `invite_inactive` (não fica marcado como aberto).
    2. Abrir o link segurando: a reemissão espera e é recusada.
  - Quebras de propósito que derrubam os testes: engolir o erro da gravação, tirar a checagem de super_admin, tirar a rotação, permitir a emissão com o link aberto, rodar um convite já aberto e abrir sem marcar LINK_OPENED. A abertura sem o `FOR UPDATE` do cadastro NÃO derruba a prova, porque o próprio `UPDATE` do status (INVITED para LINK_OPENED) já trava a linha: a trava explícita é redundante nesse caminho.
- **Ordem das travas** (auditoria, rodada 4): a emissão e a abertura travam o CONVITE e depois o CADASTRO, a mesma ordem de `redeem_pre_registration_claim` e `_scoped` (001360), sem impasse entre elas. A prova de concorrência tem o terceiro cenário: a reivindicação segura e a reemissão espera e é recusada.
- **Estado legado e fila por cadastro** (auditoria, rodada 5):
  - **Abertura:** só muda alguma coisa com o cadastro em INVITED, LINK_OPENED ou CLAIM_STARTED. READY_FOR_INVITE com convite ACTIVE (emissão antiga pela metade) recusa sem mudar nada.
  - **Emissão:** a recusa de "convite já aberto" só vale em INVITED. Em READY_FOR_INVITE, a reemissão é sempre a saída.
  - **Trava consultiva por cadastro:** emissão e abertura entram em fila por ela, o que fecha a janela de impasse com um convite recém-criado.
  - **Servidor** (rodada 6): `inspectPreRegistrationToken` chama a abertura SEMPRE, inclusive com `opened_at` já gravado. A função do banco é a autoridade: um link legado ou revogado nunca volta como válido.
- **Pendências para decisão** (auditoria):
  - Depois que o link é aberto (LINK_OPENED), a reemissão é recusada, por desenho. Feito (2026-12-07): o servidor devolve o erro próprio `invite_already_opened` (LINK_OPENED e CLAIM_STARTED, sem chamar a função) e o painel mostra "Link já aberto pelo dono", sem botão. A reemissão FORÇADA (com confirmação, auditoria e prova de concorrência) fica para a migração 20261124002080.
  - ~~Falta conferir a tradução dos códigos da abertura na rota `/ativar`.~~ Feito (2026-12-07): `src/lib/mensagem-de-ativacao.ts` traduz todos os códigos da abertura, da API pública (`rate_limit_exceeded`) e da reivindicação; falhas passageiras (`invite_open_failed`, `invite_lookup_failed`, limite, rede) mostram "Tentar de novo". `tests/unit/mensagem-de-ativacao.test.ts` lê os códigos das fontes (servidor, 002050, 001360): código novo sem tradução derruba o teste.
  - Duplo clique na emissão: a segunda chamada rotaciona e o link da primeira morre. Feito (2026-12-07): a emissão ganhou tela — botão "Emitir convite" no `/platform/activations` (`src/components/platform/emitir-convite.tsx`; a rota só abre para super_admin com MFA). O servidor confere super_admin E o segundo fator (`aal2` no JWT; sem ele, `mfa_required`) antes de ler o cadastro: a emissão é a primeira ação da plataforma com MFA no servidor (as leituras do painel seguem só com a trava de tela, REQ-TOTP-05). Trava síncrona e botão desligado durante o envio; INVITED pede confirmação ("Gerar novo link", o anterior deixa de valer); o link aparece uma vez para copiar (o banco guarda só o hash) e, com ele na tela, o diálogo só fecha por "Já copiei o link" (Esc, clique fora e X travados; a lista só recarrega ao fechar); duas abas/operadores: a tela manda o status que viu (`status_esperado`) e o servidor recusa com `invite_state_changed` se o cadastro mudou, em vez de matar o link do outro (**FECHADO pela migração 20261124002080**: o banco confere o status esperado com a linha travada. Histórico — risco residual temporário, ALTO do Codex, rodada 4 do lote de tela, aceito com aval explícito do orquestrador em 2026-12-07: sobra a janela de milissegundos entre a leitura do cadastro e a RPC, porque `status_esperado` não chega à função do banco. Cenário: dois super_admins, ambos com aal2, emitem o mesmo cadastro ao mesmo tempo; o segundo passa pela leitura antes do commit do primeiro e rotaciona, e o primeiro link deixa de valer e precisa ser reemitido — sem vazamento nem perda de dado. Correção: a migração 20261124002080, o PRÓXIMO lote, confere `_status_esperado` com a linha travada dentro de `brizu_emitir_convite_pre_cadastro` e traz a reemissão forçada com confirmação e auditoria, com prova de concorrência de duas conexões); erros com texto claro e códigos exatos (`src/lib/emissao-de-convite.ts`). Provas: `tests/dom/emitir-convite.test.tsx` e os casos "sem segundo fator" e "quem não é super_admin" em `tests/unit/convite-pre-cadastro-atomico.test.ts`.
- **ACL do corte**: +4 linhas (as duas funções).

## Aplicado — bloqueio do Google Agenda gravado sob a trava do profissional (migração 20261124002040, 2026-12-07)

- **Quem grava a agenda externa**: o sincronizador lê o Google fora de qualquer trava. Cada evento vira bloqueio do profissional em `barber_schedule_blocks` (motivo `gcal:`), gravado por `brizu_aplicar_bloqueio_google`. A tabela `calendar_busy_blocks` não tem gravador no repositório: só leitura e a limpeza ao desconectar.
- **Correção** (o ALTO em aberto da 002030): `brizu_aplicar_bloqueio_google` pega, antes de gravar, as DUAS travas consultivas do profissional:
  - a de `book_appointment_safe`, das remarcações e do mover da agenda;
  - a `booking-professional:` da reserva pública e da do WhatsApp.

  A ordem é sempre a mesma, igual à de `brizu_definir_feriados_fechados`, e nenhum caminho pega a ordem inversa. Assinatura, retorno, conferência da trava de releitura e grants não mudam. Nenhuma consulta ao Google fica dentro da trava.
- **Prova de intercalação** (`tests/sql/google-bloqueio-concorrencia.sh`, duas conexões):
  1. O Google grava primeiro: a remarcação do cliente espera e recusa com `blocked`.
  2. O Google grava primeiro: a reserva pública espera e recusa com `slot_taken`.
  3. O cliente remarca primeiro: o bloqueio espera e entra depois, sem impasse.

  Quebras de propósito: sem a trava 1, o cenário 1 grava por cima; sem a trava 2, o cenário 2 grava por cima.
- **O que continua de fora, por desenho**: um evento já lido do Google mas ainda não gravado pode perder para uma reserva que grava antes; a agenda externa é eventual.
- **Pendências** (auditoria):
  - `lock_timeout` no sincronizador;
  - `brizu_aplicar_bloqueio_google` devolve NULL em vez de erro quando o id colide com outro profissional; já era assim na 001330;
  - `calendar_busy_blocks` ainda é lida pelo motor e pela guarda de reserva, mas nunca é preenchida;
  - outros gravadores de `barber_schedule_blocks` (bloqueio manual da agenda, feriados por loja) não passaram por esta revisão de trava.

  O sincronizador chama a função uma vez por evento (`src/lib/google-calendar.server.ts:794`): a trava dura uma transação curta.

## Aplicado — remarcação do cliente só no expediente, com lista e banco na mesma regra (migração 20261124002030, 2026-12-07)

- **Banco** (`reschedule_appointment_authorized`, remarcação do cliente pelo app): recusa com `outside_business_hours` o horário fora do expediente. A regra é a mesma do motor de disponibilidade:
  - fuso da loja;
  - dia local do início e o anterior, para o expediente que passa da meia-noite;
  - dia aberto;
  - o horário inteiro entre abrir e fechar;
  - sem encostar na pausa.
  O feriado (bloqueio da loja no dia inteiro) continua recusado com `blocked`. A equipe continua livre: `brizu_mover_atendimento` não muda.
- **Lista da remarcação** (`getRescheduleAvailability`):
  - usa a duração GRAVADA no agendamento, não a do serviço hoje; duração inválida não lista nada;
  - não esconde o horário da trava (hold) do próprio cliente;
  - só lista o que cabe no expediente pela mesma regra (`cabeNoExpediente`, espelho em TS em `src/lib/availability.server.ts`).
- **Mesma regra provada**: `tests/sql/cliente-remarca-expediente.sql` roda a tabela de casos contra a RPC. Casos:
  - sábado com pausa;
  - sexta das 20:00 às 02:00;
  - domingo fechado;
  - madrugada;
  - feriado;
  - a equipe movendo para um dia fechado.

  `tests/unit/remarcar-expediente.test.ts` lê o MESMO bloco de casos do arquivo SQL e confere `cabeNoExpediente` e o motor: tudo o que é listado cabe, e nenhum caso recusado pelo banco aparece. Três quebras de propósito derrubam o teste SQL: sem a checagem, pausa ignorada, sem o dia anterior.
- **Testes da 002000 ajustados**: `cliente-remarca-e-politica.sql` e `cliente-remarca-concorrencia.sh` passam a usar expediente de dia inteiro e horário base às 08:00 locais. Antes dependiam da hora em que rodavam.
- **Auditoria** (Codex, rodadas 1 a 3):
  - a agenda externa do profissional (`calendar_busy_blocks`, Google), que a lista conta como ocupada, também recusa no banco com `slot_taken`;
  - "mesmo horário, nada muda" vem DEPOIS da conferência do expediente;
  - horário de parede inexistente (salto de horário de verão) invalida o dia nos dois lados;
  - a tela calcula o dia no fuso da loja (`diaNaLoja`/`hojeNaLoja`), não no do navegador;
  - **motor de disponibilidade** (vale para todos os chamadores): a ocupação passa a ser lida até o fim do dia seguinte. No expediente que passa da meia-noite (20:00–02:00), um atendimento, bloqueio ou trava às 01:00 deixa de aparecer como livre.
- **Tela**: mensagem para `outside_business_hours`. ACL sem mudança: mesma assinatura e mesmos grants.

## Aplicado — RPCs da sessão sem permissão e o status ao desfazer a chegada (migração 20261124001970, 2026-12-03)

- **Grant só onde a função confere quem chama** (regra do orquestrador): `check_slot_conflict` (só leitura; membro da loja e profissional da loja), `hold_slot` e `release_hold` (agendamento online: usuário logado, profissional ativo da loja, loja aberta a agendamento ou membro, teto de 3 travas; só solta a própria trava). Nada para `anon`.
- **Regra apertada antes do grant**:
  - `consume_package_session` (baixa manual em "Pacotes vendidos", que dava "permission denied"): antes aceitava qualquer membro, inclusive o profissional, e não conferia o modo leitura. Agora só operadores da agenda (dona, owner/admin/manager, recepção) e loja que pode escrever (`read_only`); autoriza, trava o pacote e autoriza de novo, INCLUSIVE o modo leitura, e o vencimento é conferido com o relógio de agora (`clock_timestamp()`) depois da trava (achados ALTOS do Codex, rodada 1: quem esperou a trava daria baixa em loja que entrou em modo leitura ou em pacote que venceu no meio; provas de concorrência: a versão corrigida recusa `read_only` e `expired`, a antiga daria baixa); pacote inexistente responde `not_found`; o servidor (reserva da Sofia) segue igual. Mensagens próprias na tela (`mensagemDaBaixaDePacote`); o botão "Usar sessão" fica desligado enquanto a baixa roda (duplo clique dá uma baixa só; teste de tela).
  - `seed_default_business_hours` (importação da loja): antes qualquer membro e sem modo leitura; agora dona ou gerência e loja que pode escrever.
- **Desfazer chegada devolve o status de antes dela** (decisão do orquestrador): o pendente que a chegada confirmou volta a pendente (lido do evento `checkin` do histórico), sem avisar o cliente e com o histórico de status com origem `equipe`; o que já estava confirmado continua confirmado. A tela diz qual dos dois aconteceu. Só volta a pendente se nenhuma mudança de status veio DEPOIS da chegada (auditoria, rodada 2): uma confirmação posterior fica.
- **Servidor só sem JWT de usuário** (auditoria, rodada 2): em `consume_package_session` e `seed_default_business_hours`, a conexão direta como `postgres`/`supabase_admin` só conta como servidor quando não há JWT nenhum (nem claims vazias, nem papel: nunca falha aberta, rodada 3); o JWT de `service_role` segue valendo. Uma requisição de usuário nunca passa como servidor, mesmo que a API conecte como `postgres`. Teste SQL: pacote vencido (`expired`) e esgotado (`depleted`) recusados sem gastar sessão.
- **Provas** (`npm run test:db-local`, sessão authenticator): `tests/sql/rpcs-da-sessao.sql` (recepção e gerente dão baixa, profissional e outra loja 42501, loja em leitura `read_only`, servidor dá baixa; dona cria o horário uma vez, recepção e loja em leitura não; conflito só para a própria loja e profissional da loja; trava e solta só a própria; `anon` sem EXECUTE) e os casos novos em `tests/sql/checkin-janela-e-desfazer-chegada.sql` (que também passou a religar os gatilhos depois da montagem). Quebras de propósito, cada uma derruba: baixa por qualquer membro, baixa sem modo leitura, horário por qualquer membro, horário sem modo leitura, desfazer sem devolver o status.
- **Concorrência do QR versionada** (pedido do orquestrador): `tests/sql/checkin-janela-concorrencia.sh` no `SH_PERMITIDOS`: o mover segura e o QR espera e vê o horário novo; o QR começa dentro da janela, espera uma trava até o atendimento terminar e recusa `FORA_DO_HORARIO`. Com `now()` no lugar de `clock_timestamp()` (mutação) a prova falha.
- **ACL do corte**: 5 linhas de grant passam a incluir `authenticated`; conferidor e espelho OK.

## Aplicado — janela do check-in pelo QR e "desfazer chegada" (migração 20261124001950, 2026-12-03)

- **QR com janela** (`brizu_checkin_por_token`): o cliente só registra a chegada de 30 min antes do início até o fim previsto (`FORA_DO_HORARIO`, página com mensagem própria). Antes, o QR escaneado de casa ou na véspera marcava a chegada e impedia a loja de marcar a falta (achado do DeepSeek no lote 001920). O ESTADO vem antes da janela: chegada já registrada (`ja_feito`), falta (`EM_FALTA`) e encerrado (`ENCERRADO`) respondem igual em qualquer horário; a janela só barra a chegada NOVA. Lido com a linha travada: um "mover" no meio é visto (prova de concorrência: a dona move para daqui a 2 dias segurando a transação, o QR espera e recusa `FORA_DO_HORARIO`, sem chegada). O relógio é lido DEPOIS da trava (`clock_timestamp()`; achado ALTO do Codex, rodada 1): `now()` fica parado no início da transação, e um QR que esperou a trava decidiria com horário velho. Prova: QR começa dentro da janela, espera uma trava até o atendimento terminar e recusa `FORA_DO_HORARIO`; com `now()` (mutação) registraria a chegada depois do fim. Check-in do cliente em loja em modo leitura continua aceito, como antes da 001950 (`brizu_fazer_checkin`, 001920): pendência para o orquestrador decidir.
- **Desfazer chegada** (`brizu_desfazer_chegada`, botão no detalhe da Agenda, `src/components/agenda/desfazer-chegada.tsx`): só a dona e a gerência (owner/admin/manager), com motivo (3 a 500); recepção, profissional e outra loja recebem `NAO_ENCONTRADO`; loja em modo leitura recusa; atendimento encerrado (com ou sem chegada) responde `ENCERRADO`, nunca "já desfeita"; repetir é idempotente; o status fica como está (o check-in confirma um pendente, e desfazer a chegada não o volta para pendente); depois de desfeita o atendimento pode virar falta; histórico `desfazer_chegada` com quem, motivo e a chegada desfeita. O token do QR não muda: quem de fato chegar registra de novo, dentro da janela. Fecha a pendência "não há desfazer chegada" do lote 001920.
- **Sessão expirada** (`SEM_SESSAO` do banco): Hoje e Agenda mostram "Sua sessão expirou. Entre de novo para continuar." em vez de "não foi possível".
- **Prova** (`tests/sql/checkin-janela-e-desfazer-chegada.sql`, pelo `npm run test:db-local`, sessão authenticator com o JWT de cada pessoa, desfeito no fim): os casos acima, inclusive 1 min fora da janela, atendimento em andamento e já terminado. Quebras de propósito, cada uma derruba o teste: sem a conferência da gerência, sem a do motivo, sem a do modo leitura, QR sem janela e QR com a janela antes do estado.
- **ACL do corte**: +2 linhas (`brizu_desfazer_chegada`, só `authenticated`; o QR continua só `service_role`); conferidor e espelho OK (359 rotinas).

## Aplicado — mover, recorrência, pacote e agendamento rápido pela Agenda (migração 20261124001940, 2026-12-03)

- **Levantamento** (grep de `from("appointments")` seguido de update/upsert/delete/insert em `src/`, e fora dele): restavam 3 escritas em `appointments` PELA SESSÃO, que davam "permission denied" (`authenticated` só lê a tabela): arrastar/mover na Agenda (`agenda.tsx`), a marca de recorrência do pai (`createRecurringAppointments`, que falhava calada) e o preço/observação de volta quando o pacote não é aplicado (`quick-booking-dialog.tsx`, também calado). As outras 8 escritas são do servidor (`service_role`: carimbos e marcadores) e ficam como estão (decisão do orquestrador). Não há insert/upsert/delete direto em `appointments`. O UPDATE amplo NÃO foi devolvido.
- **Funções novas** (SECURITY DEFINER, `search_path` fixo, só `authenticated`; autorizam, travam a linha e autorizam DE NOVO com ela travada; loja em modo leitura recusa; histórico em `appointment_status_history`, que ganhou a coluna `detalhes` e os eventos `horario`, `recorrencia`, `pacote`):
  - `brizu_mover_atendimento(id, profissional, início)`: operadores da loja; só pendente/confirmado; a duração é a do atendimento (calculada no banco); profissional ativo da mesma loja; não move para o passado; choque de horário e bloqueio da agenda conferidos no banco com a trava consultiva do profissional (a mesma de `book_appointment_admin`), com `appointments_no_overlap` como última barreira. Usada no arrastar do Dia e da SEMANA (`week-view.tsx` chamava `reschedule_appointment_safe`, que só o `service_role` executa: também dava "permission denied").
  - `brizu_criar_recorrencia(pai, frequência, quantidade)`: operadores ou o profissional do atendimento; plano com agenda; cada repetição pelo caminho de `book_appointment_admin` (choque e bloqueio lá); pai e filhos ligados na MESMA transação; uma série por atendimento (`JA_RECORRENTE`); se nenhuma repetição couber, o pai não fica marcado e dá para tentar de novo. Atendimento pago por pacote não vira série (`PACOTE_SEM_RECORRENCIA`; achado ALTO, rodada 3): as repetições copiariam o preço 0 sem gastar sessão. A ligação é o evento `pacote` do histórico (só as funções do banco escrevem nele), não o texto da observação. E, pelo que o próprio atendimento carrega, pai com preço zero (ou sem preço) também não vira série (`PRECO_ZERO_SEM_RECORRENCIA`; achado ALTO, rodada 4): a reserva da Sofia com pacote (`sofia_reservar_por_mensagem`, 001770) consome a sessão e zera o preço sem gravar o evento. Cortesia em série é agendada uma a uma.
  - `brizu_agendar_com_pacote(loja, profissional, serviço, cliente, início, fim, pacote)`: a mesma regra de quem agenda da `book_appointment_admin_authorized` (dona, owner/admin/manager/reception, ou o profissional na própria agenda), e com vínculo com a loja: o super_admin da plataforma sem vínculo é recusado (`NAO_AUTORIZADO`), como no caminho sem pacote, que confere `is_shop_member` antes (achado ALTO do Codex, rodada 9); cria o atendimento (preço 0, pelo caminho de `book_appointment_admin`) E consome a sessão do pacote NA MESMA transação: os dois ou nenhum (achado ALTO do Codex, rodada 2). O fim tem de ser início + duração do serviço cadastrado, comparação exata como na reserva pública (`DURACAO_INVALIDA`; achado ALTO, rodada 3); grava o evento `pacote` no histórico com o `client_package_id` consumido. Pacote do cliente nesta loja, ativo, no prazo, com sessão e que cubra o serviço; travado (duas reservas com a última sessão: uma passa, a outra recebe `PACOTE_ESGOTADO`). Substitui criar + `consume_package_session` (que nem tinha EXECUTE para `authenticated`: todo agendamento com pacote virava cobrança cheia) + `voltar o preço` por UPDATE.
  - **Cancelou, a sessão volta** (decisão do orquestrador, 2026-12-03; achado ALTO do DeepSeek, rodada 5): gatilho `trg_brizu_sessao_de_pacote_ao_cancelar` (função `brizu_devolve_sessao_de_pacote_ao_cancelar`) no banco, na MESMA transação do cancelamento, por qualquer caminho (gerência, cliente, servidor). Só atendimentos com o evento `pacote` cancelados a partir de pendente/confirmado (falta ou concluído levado a cancelado não devolve; achado ALTO do Codex, rodada 8); a falta continua consumindo; uma vez só (evento `pacote_estorno` + índice único; reativar e cancelar de novo não devolve outra); pacote vencido, cancelado ou expirado não recebe e o motivo fica no evento, sem erro no cancelamento; pacote esgotado volta a ativo. A reserva da Sofia com pacote não tem a ligação e entra na 001970. Com a sessão devolvida, o atendimento não sai de `canceled` (gatilho `trg_brizu_pacote_devolvido_nao_reativa`, `PACOTE_DEVOLVIDO`; achado ALTO do DeepSeek, rodada 6): reativado, seria atendido de graça, e virar falta furaria "a falta consome"; agenda-se de novo. O diálogo de agendamento rápido não reaproveita mais o pacote escolhido numa reserva anterior (achado ALTO do Codex, rodada 5; teste `tests/dom/agendamento-rapido-pacote.test.tsx`).
- **Agendamento rápido** (`bookAppointmentAdmin`, `src/lib/booking-admin.functions.ts`): chamava `book_appointment_admin` pelo servidor, que não tem EXECUTE para ninguém (nem `service_role`): criar agendamento pela Agenda dava "permission denied for function". Agora chama `book_appointment_admin_authorized` com `_actor_id` = usuário da SESSÃO (`context.userId`, nunca do corpo) e com o preço do serviço CADASTRADO na loja, não o do corpo, conferindo que o fim é início + duração do serviço (`DURACAO_INVALIDA`) e que o preço que a tela mostrou é o do cadastro (`PRECO_DIVERGENTE`, em vez de gravar outro valor calado; achado MEDIO do DeepSeek, rodada 6: com o preço do corpo a recepção criaria atendimento de R$ 0), que confere o escopo do ator (`lock_appointment_actor_scope`: dona, owner/admin/manager/reception, ou o profissional na própria agenda) e delega. Nenhum grant novo à `book_appointment_admin`.
- **Prova no banco local** (sessão de verdade, tudo em ROLLBACK): mover para horário livre, repetir (idempotente), para horário que choca (`HORARIO_OCUPADO`), encostado (passa), para o bloqueio (`BLOQUEADO`), para o passado (`DATA_INVALIDA`), cancelado (`ESTADO_INVALIDO`), para profissional de outra loja (`PROFISSIONAL_INVALIDO`); recepção move; profissional e usuário de outra loja recusados, igual a id inexistente; loja em leitura recusa; UPDATE direto segue 42501. Recorrência semanal x3 com a 2ª semana ocupada: cria 2 e devolve a pulada; repetir recusa `JA_RECORRENTE`; com todas as semanas ocupadas cria 0 e o pai não fica marcado. Pacote: 2 sessões usadas em 2 reservas e a 3ª recusa `PACOTE_ESGOTADO`; horário ocupado recusa `slot_taken` SEM gastar sessão; pacote de outro cliente `PACOTE_INVALIDO`; pacote que não cobre o serviço `PACOTE_NAO_COBRE`; profissional agenda na própria agenda e é recusado na de outro; usuário de outra loja `NAO_AUTORIZADO`. Agendamento rápido pelo servidor: dona e recepção criam; mesmo horário recusa `slot_taken`; a dona de OUTRA loja como ator recusa 42501; o servidor chamando `book_appointment_admin` direto segue recusado. Histórico com antes/depois e quem.
- **Prova de concorrência** (duas conexões de verdade, dados criados e apagados): mover A segura a trava do profissional e mover B para horário que choca chega no meio → B espera e recusa `HORARIO_OCUPADO`; uma reserva nova pelo servidor segura a trava e um mover chega no meio → espera e segue; nenhuma sobreposição ao fim. Duas reservas com a última sessão do mesmo pacote: a 2ª espera e recebe `PACOTE_ESGOTADO`; sessão usada exatamente 1 vez. Devolução: a gerência cancela X e segura, o servidor cancela o MESMO X ao mesmo tempo (espera e não devolve de novo) e outro atendimento Y do mesmo pacote é cancelado junto (espera a trava do pacote): 2 devoluções, pacote esgotado volta a ativo com 0 usadas. Prova em ROLLBACK: cancelar de novo, reativar e cancelar, falta, pacote vencido (`PACOTE_VENCIDO` no evento, cancelamento segue), atendimento sem pacote (nenhum evento), 2º estorno gravado direto recusado pelo índice único. Recorrência: pai pago pelo pacote `PACOTE_SEM_RECORRENCIA`; estado final da reserva da Sofia com pacote `PRECO_ZERO_SEM_RECORRENCIA`, nenhum filho; fim 1 min e 6 h `DURACAO_INVALIDA` sem gastar sessão.
- **ACL do corte** regerada inteira sobre banco descartável com o HEAD (com a 001910) + 001940: só as 8 linhas das 5 funções novas (mover, recorrência, agendar com pacote; as dos gatilhos de devolução e de não reativar sem EXECUTE para ninguém); conferidor e espelho OK (353 rotinas).
- **Varredura de `.rpc()` sem EXECUTE** (pedido do orquestrador; para o próximo lote): `book_appointment_admin` pela Sofia (`routes/api/sofia/chat.ts`, service_role); pela sessão: `consume_package_session` (o agendamento rápido não usa mais), `reschedule_appointment` (cliente remarca pelo app e Sofia), `politica_de_cancelamento_do_agendamento` (prévia ao cancelar), `check_slot_conflict`, `seed_default_business_hours`; `hold_slot`/`release_hold` (página pública). Todas só têm EXECUTE para `service_role`.
- **Prova na tela pendente:** o navegador embutido está com a sessão de um usuário de teste de outra sessão, já apagado; entrar com a senha da conta de teste depende de pedido do usuário no chat.

## Aplicado — telefone mascarado no registro da resposta da avaliação (decisão do orquestrador, 2026-12-02)

- **O que mudou** (`notifyReviewReply`, `src/lib/review-notifications.functions.ts`): os registros de envio (`sent`) e de falha (`failed`) do WhatsApp no `review_notifications`, que os membros da loja leem na tela (`NotificationsHistory`), não levam mais o número inteiro:
  - `recipient` grava o telefone mascarado (`mascararTelefone`, `src/lib/phone.ts`): só DDI, DDD e os 4 últimos, por exemplo `+55 61 •••••-4321`; a tela mostra o `recipient` como gravado, então mostra o mascarado;
  - `payload` deixa de gravar a resposta crua do provedor (que traz o número no `remoteJid`) e guarda só `{ aceito: true }`; nada no código lê esse `payload` (a tela não o seleciona);
  - `reason` da falha passa por `semTelefone`, que não depende do formato: junta cada trecho de dígitos separados por até 3 sinais que não são letra e, se os dígitos contêm os 8 últimos do número, troca o trecho inteiro pela máscara (cobre `+55 (61) 98765-4321`, `0055/61/...`, `061 ...`, `_`, `:`, `%2B...`, JSON, URL e número colado a outros dígitos).
- **Limite conhecido, baixo**: `mascararTelefone` sem `+` e com 10 ou 11 dígitos trata o número como brasileiro (um dos EUA, `14155550100`, aparece como `+55 14 •••••-0100`); no fluxo atual o telefone já passou por `telefoneEnvioBR`, então só número brasileiro chega à máscara.
  - O envio em si não muda: o hub continua recebendo o número inteiro.
- **Teste** (`tests/integration/avaliacao-registro-sem-telefone.test.ts`, com o `notifyReviewReply` real e só Supabase, hub e fetch simulados): nenhum registro novo contém o número completo, nem sem o 55, nos casos de envio, de falha (7 formatos de número no erro) e de telefone fixo. Cada uma das 5 quebras de propósito (destinatário inteiro no envio, na falha, resposta crua do provedor, id sem limpar, erro sem limpar) derruba o teste.
- **Auditorias**, em 3 rodadas:
  - Codex: r1 alto (número com separadores no erro) e r2 alto (barras, `00`, número colado a outros dígitos) e médio (payload diferente de `{ aceito }`), todos corrigidos; na r3, sem crítico nem alto, só um médio: o teste simula o hub inteiro e o Supabase, então não prova o contrato real dos adaptadores Meta/Evolution nem a gravação no banco. Fica como pendência.
  - DeepSeek: r1 reprovou (alto: registros antigos, que é a decisão do orquestrador; médio: sanitizador), r2 e r3 aprovaram. Médios restantes registrados: `status: "sent"` com `aceito: false` se o hub devolver nulo sem lançar (o contrato tipado do `sendText` devolve sempre `SendResult`); id do provedor não é mais guardado (nada o lê hoje). Baixos: o trecho mascarado pode engolir contexto vizinho (uma data colada ao número); a máscara não é única entre clientes (não há índice sobre `recipient`).
- **Registros antigos — PARA A LIMPEZA DE DADOS**: as linhas de `review_notifications` gravadas antes desta mudança, canal `whatsapp`, status `sent` e `failed`, têm o número INTEIRO em `recipient`, a resposta crua do provedor (com o número no `remoteJid`) em `payload` e, nas falhas, possivelmente o número em `reason`. Ficam como estão por decisão do orquestrador; precisam entrar na limpeza de dados (mascarar `recipient`, reduzir `payload` e limpar `reason`).

## Aplicado — correção 11: testes do Google por comportamento, não por texto (2026-12-03)

Só testes; nenhum código de produção muda. Aceite combinado com o orquestrador: nenhum `readFileSync` em `tests/unit/google-contatos.test.ts` e `tests/unit/google-reconexao.test.ts`; cada regra antes conferida por texto passa a ser exercida pelo código real; quebrar a regra de propósito derruba o teste; suíte verde; Codex e DeepSeek sem crítico nem alto.

- **Rotas que rodam de verdade:**
  - `tests/integration/google-convite-rota.test.ts`: convite sem login (`invite.ts`): POST só com origem confiável, GET nunca gasta o convite, configuração conferida antes de gastar;
  - `tests/integration/google-retorno-rotas.test.ts`: os dois retornos (`auth/callback/google-calendar.ts` e `api/public/google-calendar/callback.ts`) com a verificação REAL do state (HMAC com segredo sintético, validade, nonce preso ao cookie do fluxo); state com outro segredo, profissional trocado, vencido, mal formado, nonce fora do formato, cookie de outra tentativa e sem cookie: recusa sem trocar o código; recusa da conexão pede reconectar; fila de Contatos só depois de gravar;
  - `tests/integration/google-inicio-conexao.test.ts`: rota `connect` (com o `withApiError` real: 401, 403, 500 sem abrir tentativa nem cookie) e `getGoogleAuthUrl` (autorização real: profissional invisível, de outra pessoa sem ser membro, membro); a URL de consentimento, o nome e as opções do cookie são os reais: pede Agenda E Contatos, `offline`, cookie httpOnly, lax, na raiz; nunca assina state solto;
  - `tests/integration/google-contatos-canal.test.ts`: o handler `google_contacts` real; criado e atualizado puxam o próximo lote, os outros resultados não.
- **Vínculo** (`tests/unit/google-contatos.test.ts`): rede de segurança por comportamento em 8 caminhos de gravação (criar, atualizar, recusa do Google, contato apagado no Google que é esquecido e recriado, reconciliação que acha, que acha e o contato some, que não acha, e criação desfeita porque a conexão mudou); cada caso confere o resultado e as gravações esperadas, e toda gravação filtra reserva, profissional e conta. Um caminho de gravação novo precisa de um caso novo.
- **Banco** (`tests/sql/google-contatos-fila-comportamento.sql`, BEGIN/ROLLBACK, roda pelo `test:db-local`): gatilho do cliente (novo, nome, e-mail, arquivar, desarquivar, coluna irrelevante, durante o processamento, sem dados, não dono, sem escopo, sem token), acessos (anon e authenticated sem SELECT/INSERT/UPDATE/DELETE no vínculo; service_role com tudo), importação (só quem não está em dia, inclusive vínculo sem `resource_name`), recuperação de evento preso (tudo ou nada com falha sintética; encerrado com `prazo_vencido_recuperado`) e a fila falhando nunca impede salvar o cliente.
- **Regras de arquivo, que o banco migrado não mostra** (únicos `readFileSync`, fora dos dois arquivos do aceite): `tests/unit/verificacao-deploy-contatos.test.ts` (roteiro de deploy, só roda em produção) e `tests/unit/migracoes-enum-contatos.test.ts` (o valor `CLIENT_UPSERTED` nasce na 001250 e a 001300 não faz `ADD VALUE`, regra de replay).
- **Quebras de propósito, todas derrubaram:** 10 + 5 + 2 + 2 no código (state solto, GET gastando o convite, origem, configuração, fila, tentativa, reconsent, cookie ignorado nos dois retornos, connect sem autorização, não membro aceito, atualizado sem puxar lote, vínculo sem reserva em três gravações, conta sem filtro ao soltar, consentimento sem Contatos, cookie sem httpOnly) e 5 na SQL (só o dono, gatilho sem proteção, `resource_name` nulo, desarquivar, e-mail). Arquivos de produção restaurados e conferidos.
- **Provas:** 154 testes dos 9 arquivos do lote no contêiner; prettier, eslint e tsc limpos; prova SQL com saída 0.
- **Auditorias**, 5 rodadas:
  - Codex: r1 alto (state do OAuth simulado aceitando tudo), r2 alto (só 3 caminhos de gravação do vínculo), r4 alto (escopo de Contatos não provado), todos corrigidos; r3 e r5 sem crítico nem alto.
  - DeepSeek: aprovou as 5 rodadas; médios aplicáveis corrigidos (acessos com os 4 verbos, `resource_name` nulo, e-mail e arquivar no gatilho, caso atualizado do canal, `FOUND` na prova, erro específico nos casos que falham, regra do enum).
- **Pendências registradas (médios):**
  - concorrência real em duas sessões (advisory lock da importação e da fila por cliente) não tem prova; a prova SQL é de sessão única;
  - os retornos simulam `storeGoogleTokens` e `enfileirarContatosDaLoja`: falta uma integração com a gravação real dos tokens no banco descartável;
  - `google-convite-rota.test.ts` ainda simula `nomeCookieOAuth`, `buildAuthorizationUrl` e `oauthStateCookieOptions` (o início de conexão já usa os reais);
  - `getGoogleAuthUrl` é chamado sem o middleware `requireSupabaseAuth` (createServerFn simulado como nos outros testes).

## Aplicado — envio único do WhatsApp pela trava do hub e entrega das campanhas (migração 20261124001900, 2026-12-02)

**Trava durável do hub (ALTO do Codex na resposta da avaliação).** O `sendText` recebia `externalId` (ex.: `review-reply:<id>`), mas não o usava como trava: um retry ou um duplo clique reenviava o texto. Agora, para todo envio com `externalId` (avaliação, respostas e status pelo outbox, lista de espera, cobrança de falta, Sofia, campanha):
- tabela privada `private.whatsapp_envios` (loja + chave únicas; sem grant para `anon` e `authenticated`) e oito funções com `search_path` fixo, só do `service_role`: `brizu_whatsapp_reservar_envio`, `brizu_whatsapp_iniciar_envio`, `brizu_whatsapp_concluir_envio`, `brizu_whatsapp_liberar_envio`, `brizu_whatsapp_marcar_incerto`, `brizu_whatsapp_liberar_incerto`, `brizu_reconciliar_campanhas_whatsapp` e `brizu_campanha_devolver_a_fila`;
- o hub reserva a chave logo antes do POST. Já enviada: devolve o recibo gravado (replay, sem POST). Reservada há menos de 10 minutos, ou com desfecho incerto: não envia de novo (`whatsapp_envio_em_andamento`; pelo outbox, incerto). Sem conseguir reservar: não envia;
- **duas fases:** `reservado` (antes do POST) e `enviando` (gravado por `brizu_whatsapp_iniciar_envio` LOGO ANTES do POST, com a tentativa como cerca). **Prazo:** só `reservado` vence (10 minutos: o processo caiu antes do POST) e é retomado pela próxima chamada, com nova tentativa; a chamada antiga não passa da cerca e não envia. `enviando` nunca vence: o POST pode ter saído. Erro ao gravar o início é ambíguo (a transição pode ter sido gravada): não envia, não libera e a chave fica incerta. O POST da Meta tem limite de 30 s (estouro = incerto). Desfecho **incerto** (`incerto`) nunca vence nem reenvia sozinho; sai com o recibo (`concluir`) ou pela **liberação manual** (`brizu_whatsapp_liberar_incerto`, com motivo obrigatório; vale para `incerto` e para `enviando` parado), depois de conferir no WhatsApp que nada saiu;
- enviado: grava o recibo (com uma segunda tentativa; se ainda falhar, a chave vira incerta e o recibo volta a quem chamou). Falha DEFINITIVA (nada saiu): libera a chave e é erro comum, inclusive pelo outbox. Na Meta, recusa 4xx é definitiva (o 429 de limite também libera, com o motivo `whatsapp_meta_limite`) e rede ou 5xx é incerto; exceção do adaptador da Evolution é incerta; na Evolution, só uma lista fechada de motivos anteriores ao POST (`provider_not_configured`, `status_check_failed`, `shop_not_found`, `no_instance`, `provider_unreachable`, `not_connected`, `status_superseded:*`) libera; `send_error` ou motivo desconhecido é incerto.
- Sem `externalId`, o envio segue como antes.

**Consumidor do outbox das campanhas** (`src/lib/realtime/campanha-whatsapp.server.ts`, no lugar do estacionamento). Para cada `WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED`, com o `claim_token` da reserva do outbox, que agora é repassado ao handler:
1. preflight (`dz23_begin_whatsapp_campaign_delivery` só de conferência): consentimento de marketing conferido AGORA; quem revogou (o opt-out) vira `skipped` e nada sai;
2. ritmo por loja (`rate_limit_check`, 20 por minuto): acima do limite, o evento é estacionado (volta mais tarde, sem gastar tentativa);
3. início de verdade: consentimento conferido de novo, exige o claim do outbox e marca o início uma vez só (erro aqui devolve à fila antes de relançar: o início pode ter sido gravado);
4. envio pelo hub com `externalId` `campaign-recipient:<id>` e sem retentativa interna;
5. recibo: ack; nada saiu (recusa, limite, trava indisponível, número desconectado): **devolve à fila** (`brizu_campanha_devolver_a_fila` limpa o início e o outbox tenta de novo em 1 minuto; no teto de 5 tentativas, o destinatário falha com o motivo); desfecho incerto: marca para a reconciliação e o outbox mantém o evento em PROCESSING (nunca reenvia). O ack e a devolução têm uma segunda tentativa.

**Reconciliação automática das campanhas.** O claim do outbox não retoma uma entrega que já começou (`delivery_started_at`). Se o ack ou o fail não foi gravado (o worker caiu, o banco oscilou), a cada lote o consumidor chama `brizu_reconciliar_campanhas_whatsapp`, que olha a trava do hub da chave `campaign-recipient:<id>` das entregas largadas (reserva do outbox vencida): `enviado` -> ack com o recibo gravado; SEM linha na trava (o worker caiu antes de reservar: nenhum POST houve), `falhou` (nada saiu; pode ser de uma tentativa ANTERIOR, então nunca falha a tentativa atual) ou `reservado` vencido (10 min) -> devolve à fila (início limpo, tentativa +1; no teto, fail); destinatário já resolvido com o evento preso -> fecha o evento. `incerto` ou `enviando` há mais de 24 horas: o destinatário FALHA com `sem_confirmacao_do_provedor`, sem reenvio (uma entrega sem confirmação não congela a campanha); `reservado` recente e incerto mais novo ficam como estão. Erro numa linha não derruba as outras. Nunca há novo POST; repetir não muda nada.

**Provas:**
- `tests/sql/whatsapp-envio-unico.sql`: transições da trava (cerca do início: tentativa errada não inicia, a certa inicia uma vez, a vencida não inicia, enviando com 1 dia não vence; reservar, em andamento, concluir, replay com recibo, mesmo recibo idempotente, outro recibo é conflito, liberar não mexe em envio feito nem incerto, falha libera e reserva de novo, incerto dá em andamento mesmo um dia depois e é concluído pela reconciliação, reserva sem desfecho com 11 min é retomada e com 9 min não, outra loja independente, chave vazia recusada) e ACL (só `service_role`; a tabela não é lida pelo cliente).
- `tests/sql/campanha-entrega-consentimento.sql`: a gerente dispara, cinco clientes entram na fila; um REVOGA entre a fila e o envio: no envio ele vira `skipped` (`marketing_consent_not_active_at_dispatch`) sem marcar início; outro sai uma vez (um segundo início é recusado) e o ack grava o recibo; para dois cujo desfecho não foi gravado, a reconciliação usa a trava (enviado -> ack com o recibo e o evento fecha; falhou -> volta à fila); repetir a reconciliação não muda nada; um incerto fica intocado (a campanha segue enviando) até a liberação manual (sem motivo é recusada), e então volta à fila.
- `tests/sql/campanha-entrega-reconciliacao.sql`: o `claim_outbox_events` real devolve o `claim_token`, e o início da entrega aceita esse token e devolve o `shop_id` da loja; incerto e enviando há 25 h falham sem reenvio, incerto de 1 h fica; worker caído antes de reservar volta à fila e um novo claim e início valem; `reservado` com 11 min volta, com 2 min não; no teto, falha; destinatário resolvido com evento preso fecha; devolver à fila limpa o início e, no teto, falha; ACL.
- `tests/integration/whatsapp-envio-unico.test.ts`: erro ambíguo ao iniciar deixa a chave incerta, sem POST e sem liberar; cerca (a chamada atrasada cuja reserva venceu e foi retomada não envia: um POST); falha ao gravar o incerto deixa `enviando`, que não vence; Meta 429 libera e é erro comum; exceção da Evolution é incerta; o 2º pedido chegando no meio do POST do 1º não envia (um POST); replay; falha definitiva libera; incerto segura (e não vence); reserva vencida é retomada; enviado sem recibo fica incerto; Meta 4xx libera (e é falha definitiva pelo outbox), Meta incerta segura; motivo desconhecido da Evolution é incerto e os motivos anteriores ao POST liberam; sem reserva nada sai; lojas independentes; sem chave, sem trava.
- `tests/integration/campanha-whatsapp-entrega.test.ts`: ordem preflight, ritmo, início, envio e ack; revogado antes ou entre as etapas não envia; ritmo estoura e estaciona antes do início; incerto marca e não reenvia; recusa falha o destinatário; ack que falha vira incerto; outra loja ou sem claim recusado antes de qualquer RPC.
- O canal `whatsapp` manda a campanha ao consumidor e o outbox repassa o `claim_token`. O outbox chama a reconciliação antes de reservar o lote (falha nela não para o lote); o ack com queda passageira é gravado na segunda tentativa; envio que não saiu devolve à fila e adia (no teto, resolve). Suíte completa: 3575 verdes; `tsc`, `eslint` e `prettier` limpos. ACL do corte regerada: 16 linhas, das oito funções novas; `acl-corte-espelha-migracoes.sh` verde. As RPCs novas e as de entrega de campanha entraram em `FUNCOES_NO_BANCO` (`db-rpcs-existem`).

**Limites:**
- O teste `db-rpcs-existem` só reconhece `.rpc("nome"`; as RPCs do hub e do consumidor são chamadas por um auxiliar, então a varredura não as acha sozinha (estão na lista e a prova SQL confere existência e ACL).
- Reserva incerta só sai com o recibo ou pela liberação manual: a chave não é reenviada sozinha (escolha pela segurança: nunca mensagem duplicada). Ainda não há tela para a liberação manual (é pelo servidor).
- Uma reserva vencida pode reenviar uma mensagem que saiu se o processo caiu entre o POST e o registro (janela aceita para não travar a chave para sempre).
- A tabela da trava não tem poda ainda (uma linha por envio com chave); a retenção fica como tarefa à parte.
- Não existe palavra-chave de saída por WhatsApp; o opt-out é a revogação do consentimento de marketing.

**[SUBSTITUÍDO pelo botão, migração 20261124001930] Sofia: aprovação do lado do servidor e chave de envio único (ALTOs do Codex nas rodadas 6 e 7).** A ferramenta `send_whatsapp_message` da Sofia (`src/routes/api/sofia/chat.ts`) enviava pelo hub sem `externalId` (fora da trava) e confiava no booleano `confirmed=true`, que o próprio modelo preenche. Agora (`src/lib/sofia-envio-whatsapp.server.ts`):
- a prévia (`confirmed=false`) devolve um `approval_token` assinado (HMAC com chave derivada do `SUPABASE_SERVICE_ROLE_KEY`, rótulo próprio, validade de 30 min) que amarra loja, usuário, conversa, a mensagem do usuário que originou a prévia e o conteúdo exato (destino só dígitos + texto);
- o envio (`confirmed=true`) só sai se o token for válido, do mesmo contexto, com o MESMO conteúdo, e se a última mensagem do usuário for a primeira depois da prévia e uma confirmação explícita: a mensagem INTEIRA só com palavras de aprovação de uma lista fechada ("sim", "pode enviar", "ok, manda", "confirmo"...), sem "?" e com no máximo 8 palavras; pergunta ("quem mandou isso?"), negação ou qualquer outra palavra ("envia amanhã") não confirma. Caso contrário devolve `not_sent` com o motivo; nada sai;
- a chave é `sofia-reply:<sha256(mensagem de confirmação, mensagem da prévia, conteúdo)>`: nada aleatório nem de horário, tamanho fixo. O turno repetido (rede, regerar, a IA chamando a ferramenta duas vezes) dá a mesma chave e não sai de novo; outra confirmação ou outro conteúdo, outra chave. Sem id de mensagem não há prévia nem envio (sem chave de reserva por conversa, que colidiria entre pedidos iguais).
- O hub ainda aceita envio sem chave (compatibilidade), mas `tests/unit/whatsapp-chamadores-externalid.test.ts` varre `src/` e falha se alguma chamada `sendText(` de quem importa o hub não for objeto literal com `externalId` (ou se o `sendText` for renomeado); confere que achou os chamadores conhecidos e tem casos de quebra proposital.
- Testes: `tests/unit/sofia-envio-whatsapp.test.ts` (sem token, adulterado, conteúdo alterado, outro contexto, o modelo confirmando sozinho, prévia antiga, resposta que não confirma, vencido; chave determinística com relógio falso e distinta para envios distintos) e, em `tests/integration/whatsapp-envio-unico.test.ts`, a mesma resposta aprovada reenviada sai uma vez só.

**Sem repetição interna do POST com a trava (ALTO do Codex na rodada 8).** Com `externalId`, o hub passa `retries: 0` à Evolution mesmo quando o chamador não informa `deliveryRetries` (Sofia, avaliação): um timeout/5xx pode ter entregado, e a repetição dentro da mesma chamada duplicaria. Sem chave, o comportamento antigo continua.

**Início da campanha sem devolução gravada (MÉDIO do DeepSeek).** Se o início da entrega dá erro e a devolução à fila também não grava, o consumidor lança incerto (o evento fica em PROCESSING e a reconciliação resolve), em vez de erro comum que deixaria o evento PENDING com o início gravado.

**Incerto da campanha com segunda tentativa (BAIXO do DeepSeek na rodada 9).** A marcação `dz23_mark_whatsapp_campaign_delivery_uncertain` usa a mesma segunda tentativa das outras gravações de desfecho; se ainda falhar, o consumidor lança incerto (`campaign_uncertain_not_recorded`) e o evento fica em PROCESSING para a reconciliação, sem devolver à fila.

**Risco da rodada 9 resolvido pelo botão (decisão da dona: "Fazer o botão agora").** O Codex apontou que a aprovação por texto usava o histórico `messages` mandado pelo cliente (um "sim" podia ser forjado). Em vez de aceitar o risco, a aprovação por texto e o `approval_token` saíram: ver a seção do botão "Confirmar envio" (migração 20261124001930).

**Meta 408.** `408 Request Timeout` passa a ser desfecho incerto (como 5xx e rede): o pedido pode ter sido processado, então a chave não é liberada. `tests/unit/meta-whatsapp-desfecho.test.ts` cobre 400/401 (recusa), 408/5xx/rede (incerto) e 429 (limite).

## Aplicado — e2e de contraste: cobertura de fora do bloco e aviso de cookies (commit e3f2737, 2026-12-03)

Falha do run 47014596926: o aviso fixo de cookies cobria as buscas do hero no celular e o medidor amostrava o aviso (1,40:1 claro, 1,13:1 escuro), não o fundo do texto. O chip em si mede 6,53 (desktop) e 9,02 (celular).

- Páginas registradas: o teste entra como visitante que já escolheu os cookies (mesmo registro de `gravarConsentimento`, só os essenciais) e confere que o aviso não abriu.
- Cobertura de **fora** do bloco: `elementFromPoint` em todo pixel inteiro da caixa de cada linha (com `pointer-events` forçado durante a consulta). Um nó que não é o bloco nem descendente dele reprova com "coberto por <seletor>"; nunca pula em silêncio.
- O aviso de cookies tem conferência própria: texto e botões com hover, dois temas, desktop e celular.
- Regressões no spec, todas exigindo "coberto por <seletor>": canto, faixa de 1 px, `::after` de fora, `img` de z 50 e o aviso esticado sobre a janela.
- Provas no build node-server (desktop e 390 px): o spec antigo reproduziu 1,40 e 1,13; o novo deu 60/60 duas vezes.
- Auditorias: Codex aprovado e DeepSeek aprovado, no escopo decidido pelo orquestrador. As rodadas R1–R8, com a análise de dentro do bloco, foram descartadas.

**Limite assumido:** a cobertura de **dentro** do bloco não é checada, por desenho. O medidor lê o pixel da captura real, então o que um elemento de dentro pinta sobre o texto já é o fundo verdadeiro.

Pendências (médios e baixos do DeepSeek, sem bloqueio):
- caixa encostada na borda da janela: o pixel fora dela dá "nada (fora da janela)", que reprova por excesso;
- a memória de pixels usa só a posição: em linhas que se sobrepõem, a folga de uma pode valer para a outra;
- `inert` e `pointer-events:none !important` inline escapam do hit-test forçado;
- sombra ou filtro de um elemento de fora (sem caixa de hit) não é detectado;
- custo: um `elementFromPoint` por pixel, refeito até 3 vezes quando a unidade fica coberta;
- aviso renderizado num portal: o seletor reportado seria o do portal;
- a folga de 2 px está fixa e depende de `caixaDe`.

## Aplicado — Contatos do Google: concorrência provada, fila sem pendente duplicado (001910) e tokens do OAuth gravados de verdade (2026-12-03)

Fecha dois médios da correção 11 (decisão do orquestrador).

- **Prova de concorrência real** (`tests/sql/google-contatos-concorrencia.sh`, duas conexões, padrão R15, na lista fechada do `scripts/test-db-local.mjs`). Uma conexão segura a transação, a outra chega no meio: confere que ela ESPERA, termina sem impasse e nada duplica.
  1. reserva x reserva: uma linha de vínculo; a segunda vê "ocupado";
  2. renova x reserva e reserva x renova: a renovação vale e a senha não muda; a senha antiga, atrasada, não renova;
  3. fila por cliente, recuperação (espera a trava) x gatilho do cliente (não espera), nas duas ordens: um pedido, nenhum evento de domínio solto;
  4. importação da loja x fila por cliente, nas duas ordens: um pedido por cliente;
  5. nova tentativa do consumidor (PROCESSING → PENDING) x gatilho do cliente inserindo: a tentativa antiga espera e sai substituída.
- **Achado da prova, corrigido na migração `20261124001910`:** a importação da loja (trava da loja) e a fila por cliente (trava do cliente), rodando juntas, deixavam o mesmo cliente com 2 pedidos PENDING, porque não havia índice único. A migração:
  - trava a `outbox_events` (SHARE ROW EXCLUSIVE, `lock_timeout` 10 s, `statement_timeout` 30 s: falha inteira em vez de esperar sem limite);
  - encerra os pendentes duplicados que existirem, sem apagar: fica o mais antigo, e os outros viram `DEAD_LETTER` com `pendente_duplicado_obsoleto` (o enum não tem "cancelado");
  - cria o índice único parcial `outbox_google_contacts_pendente_uidx` (`tenant_id`, `aggregate_id`, `event_type`) WHERE `channel = 'google_contacts'` AND `status = 'PENDING'`;
  - as duas funções passam a inserir com `ON CONFLICT DO NOTHING`, mantendo as travas; o evento de domínio que ficaria sem pedido é apagado; a importação devolve quantos pedidos entraram;
  - gatilho `brizu_contato_google_tentativa_substituida` (BEFORE UPDATE OF status, só no canal de Contatos e só na volta para PENDING): com a trava do cliente, se já existe um pendente mais novo, a nova tentativa vira `DEAD_LETTER` com `substituido_por_pedido_novo` em vez de estourar o índice. Feito no banco, sem mexer no consumidor da fila (que é da C11).
  - ACL igual: o `reconciliar-acl-funcoes.sql` regerado não muda (as funções públicas mantêm assinatura; a função do gatilho é private, sem EXECUTE para anon, authenticated nem PUBLIC). 001910 entrou no pré-voo.
- **Retorno do OAuth gravando tokens de verdade** (`tests/integration/google-oauth-tokens-banco-local.test.ts`, só pelo roteiro `scripts/test-oauth-tokens-local.sh`):
  - rota, tentativa, `storeGoogleTokens`, cifra AES-256-GCM com a chave do Vault e `brizu_gravar_conexao_google` reais, no Supabase local; só a troca do código no Google, os cookies e a sincronização da agenda são simulados;
  - confere: só envelopes `enc1:`, que abrem com a chave; nenhum token em claro na linha, no log, no console ou na resposta; o state só serve uma vez. As conferências nunca imprimem o token, nem quando falham;
  - guardas: as duas marcas de banco local; URL do app só localhost; e, dentro do teste, antes de criar qualquer dado, a leitura de um segredo de prova com o número desta execução, pelo mesmo cliente de serviço (a variável sozinha não liga o teste; com número errado, RECUSADO). Uma execução por vez; a chave mestra sintética é criada só se faltar e apagada pelo id; o roteiro falha se o teste não tiver rodado de fato.
- **Quebras de propósito, todas derrubaram:**
  - sem a 001910 (índice, gatilho e funções antigas);
  - renovação sem conferir a senha;
  - sem o gatilho de tentativa substituída;
  - gatilho sem a trava do cliente;
  - token em claro no banco, token no log e token na resposta.
  Banco e arquivos restaurados e conferidos.
- **Auditorias**, 5 rodadas:
  - Codex: altos da r1 (LOCK sem prazo; guarda local com uma marca), da r2 (corrida na nova tentativa; limpeza da prova), da r3 (guarda fora do teste; `host.docker.internal`) e da r4 (pré-voo; token em saída de falha) corrigidos. Na r5, sem crítico nem alto.
  - DeepSeek: aprovou a r1, a r2, a r3 e a r5. A r4 saiu cortada, sem veredito; o alto dela (o LOCK bloqueia as escritas da fila) foi reduzido com o prazo de 30 s e fica como nota de deploy.
- **Pendências registradas:**
  - DEPLOY: aplicar a 001910 em produção em janela de pouco movimento. Enquanto a trava dura (até 30 s), as escritas na `outbox_events` esperam; medir antes o tamanho da tabela.
  - Janela residual documentada na migração: se o gatilho do cliente não pegou a trava porque uma terceira transação a segurava, a nova tentativa falha com 23505 e é retomada quando o prazo vence. Nada se perde nem duplica.
  - Outros escritores da fila do canal de Contatos que devolvam várias linhas a PENDING num só UPDATE (hoje não há) receberiam 23505.
  - O retorno do OAuth registra no log o corpo bruto da resposta de erro do Google (`google-calendar.ts`, ramo `token exchange failed`). O teste cobre só o caminho feliz.
  - A limpeza da 001910 mantém o pendente mais antigo, como decidido. O processador relê os dados atuais do cliente, mas o `professional_id` do payload é o do pendente antigo.

## Aplicado — OAuth sem corpo do erro no log e Contatos sempre com o profissional vigente (001960, 2026-12-03)

Decisão do orquestrador: fecha dois médios do lote 001910.

- **Log do erro do Google** (os dois retornos do OAuth):
  - quando a troca do código falha, o log leva só o status HTTP, o campo `error` (só se for um código simples; senão `desconhecido`; corpo que não é JSON vira `corpo_ilegivel`) e um id de correlação aleatório, por `resumoErroTokenGoogle` (`src/lib/quest/google-calendar-api.server.ts`);
  - o `error_description`, o corpo bruto e o resto ficam fora; o mesmo id vai para a tela (`&ref=`);
  - teste nas duas rotas com corpos de erro contendo código de autorização, token, refresh, e-mail e descrição: nada chega ao log nem ao redirecionamento.
- **Profissional vigente nos Contatos:**
  - migração `20261124001960` (mesmas assinaturas, ACL igual). O pedido que fica na fila recebe o profissional mais novo, mudando só o `professional_id` do payload (mesmo id, `event_id`, `created_at` e o resto):
    - na fila por cliente, quando o pendente já está lá ou entra no meio (`ON CONFLICT DO UPDATE`);
    - na importação da loja, que relê o profissional DEPOIS da trava da loja e sai sem gravar se ele mudou enquanto esperava; a correção vale também já importado;
    - na nova tentativa do consumidor que volta a PENDING, pelo gatilho, agora `SECURITY DEFINER`.
    - A correção dos pendentes pula linha travada (`SKIP LOCKED`).
  - na hora de enviar: `sincronizarClienteNoGoogle` relê o profissional vigente dos Contatos da loja (mesma regra do banco) e usa esse, não o do payload. Isso cobre o pedido já reivindicado (PROCESSING) quando o dono troca de profissional. Sem vigente, as conferências de sempre decidem antes de qualquer chamada ao Google.
- **Provas:**
  - `tests/sql/google-contatos-fila-comportamento.sql` cobre a recuperação, o gatilho, a importação, a importação já concluída e a nova tentativa feita como `service_role`;
  - `tests/sql/google-contatos-concorrencia.sh` ganhou o caso 6: uma conexão segura a trava da loja, a importação do antigo espera, o dono troca de profissional e a importação devolve 0, sem sobrescrever. O caso 4 confere o profissional final nas duas ordens;
  - `tests/unit/google-contatos.test.ts`: o pedido com profissional antigo sincroniza com o vigente.
  - Todas as quebras de propósito derrubaram (sem a 001960, sem a releitura depois da trava, "já importado" antes da correção, nova tentativa sem o vigente, gatilho sem `SECURITY DEFINER`, envio sem reler o vigente, log com o corpo bruto nas duas rotas, redirecionamento sem o `ref`). Banco e arquivos restaurados.
- **Auditorias**, 4 rodadas:
  - Codex: os altos da r1 (importação sobrescrevendo o profissional novo), da r2 (retorno antecipado antes da correção) e da r3 (pedido já reivindicado) foram corrigidos. Na r4: aprovado.
  - DeepSeek: aprovou as 4. Médios aplicáveis corrigidos (SKIP LOCKED, PROCESSING, correlação na tela). O de "o gatilho dispara em atualização só de payload" não procede: o gatilho é `BEFORE UPDATE OF status` com `WHEN` na volta para PENDING.
- **Pendências registradas (baixos):**
  - a função private de enfileirar não confere se `p_professional` é da loja (só chamadores internos, e o envio usa o vigente);
  - o ramo "profissional que não é o do dono" marca a importação como feita (regra anterior);
  - a regra do profissional vigente está em TS e no banco; o desempate é só por `created_at`;
  - três consultas a mais por sincronização.

## Aplicado — botão "Confirmar envio" da Sofia com nonce de uso único (migração 20261124001930, 2026-12-03)

**Decisão da dona: "Fazer o botão agora".** O modelo da Sofia nunca envia WhatsApp. Um "sim" no histórico não envia nada.
- **Prévia (servidor):** a ferramenta `send_whatsapp_message` (`src/routes/api/sofia/chat.ts`) só aceita `to` e `text` e só gera a prévia: `brizu_sofia_emitir_confirmacao_envio` grava em `private.sofia_confirmacoes_envio` (loja, usuário, conversa, destino só dígitos, texto, `sha256(destino \n texto)`, nonce `gen_random_uuid()`, vence em 10 minutos) e devolve o nonce. Exige membro da loja com papel `owner`/`admin`/`manager`/`reception` e conversa da própria pessoa e da loja (`brizu_sofia_pode_enviar_whatsapp`). Sem conversa salva, não há prévia. A mesma prévia pedida de novo (o modelo repetiu a ferramenta) reaproveita o nonce pendente equivalente (mesma loja, pessoa, conversa e hash; trava consultiva da transação contra emissões simultâneas); se o pendente vence em menos de 1 minuto, ele é cancelado ANTES de emitir o novo: nunca dois nonces válidos para a mesma mensagem.
- **Tela:** `src/components/sofia/previa-whatsapp.tsx`, na conversa da Sofia (`/admin/sofia/$threadId`), mostra destino e texto com **"Confirmar envio"** e **"Cancelar"**. O clique manda SÓ o nonce, com a loja e a conversa abertas, às funções de servidor `confirmarEnvioWhatsappSofia` / `cancelarEnvioWhatsappSofia` (`src/lib/sofia-envio-whatsapp.functions.ts`, usuário pelo token). Trava síncrona contra duplo clique; depois de agir, os botões somem e o resultado aparece em texto.
- **Envio (servidor):** `brizu_sofia_consumir_confirmacao_envio` trava a linha (`FOR UPDATE`) e faz compara-e-troca de uso único (`consumido_em IS NULL` + `FOUND`); confere loja, usuário, conversa (outra pessoa, loja ou conversa = `nao_encontrada`, sem consumir), prazo (`vencida`), papel atual (`sem_permissao`) e o hash do conteúdo gravado (`conteudo_alterado`); reusado = `ja_usada`. Só com ok o servidor confere o hash de novo e envia o texto GRAVADO pelo hub com `externalId = sofia-confirmacao:<nonce>` (trava durável: a mesma confirmação nunca sai duas vezes). Um nonce consumido NUNCA volta a valer (a reabertura das rodadas 1 e 2 saiu: ela podia reviver um nonce enquanto outro equivalente valia — ALTO de Codex e DeepSeek na rodada 3). Se o hub recusa antes do POST (nada saiu), o servidor pede uma prévia NOVA do conteúdo gravado pelo caminho da emissão, e a tela troca o nonce do cartão e volta os botões com o aviso "nada saiu". A emissão RECUSA (`sofia_confirmacao_envio_em_andamento`) enquanto houver confirmação equivalente consumida cujo envio pode estar em voo ou ter saído: trava do hub `enviado` (ALTO do Codex na rodada 4), `reservado`, `enviando` ou `incerto` há menos de 24 h (a mesma mensagem não sai duas vezes na mesma conversa num dia; depois, um aviso igual, como outra confirmação de horário, vale) (reservado velho pode ter postado sem gravar), ou sem trava e consumida há menos de 2 min (o servidor reserva logo depois de consumir). Exceção explícita: no "nada saiu", o servidor passa o nonce que falhou em `_substitui_nonce`; nesse ponto o envio dele já terminou, então "sem trava" desse nonce quer dizer nenhum POST (o hub reserva antes de qualquer POST) — cobre as falhas antes da reserva (leitura da loja, Meta não configurada); e uma confirmação já substituída por prévia emitida depois do consumo dela também não bloqueia (a cadeia de falhas seguidas antes da reserva anda: MÉDIO do DeepSeek na rodada 8). O nonce é normalizado para minúsculas no servidor (a chave do hub bate com a forma canônica do banco); o substituto só é devolvido com mais de 1 min de prazo; o cartão some sozinho quando o prazo vence. Trava `falhou`, reservado/enviando/incerto com mais de 24 h, ou sem trava há mais de 2 min: pode emitir de novo (a Sofia prepara de novo). O consumo usa a MESMA trava consultiva da emissão (conversa + hash): sem ela, uma emissão podia ver o pendente antes de o consumo gravar e criar outro nonce válido (ALTO do DeepSeek na rodada 5). No reuso de um nonce consumido, o consumo devolve o substituto pendente equivalente, e a tela troca para ele com o prazo dele (a prévia nova não se perde ao recarregar). Falha de rede no clique volta os botões (tentar de novo é seguro). O envio do botão usa `deliveryRetries: 0`: desfecho incerto do hub (ex.: Meta sem recibo) vira "envio incerto — confira no WhatsApp", nunca um falso "enviado" (MÉDIO do Codex na rodada 6). Cancelar usa a mesma trava da emissão; índice `(thread_id, conteudo_hash, criado_em)` para as consultas da prévia; recusas da prévia dizem se é permissão ou telefone/texto inválido. Assim uma queda entre o consumo e o hub não perde a intenção, e nunca há duas confirmações capazes de enviar a mesma mensagem ao mesmo tempo. "Cancelar" (`brizu_sofia_cancelar_confirmacao_envio`) queima o nonce.
- Tabela privada sem grant para `anon` e `authenticated`; as cinco funções com `search_path` fixo e grant só para `service_role`; migração entre `BEGIN;` e `COMMIT;`. ACL do corte com as 10 linhas novas (nada removido), as cinco RPCs em `FUNCOES_NO_BANCO`, 001930 no pré-voo, o roteiro de concorrência em `SH_PERMITIDOS`.
- **Provas:** `tests/sql/sofia-confirmacao-envio.sql` (ACL; emissão recusada sem papel, conversa alheia ou de outra loja, conteúdo inválido; nonces distintos; consumo de outro usuário/loja/conversa e nonce inventado recusados sem consumir; consumo ok devolve o conteúdo gravado; reusado, vencido, conteúdo e destino trocados no banco, papel perdido e cancelado recusados; a mesma prévia reaproveita o nonce, outro texto/conversa ou prévia usada geram outro; a reemissão recusada com trava reservada recente, enviando, incerto ou sem trava recente, e aceita com falhou, enviado, reservado vencido, incerto antigo ou sem trava antiga, sem nunca sobrar dois nonces válidos; não existe função de reabrir) — 13 de 14 mutações mortas (emissão sem o bloqueio de envio em andamento ou sem cada uma das suas condições e prazos — enviado, reservado, incerto, sem trava, substituição só do próprio nonce —, sem reaproveitar, sem cancelar o pendente perto do fim; consumo sem conferir usuário, prazo, papel ou hash). A viva é equivalente: tirar o `ja_usada` explícito do consumo não muda nada, porque o compara-e-troca com `FOUND` já recusa o reuso. `tests/sql/sofia-confirmacao-concorrencia.sh`: N conexões consomem o mesmo nonce ao mesmo tempo (portão + atraso de teste com sobreposição comprovada): uma vence, N-1 `ja_usada` (o mutante sem trava e sem compara-e-troca reprova: 4 ok); N conexões emitem a mesma prévia ao mesmo tempo: todas recebem o MESMO nonce e sobra uma pendente (o mutante sem a trava consultiva da emissão reprova); e emissão x consumo da mesma prévia ao mesmo tempo: sempre sobra uma só confirmação capaz de enviar (o mutante do consumo sem a trava da emissão reprova: consumo ok E nonce novo). `tests/unit/sofia-envio-whatsapp.test.ts` (envia só o gravado com a chave do nonce; toda recusa, erro ou hash divergente não envia), `tests/dom/sofia-previa-whatsapp.test.tsx` (o botão manda só o nonce; duplo clique = uma chamada; "nada saiu" troca para o nonce novo; prévia vencida sem botões; cancelar não envia; só a saída pronta da ferramenta vira prévia, um cartão por nonce em toda a conversa) e a varredura `whatsapp-chamadores-externalid` (o chat da Sofia nem importa o hub).
- **Trilha:** quem autorizou cada envio fica em `private.sofia_confirmacoes_envio` (nonce, loja, pessoa, conversa, conteúdo, `consumido_em`, desfecho), ligado ao registro do hub pela chave `sofia-confirmacao:<nonce>` em `private.whatsapp_envios`.
- **Risco aceito para decisão (MÉDIO do Codex nas rodadas 6 e 7):** o consumo do nonce grava antes da chamada ao hub; se o processo cair exatamente entre os dois, nada sai e a intenção não é retomada sozinha (a Sofia prepara de novo depois de 2 min). Fechar isso pede uma fila durável de envios da Sofia gravada na mesma transação do consumo, com worker e reconciliação — trabalho próprio.
- **Para decidir (DeepSeek, rodada 9):** depois de um envio bem-sucedido, a mesma mensagem para o mesmo número na mesma conversa não pode ser preparada de novo por 24 h, e o aviso ao modelo diz "pode estar em andamento ou ter saído" (não separa "já saiu" de "em voo").
- **Pendências:** prévia sem prazo no histórico (`expires_at` ausente) mostra os botões até o clique; depois de trocar para o substituto, outro cartão com o mesmo nonce pode mostrar botões (o segundo clique recebe "já usada"); motivos internos não mapeados da prévia chegam crus ao modelo; o cartão recarregado do histórico não consulta o estado do nonce (mostra os botões de novo; o clique responde "já foi usada" ou troca para o substituto) — falta uma consulta de estado por nonce (MÉDIO do Codex na rodada 6); se a resposta do consumo se perde depois de gravar (o hub não foi chamado), o cartão pede nova prévia, e o banco recusa a mesma prévia por até 2 min; as ferramentas de agendar, cancelar e remarcar da Sofia ainda usam `confirmed=true` decidido pelo modelo (mesmo padrão que este lote tirou do WhatsApp); tela de liberação e poda das tabelas de trava e de confirmações (linhas vencidas/consumidas ficam); a prévia carregada do histórico mostra os botões de novo, e o clique num nonce já usado responde "já foi usada".

## Aplicado — Contatos: profissional só da própria loja e importação marcada só quando acontece (001980, 2026-12-03)

Decisão do orquestrador: fecha dois baixos do lote 001960, os que tocam em dado de outra loja e em estado errado. O desempate por `created_at` e as 3 consultas a mais ficam como pendência aceita.

- **Migração `20261124001980`** (CREATE OR REPLACE de quatro funções, mesmas assinaturas, ACL igual):
  - `private.brizu_enfileirar_contato_google`: recusa `p_professional` que não seja da loja do cliente (ou inexistente) com o erro próprio `brizu_contatos_profissional_de_outra_loja` (P0001), sem gravar nada; nulo devolve false. Os chamadores internos (gatilho do cliente e recuperações) usam o profissional vigente da loja e chamam dentro de bloco de exceção;
  - `brizu_reservar_contato_google`: devolve `negado` para profissional de outra loja ou inexistente, sem gravar o vínculo. Um vínculo antigo gravado com outra loja não é reaproveitado: recomeça (reconciliar) na loja certa, sem o contato antigo;
  - `brizu_enfileirar_contatos_da_loja`: o ramo "não é o profissional dos Contatos da loja" não marca mais `contatos_importados_em`; só marca quando de fato importou;
  - `brizu_importar_contatos_pendentes`: a rotina chama só o profissional vigente dos Contatos de cada loja. Quem não é não fica sendo chamado nem ocupa o lote de 50;
  - linhas antigas marcadas pelo ramo antigo ficam como estão (não dá para distingui-las); reconectar zera a marca.
- **Prova `tests/sql/google-contatos-profissional-da-loja.sql`** (loja A e loja B, BEGIN/ROLLBACK):
  - profissional da loja B e id inexistente são recusados nos dois modos da fila, com o erro próprio, e nada é gravado; a reserva recusa os dois sem gravar vínculo; o vínculo com loja trocada recomeça na loja A;
  - nulo devolve false; o profissional da própria loja enfileira e reserva;
  - o funcionário conectado da loja A não é enfileirado nem marcado (pela importação e pela rotina); a dona importa e é marcada; a rotina põe o cliente dela na fila.
- **Quebras de propósito, todas derrubaram:** fila sem a conferência da loja; importação marcando o funcionário; reserva sem a conferência; vínculo de outra loja reaproveitado.
- **Prova de concorrência, blindada contra as rotinas do ambiente local** (antes falhava de forma intermitente):
  - a sessão do trinco tenta o trinco da prova e só então segura a trava da rotina de importação, que desiste com ela ocupada;
  - um gatilho temporário com nome por execução, só para a loja, o canal de Contatos e os 4 clientes fixos da prova, põe `next_attempt_at` daqui a 1 h, para o consumidor (cron de 1 em 1 min) não reivindicar os pedidos; sai na limpeza;
  - retenção da primeira conexão em 8 s; o caso 4 usa um profissional real da loja;
  - 3 de 3 rodadas verdes, duas vezes.
- **Auditorias**, 4 rodadas. Sem crítico nem alto em nenhuma; DeepSeek aprovou todas. Médios do Codex corrigidos:
  - r1: blindagem por execução e só no canal;
  - r2: reserva conferindo a loja;
  - r3: vínculo de loja divergente;
  - r4: blindagem só nos 4 clientes.
- **Médios do DeepSeek não acatados, com motivo:**
  - filtro de loja no `EXISTS` da fila: um cliente não muda de loja;
  - normalizar pedidos antigos com profissional de outra loja: desde o 3700f81 o envio relê o profissional vigente e não usa o do payload;
  - "salvar o cliente espera a trava da rotina": o gatilho usa `pg_try_advisory_xact_lock`, que não espera;
  - "marca importado com todos já na fila": a importação é justamente enfileirar todos.

## Aplicado — área do cliente: remarcar e ver a política ao cancelar pelo app (002000, 2026-12-03)

Decisão do orquestrador. Antes, `src/components/app/appointment-actions.tsx` chamava pelo navegador `reschedule_appointment` e `politica_de_cancelamento_do_agendamento`, que só `service_role` executa. O cliente não remarcava ("permission denied") e nunca via o aviso de taxa ao cancelar.

- **Migração `20261124002000`** (BEGIN/COMMIT):
  - `politica_de_cancelamento_do_agendamento` já confere por dentro quem chama: `service_role`, membro da loja ou o próprio cliente (`clients.user_id` ou `auth_user_id` = `auth.uid()`). Para os outros não devolve nada, e só lê. Ganha EXECUTE para `authenticated`; `anon` e PUBLIC continuam sem. A quem pode cancelar devolve sempre uma linha, também com a loja sem política ou com a política desligada (`cobra=false`);
  - `reschedule_appointment` continua só para `service_role`: aceita duração vinda da tela, não confere estado nem o prazo da política e não grava histórico;
  - função nova `reschedule_appointment_authorized(_appointment_id, _starts_at)`, com o ator = `auth.uid()`:
    - só o cliente dono (`user_id` ou `auth_user_id`), conferido sem trava e de novo com a linha travada (`FOR UPDATE`); quem não é recebe `not_authorized`, igual a agendamento inexistente;
    - loja ou plano somente leitura (`dz23_can_write`) → `shop_read_only`, antes e depois de travar;
    - só `pending`/`confirmed` e ainda por acontecer (senão `already_closed`);
    - duração do próprio agendamento; zero, negativa ou nula → `invalid_time`;
    - novo início nulo, não finito (`infinity`) ou não no futuro (sem tolerância) → `invalid_date`;
    - com a política ligada, dentro da janela gratuita antes do horário ATUAL → `reschedule_window_closed` (a remarcação não serve para fugir da taxa na janela);
    - choque de horário sob a MESMA trava consultiva do profissional que `brizu_mover_atendimento`, `hold_slot` e as reservas usam; hold ativo de OUTRA pessoa → `slot_taken` (o do próprio cliente não impede); bloqueio da loja ou do profissional → `blocked`; `appointments_no_overlap` como última barreira;
    - histórico em `appointment_status_history` (evento `horario`, origem `cliente`, de/para no detalhe).
  - ACL do corte (`reconciliar-acl-funcoes.sql`) com as 3 linhas destas funções; 002000 no pré-voo; o roteiro de concorrência em `SH_PERMITIDOS`.
- **Tela:** remarca pela função nova só com id e início; mensagens para prazo da política, loja somente leitura e encerrado/passado; falha de rede não trava os horários. O cancelamento falha fechado: o botão de confirmar só libera com a política carregada (erro ou resposta vazia mostram erro, nunca "sem cobrança").
- **Provas:**
  - `tests/sql/cliente-remarca-e-politica.sql`, com o papel e o JWT de cada um: o dono remarca e vê; outro cliente, cliente de outra loja e a dona são recusados; o cliente ligado só por `auth_user_id` remarca o dele; `anon` não executa; ocupado, bloqueado, passado (2 h, 30 s, agora), infinito, cancelado, já passado, hold alheio, duração zero, loja somente leitura e janela da política são recusados sem mudar nada; loja sem política mostra uma linha sem cobrança;
  - `tests/sql/cliente-remarca-concorrencia.sh` (duas conexões, padrão R15): a gerência movendo outro atendimento para o mesmo horário contra o cliente remarcando, nas duas ordens; a segunda espera e é recusada;
  - teste DOM `tests/dom/acoes-do-agendamento-cliente.test.tsx` (10 casos).
- **Quebras de propósito, todas derrubaram:** 16 no banco (dono, prazo, status, histórico, duração, somente leitura, hold alheio, hold próprio, passado, `auth_user_id`, infinito, tolerância de 1 min, prazo pulado, guarda do ator e EXECUTE da política) e 2 na tela (RPC antiga, botão sem a trava da política).
- **Auditorias, 5 rodadas.** Corrigidos:
  - r1: caso negativo da política com a política ligada; duração torta;
  - r2: tela do cancelamento falhando fechado;
  - r3: loja somente leitura, hold alheio (altos do Codex) e agendamento passado (alto do DeepSeek);
  - r4: `infinity` (alto do Codex), tolerância de 1 min, `FOUND` no prazo e `ends_at` nulo (defensivos: as colunas são NOT NULL), `try/finally` na tela.
  - Na r5, DeepSeek APROVADO e Codex sem crítico nem alto.
- **Não acatado, com evidência:**
  - "loja sem política bloqueia o cancelamento": a função devolve uma linha `cobra=false`; agora provado;
  - impasse no mesmo agendamento: `brizu_mover_atendimento` faz `FOR UPDATE` da linha e só depois a trava consultiva, a mesma ordem desta função.
- **Pendências:**
  - o banco não confere o expediente da loja na remarcação (a reserva pública também não);
  - a remarcação só trava a janela quando o horário atual já está nela (sair de fora da janela para mais longe é permitido);
  - MÉDIOS do Codex na r5, em `availability*` (área da agenda, fora deste lote): `getRescheduleAvailability` usa a duração atual do serviço e não a gravada no agendamento, e o motor de disponibilidade esconde o horário do hold do próprio cliente, que a RPC aceita;
  - a prova de concorrência não distingue a trava consultiva da restrição de exclusão.

## Aplicado — agendar, cancelar e remarcar pela Sofia só com o botão "Confirmar" (migração 20261124001990, 2026-12-03)

**Decisão do orquestrador:** o mesmo risco que a dona mandou fechar no WhatsApp (`confirmed=true` decidido pelo modelo, com o "sim" vindo do histórico do cliente) valia para agendar, cancelar e remarcar. Agora o modelo NUNCA executa essas ações; a mesma mecânica do botão do WhatsApp (001930).
- **Prévia (servidor):** as ferramentas `book_appointment`, `cancel_appointment` e `reschedule_appointment` (`src/routes/api/sofia/chat.ts`) só preparam. `src/lib/sofia-acao-agenda.server.ts` normaliza o pedido: no agendar, preço e duração do serviço CADASTRADO da loja (o fim é início + duração; o modelo não manda mais fim nem preço), profissional e cliente da loja, e no contexto de cliente o cliente é SEMPRE a própria conta; no cancelar e no remarcar, o atendimento tem de ser da loja (e do próprio cliente, no contexto de cliente), e o remarcar usa a duração do serviço do atendimento. `brizu_sofia_emitir_confirmacao_acao` grava em `private.sofia_confirmacoes_acao` (loja, pessoa, conversa, contexto, ação, pedido, hash, nonce, 10 min) e devolve o nonce. O contexto (`owner` = owner/admin/manager; `reception`; `customer` = `clients.auth_user_id`) e a conversa (da pessoa e da loja) são conferidos ao emitir e ao consumir (`brizu_sofia_contexto_da_acao_valido`).
- **Tela:** `src/components/sofia/previa-acao.tsx` mostra o resumo (serviço, profissional, cliente, quando, preço; no remarcar, de/para) com **"Confirmar"** e **"Cancelar"**; o clique manda só o nonce, com a loja e a conversa abertas, a `confirmarAcaoSofia` / `cancelarAcaoSofiaFn` (`src/lib/sofia-acao-agenda.functions.ts`, pessoa pelo token). Um cartão por nonce na conversa; prévia sem prazo ou vencida aparece sem botões; falha de rede volta os botões.
- **Desfecho gravado, sem repetição automática (ALTOs do Codex nas rodadas 1 e 3):** o desfecho definitivo de cada execução fica em `resultado` (`brizu_sofia_registrar_resultado_acao`, uma vez, só pelo dono). Clique repetido num nonce já executado mostra o resultado real (nada é refeito). Um nonce consumido NUNCA é executado de novo: sem desfecho há menos de 2 min -> `em_andamento`; há mais tempo (processo caiu, resposta da agenda perdida) -> `resultado_desconhecido`, e a tela pede para conferir na Agenda e, se não aparecer, pedir à Sofia de novo. A retomada automática das rodadas 1 e 2 saiu (rodada 3: repetir a partir do estado atual podia duplicar ou sobrescrever se o atendimento mudasse no meio). **Risco aceito para decisão:** a intenção não é retomada sozinha depois de uma queda entre o consumo e a agenda — o mesmo critério que o orquestrador aceitou no envio de WhatsApp (001930).
- **Remarcar (ALTO do Codex na rodada 1; combinado com a renovação):** `reschedule_appointment` só executa com `service_role`, então a Sofia não usa. A EQUIPE remarca por `brizu_mover_atendimento` (001940) com o token da própria pessoa: o banco confere o operador da loja (dona, admin, manager, reception), mantém a duração do atendimento, confere choque, bloqueio e loja somente leitura, é idempotente no mesmo horário e grava o histórico; os códigos viram o vocabulário da Sofia (`HORARIO_OCUPADO` -> `slot_taken`...). O CLIENTE remarca por `reschedule_appointment_authorized(_appointment_id, _starts_at)` (002000, sessão de renovação, afd00d3) com o token dele: o banco confere a posse e a política do cliente (`reschedule_window_closed`) e mantém a duração; `reschedule_appointment` entrou na lista de ferramentas do cliente. Cancelar usa `cancel_appointment`, que tem EXECUTE para `authenticated`.
- **Execução (servidor):** primeiro confere que a conversa é da pessoa e da loja (ninguém consulta loja alheia), depois o plano (`brizu_recurso_liberado`, agenda) ANTES de consumir; depois `brizu_sofia_consumir_confirmacao_acao` (trava consultiva conversa + hash, a mesma da emissão; `FOR UPDATE`; compara-e-troca de uso único) e só então executa o pedido GRAVADO: agendar pela equipe com `book_appointment_admin_authorized` (service_role, `_actor_id` = a pessoa da SESSÃO; a função confere o escopo do ator — combinado com a sessão dos feriados); agendar pelo cliente com `book_appointment_customer` e o token da própria pessoa (chave de idempotência `sofia-acao:<nonce>`); cancelar com `cancel_appointment` e remarcar (equipe) com `brizu_mover_atendimento`, ambos com o token da própria pessoa (o banco confere quem pode). A sincronização com a Agenda do Google segue como melhor esforço. Repetir uma ação já feita (novo nonce para o mesmo pedido) cai nas regras da agenda (horário ocupado = `slot_taken`; cancelamento repetido recusado).
- Tabela privada sem grant para `anon` e `authenticated`; seis funções com `search_path` fixo, só `service_role`; migração entre `BEGIN;` e `COMMIT;`. ACL do corte +12 linhas (nada removido), RPCs em `FUNCOES_NO_BANCO`, 001990 no pré-voo, `tests/sql/sofia-acao-concorrencia.sh` em `SH_PERMITIDOS`.
- **Provas:** `tests/sql/sofia-confirmacao-acao.sql` (ACL; cada contexto só para quem é; conversa alheia ou de outra loja; ação/contexto/pedido inválidos; reaproveitamento e nonce novo para outro pedido/ação/conversa; consumo de outro usuário/loja/conversa e nonce inventado sem consumir; reuso, vencido, pedido ou ação trocados no banco, papel perdido, cliente desvinculado, cancelado) — 11 de 12 mutações mortas (a viva é equivalente: a busca do hash antes da trava já filtra pela pessoa). `tests/sql/sofia-acao-concorrencia.sh`: N emissões do mesmo pedido = um nonce (o mutante sem a trava consultiva reprova), N consumos = um vence, emissão x consumo sem duas confirmações capazes. `tests/unit/sofia-acao-agenda.test.ts` (normalização; função de agenda certa por contexto com o ator da sessão; plano sem agenda não consome; recusas não executam) e `tests/dom/sofia-previa-acao.test.tsx`.
- **Preço e duração conferidos no clique (ALTO do Codex na rodada 4):** no agendar, antes de executar, o servidor relê o serviço da loja; se o preço ou a duração mudaram depois da prévia, nada é feito (`servico_mudou`) e a pessoa pede de novo.
- **Para decidir:** o cliente não tem a ferramenta de cancelar pela Sofia: `cancel_appointment` deixaria o cliente cancelar sem a política de cancelamento do cliente, que a sessão de renovação está fazendo (002000); ligar junto com ela; cancelar e remarcar também dependem do plano com agenda (a conferência do plano vale para as três ações).
- **Pendências:** a conversão de oportunidade de venda (PR-027) que o agendar pela Sofia disparava não roda mais no clique; a telemetria `book_appointment.telemetry` passa a registrar só a prévia (o resultado do clique fica em `private.sofia_confirmacoes_acao` e no atendimento).


## Aplicado — foto de perfil do profissional e do cliente (migração 20261124002010, 2026-12-07)

- **O que entrou:**
  - Profissional: "Meu perfil" envia, troca e remove a própria foto. A página pública e a gerência mostram a foto própria antes da `photo_url` da gerência (nada sobrescrito; o campo da gerência fica travado quando há foto própria).
  - Cliente: "Minha conta" tem foto opcional em bucket PRIVADO, lida só por URL assinada de 5 min e SÓ pelo próprio cliente; a equipe da loja vê as iniciais (decisão do orquestrador: o vínculo ficha-conta, `clients.auth_user_id`, pode ser forjado com o e-mail da vítima, e nenhum agendamento prova que foi feito pela própria conta).
  - Entrada só JPEG/PNG/WebP até 2 MB; o navegador reencoda para WebP 512×512 sem metadado; o servidor valida os bytes de forma estrita (RIFF real, só VP8/VP8L/VP8X/ALPH, sem EXIF/XMP/ICCP nem flag correspondente, 512×512, até 2 MB).
- **Banco:**
  - buckets `fotos-profissionais` (público) e `fotos-clientes` (privado), sem nenhuma política de escrita: só a server fn grava, como service role;
  - nome opaco: `<pasta>/<128 bits aleatórios>.webp`; pasta do cliente = id da conta (a política de leitura confere o dono por ela); pasta do profissional = uuid aleatório da conta (`profiles.foto_pasta_publica`), para a URL não mostrar o id da conta; cada troca grava arquivo novo e apaga o anterior;
  - `profiles.foto_*_em`, `foto_*_caminho`, `foto_reserva*`, `foto_pasta_publica`, protegidas por gatilho (INSERT e UPDATE) contra `authenticated`/`anon`;
  - reserva por usuário (`reservar/prorrogar/marcar/liberar_foto_de_perfil`, só service role, 60 s): envio, remoção e limpeza da exclusão em fila; a marca só grava com o token válido; com exclusão de conta em andamento (limpeza pendente registrada há menos de 15 min, `private.exclusao_de_conta_em_andamento`) reservar e marcar recusam, e registrar de novo renova o prazo, para uma reserva de 60 s não gravar foto nova durante a exclusão;
  - views `public_professionals` e `barber_catalog_profiles` ganham `foto_propria`; `fotos_proprias_dos_profissionais` para a gerência;
  - exclusão de conta: `excluir_conta_de_cliente` e `concluir_pedido_de_exclusao` ganham `_so_conferir` (mesmas regras, sem apagar). Ordem: confere, registra a limpeza em `private.limpeza_de_fotos_pendente` (sem FK, com pasta e caminhos), exclui a conta e SÓ DEPOIS apaga as fotos; conta mantida cancela o registro; gatilho `BEFORE DELETE` em `auth.users` registra a limpeza em qualquer exclusão; rotina `pg_cron` a cada 10 min (`brizu_agendar_limpeza_fotos_perfil`, hook `/api/public/hooks/limpeza-fotos-perfil` com `CRON_SECRET`) refaz o que ficou (fila por tentativas e idade; a limpeza logo após a exclusão filtra a conta no banco antes do limite), com alerta no log após 1 h ou 6 tentativas; `supabase/verificacoes/deploy-rotinas-agendadas.sql` passa a exigir a rotina ativa, com o MD5 do comando inteiro (a prova SQL confere o mesmo MD5 no job que a função agenda, e o unitário confere o portão; adulterar `net.http_post` ou `'Bearer '` mantendo os fragmentos bloqueia o deploy).
  - ACL do corte com as 12 rotinas (e a troca das assinaturas de `excluir_conta_de_cliente` e `concluir_pedido_de_exclusao`); 002010 no pré-voo.
- **Provas:**
  - `tests/sql/foto-de-perfil.sql`: dono, outro usuário, outra loja e anon nos dois buckets; equipe da loja com agendamento recente NÃO vê; gatilho no INSERT e no UPDATE; políticas PERMISSIVAS amplas simuladas em `storage.objects` (com controle num bucket à parte) não liberam leitura da foto do cliente nem escrita, alteração ou remoção nos buckets de foto; reserva (dupla, token errado, vencida, conta inexistente, recusada com exclusão em andamento e liberada depois de 15 min); limpeza (registro, baixa idempotente, sobrevivência à conta apagada, gatilho em `auth.users`, ordem da fila, 60 pendentes com a conta alvo depois do limite); `_so_conferir` sem apagar nada; views com e sem foto própria;
  - prova HTTP do Storage local (22/22): escrita direta recusada para dono, outro usuário e anon; leitura assinada só do dono; `upsert` do servidor não mexe em nome e telefone; 10 reservas simultâneas reais, só 1 vence;
  - unitários (87): validação do WebP (EXIF injetado e MIME mentindo recusados), ordem das operações, falhas parciais, reserva, exclusão com vínculo criado no meio, limpeza paginada (250 arquivos), baixa e alerta;
  - e2e no app (2/2, dentro da trava do banco): JPEG com EXIF/GPS enviado pela tela sai WebP só com VP8; troca apaga a URL antiga; gerência travada; página pública mostra a foto; exclusão da conta apaga as fotos; prints em desktop e 390 px;
  - e2e de contraste 60/60.
- **Decisões do orquestrador:** foto do cliente só para o próprio; D1 (reencode no navegador + validação estrita), D2 (só a server fn grava), D3 (duas fotos); nome opaco com pasta aleatória; fotos apagadas depois da exclusão confirmada, com limpeza pendente e rotina agendada.
- **Auditorias:** Codex (adversarial, várias rodadas) e DeepSeek (adversarial). Corrigidos, entre outros: ordem Storage/marca, compensação do upload, desvio do gatilho no INSERT, concorrência (reserva + marca condicional), vencimento da reserva, paginação e fichas antigas (pasta pública por conta), repetição durável (gatilho + rotina), baixa que falha contada, fila sem inanição, `_somente` antes do limite, rotina exigida na verificação do deploy com hash do comando, ficha ativa exigida, renovação da URL assinada, erro de `getUserById`, limite de trocas por hora, reserva vencendo durante a exclusão da conta, políticas RESTRICTIVE nos buckets de foto (escrita de authenticated/anon e leitura da foto do cliente por outro que não o dono recusadas mesmo com uma política ampla de outra origem), migração que falha se `storage.objects` estiver com RLS desligado (sem RLS as políticas ficariam inertes), views `public_professionals` recriadas com as mesmas opções da 000000 (`security_barrier`; a pública com `security_invoker=false`, exigidas pelo contrato da projeção pública), gatilho de `auth.users` que só registra limpeza de conta com algo a apagar (pasta pública ou caminho marcado: os roteiros de concorrência que apagam contas sem foto deixavam pendência; o gatilho trava a linha de `profiles` antes de decidir, porque sem isso a exclusão no meio da PRIMEIRA reserva saía sem limpeza — Codex, ALTO, reproduzido e fechado por `tests/sql/foto-exclusao-corrida.sh`, que roda no `test:db-local`), limpeza pós-exclusão com as duas pastas independentes (falha ao listar ou apagar a pública não adia a privada), conclusão da plataforma sem reserva só quando a conta responde 404 (como na autoexclusão).
- **Não acatado, com evidência:** "CREATE OR REPLACE VIEW não acrescenta coluna" (PG 17 acrescenta no fim; refeito a partir das views originais); "falta USAGE no schema private" (concedido na 000000); "user_id do pedido pode ser nulo" (é NOT NULL); Codex, MÉDIO, "exclusão travada por mais de 15 min deixa enviar foto que some com a conta" (a foto é da própria conta em exclusão, e apagá-la é o pedido da LGPD; se a exclusão for cancelada o registro sai e a foto fica; a server fn termina muito antes de 15 min). DeepSeek, MÉDIO, "erro de RPC na reserva vira pedido pendente de 15 dias": é o desfecho que a autoexclusão já adota para qualquer falha (pedido aberto para a equipe, dentro do prazo da LGPD, sem perda de dado); distinguir "tente de novo" fica para um ajuste de UX. DeepSeek, MÉDIOs da correção do CI: "migração editada no lugar" (a 002010 ainda não foi aplicada em nenhum ambiente fora do PC; a regra é concluir no PC antes da nuvem) e "item 13 depende do schema do Storage" (o `test:db-local` roda sempre num Supabase, também no CI). DeepSeek, MÉDIOs da prova de corrida: "contêiner fixo" (de propósito, como o próprio `test:db-local`; o CI renomeia o banco descartável para `brizu-supabase-db`) e "`--limpar` falha quando adia um id preso" (de propósito: a suíte precisa saber que a limpeza não terminou, como nos outros roteiros).
- **Pendências:**
  - DeepSeek, BAIXOs: teto global de 12/h no hook da limpeza contra 6/h da rotina (margem de 2x; um 429 adia a limpeza até 1 h, sem alerta); na tela de perfil, foto própria de profissional que não carrega não cai para "sem foto"; foto própria com caminho válido mas arquivo sumido não cai na `photo_url` da gerência (falta `onError` no `<img>`); em /admin/profissionais, se a lista de fotos próprias falhar, o campo de URL volta a ser editável sem efeito na vitrine; o item 1 da migração sobrescreve a configuração dos dois buckets (são novos, criados por ela).
  - Codex, MÉDIO, "caminho real do service_role sem teste versionado": FECHADO na correção do CI — `tests/sql/foto-de-perfil.sql` item 13 (as rotinas como `service_role`, com as permissões reais) e `scripts/provas/prova-foto-de-perfil-storage.mjs` (HTTP no Supabase local: escrita/leitura direta recusada, reserva concorrente, e o fluxo da server fn pela API — reserva, envio, marca, URL pública, remoção, liberação, trava da exclusão e exclusão real da conta com a limpeza registrada pelo gatilho). A prova de corrida da exclusão roda no `test:db-local` (`tests/sql/foto-exclusao-corrida.sh`). A prova HTTP roda à mão (`node scripts/provas/prova-foto-de-perfil-storage.mjs`): depende das APIs de Auth e Storage e das chaves do `.env.local`, que a suíte de banco não usa; a parte de banco dela (rotinas como `service_role`) está no item 13, que roda na suíte.
  - se a remoção do arquivo público antigo falhar depois da troca, ele fica órfão até a próxima troca, remoção ou exclusão;
  - a pasta pública é estável por conta: o mesmo profissional em duas lojas mostra a mesma pasta nas duas páginas;
  - arquivo novo de um envio cujo processo morre entre o upload e a marca só sai na próxima troca, remoção ou exclusão;
  - na remoção, o arquivo é apagado antes de desmarcar a foto: se a marca falhar, a ficha aponta para um arquivo que já não existe até a próxima troca (DeepSeek, BAIXO);
  - o unitário confere o MD5 escrito no portão e na prova SQL, mas não o recalcula a partir da migração (a prova SQL é quem confere o job real) (DeepSeek, BAIXO);
  - a vitrine pede `foto_propria` sem plano B: o código só pode subir depois da migração (DeepSeek, BAIXO);
  - autoexclusão com troca de foto aberta em outra aba cai em "pendente" em vez de pedir nova tentativa (DeepSeek, BAIXO);
  - lote futuro: foto do cliente para a equipe com consentimento explícito do cliente.

## Aplicado — compensação da Evolution só com o lease garantido (migração 20261124002060, 2026-12-07)

**Problema (ALTO do Codex no lote Evolution, adf6928):** quando conectar ou reconectar falhava, o servidor LIBERAVA o lease e só depois apagava a instância pelo nome. Nesse meio, uma geração "present" nova podia criar a instância com o mesmo nome, e o delete atrasado a apagava.
- **Banco:** `evolution_reservar_compensacao(_shop_id, _token, _generation, _instance_name, _lease_seconds DEFAULT 30)`, com SECURITY DEFINER e só `service_role`. Ela trava a linha do lease (`FOR UPDATE`) e autoriza o delete em dois casos:
  - (a) o lease ainda é da tentativa: mesmo token, mesma geração, mesmo `instance_name`, no prazo;
  - (b) um DELETE da loja já terminou: intenção "absent", sem lease vivo, loja sem vínculo e o MESMO nome que o DELETE apagou. Nesse caso a compensação toma um lease "absent" próprio, com geração +1.

  Nos dois casos o prazo do lease vira exatamente `now() + _lease_seconds` (de 15 a 60 s; NULL é recusado), mesmo que o claim tenha pedido 120 s. Fora desses casos a função devolve `pode_apagar=false`, com um motivo: `sem_operacao`, `lease_vencido`, `nome_diferente`, `outra_operacao_em_curso`, `nova_geracao_present` ou `vinculo_presente`. Para o caso (b) existir, `deleteEvolutionInstance` passou a finalizar o DELETE com o nome apagado (antes mandava `null`, e a operação ficava sem nome; achado do Codex na rodada 4).
- **Servidor** (`compensarComLease` em `src/lib/quest/whatsapp.server.ts`, usado ao conectar e no finalize do reconectar):
  - a ordem é: reserva (60 s) → log → delete → libera com o mesmo token e a geração devolvida;
  - sem autorização, não apaga nada e registra no log;
  - só delete bem-sucedido ou 404 encerram a compensação. Qualquer outra falha (recusa 4xx, tempo-limite, rede, 5xx) não prova que a instância saiu e NÃO solta o lease. Sob ele, renovado antes de cada passo no provedor, faz até 2 confirmações: instância ausente (404) é o delete aplicado, e o lease é liberado; instância viva repete o delete;
  - se perder o lease no meio, para sem apagar.
- **Rota de diagnóstico** (`/api/public/diag/evolution-webhook`, com chave de operador e limite de taxa; lógica em `src/lib/evolution-diag.server.ts`):
  - o GET não devolve os cabeçalhos gravados; mostra só `authHeaderPresent`;
  - o reset regrava por `conferirWebhookEvolution`, sob o lease e só para a loja vinculada;
  - os erros saem só como categoria.
- **Compartilhados:** ACL do corte +2 linhas, a RPC em `FUNCOES_NO_BANCO`, 002060 no pré-voo e o tipo em `src/integrations/supabase/types.ts`.
- **Provas:**
  - `tests/sql/evolution-compensacao-reserva.sql`, no banco em vigor. Cobre: entrada inválida (nome vazio, 61 s, NULL); token, geração ou nome alheios; teto com claim de 120 s; "present" recusado durante a compensação; lease vencido; geração "present" nova; DELETE pendente; DELETE de outro nome (`nome_diferente`, sem mexer na operação); caso (b) com o release; outra loja intacta; ACL;
  - regressão `evolution-release-comportamento.sql`;
  - `tests/unit/evolution-instance-self-heal.test.ts` (intercalações: geração nova, reserva indisponível, DELETE concluído do mesmo nome e de outro nome, tempo-limite seguido de 404, instância viva, recusa 401 seguida de 404, 400/401/403/408/409/422/429/502 em todas as tentativas, lease perdido antes e depois da consulta) e `tests/unit/evolution-diag.test.ts`.
- **Risco residual ACEITO (decisão do orquestrador, 2026-12-07):** se o provedor ficar sem resposta nas 3 tentativas (~75 s), o lease vence. O caso fica no `logger.error` "compensação sem resultado confirmado", com a loja, o nome e a geração. Se depois o provedor aplicar um DELETE que ficou na fila, ele apaga a instância de uma geração nova com o mesmo nome. O efeito é recuperável com um novo QR, e o Brizu está antes da produção.
- **Mantido:** a guarda aceita `session_user` postgres/supabase_admin. É o padrão do projeto em 19 funções, e são superusuários (MÉDIO do Codex).
- **Pendência obrigatória antes de qualquer produção (próximo lote):** compensação pendente persistente, com o claim recusando "present" enquanto estiver pendente e uma reconciliação que confirme a ausência no provedor antes de liberar.

## Aplicado — segundo fator (aal2) exigido no servidor e no banco para o super_admin (REQ-TOTP-05, migração 20261124002100, 2026-12-07)

- **O que muda para quem usa:** o super_admin só age como super_admin depois de completar o MFA (TOTP). Com só a senha (sessão `aal1`), as server functions da `/platform` respondem `mfa_required` (a tela pede o código) e o banco não reconhece o papel para essa sessão. Dono, membro e cliente não mudam. O servidor (`service_role`), as rotinas e as sessões diretas do banco não mudam.
- **Servidor:** a guarda central `src/lib/platform-auth.server.ts` recebe o contexto inteiro (`supabase`, `userId`, `claims`, este obrigatório no tipo). `assertSuperAdmin(context)` responde `Forbidden: super_admin only` sem o papel e `mfa_required` com o papel e sem `aal2` (o papel, nesse caso, é consultado pelo servidor só para escolher a mensagem). `isSuperAdmin(context)` trata super_admin sem `aal2` como não super_admin. As 63 chamadas usam o contexto; as conferências à mão de `has_role(..., 'super_admin')` nas server functions da Sofia, em `billing-override` e em `platform-users` passaram para a guarda; a revisão de recomendação da Sofia recebe as claims de quem revisa; as rotas `/api/admin/blog` (`assertPlatformAdmin`) também exigem `aal2`; a rota `/api/sofia/chat` só põe o super_admin no contexto `platform_admin` quando o `has_role` da própria sessão confirma (aal2), com 503 se ele falhar (liberado pelo orquestrador: só essa decisão no arquivo).
- **Banco (migração 20261124002100):** `has_role(_user_id, 'super_admin')` só vale para a própria sessão com a claim `aal = 'aal2'` (sem a claim também nega). Inventário do banco vigente: as 66 políticas que citam super_admin usam `has_role` ou `is_super_admin` (que delega para `has_role`) e ficam cobertas; nenhuma view cita super_admin; duas funções liam `user_roles` direto e passaram ao `has_role`: `dz23_can_manage_beauty_schedule` e `lock_appointment_actor_scope` (nesta, o papel de OUTRA pessoa passada como ator também deixa de contar para quem chama). Assinaturas e ACL inalteradas.
- **Provas:** `tests/sql/super-admin-exige-aal2.sql` (via `authenticator`, como o PostgREST: super_admin com `aal1` e sem a claim não lê nem grava `platform_settings`, não lê o modelo de WhatsApp de outra loja, não muda loja alheia; com `aal2` volta a valer; a dona com `aal1` segue lendo e mudando a própria loja e não vê a outra; o `service_role` segue vendo o papel; `authenticated` não executa `lock_appointment_actor_scope` com o ator de outra pessoa) — vermelho com o `has_role` antigo, verde com a 002100. `tests/unit/platform-auth-mfa.test.ts` (guarda; cobertura estática de toda server function dos módulos da `/platform`; revisão da Sofia). `scripts/provas/prova-mfa-plataforma.mjs` (HTTP no app e Supabase locais, com um super_admin temporário: `aal1` recusado na entrada `/_serverFn` real, completa o TOTP e com `aal2` é aceito; código errado não eleva; conta sem o papel com `aal2` é recusada).
- **Pendências:**
  - na rota da Sofia, o caso com `aal2` não pôde ser provado de ponta a ponta no PC: sem provedor de IA configurado, a rota cai com 500 depois da autorização (a prova HTTP marca "não provado", saída 3); a recusa com `aal1` (403) está provada;
  - `dz23_can_manage_beauty_schedule` só vale para lojas `salao`/`estetica`, que a constraint `shops_motor_brizu` hoje não permite criar: a troca para `has_role` não pôde ser exercitada por prova;
  - a prova HTTP roda à mão (depende das APIs de Auth e do app no ar).

## Aplicado — compensação pendente persistente da Evolution (migração 20261124002090, 2026-12-08)

**Problema:** fecha a pendência obrigatória da 20261124002060. Um DELETE enviado à Evolution sem resposta conclusiva podia ser aplicado depois pelo provedor e apagar a instância de uma geração nova com o mesmo nome. Fecha também o BAIXO do DeepSeek: instância possivelmente órfã que ficava só no log.
- **Banco:**
  - `private.evolution_compensacao_pendente` (loja + nome; sem acesso para `anon`, `authenticated` nem `service_role`, só pelas funções). A reserva autorizada grava a pendência na mesma transação, sob `FOR UPDATE` do lease e ANTES do delete no provedor;
  - `claim_evolution_instance_operation` recusa "present" enquanto houver pendência na loja (`compensation_pending`), mesmo sem lease vivo; "absent" e "disconnecting" seguem;
  - `evolution_compensacao_concluir`: só a dona do lease (token e geração) dá baixa, e solta o lease na mesma transação. Baixa imediata só quando o primeiro delete desta mesma compensação foi conclusivo (sucesso ou 404) e nada renovou a pendência; em qualquer outro caso só depois da QUARENTENA de 120 s desde o último delete autorizado (dentro dela, só solta o lease);
  - prazo de abandono (ALTO do DeepSeek na rodada 1: provedor recusando o delete para sempre, como chave revogada ou 401 persistente, prenderia a loja): 24 h depois da criação, a reconciliação PARA de apagar e, cumprida a quarentena desde o último delete, dá baixa (`_abandonar`, com `logger.error`). A trava é atômica no banco: vencido o prazo, `evolution_reservar_compensacao` não autoriza delete nenhum para o nome (`prazo_de_abandono`), nem para a reconciliação que cruza o limite no meio da consulta (ALTO do Codex na rodada 2);
  - o nome abandonado é APOSENTADO na mesma transação (`private.evolution_nome_aposentado`; ALTO do Codex na rodada 3: reusar o nome deixaria um DELETE antigo ainda em trânsito apagar a geração nova). A loja se desvincula dele (`whatsapp_instance_name` nulo, `disconnected`), o claim "present" o recusa (`instance_name_retired`), a reserva não autoriza delete dele (`nome_aposentado`) e a próxima conexão recebe um nome novo (`evolution_nome_instancia`: o base ou `base_r2`, `base_r3`...). A instância antiga pode ficar órfã no provedor (registrada em `logger.error`);
  - `evolution_compensacao_concluir` exige também o MESMO nome do lease (BAIXO do DeepSeek na rodada 3);
  - `evolution_compensacao_iniciar_reconciliacao`: lease próprio (geração nova, o nome pendente), recusado com operação viva; `evolution_compensacoes_pendentes(_limite)` para a rotina;
  - `evolution_reservar_compensacao` mudou em dois pontos: o caso (a) aceita o lease da própria tentativa vencido mas intocado (todo claim troca o token; antes desistia com `lease_vencido` e a instância ficava órfã) e o caso (c) novo: DELETE do mesmo nome em curso não apaga, mas grava a pendência (fecha o MÉDIO da corrida DELETE × criação em voo);
  - rotina pg_cron a cada 5 min (`brizu-evolution-compensacoes`) chamando `/api/public/hooks/evolution-compensacoes` com `Bearer CRON_SECRET`. Entra no portão OBRIGATÓRIO do deploy (`supabase/verificacoes/deploy-rotinas-agendadas.sql`: ativa, a cada 5 min, comando com o MD5 exato): sem os segredos na hora da migração, o deploy trava até alguém chamar `select public.brizu_agendar_reconciliar_evolution();` (ALTO do Codex na rodada 2).
- **Servidor** (`src/lib/quest/whatsapp.server.ts`):
  - `compensarComLease`: reserva (com uma nova tentativa se o banco não respondeu) → delete → `evolution_compensacao_concluir`. Sem resultado confirmado, solta o lease e a pendência fica (antes o lease ficava preso até vencer); lease perdido não solta nada;
  - claim "present" recusado com `compensation_pending` chama `reconciliarCompensacaoPendente` e tenta UMA vez de novo (se concluiu, ou se a rotina já tinha dado baixa);
  - `reconciliarCompensacaoPendente`: ausente = conclui (o banco exige a quarentena); viva = renova (registra o delete, a quarentena recomeça) e apaga de novo; sem resposta = solta o lease;
  - `reconciliarCompensacoesPendentes` (rotina): uma loja por vez, as mais antigas (por criação) primeiro, com orçamento de 60 s por rodada (as restantes ficam para a próxima); pendência com mais de 1 h vira `logger.error`; `truncado` quando a lista veio cheia ou o orçamento acabou (a rota só responde `ok` com a fila vazia de fato);
  - `createEvolutionInstance` pede o nome a `evolution_nome_instancia` (indisponível: usa o base e o claim barra se estiver aposentado); `refreshEvolutionQr` que esbarra em nome recém-aposentado devolve o estado atual (sem instância) para o dono conectar de novo.
  - reserva indisponível nas 2 tentativas: `logger.error` com loja, nome e geração. O nome é fixo por loja, então a próxima conexão adota a instância que ficou.
- **Rota** `src/routes/api/public/hooks/evolution-compensacoes.ts`: sem segredo, 503; só `Bearer CRON_SECRET` (o segredo puro dá 401), comparação em tempo constante, limite de taxa.
- **Compartilhados:** a rotina no portão de deploy, 002090 no pré-voo, as 3 RPCs em `FUNCOES_NO_BANCO`, os tipos em `types.ts`, a ACL do corte (+ as linhas das funções novas; claim e reserva mantêm a ACL) e a rota em `routeTree.gen.ts` (regerado pelo gerador do projeto).
- **Provas:**
  - `tests/sql/evolution-compensacao-pendente.sql` no banco em vigor: pendência gravada antes do delete; conclusão alheia (token, geração); "present" recusado sem lease vivo; baixa imediata; renovação e quarentena (só solta o lease); reconciliação (geração nova, recusada com operação viva, token antigo sem efeito, contagem de tentativas, renovação recomeçando a quarentena, baixa depois dela); prazo de abandono (antes de 24 h não dá baixa; depois, só com a quarentena) e o nome aposentado (loja desvinculada, "present" e reserva recusados, nome novo pulando os aposentados); conclusão com nome alheio sem efeito; pendência de outra geração (processo morto depois da reserva) não conclui já; caso (c) e DELETE de outro nome; lista da rotina; entradas inválidas; outra loja intacta; ACL das funções e da tabela;
  - `tests/sql/evolution-compensacao-reserva.sql` ajustada (lease vencido e intocado agora autoriza) e a regressão `evolution-release-comportamento.sql`;
  - concorrência real com duas sessões (reserva segurando a trava × claim "present"; duas reconciliações ao mesmo tempo; reserva × finalize do DELETE nas duas ordens) e quebras de propósito: 19 mutações nas funções, todas mortas pela prova, e a mutação do claim morta também pela concorrência;
  - `tests/unit/evolution-instance-self-heal.test.ts` (quarentena, baixa, instância viva, primeiro delete conclusivo, caso (c), rotina com alerta, reserva indisponível em 1 e 2 tentativas) e `tests/unit/evolution-compensacoes-rota.test.ts`.
- **Risco remanescente:** um provedor que guarde um DELETE por mais de 2 min (a quarentena) depois de a instância já constar como ausente. O efeito continua recuperável com novo QR.

## Aplicado — índice das comandas fechadas para Pagamentos (PLANO-BRIZU 2.3h, 2026-12-08)

**Problema:** Pagamentos por método (`/admin/financeiro/cartoes`) passou a ler as comandas fechadas do período por cursor `(closed_at, id)`, em páginas de 1000 (c33bd10). O banco só tinha `idx_comandas_shop_status (shop_id, status)`. Com isso, cada página lia todas as comandas fechadas da loja e as ordenava de novo, até 101 páginas. Era o ALTO do Codex no lote 2.3c/d/e.
- **Índice:** `comandas_loja_fechadas_cursor_idx ON public.comandas (shop_id, closed_at, id) WHERE status = 'closed'`, parcial, porque a tela só lê comandas fechadas.
- **Fora das migrações, pelo padrão do projeto** (decisão do orquestrador em 2026-12-01, a mesma do índice da agenda):
  - o índice fica em `docs/deploy/indices-pos-deploy.sql`, com `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, rodado só pelo psql, fora de transação e sem `-1`;
  - motivo: em produção a tabela de comandas já tem dados, e um `CREATE INDEX` comum, dentro da transação da migração, bloquearia as gravações do caixa durante a construção;
  - nenhum número de migração foi usado; o 20261124002120 continua livre.
- **Pós-voo:** o passo 2 de `docs/deploy/pos-voo-migracoes.sql` e a trava 2b conferem os dois índices: se existem, se estão na tabela certa, se a definição é a esperada e se estão válidos e prontos (`indisvalid`, `indisready`). Faltando linha ou índice inválido, é BLOQUEADOR.
- **Tela** (`financeiro.cartoes.tsx`): a partir da 2ª página, a consulta soma `closed_at >= cursor`. É isso que permite ao índice começar a página no cursor; o `or` só remove os empates do mesmo instante já lidos.
- **Provas:**
  - `tests/sql/comandas-indice-cursor.sql`, com 60.000 comandas fechadas numa loja (empates de 30 em 30 no mesmo segundo), 20.000 abertas nela e 20.000 fechadas em outra loja. Exige que a 1ª página e uma página com cursor no meio usem o índice, sem nó Sort, com `closed_at >=` no Index Cond e no máximo 30 linhas descartadas; o cursor percorre as 60.000 sem repetir nem pular. Roda numa transação e desfaz tudo;
  - 2 quebras de propósito, mortas pela prova: sem o índice, e com a página do cursor sem o `closed_at >=`;
  - o arquivo pós-deploy rodou de verdade no banco local (CONCURRENTLY), e a trava do pós-voo deu ok;
  - `tests/dom/financeiro-cartoes-erro.test.tsx` exige o `closed_at >=` do cursor junto com o `or`.

## Aplicado — gatilhos de cadastro em auth.users e ligação da ficha por prova do canal (migração 20261124002020, 2026-12-08)

Problema: a consolidada perdeu os gatilhos de `auth.users` (`on_auth_user_created`, `dz23_identity_verified`), porque o dump do schema `public` não os leva. A conta nova nascia sem `profiles`, sem `user_roles` e sem ligação ao cliente.

Arquivos:
- `supabase/migrations/20261124002020_brizu_gatilhos_de_cadastro.sql`;
- `tests/sql/cadastro-gatilhos-auth.sql` e `tests/sql/cadastro-marca-concorrencia.sh`;
- `scripts/verificar-cadastro-gotrue.mjs`;
- as linhas desta migração em `supabase/verificacoes/deploy-rotinas-agendadas.sql`, `docs/deploy/pre-voo-migracoes.sql`, `scripts/cutover/reconciliar-acl-funcoes.sql` e `scripts/test-db-local.mjs` (o roteiro de concorrência entra na lista dos `.sh` permitidos).

Regras:

- **Perfil e papéis.** `profiles` vem com nome, telefone e avatar saneados. Os papéis são fixos, `user` e `customer`. Papel e loja nunca vêm do metadado de quem se cadastra.
- **Prova de posse do canal.** A conta liga a ficha por canal, e só com prova de posse dele (`private.brizu_cadastro_canal_provado`):
  - e-mail: OAuth Google/Apple, ou `confirmation_sent_at`;
  - telefone: `confirmation_sent_at` sem e-mail, ou `phone_change_sent_at`.
  - A confirmação automática do GoTrue não prova nada e não liga.
- **"Requer prova nova".** Fica marcada assim, sem ligar, a conta com senha e a troca de e-mail ou de telefone sem código. Isso espera o lote futuro "vincular minha ficha".
- **Ficha em conflito.** Se um canal da ficha pertence a outra conta confirmada, a ficha não liga. Isso vale também quando a outra conta tem senha ou é de SSO corporativo: a conta SSO nunca recebe a ficha, mas conta como dona do canal (r17).
- **Quem gravou a ficha (decisão B do orquestrador).** O gatilho `zz_brizu_ficha_liga_conta` só liga quando quem grava a ficha é o próprio titular logado (`auth.uid()` = a conta achada).
  - A ficha gravada por anon ou pela equipe da loja não liga.
  - A rotina também não liga essas fichas: `ligar_canal(..., _ate)` só liga fichas criadas até o momento da prova.
- **Fila e rotina.** A fila `private.brizu_cadastro_ligacao_pendente` é tratada pela rotina pg_cron `brizu-religar-cadastros` (`*/10 * * * *`).
  - Uma falha transitória (55P03, 40001, 40P01) não gasta tentativa, nem na rotina nem no gatilho da ficha.
- **Ordem das travas (r17, decisão do orquestrador).** A ligação trava na mesma ordem da confirmação do Auth: primeiro a conta em `auth.users` (FOR SHARE), depois a trava consultiva, por último a linha da pendência.
  - Assim a rotina nunca segura a pendência enquanto espera a conta, e o impasse com a marca "requer prova nova" some na origem.
  - Caminho que ficou: ordem alinhada, com a nova tentativa da marca como seguro extra.
- **Nova tentativa da marca.** A marca "requer prova nova" é a barreira contra ligar depois de uma troca, então nunca é engolida.
  - Se cair em impasse (40P01), trava esgotada (55P03) ou erro de serialização (40001), tenta de novo, até 10 vezes, num subbloco próprio e com espera crescente (cerca de 4,5 s no total).
  - Qualquer outro erro, ou as 10 tentativas esgotadas, derruba a confirmação (falha fechado).
- **Impasse que ainda pode acontecer.** A ficha nova e a confirmação podem se travar uma à outra, porque `ficha_decidir` pega a trava consultiva antes da conta. Isso não derruba nada: os dois lados caem no próprio bloco de exceção e viram pendência.
- **Conflito com confirmação concorrente (r19, ALTO do Codex não acatado com aval).**
  - Se a conta B confirma o telefone entre a checagem de conflito e a ligação da ficha a A, o resultado equivale à ordem serial "ficha ligada a A, depois B confirma", que a regra aceita: a ficha já tem dono e não é candidata para B.
  - Travar as contas de terceiros que possam ser donas do e-mail ou do telefone da ficha está fora do desenho: seria uma trava ampla, por valor, em `auth.users`, para um risco que não muda o resultado.
  - A checagem de conflito e a ligação rodam na mesma transação (o gatilho BEFORE da ficha, e cada chamada de `ligar_canal`).
- **SSO nunca é alvo (r18).** Isso vale em todos os caminhos: cadastro, ligação, `ligar_canal` e retroativo, qualquer que seja o provedor no metadado.
- **Marca sem valor anterior (r19, CRÍTICO do Codex não acatado com aval).**
  - A marca grava `desistiu_em`. A rotina só pega pendências com `desistiu_em IS NULL`, e a ligação sai antes do teste de valor quando a pendência está desistida.
  - A prova cobre a troca sem pendência anterior com a rotina rodando depois.
  - A quebra que deixa a pendência viva derruba a prova.
- **Desempenho (MÉDIO do DeepSeek).** `ligar_canal` casa as fichas por `lower(btrim(email))` e pela forma nacional do telefone, sem índice de expressão, e a varredura se repete (ambíguos e candidatos). Isso roda no cadastro OAuth, na confirmação e na rotina. Fica para um lote próprio: índices de expressão ou colunas normalizadas em `public.clients`.
- **Permissões.** Sai o EXECUTE de `link_clients_to_auth_user(uuid,text,text)` para `service_role`; não há chamadores.

`is_sso_user`:
- `true` é só da conta de SSO corporativo (SAML), que pode repetir e-mail.
- O OAuth (Google, Apple) grava `is_sso_user = false`, então o filtro `is_sso_user = false` não exclui o OAuth.
- Evidência:
  - o comentário da coluna no Auth: "true when the account comes from SSO";
  - a prova cria a conta Google como o GoTrue grava (identidade em `auth.identities`): ela tem `is_sso_user = false` e a ficha liga. A conta SSO não liga.

Deploy:
- O retroativo trava `public.user_roles` (SHARE ROW EXCLUSIVE) e as contas candidatas (FOR KEY SHARE).
- Um cadastro concorrente não entra no ciclo.
- O único ciclo possível é com a exclusão concorrente de uma conta sem papel durante o deploy. O efeito é 40P01 em uma das duas.
- A DDL da migração também pode cair em 40P01 com tráfego concorrente (as rotinas do pg_cron, por exemplo). Isso aconteceu no banco local e foi resolvido rodando de novo.
- A migração é idempotente e pode ser rodada de novo. A rodada final aplicou a migração duas vezes seguidas sobre o banco já migrado.

Provas:
- Prova SQL limpa, rodada duas vezes.
- Cadastro real pelo GoTrue local, exigindo a conta confirmada.
- Prova de concorrência com duas sessões reais. Passou 11 vezes seguidas nas rodadas r18 e r19.
  - Cenário 1: um detentor na ordem antiga e uma troca de e-mail que cai em impasse na marca. A troca passa, a marca fica gravada e o log mostra a nova tentativa.
  - Cenário 2: a ligação da rotina contra a troca. A pendência fica livre enquanto a ligação espera a conta.
- Quebras de propósito:
  - 78 na prova SQL, todas derrubam a prova (inclusive a que deixa a marca sem `desistiu_em`);
  - 2 na prova de concorrência (sem a nova tentativa; ordem antiga das travas), as duas derrubam a prova.
- Auditorias: Codex adversarial e DeepSeek. As notas estão em `DZ23-Memoria/60-auditorias`.

Ficam (MÉDIO/BAIXO, documentados no handoff):
- A equipe que troca o e-mail de uma ficha para o próprio liga a ficha a si. Equivale à ficha do próprio titular, permitida pela decisão B.
- O retroativo dá `user`/`customer` às contas sem papel.
- O retroativo segura a trava de `user_roles` até o COMMIT da migração. Medir o volume de `auth.users` antes do deploy.
- O marcador "requer prova nova" não tem expurgo.
- O telefone do perfil pode ficar fora da forma nacional.
- O telefone de ficha com 0 de tronco não casa com a conta.

## Aplicado — prova de envio tira a barreira de senha da ligação conta-cliente (migração 20261124002130, 2026-12-08)

**Problema (achado na prova real do GoTrue, `scripts/verificar-cadastro-gotrue.mjs --telefone`):** o GoTrue grava uma senha aleatória em toda conta criada por código (`/otp` de telefone). A regra da opção A da 002020 ("conta com senha não liga sozinha") barrava justamente quem provou o canal: a conta do `/otp` confirmada pelo código ficava "requer prova nova: conta com senha" e a ficha nunca ligava. A suíte SQL não pegava, porque grava `encrypted_password` vazio direto em `auth.users`.

**Decisão do orquestrador (opção 1, 2026-12-08):** a senha não é barreira quando há PROVA DE ENVIO, porque a posse do canal foi provada.
- **Prova de envio** = o Auth mandou um código/link para AQUELE e-mail/telefone e ele foi confirmado: na transição da confirmação, com o carimbo de envio (`confirmation_sent_at` no cadastro, `phone_change_sent_at` na troca de telefone) preenchido e **anterior** à confirmação. O gatilho `dz23_identity_verified` grava a prova em `private.brizu_cadastro_prova_canal` (conta, canal, valor provado, quando).
- Com prova para o valor ATUAL do canal, a senha não barra: gatilho de confirmação, rotina `brizu-religar-cadastros` e gatilho da ficha (`zz_brizu_ficha_liga_conta`) ligam.
- O gatilho da ficha passa a exigir a prova GRAVADA (ou, no e-mail, OAuth da lista sem senha); o carimbo de envio sozinho não basta mais (achado ALTO do Codex: uma conta confirmada automaticamente que recebesse um reenvio ligaria pela ficha). A ordem de travas da ficha passa a ser a mesma da ligação: conta (FOR SHARE), depois a consultiva.
- O motivo da marca "requer prova nova" fica numa coluna própria (`marca`), que os handlers de falha transitória não sobrescrevem (achado MÉDIO do DeepSeek: a marca de troca se perdia quando o texto do erro era reescrito).
- **Confirmação automática não é prova** (carimbo nulo, ou carimbo posterior à confirmação, como um reenvio depois): nada é gravado e vale a regra de antes (sem senha e com carimbo, liga; com senha, "requer prova nova").
- Troca de e-mail/telefone sem código continua "requer prova nova"; a prova antiga não vale para o valor novo (o valor gravado não bate). O carimbo do CADASTRO não prova o valor depois de uma troca (troca em duas etapas); só o código da troca de telefone supera a marca de troca.
- Uma prova nova apaga a marca "requer prova nova" do mesmo canal (a marca pedia exatamente isso). No e-mail, depois de uma troca, não há prova nova automática: o link da troca vai para o e-mail novo e qualquer um que o abre confirma, então a troca de e-mail nunca liga sozinha (decisão da 20261124002020); essas contas seguem pelo "vincular minha ficha".
- *Provas retroativas:* a tabela de provas nasce vazia e a rotina passou a exigir a evidência gravada; para não descartar as pendências de antes, a migração grava (`private.brizu_cadastro_provas_retroativas()`) a prova das contas SEM senha confirmadas depois do envio, sem marca de troca, sem troca de canal registrada ou pendente (`email_change`/`phone_change` e seus carimbos) e sem SSO — exatamente o que a 20261124002020 já ligava. Limite: o Auth não guarda o valor que recebeu o envio; uma troca feita direto pelo painel/admin numa conta ainda não confirmada não deixa rastro (pendência no PLANO-BRIZU, R19). Conta com senha não ganha prova retroativa (exigiria o desarme, e a confirmação já passou).
- SSO corporativo continua nunca sendo alvo (nem ganha prova).

**Ataque de pré-sequestro e mitigação (decisão do orquestrador, m2).**
- *Ataque:* alguém cria a conta com o e-mail/telefone de outra pessoa e uma senha própria (com confirmação automática, até uma sessão aberta); a dona do canal depois entra por código/link (o GoTrue reaproveita a conta não confirmada) e confirma; a prova de envio liga as fichas dela a uma conta cuja senha o atacante conhece. Pelo banco não dá para distinguir a senha gerada pelo GoTrue (`/otp`, link mágico) da escolhida pela pessoa.
- *Só no cadastro (decisão do orquestrador, rodada 4):* o desarme roda só na PRIMEIRA confirmação da conta (link do cadastro por e-mail, código do cadastro por telefone). A troca de telefone com código grava a prova e liga SEM desarme: na troca, quem digita o código é o próprio titular da sessão (não há pré-sequestro), e o desarme ali ajudaria a tomada de conta — quem tivesse só uma sessão roubada trocaria o telefone para um número seu e, com isso, apagaria a senha, o MFA e os vínculos do dono (achado ALTO do DeepSeek).
- *Mitigação:* na MESMA transação em que a prova de envio do cadastro é gravada numa conta com senha (`private.brizu_cadastro_provar` → `private.brizu_cadastro_desarmar_conta`), a senha vira `''` e caem TODAS as sessões (`auth.sessions`) e refresh tokens (`auth.refresh_tokens`, inclusive os sem sessão) que existem no momento — o gatilho roda dentro do UPDATE de confirmação, e o `/verify` só cria a sessão nova depois, então ela continua valendo (sem filtro por horário: um carimbo igual ao da confirmação escaparia de um "<", achado do Codex). Caem também os fatores MFA (`auth.mfa_factors`) e as identidades vinculadas de OAuth/SSO (`auth.identities` fora de `email`/`phone`), que o atacante poderia ter posto com a sessão anterior. Sem prova de envio (confirmação automática), nada é desarmado.
- *Falha fechada:* o desarme roda num subbloco com espera curta por trava; se falhar (privilégio no schema `auth`, trava, impasse), a prova é desfeita, o canal fica "requer prova nova" (marca `desarme falhou`) e NADA liga — a confirmação do Auth segue normalmente. **Deploy:** conferir que o dono das funções (`postgres`) pode UPDATE em `auth.users` e DELETE em `auth.sessions`, `auth.refresh_tokens`, `auth.mfa_factors` e `auth.identities` no projeto hospedado; sem isso, toda conta com senha cai em "desarme falhou" (sem risco, mas sem ligação).
- *Custo para quem tinha senha legítima* (inclusive o cadastro COMUM por e-mail e senha confirmado pelo link, com a confirmação automática desligada como na produção; também quem cadastrou com senha e confirmou o telefone pelo código; quem troca o telefone com código não é afetado): perde a senha, as outras sessões abertas (outros aparelhos saem), os fatores MFA e os vínculos de Google/Apple (que voltam no próximo login social pelo mesmo e-mail verificado). O app avisa no layout da área logada: "Por segurança, sua senha foi redefinida; crie uma nova em Minha conta", com o link para `/reset-password` (`public.aviso_senha_redefinida(_marcar_visto)`, só `authenticated`, só a própria conta). O aviso vale até a pessoa fechá-lo ou criar outra senha; ler não consome (a leitura dupla do StrictMode não some com ele), fechar marca como visto. Quem entrou por código numa conta criada por código também vê o aviso (a senha aleatória do GoTrue também é apagada; o banco não distingue as duas), por isso ele termina com "Se você sempre entrou por código, não precisa fazer nada." (acréscimo ao texto do orquestrador, achado do DeepSeek). `/reset-password` cria a senha nova com a sessão atual (`updateUser`).
- *Falha do desarme, depois de corrigida a causa:* a pendência "desarme falhou" guarda o valor provado; a rotina `brizu-religar-cadastros` chama `private.brizu_cadastro_reprocessar_desarme()` a cada rodada (e o dono pode chamá-la à mão, como postgres), que refaz prova, desarme e ligação de cada conta cujo valor ainda é o atual; uma falha passageira (trava de 3 s esgotada num lote de confirmações) se resolve sozinha na rodada seguinte. Se o valor já não é o atual (troca, conta apagada), a pendência é apagada, para não bloquear o canal. A falha guarda o instante e a marca (md5 do hash) da senha que havia: o reprocesso só liga fichas que já existiam no instante da falha (a ligação vai pelo caminho da rotina, com a pendência reaberta com esse instante; as fichas criadas depois só ligam pelo gatilho da ficha), e, se a senha mudou depois da falha, não a apaga nem liga — fica "requer prova nova: senha mudou depois da falha do desarme", para reconciliação (achados HIGH do Codex, rodada final). O pré-voo (`docs/deploy/pre-voo-migracoes.sql`, passo 6) confere os privilégios do postgres no schema `auth` antes do deploy: linha com `tem = false` é BLOQUEADOR.
- *Rotina:* toda ligação pela rotina `brizu-religar-cadastros` exige a evidência gravada do valor atual (prova de envio ou, no e-mail, OAuth da lista sem senha), com ou sem senha; pendência sem evidência cai para "requer prova nova: sem prova gravada" (achado ALTO do Codex).
- *Decisões do orquestrador sobre os dois ALTOs da rodada 3 do Codex (2026-12-08):*
  - **JWT já emitido** (opção a): JWT de 600 s em produção (`GOTRUE_JWT_EXP=600`), documentado em `docs/deploy/coolify-variaveis.md` (seção 5) e no roteiro (etapa 0.6). A revogação imediata por `session_id` (hook pre-request do PostgREST; não cobre o Realtime) é o item R18 do PLANO-BRIZU, com prova de desempenho.
  - **Confirmação automática** (opção a): pré-checagem obrigatória no deploy, `scripts/deploy/conferir-auth.mjs` (lê `GET /auth/v1/settings` com a chave pública; saída 1 = BLOQUEADOR se `mailer_autoconfirm` ou `phone_autoconfirm` for true), etapa 0.6 do roteiro e linha no resumo dos bloqueadores; teste `tests/unit/conferir-auth-deploy.test.ts`. Fica MANUAL, como as outras pré-checagens (rodada 4; não há pipeline de deploy ainda): a trava automática no pipeline, quando ele existir, é item do PLANO-BRIZU junto da R18.
  - **DECISÃO DA DONA (pré-requisito de lançamento):** com a confirmação automática desligada em produção, o cadastro por e-mail e por telefone só funciona com um provedor de e-mail (SMTP) e de SMS configurado no Supabase Auth. Ainda não há credencial; falta escolher os provedores (registrado no PLANO-BRIZU).
- *Limitações registradas (achados do DeepSeek):* (1) o token de acesso (JWT) já emitido ao atacante continua aceito pelas APIs que só conferem a assinatura (PostgREST, Realtime) até expirar (`JWT_EXPIRY`); os endpoints do GoTrue já o recusam. (2) Se a confirmação automática estiver ligada, o atacante cria a conta JÁ confirmada; a vítima que depois entra por código faz login, não confirmação: não há prova de envio, nada liga e nada é desarmado, mas ela passa a usar uma conta cuja senha o atacante conhece. A defesa é a confirmação automática DESLIGADA em produção (e-mail e SMS) — item do roteiro de deploy.
- Achado à parte, fora deste lote: o login por código do WhatsApp (`src/lib/auth-otp.functions.ts`) cria a conta pelo admin já confirmada (`email_confirm: true`), sem envio pelo Auth; essas contas nunca têm prova de envio e não ligam fichas pelo cadastro (seguem pelo "vincular minha ficha").

**Provas:**
- `tests/sql/cadastro-prova-de-envio.sql`: com senha + prova liga (e a ficha criada depois pelo titular liga), apaga a senha e derruba tudo que existia na confirmação (sessão antiga, sessão com o mesmo carimbo, refresh token órfão, fator MFA, identidade Google; a identidade de telefone fica) e a sessão criada depois fica; o aviso vale até ser fechado e é só da própria conta; desarme que falha deixa a confirmação seguir sem ligar nada (marca `desarme falhou`, valor guardado) e a própria rotina, com a causa corrigida, liga e desarma, sem ligar a ficha criada depois da falha, sem apagar a senha trocada depois da falha (que fica para reconciliação) e apagando a pendência de conta cujo valor deixou de ser o atual; as provas retroativas só vão para contas sem senha confirmadas depois do envio (com senha, confirmação automática, envio depois, marca de troca e SSO ficam de fora) e são idempotentes; o cadastro comum por e-mail com senha confirmado pelo link liga e desarma; a rotina não liga pendência sem prova gravada, nem em conta sem senha; com senha + confirmação automática não liga nem desarma, nem com reenvio depois; conta sem senha confirmada automaticamente com reenvio não liga pela ficha; carimbo posterior à confirmação não é prova; troca sem código não liga e a prova antiga não vale para o número novo; troca em duas etapas não liga, mesmo com o texto do erro reescrito por uma falha transitória; a prova da troca supera a marca e a troca NÃO desarma (senha, sessão, refresh token, MFA e vínculo Google do titular ficam); a rotina liga conta com senha que tem prova do valor atual; SSO nunca liga; ninguém além do dono executa as funções novas nem lê a tabela de provas; o aviso é só de `authenticated`.
- `tests/dom/aviso-senha-redefinida.test.tsx`: o aviso aparece com o texto, o link e a frase para quem entrou por código quando o banco responde true (a leitura vai sem marcar), fechar esconde e marca como visto, montar duas vezes não o consome, e não aparece com false ou erro.
- `tests/sql/cadastro-gatilhos-auth.sql`: os casos s1/s2 (conta com senha + link/código) passaram a ligar; as contas das fichas que devem ligar agora confirmam por UPDATE (como o Auth faz), para a prova ser gravada.
- GoTrue real (local, sob `flock /tmp/brizu-ci.lock`): `node scripts/verificar-cadastro-gotrue.mjs --telefone --override <override.yml fora do repositório> --caixa <pasta>`, com a caixa SMTP local `scripts/caixa-smtp-local.mjs` num contêiner temporário na rede do Supabase com o nome `supabase-mail`. O override desliga `GOTRUE_SMS_AUTOCONFIRM` e `GOTRUE_MAILER_AUTOCONFIRM` e fixa `GOTRUE_SMS_TEST_OTP` (5511900002021:202021, 5511900002022:202022, 5511900002023:202023) com provedor twilio de valores FALSOS (para os números de teste o GoTrue não o chama), e zera `GOTRUE_SMTP_USER`/`GOTRUE_SMTP_PASS` (a caixa local não tem TLS e o GoTrue recusa AUTH sem TLS fora de localhost: "unencrypted connection"). Resultado (2026-12-08, janela de 130 s): todas as fases passaram, e o GoTrue grava senha aleatória também na conta criada pelo link mágico (`/otp` de e-mail) — como no `/otp` de telefone, por isso a prova de envio, e não a ausência de senha, é o critério. O auth volta à configuração do compose no fim, e o script confere (o roteiro de fora também confere o hash do contêiner contra o compose e volta à força se divergir). A fase (c) prova o desarme do cadastro no GoTrue real: cadastro por telefone com senha confirmado pelo código liga, a senha do cadastro deixa de entrar e a sessão e o refresh token do `/verify` valem (com a confirmação automática desligada, uma conta não confirmada não tem sessão; a queda das sessões, refresh tokens, MFA e identidades anteriores é coberta pela suíte SQL). A fase (h) prova que a TROCA não desarma: conta com senha e sessão abertas antes troca o telefone com código, liga, e a senha, o refresh token e a sessão anteriores continuam valendo, assim como a do `/verify`.

## Aplicado — R19: corte da ligação por carimbo do banco e entrada por código que libera a conta antiga (migração 20261124002150, 2026-12-08)

**Por quê (itens de código da R19, aval do orquestrador):** três buracos sobraram da 20261124002130.

**1. O corte "só fichas criadas até a prova" usava um campo que quem cria a ficha controla.** A rotina `brizu-religar-cadastros` e o reprocesso do desarme ligam só fichas criadas até o instante da pendência ou da falha (`private.brizu_cadastro_ligar_canal`, `_ate`). A comparação era com `public.clients.created_at`, que quem cria a ficha pode mandar e depois mudar: uma ficha retrodatada passava no corte (MEDIUM do Codex, confirmação final da 002130; valia também para a 002020).
- Agora o banco carimba cada ficha no INSERT (`private.brizu_ficha_criada`, gatilho `brizu_ficha_carimbo`, horário da transação, o mesmo relógio do `now()` que marca a pendência e a falha), numa tabela privada que a API não lê nem escreve; mudar o `created_at` depois não mexe no carimbo.
- As fichas que já existiam ganham o carimbo do `created_at` (nunca depois de agora): é o dado que há, e é o que o corte já usava para as pendências antigas.
- Ficha SEM carimbo não passa no corte (falha fechada, achado do Codex): toda ficha de antes da migração ganha o carimbo nela e toda ficha nova ganha pelo gatilho; só uma gravação com os gatilhos desligados (importação por superusuário; a API não consegue) fica sem ele, e essa ficha não liga pela rotina — liga pelo gatilho da ficha ou por uma prova nova da conta, que não têm corte. Uma restauração de backup traz junto a tabela do carimbo.

**2. Contas criadas por código antes da 002130 não tinham caminho para ligar.** O GoTrue grava senha aleatória no `/otp`; essas contas ficaram "requer prova nova: conta com senha" (ou sem prova gravada) e nada as liberava.
- Fato do GoTrue (sondagem local, 2026-12-08): numa conta de telefone já confirmada, cada entrada por código faz o `/otp` gravar `confirmation_sent_at` e o código, e o `/verify` regravar `phone_confirmed_at` e apagar o código no MESMO UPDATE. Isso só acontece com o código enviado para aquele número: é prova de envio, e o gatilho `dz23_identity_verified` já dispara nele.
- Agora, se a conta ainda não tem prova do número atual, a entrada por código grava a prova com o mesmo tratamento do cadastro — conta com senha é desarmada (quem digita o código é o dono do número, não o titular de uma sessão), o aviso aparece — e a ligação segue. Uma vez só: depois há prova, e as entradas seguintes não mexem em nada.
- Exige: mesmo número; conta sem e-mail (em conta com e-mail o `confirmation_sent_at` é do link do e-mail); código enviado DEPOIS da última confirmação e consumido no mesmo UPDATE (uma confirmação regravada pelo painel, sem código, não vale), e o UPDATE feito pela conexão do próprio GoTrue (`session_user = 'supabase_auth_admin'`): o mesmo padrão de campos montado pelo SQL do painel, por manutenção ou por outro serviço (que entram como `postgres` ou `supabase_admin`) não vale como prova (achado HIGH do Codex). O caminho do cadastro (002130) segue confiando nos campos do Auth, como decidido. O código novo para o número atual supera também uma marca de troca.
- E-mail: numa conta de e-mail já confirmada, o link mágico usa `recovery_token` e não regrava `email_confirmed_at`; o gatilho não vê esse evento. Sem caminho automático no e-mail (pendência no PLANO-BRIZU, R19).

**3. Reconciliação.** `docs/deploy/cadastro-pendencias.sql` (só leitura) lista as pendências por marca e, uma por conta, as que pedem reconciliação ("senha mudou depois da falha do desarme", "desarme falhou", "conta com senha", "sem prova gravada"), com o valor mascarado e quantas fichas sem conta têm esse valor; o roteiro de deploy manda rodá-lo na etapa 6.9b, com o que fazer em cada marca.

**Deploy:** a migração cria o gatilho em `public.clients` (trava SHARE ROW EXCLUSIVE: as gravações de fichas esperam) e, na mesma transação, carimba todas as fichas existentes (um INSERT … SELECT só, idempotente). Em tabela grande, as gravações de fichas ficam paradas até o fim da migração: conferir o tamanho na etapa 1.7 do roteiro e aplicar na janela. A reconfirmação depende de detalhes do GoTrue (`confirmation_token` limpo no mesmo UPDATE que regrava `phone_confirmed_at`, conexão `supabase_auth_admin`): numa troca de versão do GoTrue, rodar de novo a fase (i) da prova real; se mudar, a liberação para em silêncio (falha fechada) e as contas aparecem no `cadastro-pendencias.sql`.

**Provas:**
- `tests/sql/cadastro-carimbo-reconfirmacao.sql`: o carimbo é o horário da transação do INSERT, não o `created_at` mandado; mudar o `created_at` não muda o carimbo; a ficha retrodatada não passa no corte da rotina e a antiga passa; a ficha sem carimbo (gravada com os gatilhos desligados) não passa, nem com `created_at` antigo; o padrão da reconfirmação montado fora do GoTrue (sessão de superusuário) não vale; pela conexão do GoTrue (simulada com `SET SESSION AUTHORIZATION supabase_auth_admin`; o teste roda como `supabase_admin`), a entrada por código na conta antiga grava a prova, desarma e liga; sem código consumido no mesmo UPDATE, em conta com e-mail, com código enviado antes da última confirmação ou em conta que já tem prova, nada muda; tabela e funções só do dono.
- `tests/sql/cadastro-gatilhos-auth.sql`: as fichas gravadas com os gatilhos desligados fazem o papel das fichas de antes da migração e ganham o carimbo do `created_at` (`pg_temp.carimbar_restantes`), como a migração deu às que já existiam.
- `tests/sql/cadastro-prova-de-envio.sql`: a ficha "criada depois da falha" passou a ter o carimbo à frente (o `created_at` não conta mais).
- GoTrue real (`scripts/verificar-cadastro-gotrue.mjs --telefone`), fase (i): a conta da fase (c), posta no estado de antes da 002130 (com senha, sem prova, marcada), entra de novo por código: a ficha nova liga, a senha some e a prova é gravada (prova também que o GoTrue grava pela conexão `supabase_auth_admin`).
