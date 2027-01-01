# Deploy da cobrança online do cliente final (plano B11)

O cliente paga ao agendar, com cartão ou Pix, pela página da Stripe. O dinheiro
vai para a subconta Express da loja (cobrança de destino) e a taxa do Brizu fica
retida. Plano: `docs/planos/cobranca-cliente-final.md`.

Siga este roteiro **depois** do pré-voo geral (`docs/deploy/pre-voo.md`). Tudo aqui
acontece no painel da Stripe, no Coolify ou no banco de produção, e quem executa é
a dona. O código não liga nada disso sozinho.

## 1. Migrações (em ordem, já listadas no pré-voo)

| Versão | O que faz |
|---|---|
| `20261124001540` | `customer_payments`: subconta de destino e corpo congelado da sessão |
| `20261124001550` | estorno com reserva (`customer_payment_refunds`) — B11.5 |
| `20261124001560` | reserva do horário (`appointments.payment_hold_until`), varredura a cada minuto, trava das rotinas |

Prova depois de aplicar, no SQL do Supabase (somente leitura):

```sql
select jobname, schedule from cron.job where jobname = 'brizu-varredura-cobranca-cliente';
-- esperado: 1 linha, '* * * * *'
```

Se não vier linha, faltam `CRON_SECRET` ou `BARBER_HOOK_BASE_URL` no Vault. Cadastre
os dois e rode `select public.brizu_agendar_varredura_cobranca_cliente();`, que deve
devolver `true`. **Sem a varredura, reserva vencida não libera o horário e o pago
não confirma o agendamento.**

## 2. Variáveis no Coolify (runtime)

| Variável | Valor | Observação |
|---|---|---|
| `NODE_ENV` | `production` | **obrigatória**: fora de `production` o serviço recusa qualquer chave `sk_live_`/`rk_live_` (proteção contra cobrança real em teste) |
| `STRIPE_LIVE_API_KEY` | chave da conta da plataforma | **obrigatória**: o webhook `?env=live` usa ESTA variável para ler a sessão e confirmar o pagamento; só com `STRIPE_SECRET_KEY` o Checkout abre, mas todo webhook de pagamento volta 400 e nada confirma (visto no teste em sandbox de 2026-11-28, com `STRIPE_SANDBOX_API_KEY`) |
| `STRIPE_SECRET_KEY` | a mesma chave da plataforma | usada ao abrir o Checkout e no Connect |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `whsec_` do webhook de **Connect** | sem ele o status da subconta da loja nunca vira `ACTIVE` e a cobrança fica `subconta_inativa`; o webhook de Connect (`/api/public/hooks/stripe-connect-webhook`) precisa do evento `account.updated` |
| `SITE_ORIGIN` | `https://brizu.com.br` | volta do Checkout (`/agendamento/pagamento`) |
| `CRON_SECRET` | o mesmo valor do Vault | autentica a varredura |
| `PLATFORM_FEE_MODE` | `NONE`, `PERCENTAGE`, `FIXED` ou `PERCENTAGE_FIXED` | definido pela dona |
| `PLATFORM_FEE_PERCENTAGE` | ex.: `5` (maior que 0 e menor que 100) | valor inválido **bloqueia** a cobrança (`taxa_invalida`); nunca vira taxa zero |
| `PLATFORM_FEE_FIXED_CENTS` | ex.: `100` (inteiro maior que 0) | idem |

Sem taxa do Brizu: use `PLATFORM_FEE_MODE=NONE`. `PERCENTAGE` com 0 (ou `FIXED`
com 0) é configuração ambígua e bloqueia a cobrança de propósito.

## 3. Painel da Stripe (a dona executa)

1. **Pix na conta da plataforma:** em Configurações → Formas de pagamento, ative
   o Pix. Cada subconta ganha a capacidade `pix_payments` no onboarding (lote 2).
   Subconta sem Pix ativo cobra só com cartão, sem erro para o cliente.
2. **Eventos no webhook da PLATAFORMA** (`https://brizu.com.br/webhook/stripe?env=live`),
   e **não** no webhook do Connect. Na cobrança de destino, estes eventos chegam
   à conta da plataforma:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `checkout.session.expired`
   - `charge.refunded`, `charge.refund.updated`, `refund.created`, `refund.updated`, `refund.failed` (B11.5)
   - `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`,
     `charge.dispute.funds_reinstated` (contestação, roteiro 1.115)
3. **Chaves de teste antes de produção:** gere `sk_test_`/`pk_test_` e o segredo do
   webhook de teste, e faça o fluxo completo com `STRIPE_ENV=sandbox`. Hoje o
   `.env.local` só tem a chave de produção, então nada disso foi provado contra a
   Stripe real; foi provado apenas com a Stripe simulada nos testes.

## 4. Conferência depois do deploy

- O hook responde ao cron: em `net._http_response`, as chamadas para
  `/api/public/hooks/cobranca-cliente-varredura` devem ter status 200.
- Uma corrida de teste em sandbox:
  1. agendar numa loja com política FULL;
  2. pagar com o cartão `4242 4242 4242 4242`;
  3. em até 1 minuto, o agendamento passa a `confirmed` e o `payment_hold_until` volta a vazio.
- Reserva vencida: abra o Checkout e não pague. Cerca de 34 minutos depois (prazo
  de 30, validade da sessão de 32 e folgas), o agendamento vira `canceled`, com
  `cancellation_reason = 'pagamento_online_nao_concluido'`.

## 5. O que não é automático (de propósito)

- Cancelamento pela loja ou pelo cliente depois de pagar, e o no-show: **não**
  estornam sozinhos. Reter ou devolver o sinal é decisão da loja, pelo botão
  Estornar do atendimento, na Agenda.
- Pago que chega depois do fim do agendamento (a varredura liberou o horário,
  ou o pagamento é posterior ao cancelamento): estorna sozinho, uma única vez,
  pelo motivo `agendamento_cancelado:<agendamento>:<pagamento>` (uma chave por pagamento).
