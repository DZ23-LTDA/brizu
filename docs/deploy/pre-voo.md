# Pré-voo do deploy do Brizu

Roteiro para a dona rodar **antes** de aplicar as migrações pendentes em produção
(riscos R2, R7 e R9 do `PLANO-BRIZU.md`). Nada aqui altera dados.

## 1. Consultas no banco (somente leitura)

Rode `docs/deploy/pre-voo-migracoes.sql` no SQL Editor do Supabase de produção.
O script abre uma transação só de leitura e termina em `rollback`.

| Passo | O que mostra | O que fazer |
|---|---|---|
| 0 | migrações já aplicadas a partir de `20261124001400` | aplicar as que faltam, na ordem dos arquivos de `supabase/migrations/` |
| 1 (R2) | lojas com mais de um Pix pendente | nada a bloquear: a migração 001400 deixa o mais novo e marca os outros para invalidação; rodar a reconciliação de Pix logo depois do deploy |
| 2 (R9) | lojas fora de `America/Sao_Paulo` | a migração 001480 segue e só avisa; confirmar o fuso real com cada loja, corrigir e reaplicar a migração (idempotente) |

Aplique as migrações em horário de pouco movimento: um Pix criado entre a
deduplicação e a criação do índice único faz a 001400 falhar (basta reaplicar).
A reconciliação de Pix e o cuidado com `WOOVI_APP_ID` estão em
`docs/deploy/coolify-variaveis.md` (seção da Woovi).

## 2. Stripe (R7)

Links de pagamento criados pelo código antigo continuam pagáveis por até 24 h.
No dia do deploy, no painel da Stripe, expire as sessões de checkout abertas
(Pagamentos → Checkout → sessões com status "open"). Além disso, o banco já
impede a Woovi de reservar o meio antes de 24 h + 10 min da migração 001410.

## 3. Depois do deploy

- `npm run test:e2e:api-autorizacao` só roda contra localhost; em produção,
  conferir à mão o login, a agenda e um agendamento público.
- Conferir no console do navegador se o aviso de `worker-src` (R8) aparece no
  build de produção.
