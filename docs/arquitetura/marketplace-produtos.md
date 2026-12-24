# Brizu — Marketplace de produtos (estilo Mercado Livre)

Versão 11 · 2026-11-27 · autor: claude (arquiteto) · status: **desenho fechado após 10 rodadas de auditoria (Codex + Qwen), nada implementado** — pendências de desenho que ficam para o L1 estão na seção 10

Versão 11 (10ª rodada): chargeback perdido estorna o pagamento mas o pedido segue a matriz (sem
culpa do vendedor, o repasse continua); repasse tardio de disputa já perdida vira reversão/saldo
negativo; reembolso parcial não tem nova tentativa; liberações só de dinheiro cujo repasse teve NF-e
autorizada.

Versão 10 (9ª rodada): chargeback perdido estorna o pagamento (situação `estornado`, pedido
`reembolsado`, sem refund duplo); depois de 24 h só o reembolso integral tem nova tentativa —
repasse, reversão e liberações vão ao dono; operação `confirmada_tardia` conta como ativa e refaz a
retenção; NF-e validada na SEFAZ antes de qualquer repasse (indisponível = retém).

Versão 9 (8ª rodada): depois de 24 h a nova tentativa só existe onde a própria Stripe impede o
dobro (reembolso integral da mesma cobrança, transfer com `source_transaction`) e a operação antiga
vira `abandonada` (terminal); retenção desfeita se o repasse falhar; liberação de reserva olha
disputas; matriz de quem paga completa; teto estourado leva o pedido a `reembolsado`; ordem global
das travas; NF-e validada e única; lastro das liberações; arrependimento com estado próprio.

Versão 8 (7ª rodada): depois de 24 h, nada de chave nova por ausência na lista (vai a revisão
manual com prova); teto de exposição revalidado na confirmação do pagamento; repasse `em_voo` ou
`a_conciliar` conta como feito para a retenção; disputa como marca separada da situação do
pagamento; reversão pelo valor disputado menos o retido; reserva com saldo consumido; liberação de
retenção por operação própria com prazo; busca de reversões; arrependimento reembolsa na postagem
comprovada.

Versão 7 (6ª rodada): pagamento com situação `pendente` e eventos do mesmo PaymentIntent que
avançam (dedupe por `event.id`, transição monotônica); devolução só com prova verificável
(etiqueta emitida pelo Brizu ou protocolo na loja) e prazo absoluto; `primeira_chamada_em` gravado
na revalidação, antes de chamar a Stripe; revisão manual não represa reembolso ao cliente;
chargeback perdido sem repasse feito não cria reversão; chargeback depois de reembolso confirmado
não é contestado; reserva e retenção só sobre líquido positivo; exposição conta só pago; contato do
comprador só por função auditada; máquina de estados unificada; reemissão do código de entrega.

Versão 6 (5ª rodada): cada pagamento recebido é uma entidade (`mkt_pagamentos`) e todo reembolso
aponta o pagamento que devolve; retenção de chargeback modelada (`mkt_retencoes`) sob a trava da
loja; devolução com prazo e recebimento presumido (o vendedor não veta o reembolso); fórmula do
repasse com compensação e retenção; livro-caixa único por (balance transaction, tipo) e taxa de
disputa; só se cancela operação nunca chamada; `transfer_group` e `metadata.operacao_id` em todo
objeto criado; livro-caixa protegido também contra TRUNCATE; estoque reposto só se houve baixa e
baixa única usada pelas comandas; teto de exposição sob trava; contador de tentativas do código
fora do alcance do vendedor; estados ativos enumerados; grants das funções definer; **prova na
conta Stripe real como portão (L0) antes do L5**.

Versão 5 (4ª rodada): Pix só vira `pago` com o pagamento liquidado; vendedor não cancela depois
de sair (devolução é fluxo próprio); disputa interna e chargeback na mesma entidade, com exclusão
mútua; worker revalida antes de chamar a Stripe; conciliação também busca por metadados; segundo
pagamento do mesmo pedido é reembolsado; pós-expiração sempre reembolsa; "não recebi" a partir
de `enviado`; retenção por chargeback cobre o valor inteiro; tipos do livro-caixa completos e
imutabilidade por gatilho; frete e etiqueta fora do Brizu; procedência por silêncio só com
notificação comprovada; teto de exposição do vendedor novo; ordem das travas.

Versão 4 (3ª rodada): chave de idempotência única por operação e tentativa; saga de chargeback
(sem reversão preventiva); livro-caixa único por `balance_transaction`; conciliação que nunca trata
"não achei" como "não criado"; reposição de estoque; papéis de cancelamento; piso do repasse;
assinatura dos webhooks da Stripe; prazo da revisão manual; uma disputa aberta por vez.

Versão 3 (2ª rodada): operações financeiras como saga com outbox e reconciliação que repara (seção 2.1);
janela, papéis e limites da disputa; uma função única por pagamento contra Pix tardio; quem paga cada reembolso; código de entrega só visível ao comprador; entrega
declarada nunca libera sozinha; unicidade do livro-caixa por (objeto, tipo); regra única de estoque;
dados pessoais do comprador lidos só por função auditada; estados de saída; base da comissão.

Mudanças da versão 1 (motivo: auditoria de 27/11):

- **Pagamento:** um pagamento por vendedor, e não mais um pagamento misto.
- **Connect:** fonte única de verdade em `tenant_payment_accounts`.
- **Livro-caixa** imutável de dinheiro.
- **Entrega:** declarada separada de confirmada.
- **Disputa** mínima na fase 2, antes do primeiro repasse.
- **Expiração da retirada.**
- **Fora da v1:** cursos e pacotes de serviço.
- **Reserva de estoque** no checkout.
- **Nota fiscal e LGPD** passam a ser controles obrigatórios.

## 0. Decisões do dono (2026-11-25)

| Tema | Decisão |
|---|---|
| Dinheiro | **Stripe Connect**: o Brizu cobra o cliente, fica com a comissão e repassa ao vendedor |
| Quem vende | **Qualquer loja da beleza**: salões, barbearias, estéticas e lojas só de cosméticos e derivados, mesmo sem agenda |
| Entrega | **Retirada na loja + entrega local + Correios/transportadora** |
| Comissão | proposta de 24/11, ajustável: **12% Vitrine (grátis), 6% assinante** |

Decisões do arquiteto na versão 2, com autonomia delegada pelo dono em 26/11. Cada uma pode ser revista antes do L1.

- **D-M1 — um pagamento por vendedor.**
  - O carrinho pode ter vários vendedores, mas é pago em uma cobrança por vendedor, uma depois da outra, na mesma tela.
  - Com isso, não existe reembolso parcial de um pagamento misto.
- **D-M2 — só CNPJ na v1, MEI incluído.**
  - O vendedor precisa informar a chave da NF-e de cada pedido antes do repasse.
  - Pessoa física fica fora até o contador validar.
- **D-M3 — fora da v1:** cursos e pacotes de serviço (bens sem entrega física).
- **D-M4 — reserva de 10% por 30 dias** sobre os repasses de vendedor novo nos primeiros 60 dias.
  - Junto com ela, um teto de R$ 2.000 por pedido e de **R$ 10.000 em pedidos não concluídos** (exposição agregada) para vendedor novo; acima disso, o checkout da loja recusa até a exposição baixar.

Hoje **não existe** marketplace de produtos. A tabela `products` atende só o estoque interno e as
comandas do salão. Não há anúncio, vitrine, carrinho, pedido, frete nem repasse.

## 1. Princípios

1. **Um motor só.** O vendedor é uma linha de `shops`, como as demais lojas. Loja de cosméticos é um
   ramo novo em `shops.ramos` (`cosmeticos`). Para ela, agenda e `bookings_enabled` ficam desligados.
2. **Dinheiro nunca é decidido no navegador.** Preço, frete, comissão e repasse são calculados no
   servidor e conferidos no banco.
3. **Um pedido e um pagamento por vendedor** (D-M1).
4. **O repasse só sai depois de duas condições:**
   - entrega CONFIRMADA;
   - prazo de arrependimento cumprido sem disputa aberta (art. 49 do CDC: 7 dias para compra fora da loja).

   Até lá, o dinheiro fica no saldo da plataforma.
5. **Todo dinheiro passa por um livro-caixa imutável** (`mkt_movimentos`). Saldo, repasse, estorno e
   chargeback são lançamentos, nunca campos sobrescritos. Cada lançamento tem chave de idempotência e
   o id do objeto da Stripe com restrição única.
6. **Máquina de estados no banco.**
   - Toda transição de pedido passa por uma função transacional com versão.
   - Os webhooks da Stripe e da transportadora são idempotentes (mesmo padrão do `brizu_gravar_estado_assinatura`).
   - Evento fora de ordem que não é transição válida é registrado e ignorado.
7. **Auditoria Codex + Qwen em cada lote.** Lotes de dinheiro e banco também passam pela revisão adversarial.

## 2. Fluxo do dinheiro (Stripe Connect)

- **Conta conectada: fonte única = `tenant_payment_accounts`.**
  - É a tabela que já existe e que o webhook `account.updated` já atualiza: `stripe_connected_account_id` e `stripe_status`.
  - O marketplace NÃO cria outra cópia do status do Connect. `mkt_vendedores` guarda só o que é do marketplace: aceite dos termos, situação de venda, documentos fiscais e limites.
  - Pode vender quem tiver, na mesma loja (`shop_id`), as três condições:
    - `stripe_status` habilitado;
    - `mkt_vendedores.situacao = 'ativo'`;
    - documentos fiscais validados.
- **Tipo de cobrança:** *separate charges and transfers*, suportado no Brasil (documentação Stripe, consultada em 25/11).
  - Cada pedido tem uma Checkout Session, com `payment_intent_data.transfer_group = pedido_id`.
  - Aceita cartão e Pix avulso.
- **Repasse:** um `Transfer` por pedido = total (itens + frete) − comissão (só sobre os itens) − taxa Stripe real − reserva (D-M4) − **compensação de saldo negativo** − **retenção de chargeback alocada** (seção 2.2). Cada desconto tem o seu lançamento (`compensacao`, `retencao_chargeback`), e o piso abaixo é aplicado depois de todos eles.
  - O cálculo e a criação da operação rodam sob a **trava da loja** (linha de `mkt_vendedores`), para dois repasses da mesma loja nunca consumirem o mesmo saldo negativo ou a mesma retenção.
  - A taxa real é lida da `balance_transaction` da cobrança.
  - Usa `source_transaction` = a cobrança original, para nunca sair antes de o dinheiro estar disponível.
  - É pedido só por `brizu_mkt_liberar_repasse(pedido)`, que confere estado, disputa, **chave da NF-e** (44 dígitos com dígito verificador válido, CNPJ emitente = o do vendedor, **única entre todos os pedidos**, e **validação positiva na SEFAZ desde o primeiro repasse**: situação autorizada, emitente, valor e data compatíveis com o pedido, protocolo gravado; SEFAZ indisponível ou nota não autorizada = repasse retido e revisão, nunca liberação) e livro-caixa na mesma transação e cria a operação `repasse` (seção 2.1; a chamada à Stripe é do worker, com a chave da operação).
  - **Ordem e piso:** líquido = total − comissão − taxa; se líquido ≤ 0, não há transfer, nem reserva,
    nem retenção, nem compensação nesse pedido (o que faltar vira saldo negativo). Com líquido > 0,
    descontam-se nesta ordem reserva, compensação e retenção, cada uma limitada ao que sobra (nunca
    deixa o transfer negativo). A operação `liberacao_reserva` só existe se houve lançamento de
    `reserva`, e o seu alvo é o pagamento do pedido (como o `repasse`).
  - A liberação da reserva (D-M4) é outra operação (`liberacao_reserva`), 30 dias depois, com chave própria, **pelo saldo da reserva**: a reserva tem valor retido e valor consumido (reembolso pós-repasse, reversão que falhou); a liberação, sob a trava da loja, paga só `retido − consumido` e não existe se o saldo for zero. Com disputa aberta no pedido ou retenção descoberta da loja, a liberação **espera**: o saldo da reserva cobre primeiro a retenção (lançamento `retencao_chargeback`) e só o que sobrar é liberado.
  - **Liberações e NF-e:** `liberacao_reserva` só existe para pedido cujo repasse foi liberado com NF-e autorizada (a reserva nasce desse repasse); `liberacao_retencao` devolve dinheiro retido de repasses que já passaram por essa mesma validação — nenhuma liberação paga dinheiro de pedido sem NF-e autorizada.
  - **Lastro das liberações:** `liberacao_reserva` e `liberacao_retencao` saem do saldo disponível da plataforma, sem `source_transaction`; o worker confere o saldo disponível antes de chamar e, sem saldo, a operação espera (não falha).
- **Reembolso:** sempre do pedido inteiro, porque um pagamento cobre um vendedor só.
  O cliente recebe o valor pago integral; a conta de quem arca fica no livro-caixa:

  | Motivo | Comissão do Brizu | Taxa Stripe (não reembolsável) | Etiqueta | Resto |
  |---|---|---|---|---|
  | culpa do vendedor (não separou, não entregou, disputa procedente, item errado) | estornada ao cliente (o Brizu abre mão) | vendedor | vendedor | vendedor |
  | arrependimento do cliente (CDC art. 49) | estornada | vendedor | vendedor (o CDC põe o custo de devolução no fornecedor) | vendedor |
  | cancelamento antes do pagamento confirmado | não há | não há | não há | — |
  | fraude do comprador / chargeback perdido sem culpa do vendedor | plataforma | plataforma | plataforma | plataforma |
  | reembolso automático do sistema (sem estoque, pagamento duplicado, pagamento após expiração ou cancelamento, limite do vendedor novo) | não há (o pedido não foi pago para o vendedor) | plataforma | não há | — |
  | prazo de retirada vencido (cliente não buscou) | estornada | vendedor | não há | vendedor |

  A parte do vendedor sai da reversão do transfer. O que a reversão não cobrir vira **saldo negativo** do vendedor no livro-caixa,
  compensado dos próximos repasses; a plataforma adianta a diferença ao cliente na hora (o cliente nunca espera pelo vendedor).
  - **Antes do repasse:** reembolsa direto da cobrança.
  - **Depois do repasse:** reembolsa o cliente primeiro (sai do saldo da plataforma, que adianta) e reverte o transfer (`transfers.createReversal`) em operação separada (seção 2.1). Se o saldo da plataforma não bastar, a Stripe debita a conta bancária da plataforma: é risco do Brizu, coberto pela reserva e pelo teto do vendedor novo.
  - **Reversão que falha por saldo do vendedor:** vira saldo negativo, compensado dos próximos repasses; a reserva (D-M4) cobre primeiro, a plataforma o resto.
- **Chargeback (saga própria, sem reversão preventiva):**
  - `charge.dispute.created`: a Stripe debita a plataforma (lançamento `chargeback_debito`, pela `balance_transaction`).
    Repasse ainda não pedido à Stripe (operação `solicitada` sem `primeira_chamada_em`) → é cancelado e
    o pedido congela. Repasse **já pedido** (`em_voo`, `a_conciliar`, `revisao_manual` ou `confirmada`)
    conta como saído — **não reverte agora**; cria uma retenção (`mkt_retencoes`, seção 2.2) pelo valor disputado, coberta pelos próximos repasses da loja.
    Se esse repasse terminar `falhou`, `cancelada` ou `abandonada` sem objeto (nunca saiu de fato), a
    retenção é **desfeita** na mesma transição (o retido volta a ser saldo do vendedor) e o pedido fica
    congelado como no caso "ainda não pedido".
    O pedido vai para `em_disputa`; a resposta à Stripe usa as evidências de entrega da seção 4.
  - `charge.dispute.closed` **ganho**: lançamento `chargeback_credito` (a Stripe devolve); o pedido volta ao estado anterior e o repasse congelado segue normal. Nada a desfazer, porque nada foi revertido.
  - `charge.dispute.closed` **perdido**: aplica a matriz de quem paga. Culpa do vendedor: se o
    repasse **saiu** (no sentido acima), primeiro a retenção é consumida; operação `reversao` (motivo
    "chargeback", alvo = o transfer) só pelo **valor disputado − valor já retido**, e só depois de o
    transfer estar `confirmado` (se a conciliação ainda não fechou, a reversão espera por ela); se **não saiu**
    (estava congelado), a operação `repasse` é cancelada e nada é revertido — o dinheiro nunca chegou
    ao vendedor. Sem culpa do vendedor → a plataforma absorve (lançamento `perda_plataforma`) e o
    repasse congelado segue.
  - **Chargeback perdido estorna o pagamento:** na mesma transação, o pagamento vai a `estornado`
    (terminal; o dinheiro voltou ao comprador pelo banco). O **pedido segue a matriz**: com culpa do
    vendedor vai a `reembolsado` (motivo "chargeback"); sem culpa, volta ao estado anterior e o
    repasse congelado segue (a plataforma absorve); reembolsos desse pagamento ainda não chamados são cancelados e nenhum novo é
    criado — o comprador nunca recebe duas vezes pelo mesmo pagamento.
  - **Chargeback de pagamento já reembolsado** (refund confirmado do mesmo `payment_intent`): é
    contestado com o refund como evidência; se ainda assim for perdido, a plataforma registra
    `perda_plataforma`, marca o comprador para revisão antifraude e não cobra o vendedor.
  - Corrida entre os eventos: os três passam pela trava do pedido; `closed` antes de `created` (fora de ordem) fica guardado e é aplicado quando o `created` chega.
  - **Exclusão mútua com a disputa interna:** chargeback criado com disputa interna aberta **encerra a
    interna** (motivo "substituída por chargeback"; o banco do cliente decide) e cancela só as operações
    de reembolso/reversão **nunca chamadas** (`primeira_chamada_em IS NULL`); a que já foi chamada
    (`solicitada` em voo, `a_conciliar`) segue a conciliação até `confirmada` ou `falhou` — um refund
    confirmado vira evidência para contestar o chargeback e lançamento próprio; disputa interna não pode ser aberta com chargeback
    aberto; reembolso já confirmado antes do chargeback vira evidência para contestá-lo. Toda operação
    de dinheiro de disputa usa a chave única da seção 2.2 — uma decisão nunca paga duas vezes.
- **Reconciliação diária:** compara `mkt_movimentos` com as `balance_transactions` da Stripe. Divergência vira alerta para a plataforma e bloqueia novos repasses da loja até ser conciliada.
- **Portão L0 (bloqueia o L5): prova na conta Stripe real.** O dono executa, no modo de teste da conta
  brasileira, uma Checkout Session com Pix e com cartão, um Connect Express, um `Transfer` com
  `transfer_group` e `source_transaction`, um refund e uma reversão; registra os IDs e os estados
  observados (sem segredo) no plano. Documentação genérica não conta como confirmação. Se algo falhar,
  o desenho de cobrança volta para revisão antes do L5. Itens a provar:
  - a conta Stripe do Brizu é brasileira (BRL);
  - o Connect Express está liberado para ela;
  - o Pix avulso funciona com `transfer_group`.
  - O documento da Stripe sobre Pix no Brasil precisa ser conferido na conta, não só na documentação (decisão D2 do plano).
- **Comissão:** `brizu_comissao_pct(shop)` no banco. Vale 6 se a loja tem plano pago ou teste ativo, senão 12.
  - O percentual fica gravado no pedido no momento da compra; mudar de plano depois não altera.
  - **Base da comissão = soma dos itens (produtos), em todas as modalidades.** Frete de transportadora (repassado ao agregador) e taxa de entrega local (100% do vendedor) ficam fora da base; retirada não tem frete.

## 2.1 Operações financeiras: saga com outbox e reconciliação

Nenhuma chamada à Stripe acontece dentro de uma transação SQL. Toda operação de dinheiro (repasse,
reembolso, reversão) é uma linha em `mkt_operacoes` criada **antes** da chamada externa:

1. **Pedir:** a função de transição do pedido (transacional, com trava e versão) cria a operação
   `solicitada` com `chave_stripe = <tipo>:<operacao_id>:<tentativa>` (chave de idempotência da
   Stripe; é a única forma de chave em todo o documento) e os metadados `operacao_id`/`pedido_id`.
   Uma operação **ativa** por (alvo, tipo) — seção 2.2: a restrição única parcial impede pedir duas vezes o mesmo dinheiro.
2. **Executar (worker do outbox, fora da transação):** antes de chamar, **revalida** numa transação
   curta (trava do pedido) que a operação ainda faz sentido — repasse sem disputa aberta, pedido não
   reembolsado, versão compatível; se não faz, marca `cancelada` e não chama. Se faz, **na mesma
   transação** grava `primeira_chamada_em = now()` (quando nulo) e o estado `em_voo`; só depois de
   confirmada essa gravação chama a Stripe com a chave da operação. Cancelar (seção 2, exclusão
   mútua) exige, sob a mesma trava, estado `solicitada` e `primeira_chamada_em IS NULL` — não há
   janela entre revalidar e chamar. Resposta
   clara → numa transação, grava `objeto_stripe_id`, muda para `confirmada` ou `falhou` e lança os
   movimentos no livro-caixa. Tempo esgotado ou resposta ambígua → `a_conciliar` (nunca "falhou").
   Repetir com a mesma chave é seguro: a Stripe devolve o mesmo objeto.
3. **Conciliar (nunca trata "não achei" como "não criado"):**
   - dentro de 24 h da primeira chamada (a Stripe guarda a chave de idempotência por 24 h), repete a
     chamada **com a mesma chave**: se tinha sido criada, a Stripe devolve o mesmo objeto; se não,
     cria agora — em nenhum caso duplica;
   - erro de rede/consulta → continua `a_conciliar`, com espera crescente e trava (lease) do worker;
   - passadas 24 h, busca o objeto pelos metadados (`transfers.list` por `transfer_group`, `refunds.list`
     por `payment_intent`, filtrando `metadata.operacao_id`): achou → `confirmada`; lista completa e sem o
     objeto → **também `revisao_manual`** (a chave antiga já expirou: uma chamada atrasada ainda pode
     se efetivar, então ausência na lista não prova não criação). Reversões são buscadas por
     `transfers.listReversals(transfer)` filtrando `metadata.operacao_id`. Na revisão manual, o dono
     confere no painel da Stripe. Achou o objeto → liga-o à operação (`confirmada`). Não achou → a
     operação antiga vira **`abandonada`** (terminal, fora dos estados ativos) e só então abre outra
     linha — e isso **só para os tipos em que a própria Stripe recusa o dobro**, mesmo que a chamada
     antiga se efetive depois:
     - **reembolso integral**: sempre da mesma cobrança inteira (reembolso **parcial** de disputa não
       tem nova tentativa — vai ao dono como as liberações); um segundo refund integral da mesma charge
       é recusado pela Stripe (o valor reembolsável acaba);
     O limite do `source_transaction` (soma dos transfers ≤ valor da cobrança) e o da reversão (≤ valor
     não revertido) **não** impedem um segundo objeto parcial, então para `repasse`, `reversao`,
     `liberacao_reserva` e `liberacao_retencao` **não há nova tentativa**: o dono paga pelo painel e registra o objeto (`ajuste`). Se um objeto de
     operação `abandonada` aparecer depois, a reconciliação o liga como `confirmada_tardia` (estado
     **ativo** no índice único), lança o movimento e, se o pedido estiver em disputa, **refaz a
     retenção** desfeita; se a disputa já foi **perdida com culpa do vendedor**, abre na hora a
     `reversao` desse transfer (ou, se ela falhar, `saldo_negativo`); se houver dobro (só por pagamento manual do dono), abre a reversão do excesso. Consulta incompleta → `revisao_manual` (nenhuma nova operação que **sai para o vendedor** — repasse e
     liberação — até o dono decidir; reembolsos ao cliente seguem normalmente, porque não dependem do
     saldo do vendedor; demais operações de
     dinheiro da loja até o dono decidir com o painel da Stripe);
   - **erro definitivo** da Stripe (4xx de regra, ex.: conta restrita) → `falhou`; a nova tentativa
     é outra linha (tentativa + 1, chave nova) e só depois de a causa mudar (ex.: `account.updated`).
   Transfer ou reembolso na Stripe sem operação no banco (não deveria existir) vira alerta e trava
   novos repasses da loja.

**Reembolso depois do repasse = duas operações independentes:** `reembolso` (ao cliente, primeiro — a
plataforma adianta) e `reversao` (do vendedor). O pedido só fecha como `reembolsado` com as duas
`confirmada`s; uma reversão que falha por saldo vira saldo negativo (lançamento) e também fecha a
operação. Nenhum estado intermediário deixa o cliente sem o dinheiro.

**Eventos da Stripe:** assinatura verificada (`Stripe-Signature`, tolerância de 5 min), conta (`account`) e moeda conferidas, valor conferido com o do pedido; `mkt_eventos_stripe` guarda o `event.id` (único) e evento repetido é ignorado.

## 2.2 Pagamentos, retenções e devoluções (versão 6)

**Cada pagamento é uma entidade.** `mkt_pagamentos` guarda um registro por `payment_intent_id`
(único), com pedido, charge, valor, `balance_transaction` e situação **`pendente` → `recebido` → (`reembolsado` | `estornado`)**, só para a frente; a disputa é uma **marca
separada** (`em_disputa_desde`, preenchida no `dispute.created` e limpa no `closed`), que não
interfere na ordem da situação. A idempotência é em dois níveis, os dois na mesma
transação, sob a trava do pedido:

- **evento:** `mkt_eventos_stripe` (único por `event.id`) — o mesmo evento entregue de novo termina aqui;
- **pagamento:** o evento é traduzido na situação que ele prova (`checkout.session.completed` com
  `unpaid` → `pendente`; `completed` com `paid` ou `async_payment_succeeded`, conferido na Stripe →
  `recebido`). Situação igual ou anterior à gravada não muda nada (evento velho ou fora de ordem);
  situação posterior avança o pagamento e só então decide o pedido. Assim o Pix gerado e depois pago
  (mesmo PaymentIntent, eventos diferentes) passa de `pendente` a `recebido` normalmente.

Ao virar `recebido`:

- o pedido está `aguardando_pagamento` e este é o primeiro pagamento recebido → `pago` (seção 4);
- qualquer outro caso (segundo pagamento, pós-expiração, pós-cancelamento) → operação `reembolso`
  **deste pagamento**.

**Chave das operações de dinheiro.** Toda operação aponta o seu alvo: `alvo_tipo`
(pagamento/transfer/retenção) e `alvo_id` (o `payment_intent_id`, o transfer ou a retenção), com o valor. A unicidade
passa a ser **uma operação ativa por (alvo, tipo)** — dois Pix tardios concorrentes geram dois
reembolsos, um por pagamento; o mesmo pagamento nunca é reembolsado duas vezes, qualquer que seja o
motivo. **Estados ativos** (índice parcial): `solicitada`, `em_voo`, `confirmada_tardia`, `a_conciliar`, `revisao_manual`,
`confirmada`. `falhou` e `cancelada` não contam (a nova tentativa abre outra linha, com
`tentativa` + 1). Todo objeto criado na Stripe (refund, transfer, reversal) leva
`metadata.operacao_id` e, no transfer, `transfer_group = pedido_id`, gravados explicitamente na
criação (a Stripe não propaga metadados do PaymentIntent); a busca por metadados da seção 2.1 depende
disso e tem prova no L6.

**Retenção de chargeback.** `mkt_retencoes` (uma por disputa de origem chargeback): loja, disputa,
valor a reter, valor já retido, estado (aberta/coberta/liberada/consumida) e a lista de repasses que
a alimentaram. Regras, todas sob a trava da loja:

- **criação** no `charge.dispute.created` com repasse já feito;
- **alimentação**: cada repasse seguinte da loja aloca o que puder até cobrir o valor
  (lançamento `retencao_chargeback`), em ordem de abertura das retenções;
- **chargeback ganho** → `liberada`: o retido volta ao vendedor por operação própria
  (`liberacao_retencao`, alvo = a retenção, um `Transfer` com chave própria), em até 2 dias úteis,
  haja ou não novos repasses (loja suspensa também recebe o que é dela, salvo bloqueio judicial);
- **chargeback perdido** → `consumida`: o retido cobre a perda; o que faltar (valor disputado −
  retido) segue a matriz de quem paga (reversão ou saldo negativo) — o vendedor nunca paga a mesma
  perda duas vezes (teste: retenção parcial + perda).

Dois chargebacks concorrentes da mesma loja são duas retenções independentes, cada uma com o seu
valor; a prova do L6 cobre os dois ao mesmo tempo e o ganho depois de retenção parcial.

**Arrependimento (CDC art. 49) reembolsa de imediato:** no arrependimento, o reembolso sai na
**postagem comprovada** (evento autenticado da etiqueta) ou no **registro de entrega na loja**, sem
esperar a conferência do item (estado **`devolucao_reembolsada`**: reembolso feito, item ainda em
trânsito ou em conferência; o estoque só volta em `devolvido`, com o recebimento confirmado); o risco
de o item voltar diferente é da plataforma (matriz de quem paga), que cobra do comprador por disputa
própria se houver fraude. Os prazos de conferência abaixo
valem para o estoque e para os demais motivos (defeito, item errado).

**Devolução sem veto do vendedor, com prova verificável.** Rastreio digitado pelo comprador não
conta. Duas formas de devolver, cada uma com a sua prova:

- **pelo transporte (fase 3, com o agregador):** o Brizu emite a etiqueta de devolução ligada ao
  pedido (RMA); os estados `devolucao_postada` e `devolucao_entregue` só avançam pelo webhook
  assinado do agregador para aquela etiqueta, com destino = endereço da loja;
- **na loja (fases 1 e 2, retirada e entrega local):** o comprador leva o item; o vendedor registra
  o recebimento no painel ou recusa com foto. Se o vendedor não registrar em 5 dias úteis da
  solicitação, a plataforma contata as duas partes e decide.

Estados: `devolucao_solicitada` → [`devolucao_postada` → `devolucao_entregue`] → `devolvido`
(reembolso; estoque reposto **só com o recebimento confirmado pelo vendedor**) ou
`devolucao_recusada`. Prazos:

- com `devolucao_entregue` autenticado, o vendedor confirma ou contesta **em até 5 dias úteis**; sem
  resposta, o recebimento é **presumido**: o reembolso sai, mas o estoque **não** é reposto (não houve
  conferência do item);
- **contestação** só com evidência (foto do item recebido, divergência de rastreio): vai à
  plataforma, que decide em até 5 dias úteis; sem decisão no prazo, o reembolso sai;
- **item não chegou de volta** (rastreio parado ou extraviado): a plataforma decide pelo rastreio
  e, se procedente, reembolsa — o risco do transporte da devolução é da plataforma (matriz de quem
  paga, linha "fraude/sem culpa").

- **prazo absoluto:** 30 dias corridos depois de `devolucao_solicitada`, qualquer devolução ainda
  aberta vai à plataforma com prioridade, que decide em 5 dias úteis.
- `devolucao_recusada` sai para `devolvido` se a plataforma, revendo a recusa, decidir a favor do
  comprador; senão o pedido volta ao estado anterior à solicitação.

Nenhum caminho deixa o reembolso esperando o vendedor indefinidamente.

**Estoque, baixa única.** O pedido grava `estoque_baixado_em`; a reposição só acontece se a marca
existir e a limpa na mesma transição (repõe exatamente uma vez). A baixa e a consulta de disponível
de `products` passam por uma função única (`brizu_estoque_baixar`, `brizu_estoque_disponivel`)
usada **também pelas comandas do salão**, que passam a respeitar as reservas do marketplace (teste
cruzado no L5).

**Teto de exposição sob trava.** A criação da Checkout Session trava a linha de `mkt_vendedores`
antes de somar a exposição (pedidos **pagos** e ainda não concluídos + o novo; sessões em
`aguardando_pagamento` não contam, para carrinho abandonado não bloquear a loja). Como sessões
abertas não contam, o teto é **revalidado na confirmação do pagamento**, na mesma transação e sob a
mesma trava da loja: se o pagamento faria a exposição passar do teto, o pedido vai de
`aguardando_pagamento` direto a **`reembolsado`** (sem baixa de estoque; a reserva é apagada), com a
operação `reembolso` (motivo "limite do vendedor novo"), e o comprador é avisado. A checagem na
sessão só evita cobrar à toa; a garantia é a da confirmação.

**Ordem global das travas** (toda função que pega mais de uma segue esta ordem, sem exceção):
1. loja (`mkt_vendedores`); 2. pedido (`mkt_pedidos`); 3. itens (`mkt_anuncios`/`products`, na
ordem do id). Quem precisa de um nível mais alto depois de já ter um mais baixo solta tudo e
recomeça (o pagamento trava loja → pedido → itens; a sessão, loja → itens). Teste de concorrência no
L1 com checkout e confirmação de pagamento simultâneos da mesma loja.

**Código de entrega.** O comprador pode reemitir o código expirado (novo código, novo contador,
auditado) enquanto o pedido estiver em entrega. `tentativas_codigo` e `codigo_expira_em` ficam em `mkt_codigos_entrega`
(sem escrita para o vendedor, só pela função SECURITY DEFINER); `mkt_envios` guarda só rastreio e
transportadora. Teste negativo: o vendedor não zera o contador.

**Funções e permissões.** Toda função SECURITY DEFINER do marketplace tem `search_path` fixo e
`REVOKE EXECUTE FROM PUBLIC, anon`, com `GRANT` só ao papel que a chama. `mkt_movimentos`:
além do gatilho de linha (UPDATE/DELETE), gatilho de comando contra **TRUNCATE** e `REVOKE
UPDATE, DELETE, TRUNCATE` de todos os papéis da aplicação, com teste.

## 3. Modelo de dados (novas tabelas; RLS em todas, com testes cross-tenant)

| Tabela | Conteúdo principal |
|---|---|
| `mkt_vendedores` | `shop_id` (PK, FK `shops`), `aceite_termos_em`, situação (rascunho/em_analise/ativo/suspenso), CNPJ, razão social, endereço fiscal, `documentos_validados_em`, `vendedor_novo_ate` (D-M4), teto por pedido |
| `mkt_categorias` | taxonomia fixa da beleza: cabelo, pele, maquiagem, unhas, barba, perfumaria, corpo e banho, equipamentos e móveis, descartáveis (sem intangíveis, D-M3) |
| `mkt_anuncios` | `shop_id`, `product_id` opcional (liga ao estoque interno), título, descrição, categoria, marca, GTIN/EAN, preço em centavos, estoque próprio **só se não houver `product_id`**, peso e dimensões, registro/notificação Anvisa quando cosmético, situação (rascunho/ativo/pausado/em análise/bloqueado), `tsvector` |
| `mkt_anuncio_fotos` | caminho no Storage, ordem, texto alternativo |
| `mkt_entrega_opcoes` | por loja: retirada (sim/não, instruções, prazo de retirada); entrega local (raio ou bairros, taxa fixa, prazo); envio (ligado, CEP de origem) |
| `mkt_carrinhos` / `mkt_carrinho_itens` | por cliente logado; preço **não** é gravado aqui |
| `mkt_reservas_estoque` | item, quantidade, `pedido_id`, expira com a Checkout Session (30 min) |
| `mkt_pedidos` | um por vendedor e por pagamento: `comprador_id` (imutável), itens congelados (preço, nome, foto), frete, comissão %, `checkout_session_id`, `payment_intent_id` do pagamento que o pagou, situação, versão, `nfe_chave`, `estoque_baixado_em` |
| `mkt_pagamentos` | um por `payment_intent_id` (único): pedido, charge, valor, `balance_transaction`, situação (seção 2.2) |
| `mkt_retencoes` | retenção de chargeback: loja, disputa, valor a reter, valor retido, estado, repasses alocados (seção 2.2) |
| `mkt_pedido_contato` | endereço e telefone do comprador para a entrega (seção 7): RLS de SELECT **só do comprador**; o vendedor lê apenas por `brizu_mkt_contato_do_pedido` (definer, mascarada após 90 dias, auditada em `mkt_acessos_dados`); teste negativo de leitura direta pelo vendedor |
| `mkt_pedido_eventos` | histórico append-only das transições (quem, quando, de → para, evidência) |
| `mkt_operacoes` | saga de dinheiro (seção 2.1): `pedido_id`, tipo (repasse/liberacao_reserva/liberacao_retencao/reembolso/reversao), motivo, tentativa, estado (solicitada/em_voo/confirmada/confirmada_tardia/falhou/cancelada/abandonada/a_conciliar/revisao_manual), `alvo_tipo` e `alvo_id` (pagamento, transfer ou retenção), valor, `chave_stripe` (única), `objeto_stripe_id`, `primeira_chamada_em`; **uma operação ativa por (alvo, tipo)**, estados ativos enumerados na seção 2.2 |
| `mkt_eventos_stripe` | `event.id` da Stripe (único) e quando foi processado |
| `mkt_movimentos` | **livro-caixa imutável**: `pedido_id`, `shop_id`, tipo (cobranca, taxa_stripe, comissao, reserva, liberacao_reserva, repasse, reembolso, reversao, chargeback_debito, chargeback_credito, taxa_disputa, retencao_chargeback, liberacao_retencao, perda_plataforma, saldo_negativo, compensacao, ajuste); **imutável por gatilho** (UPDATE/DELETE levantam erro, inclusive para o dono da tabela; correção é lançamento de `ajuste`), valor em centavos com sinal, `stripe_balance_transaction_id`, `stripe_object_id`, `chave_idempotencia` (única), `criado_em`; **único por (`stripe_balance_transaction_id`, tipo)** quando houver — a cobrança e a sua taxa vêm na MESMA balance transaction (`gross` e `fee`), então são dois lançamentos dessa transação; a reconciliação mapeia cada tipo de balance transaction esperado (charge, refund, transfer, transfer_reversal, adjustment de disputa, taxa de disputa); lançamentos internos sem saldo Stripe (comissão, reserva) são únicos pela `chave_idempotencia` |
| `mkt_envios` | modalidade, rastreio, transportadora (contador e validade do código ficam em `mkt_codigos_entrega`) |
| `mkt_codigos_entrega` | `pedido_id`, código de 6 dígitos, `tentativas_codigo`, `codigo_expira_em`; **RLS: só o comprador lê, ninguém escreve direto**. O vendedor nunca lê: valida por `brizu_mkt_confirmar_entrega(pedido, codigo)` (SECURITY DEFINER), que compara, conta tentativas e transiciona |
| `mkt_disputas` | **disputa interna e chargeback na mesma entidade**: pedido, `origem` (interna/chargeback), `stripe_dispute_id` (único, chargeback), `aberta_por`, motivo, aberta_em, prazo, resposta, decisão, `decidida_por`, evidências; **uma disputa aberta por pedido, qualquer origem** (índice único parcial) |
| `mkt_avaliacoes` | nota e comentário, só de quem comprou e recebeu — fase 3 |
| `mkt_perguntas` | perguntas públicas ao vendedor — fase 3 |
| `mkt_acessos_dados` | auditoria de leitura de endereço e telefone do comprador (quem, pedido, quando) |

**Estoque, numa fonte só:** com `product_id`, vale `products`; sem ele, vale `mkt_anuncios.estoque`.

- **Disponível = estoque − reservas ativas.** O estoque só diminui uma vez, na confirmação do pagamento; a reserva nunca mexe no estoque.
- Na criação da Checkout Session, o banco cria a reserva (trava de linha nos itens, **sempre na ordem do id do item**, para dois carrinhos nunca travarem em ordem oposta) se o disponível bastar. Sem disponível, não cria a sessão.
- **Sessão expirada:** apaga a reserva.
- **Cancelado ou reembolsado antes de sair da loja** (`em_separacao`, `pronto_para_retirada` vencido): o estoque volta **só se `estoque_baixado_em` existir** (seção 2.2), na mesma transação da transição; pedido que nunca baixou (reembolso por falta de estoque, cancelamento em `aguardando_pagamento`) não repõe nada. Depois de enviado, devolução física repõe estoque só quando o vendedor confirma o recebimento do item.
- **Pagamento confirmado:** na mesma transação, baixa o estoque e apaga a reserva.
- **Preço:** é congelado na sessão; o webhook confere que o valor cobrado é igual ao do pedido.
- **Pagamento depois da expiração** (o Pix pode confirmar tarde): o pedido já está `expirado`; o
  pagamento é **sempre reembolsado** (operação `reembolso`, motivo "pagamento após expiração") e o
  cliente é avisado para comprar de novo. Uma regra só, sem baixa de estoque tardia.

## 4. Máquina de estados do pedido (um por vendedor e por pagamento)

```
aguardando_pagamento → { pago | expirado (sessão vencida, reserva apagada) }
pago → em_separacao → { pronto_para_retirada | saiu_para_entrega | enviado }
  → [entrega_declarada →] entregue → concluido (repasse)
antes de "enviado/saiu" → cancelado (reembolso integral, estoque reposto)
enviado | saiu_para_entrega | entregue → devolucao_solicitada → [devolucao_postada → devolucao_entregue]
  → devolvido (confirmado pelo vendedor: reembolso + estoque; presumido ou decidido pela plataforma:
  reembolso, estoque não volta) | devolucao_recusada → devolvido (revisão a favor do comprador) | estado anterior
  (regras e prazos na seção 2.2)
pronto_para_retirada + prazo de retirada vencido → cancelado (reembolso integral)
{ enviado | saiu_para_entrega | entregue | concluido } → em_disputa → { estado anterior (improcedente / chargeback ganho) | reembolsado }
```

- **Só pagamento liquidado vira `pago`.** `checkout.session.completed` com `payment_status = paid`
  (cartão) ou `checkout.session.async_payment_succeeded` (Pix) transicionam; `checkout.session.completed`
  com `payment_status = unpaid` (Pix gerado, ainda não pago) só registra o `payment_intent_id` e não
  baixa estoque. O `payment_intent` é conferido na Stripe (`status = succeeded`) antes da transição.
- **Pagamento, expiração e cancelamento passam pela MESMA função** `brizu_mkt_registrar_pagamento`
  (trava no pedido, versão, `payment_intent_id` único, `event.id` deduplicado). Política por estado em
  que o pagamento chega:
  - `aguardando_pagamento` → `pago` (baixa o estoque) ou, sem disponível, `reembolsado` (motivo "sem estoque");
  - `expirado` ou `cancelado` (qualquer motivo) → o estado NÃO muda; cria a operação `reembolso`
    (motivo "pagamento após cancelamento") e registra o evento;
  - `pago` em diante com o MESMO `payment_intent_id` → evento repetido, ignorado;
  - `pago` em diante com OUTRO `payment_intent_id` (segundo pagamento do mesmo pedido, ex.: Pix pago
    duas vezes) → o pedido não muda; cria a operação `reembolso` (motivo "pagamento duplicado") para o
    segundo pagamento.
  A expiração da sessão (`checkout.session.expired`) só muda `aguardando_pagamento` → `expirado`; se o
  pedido já estiver `pago`, é ignorada.
- **Entrega declarada × confirmada:**
  - **Retirada e entrega local:** confirma com o **código de 6 dígitos** do cliente, que o vendedor digita no painel ao entregar.
    - O código é gerado no pagamento, guardado em `mkt_codigos_entrega` (só o comprador lê) e vale até o fim do prazo de retirada ou de entrega.
    - Aceita 5 tentativas por pedido, com bloqueio e alerta.
    - É validado no servidor, só para o vendedor do pedido.
    - Código certo leva direto a `entregue`.
  - **Declaração sem código** (o cliente não estava, por exemplo): fica em `entrega_declarada`, com foto e observação.
    - **Nunca vira `entregue` sozinha.** O cliente é avisado e confirma (vira `entregue`) ou contesta (abre disputa).
    - Sem resposta em 7 dias, vai para **revisão manual** da plataforma, que decide com as evidências; o repasse não corre enquanto isso.
  - **Transportadora:** o evento "entregue" vem do webhook assinado do agregador e é conferido pelo código de rastreio do pedido.
    - Evento repetido ou fora de ordem é ignorado e registrado.
- **Prazo de retirada:** padrão de 7 dias, configurável até 15. O cliente recebe lembrete no 3º dia e no último. Vencido o prazo, o pedido é cancelado com reembolso integral.
- **`concluido`:** acontece 7 dias após `entregue`, se não houver disputa aberta.
  - A rotina diária chama `brizu_mkt_liberar_repasse`, que trava o pedido, confere a ausência de disputa e lança o repasse no livro-caixa.
  - Abrir disputa e concluir disputam a mesma trava, então nunca acontecem juntos.
- **Disputa — janela, papéis e limites:**
  - **Quem abre:** só o comprador autenticado do pedido (`auth.uid() = comprador_id`); **uma aberta por vez** (outra pode ser aberta depois de decidida a anterior, dentro da janela do motivo).
  - **Janela:** até 7 dias depois de `entregue` (arrependimento, art. 49 do CDC) e até 30 dias para
    defeito aparente (art. 26, I). **"Não recebi"** pode ser aberta a partir de `enviado`/`saiu`
    quando o prazo de entrega prometido passar, até 30 dias depois dele. Depois disso, só pelo
    chargeback do cartão.
  - **Quem responde:** membro da loja vendedora, em até 3 dias úteis contados da **notificação
    entregue** (WhatsApp/e-mail com confirmação). Sem resposta, a disputa vai à decisão da plataforma
    com presunção a favor do comprador; se o repasse já saiu, a decisão é sempre da plataforma.
  - **Quem decide:** só o papel plataforma (dono do Brizu / suporte), com registro de quem decidiu.
  - **Limite:** o reembolso de uma disputa é no máximo o valor pago no pedido.
  - **Depois do repasse:** disputa procedente cria as operações `reembolso` e `reversao` (seção 2.1);
    o que a reversão não cobrir vira saldo negativo. Disputa improcedente devolve o pedido ao estado
    anterior. Testes negativos de autorização: outra conta não abre, outra loja não responde,
    vendedor não decide.
- **Cancelamento (função `brizu_mkt_cancelar`, mesma trava e versão do pedido):** comprador até
  `em_separacao`; vendedor até `pronto_para_retirada` (antes de sair; com motivo, conta na reputação);
  plataforma em qualquer estado ANTES de sair. Depois de `enviado`/`saiu`, não existe cancelamento:
  só **devolução** (`devolucao_solicitada` → `devolvido` com o recebimento confirmado pelo vendedor →
  reembolso e estoque reposto), aberta pelo comprador no prazo do CDC ou pela plataforma. Todo
  cancelamento depois de `pago` cria a operação `reembolso`.
- **Revisão manual** (entrega declarada sem resposta, conciliação): prazo de 5 dias úteis; vencido,
  alerta escalonado ao dono a cada dia; o dinheiro do pedido fica retido até a decisão.
- **Prazo de separação:** o vendedor tem 2 dias úteis para separar. Passado o prazo, o pedido é cancelado com reembolso e a reputação do vendedor cai.

## 5. Entrega

1. **Retirada:** endereço e horário da loja (os dados que já existem), com código de confirmação.
2. **Entrega local:** a loja define raio ou bairros e a taxa. A distância vem do `latitude/longitude` da loja e do CEP do cliente.
3. **Correios e transportadoras:** integração por agregador (hipótese: **Melhor Envio**, com cotação, compra de etiqueta e rastreio por webhook assinado).
   - **O Brizu não intermedeia a etiqueta:** o vendedor paga a etiqueta direto no agregador, com a
     conta dele. O frete cobrado do cliente no checkout vai integral para o vendedor (fora da base da
     comissão) e entra no repasse. Assim não há dupla cobrança nem lançamento de etiqueta.
   - Peso e dimensões são obrigatórios para habilitar envio.
   - É a fase 3; as fases 1 e 2 já vendem com retirada e entrega local.

## 6. Telas

- **Cliente:**
  - vitrine `/produtos` com busca, filtros de categoria e preço, "perto de mim" e ordenação;
  - página do produto `/produto/$slug`;
  - aba "Produtos" na página da loja;
  - carrinho agrupado por vendedor, com um pagamento por grupo;
  - checkout (Stripe);
  - "Minhas compras", com situação, rastreio, **código de confirmação**, confirmar ou contestar entrega e abrir disputa.
- **Vendedor (painel):**
  - Vender › Ativar vendas: a Stripe pelo fluxo de onboarding que já existe, mais os dados fiscais;
  - Anúncios;
  - Pedidos: fila, separação, digitar o código de entrega, informar a NF-e;
  - Entrega;
  - Repasses: previsto, retido, liberado, pago e saldo negativo, todos lidos do livro-caixa;
  - Disputas.
- **Plataforma (dono do Brizu):**
  - moderação de anúncios e de vendedores;
  - disputas e revisão de entregas declaradas;
  - reconciliação diária;
  - comissões;
  - vendedores suspensos.
- Todas as telas seguem a especificação visual do Brizu (documento do dono, fora do repositório) e funcionam a 390 px.

## 7. Regras de conformidade

- **Cosméticos:** os de grau 2 exigem registro e os de grau 1, notificação na Anvisa.
  - O campo é obrigatório nas categorias de cosmético.
  - O anúncio fica "em análise" até a moderação conferir.
  - Medicamentos, produtos de uso profissional restrito e itens sem registro são proibidos.
- **Nota fiscal (D-M2):** o vendedor é o fornecedor legal; o Brizu é intermediário.
  - O cadastro exige CNPJ (MEI incluso), razão social e endereço fiscal, validados pela moderação.
  - A **chave da NF-e é obrigatória para liberar o repasse** de cada pedido, e o pedido sem nota fica retido.
  - O Brizu emite NFS-e da comissão. A forma exata é decisão a confirmar com o contador **antes do L5**, e é condição de aceite da fase 2.
- **CDC:** o checkout informa arrependimento de 7 dias, preço total com frete e prazo, e oferece canal de atendimento e disputa.
- **LGPD (matriz de acesso, com RLS e testes):**
  - **Cliente:** vê os próprios pedidos, endereços e disputas.
  - **Vendedor:** vê nome, telefone e endereço de entrega **só dos pedidos dele** e **só até 90 dias** após a conclusão.
    - Os dados pessoais do comprador ficam numa tabela à parte (`mkt_pedido_contato`) **sem política de SELECT para o vendedor**: ele não lê direto pela API.
    - O painel lê por `brizu_mkt_contato_do_pedido(pedido)` (SECURITY DEFINER): confere que o pedido é da loja, devolve mascarado depois de 90 dias e grava cada leitura em `mkt_acessos_dados`.
  - **Transportadora:** recebe nome, endereço e telefone pelo agregador, na base legal de execução de contrato, informada na política de privacidade.
  - **Plataforma:** acesso de suporte e disputa, auditado.
  - **Retenção:** dados fiscais e financeiros por 5 anos (obrigação legal). Carrinho e reservas vencidas são apagados em 30 dias.
  - **Exclusão de conta do cliente:** mantém só o exigido por lei, com identificadores pessoais pseudonimizados.

## 8. Lotes de execução

Cada lote vale um commit local, CI verde e aprovação de Codex + Qwen; lotes de dinheiro e banco passam
pela revisão adversarial. Lotes da mesma fase sem arquivos em comum rodam em sessões paralelas.

| Fase | Lote | Conteúdo | Aceite (resumo) | Depende de |
|---|---|---|---|---|
| 0 | **L0 Prova na conta Stripe** (dono) | Checkout com Pix e cartão, Connect Express, transfer com `transfer_group` e `source_transaction`, refund, reversão, metadados no objeto criado | IDs e estados observados registrados no plano | — |
| 1 | **L1 Banco** | tabelas, RLS, livro-caixa, saga (`mkt_operacoes`), eventos Stripe, funções de transição, `brizu_mkt_registrar_pagamento`, reserva de estoque, comissão, `brizu_mkt_liberar_repasse` | provas SQL de cada transição; corridas conclusão × disputa e expiração × Pix tardio; Pix depois de cancelamento gera reembolso; evento duplicado não transiciona; isolamento entre lojas e autorização da disputa | — |
| 1 | **L2 Vendedor** | ramo `cosmeticos`, `mkt_vendedores` ligado a `tenant_payment_accounts` (sem segunda cópia do Connect), dados fiscais, moderação | teste do onboarding com o mesmo `shop_id`, `account.updated` refletindo na venda | L1 |
| 1 | **L3 Anúncios** | painel, fotos, Anvisa, moderação | anúncio de cosmético sem Anvisa não publica | L1 |
| 2 | **L4 Vitrine** | `/produtos`, busca, filtros, página do produto, SEO | 390 px, ponta a ponta | L3 |
| 2 | **L5 Carrinho e checkout** | carrinho por vendedor, frete (retirada e local), reserva de estoque, Checkout Session, webhook de pagamento | duas compras da última unidade: uma paga, a outra recusada antes de cobrar; Pix tardio sem estoque é reembolsado | L0, L1, L2, L3, decisão fiscal |
| 2 | **L6 Pedidos, disputa mínima e repasse** | código de confirmação, entrega declarada, prazo de retirada, **disputa mínima** (abrir, responder, decidir), conclusão em 7 dias, worker do outbox (transfer, reembolso, reversão), chargeback, reconciliação que repara | nenhum repasse sem entrega confirmada e prazo cumprido; disputa congela; tempo esgotado na Stripe vira `a_conciliar` e a conciliação fecha sem duplicar; reembolso pós-repasse fecha só com as duas operações | L5 |
| 3 | **L7 Transportadora** | Melhor Envio: cotação, etiqueta, rastreio por webhook assinado | evento fora de ordem ignorado | L6 |
| 3 | **L8 Confiança** | avaliações, perguntas, reputação | só quem recebeu avalia | L6 |

O **primeiro repasse só existe no L6, que já traz a disputa mínima**: nenhuma fase libera dinheiro sem
canal de contestação.

Paralelismo possível: L2 ∥ L3 depois do L1; L4 ∥ L5 depois do L3; L7 ∥ L8 depois do L6.

## 9. Riscos

- **Conta Stripe e Connect no Brasil:** confirmar na conta real (hipótese da seção 2; D2 do plano).
- **Fraude e chargeback:** o saldo da plataforma responde. Mitigações:
  - repasse só com entrega confirmada e 7 dias;
  - código de confirmação;
  - revisão manual de entrega declarada de vendedor novo;
  - reserva e teto (D-M4);
  - Radar;
  - livro-caixa com saldo negativo compensado.
- **Fiscal:** a forma da NFS-e da comissão depende do contador e bloqueia o L5.
- **Moderação de cosméticos:** a carga operacional cresce com o volume. Começar com análise manual e regra automática por categoria.
- **Escopo:** é o maior módulo do Brizu. Lançar a fase 2 (retirada e entrega local, com disputa mínima) antes de abrir a fase 3.

## 10. Pendências de desenho para o L1 (registradas na 10ª rodada)

O desenho está fechado para começar o L1; estes pontos de detalhe são decididos e provados no
próprio L1/L6, com teste, sem mudar a arquitetura:

- diagrama da seção 4 redesenhado a partir das seções 2.2 e 4 (inclui `aguardando_pagamento →
  reembolsado`, `devolucao_reembolsada`, `estornado`);
- ordem das travas aplicada em cada função (loja → pedido → itens), com teste de concorrência;
- quem arca a taxa de disputa da Stripe (proposta: a mesma regra da matriz de quem paga);
- teto de tempo para `revisao_manual` de reembolso ao cliente (proposta: 2 dias úteis e o dono é
  acionado todo dia);
- texto da seção 2 sobre "frete de transportadora repassado ao agregador" alinhado à seção 5 (o Brizu
  não intermedeia etiqueta).
- **chargeback parcial** (11ª rodada): o estorno vale só pelo valor disputado — o pagamento ganha
  `valor_estornado` e só vai a `estornado` quando ele cobre o total; o pedido só vai a
  `reembolsado` no estorno total;
- **teto da reversão**: `reversao` = mín(valor disputado − retido, valor do transfer ainda não
  revertido); o que passar disso vira `saldo_negativo`;
- `devolucao_reembolsada` entra na máquina canônica da seção 4 (de `devolucao_postada` ou do
  registro na loja, para `devolvido` com o recebimento confirmado).
