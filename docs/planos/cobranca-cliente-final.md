# Plano: cobrança online do cliente final pela subconta da loja (Stripe Connect)

Classificação: **L3** (dinheiro de terceiros, integração externa). Data: 2026-11-27.
Decisão de base: só Stripe (dona, 2026-11-27). Woovi fora.

## Objetivo

O cliente de uma loja paga online, por **cartão ou Pix**, o valor do serviço
(integral ou sinal, conforme a loja configurar), ao agendar. O dinheiro cai na
**subconta Stripe da loja**, com a taxa do Brizu retida automaticamente quando
estiver ligada.

## Estado verificado (o que já existe)

- `tenant_payment_accounts`: subconta Express (`stripe_connected_account_id`,
  `stripe_status`), chaves `card_enabled`/`pix_enabled`/`pay_at_venue_enabled` e
  política `policy_type` = NONE | FULL | DEPOSIT, com `deposit_type`
  (PERCENTAGE | FIXED) e `deposit_value`.
- `customer_payments`: tabela pronta para o pagamento (agendamento, cliente,
  valor, sinal, método CARD/PIX, `provider_checkout_session_id`,
  `provider_checkout_url`, `platform_fee_cents`, estorno, `paid_at`).
- Taxa do Brizu: `PLATFORM_FEE_MODE` / `PLATFORM_FEE_PERCENTAGE` /
  `PLATFORM_FEE_FIXED_CENTS` (padrão NONE), em `src/lib/quest/payments.server.ts`.
- Webhook do Connect (`/api/public/hooks/stripe-connect-webhook`) trata só
  `account.updated`.
- Lote 2 em andamento (sessão do Google Agenda): Woovi fora dos recebimentos e
  pedido da capacidade `pix_payments` na subconta Express.

## O que falta (não existe hoje)

Nenhuma cobrança de cliente final passa pela subconta: o agendamento não cobra,
não há sessão de checkout por agendamento, nem confirmação por webhook.

## Desenho

- **Cobrança:** Checkout Session da Stripe (modo `payment`, BRL), criada na conta
  da plataforma com `payment_intent_data.on_behalf_of` = subconta,
  `transfer_data.destination` = subconta e `application_fee_amount` = taxa do
  Brizu (destination charge). Meios: cartão e, se a subconta tiver
  `pix_payments` ativo e a loja `pix_enabled`, Pix (pagamento único). Sem Pix
  ativo, só cartão.
- **Valor:** do servidor, nunca do navegador: preço do serviço no banco, e o sinal
  conforme `policy_type`/`deposit_type`/`deposit_value`.
- **Estado:** `customer_payments` nasce PENDING com a sessão; vira PAID só pelo
  webhook assinado (`checkout.session.completed` /
  `checkout.session.async_payment_succeeded`, este último para o Pix), de forma
  idempotente. Expirada ou falha, vira FAILED/EXPIRED.
- **Agendamento:** com política FULL/DEPOSIT, o horário fica reservado por um
  prazo curto (ex.: 30 min) aguardando o pagamento; pago, confirma; vencido,
  libera o horário. Com NONE, nada muda.
- **Estorno:** pela Stripe, com `reverse_transfer` e `refund_application_fee`,
  só pela dona, idempotente, conciliado pelo webhook `charge.refunded`.

## Fatias (cada uma: CI, Codex adversarial + Qwen, commit local)

| # | Fatia | Aceite | Checagem |
|---|---|---|---|
| B11.1 | Serviço de cobrança no servidor: cálculo do valor (integral/sinal) e da taxa, criação da Checkout Session na subconta com idempotência, registro PENDING | valor e taxa batem com o banco em todos os casos; sem subconta ativa = recusa clara; Pix só com a capacidade | testes de comportamento + Stripe em modo teste (local) |
| B11.2 | Webhook: `checkout.session.completed` / `async_payment_succeeded` / `async_payment_failed` / `expired` atualizam `customer_payments` e o agendamento, idempotente e com assinatura | evento repetido não paga duas vezes; evento de outra conta é ignorado | testes + prova SQL |
| B11.3 | Agendamento: reserva temporária do horário aguardando pagamento, confirmação no pago e liberação no vencido | horário nunca fica preso nem vendido duas vezes | testes + prova SQL de concorrência |
| B11.4 | Telas: passo de pagamento no agendamento público (cartão ou Pix pela página da Stripe), tela de retorno, e no painel o status do pagamento por agendamento | fluxo completo no navegador local com a Stripe de teste | conferido na tela em 390 e 1280 px |
| B11.5 | Estorno pela dona com reversão da transferência e da taxa, conciliado pelo webhook | estorno parcial e total; nada estornado duas vezes | testes + Stripe de teste |
| B11.6 | Documentação de deploy: eventos novos (checkout.session.*, charge.refunded, refund.*) no webhook da PLATAFORMA (/webhook/stripe), porque na cobrança de destino eles chegam à conta da plataforma, variáveis da taxa, ativação do Pix | roteiro conferido | revisão |

### Compromissos que a B11.1 deixa para as fatias seguintes

Apontados nas auditorias da B11.1 e assumidos aqui:

- **B11.4 (rota):** `cobrancaDoAgendamento` exige o `Solicitante` (loja e cliente)
  e recusa um agendamento de outra loja ou de outro cliente. A rota monta esse
  solicitante só a partir de prova real (sessão do cliente ou token do fluxo de
  agendamento), nunca a partir do corpo do pedido. A rota também recusa criar
  sessão com chave `sk_live_` fora de produção marcada explicitamente.
- **B11.3 (reserva e agendamento):** cancelar o agendamento ou mudar o preço
  expira, na Stripe, as rodadas abertas dele (mesma rotina de encerrar da B11.1);
  pagamento que chega num agendamento já cancelado é estornado automaticamente.
  O mesmo vale para a conta da loja: trocar ou desativar a subconta, desligar um
  meio ou mudar política ou taxa expira as rodadas abertas das lojas afetadas.
  A B11.1 revalida agendamento e conta logo antes de criar a sessão; a janela
  entre essa leitura e a chamada HTTP à Stripe não se fecha com lock no banco, e
  é esta expiração posterior que a cobre (decisão de 2026-11-27, rodada 11).
- **B11.2 (webhook):** grava o meio real (CARD/PIX), porque a rodada nasce com um
  palpite já que a coluna é NOT NULL. Pagamento que chega numa rodada CANCELLED ou
  EXPIRED (sessão paga durante a expiração) vira PAID com alerta de conciliação:
  dinheiro recebido nunca some.
- **B11.5 (estorno):** reabre o estorno Stripe de `customer_payments`, hoje fechado
  com 409.
- Unidade do sinal fixo: `deposit_value` é `numeric(12,2)` em reais
  (`20261124000000_brizu_schema_inicial.sql:18186`).
- A unicidade da rodada vem de `customer_payments_shop_idempotency_uidx`
  (`20261124000000_brizu_schema_inicial.sql:20689`).

## Riscos e dependências

- **Dona:** ativar o Pix na conta da plataforma (painel da Stripe) e definir a
  taxa do Brizu (`PLATFORM_FEE_*`); cadastrar no painel os eventos novos do
  webhook da plataforma (/webhook/stripe) no deploy. Tudo isso é externo e fica com ela.
- Teste ponta a ponta usa só o modo de teste da Stripe, localmente; nada em produção.
  **Bloqueio encontrado:** o `.env.local` usa hoje a chave de PRODUÇÃO da Stripe
  (prefixo `sk_live_`; valor não lido). Até a dona trocar por chaves de teste
  (`sk_test_`, `pk_test_` e o segredo do webhook de teste), as fatias são
  provadas só com a Stripe simulada nos testes, e nenhuma prova toca a Stripe de
  verdade. Também vale para o checkout de assinatura já existente: testar
  localmente hoje criaria sessões reais.
- Pix com Connect exige subconta brasileira com `pix_payments` ativo; sem isso,
  só cartão (sem erro para o cliente).
- Dinheiro de terceiros: toda fatia passa por Codex **adversarial** e Qwen.
- **Risco residual da B11.4 (decisão de 2026-11-28):** a reserva do horário de
  quem agenda pela web, numa loja FULL/DEPOSIT, é gravada pela cobrança
  (`cobrancaDoAgendamento`) e, se ela falhar ou passar do prazo de 15 s, por um
  UPDATE de fallback na rota de agendamento (`garantirReservaDoHorario`), não na
  mesma transação da `book_appointment_guest`. Se a cobrança e o UPDATE de
  fallback falharem juntos, o agendamento fica como um `pending` comum, sem
  reserva, que a loja vê e trata como hoje. Ninguém pagou e ninguém é cobrado.
  A reserva na própria RPC exige um parâmetro novo só para o fluxo web (a mesma
  RPC atende o WhatsApp, cujo cliente não paga online e teria o agendamento
  cancelado pela varredura), e fica como item próprio depois da B11.

## Limite de aprovação

Aprovar este plano autoriza as fatias B11.1 a B11.6 **no código local** (commits
locais, Stripe em modo de teste). Não inclui: ativar nada no painel da Stripe,
configurar produção, deploy ou cobrança real.
