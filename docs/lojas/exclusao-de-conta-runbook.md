# Roteiro — pedidos de exclusão de conta pendentes

**Prazo prometido no app: 15 dias** a partir de `requested_at` (LGPD art. 18 e política do Google Play).

Pedidos ficam em `public.account_deletion_requests` (só `service_role`). Ficam **pendentes** quando a conta tem algum
vínculo que impede apagar na hora: dona de loja, equipe (`shop_members`), profissional, assinatura própria, concessão de
assinatura ou papel de equipe/plataforma. Também ficam pendentes quando a exclusão imediata não aconteceu (falha técnica
ou vínculo criado no meio). **A conta segue ativa durante o prazo** (carência), e o app avisa a pessoa.

Código: `src/lib/plataforma/exclusao-de-conta.functions.ts` (pedido feito pela pessoa) e `src/lib/plataforma/platform-exclusoes.functions.ts`
(equipe). A exclusão em si é feita pelas funções do banco `excluir_conta_de_cliente` e `concluir_pedido_de_exclusao`
(migração `20261124001460`): elas conferem tudo e apagam a conta **na mesma transação**.

## 1. Ver o que está aberto (de preferência todo dia útil)

Tela **/platform/exclusoes** (super admin). Pedidos com 10 ou mais dias aparecem como atrasados; com 15 ou mais, como
prazo vencido.

## 2. Atender

1. **Assinatura**: cancele **imediatamente** a assinatura no painel do Stripe (não "no fim do período") e espere o webhook
   marcar `canceled`. O Concluir recusa enquanto alguma assinatura da conta não estiver em estado final (`canceled` ou
   `incomplete_expired`). Cobranças Pix (Woovi) são por loja e saem com a loja (passo 2).
2. **Loja da conta**: se a pessoa é a única dona, combine pelo e-mail do pedido se a loja será encerrada (arquivar a loja
   e a página pública) ou transferida para outra pessoa. O Concluir recusa enquanto a conta for dona de loja.
   **Nunca apague registros fiscais**: comandas, caixa e estoque ficam, só perdem o vínculo com a pessoa (`SET NULL`).
3. **Concessões**: se a conta concedeu assinaturas como administradora (`subscription_overrides.granted_by`),
   reatribua antes. O Concluir recusa enquanto houver.
4. **Horários futuros de quem atende**: dentro dos 15 dias, a tela mostra quantos são, e o Concluir fica desligado: quem
   remaneja é o estabelecimento, avisado em Hoje, em Profissionais e por e-mail. Vencido o prazo, o Concluir cancela os
   horários, avisa os clientes e devolve o que foi pago pelo app. O que não volta sozinho fica como devolução pendente do
   estabelecimento, nunca como devolvida; a tela lista cada um. Só um acerto em andamento com o estabelecimento ainda
   segura: espere terminar. A auditoria guarda quantos horários caíram, quantas devoluções ficaram pendentes e quanto.
5. **Concluir**: na tela, botão **Concluir (apaga a conta)**, que pede o e-mail da conta como confirmação. Ele recusa
   se ainda houver loja, assinatura não encerrada ou concessão; senão apaga a conta (equipe, papéis, perfil e sessões
   saem junto), fecha o pedido sem guardar dado pessoal e grava a auditoria, tudo numa transação.
6. **E-mail**: o sistema avisa sozinho no pedido e na conclusão, só para endereço confirmado, e tenta de novo se o
   envio falhar. Quando desiste, a tela mostra que o aviso não foi entregue.

## 3. Cancelar (a pessoa desistiu, por escrito)

Na tela, botão **Cancelar pedido**: pede a referência da desistência (e-mail, protocolo), que fica gravada no próprio
pedido (coluna `desistencia`) na mesma escrita que o fecha. A conta já estava ativa, não há o que desfazer.

## 4. Se a tela estiver fora do ar

Com acesso `service_role` ao banco, a mesma função da tela:

```sql
SELECT public.concluir_pedido_de_exclusao(
  '<id do pedido>', '<uuid de quem executa>', '<e-mail de quem executa>'
);
-- 'concluida' | 'loja' | 'assinatura' | 'concessao' | 'horarios' | 'horarios_vencido' | 'pagamento' | 'nao_encontrado' | status atual
-- 'horarios_vencido': o prazo passou; para cancelar os horários, chame com _cancelar_horarios => true
```

Não apague a conta pelo painel do Supabase: o pedido ficaria aberto e as pré-condições não seriam conferidas.
