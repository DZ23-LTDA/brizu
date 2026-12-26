# PROPOSTA — aviso sobre assistente automática e inteligência artificial

**Status: aguarda aprovação da dona. NÃO publicada.** As páginas `/politica` e `/lgpd` não foram
alteradas. Esta redação é uma proposta técnica, não um parecer jurídico.

## Antes de publicar (pendências da dona)

- Contrato de tratamento de dados com cada provedor em uso (hoje: OpenAI como principal e
  Google Gemini como reserva), com proibição de treino sobre os dados.
- Mecanismo de transferência internacional válido (LGPD art. 33; Resolução CD/ANPD 19/2024), em
  geral cláusulas-padrão contratuais.
- Confirmar o serviço de voz usado para transcrever e falar áudios, e incluí-lo na lista.

## Texto proposto para `/politica`, item 3 (Compartilhamento)

> Não vendemos seus dados. Compartilhamos apenas com operadores e suboperadores necessários para
> prestar o serviço: hospedagem, pagamentos, mensageria e, quando a empresa usa o atendimento
> automático, **provedores de inteligência artificial** (atualmente OpenAI e Google), sob contrato
> de tratamento de dados e sem uso das suas mensagens para treinar modelos.

## Texto proposto para `/politica`, seção nova "Atendimento automático"

> Quando você conversa pelo WhatsApp com uma empresa que usa o Brizu, quem pode responder é uma
> **assistente virtual**, um programa de computador. Ela diz isso quando você pergunta, e você pode
> pedir para falar com uma pessoa escrevendo "atendente".
>
> Para responder, enviamos ao provedor de inteligência artificial as mensagens recentes da conversa,
> imagens que você mandar, os dados da empresa (serviços, horários, profissionais) e o seu primeiro
> nome. **Não enviamos o telefone nem o nome completo do seu cadastro**; o que você mesmo escrever
> numa mensagem segue como está. Documentos não são enviados: vão para a equipe da empresa. Áudios são transcritos por um serviço de voz antes de serem respondidos.
>
> Evite mandar pela conversa informações de saúde ou outros dados sensíveis que não sejam
> necessários para o seu atendimento.
>
> Esses provedores podem processar os dados **fora do Brasil**, com as garantias exigidas pela Lei
> Geral de Proteção de Dados.

## Texto proposto para `/lgpd`, em "Bases legais"

> Atendimento e agendamento pedidos por você são tratados para executar o contrato ou os
> procedimentos preliminares a ele (art. 7º, V). A empresa que você contata é a controladora dos
> seus dados; o Brizu é operador, e os provedores citados na Política são suboperadores.

## O que o código já garante

- Ao provedor de texto vão só o primeiro nome (ou "cliente"); o nome completo e o telefone são
  retirados do histórico enviado (`src/lib/sofia/sofia-apresentacao.ts`).
- A reserva automática usa só OpenAI e Gemini, salvo configuração explícita
  (`AI_FALLBACK_PROVIDERS`).
- Documentos vão para a equipe, sem passar pelo provedor.
- O histórico consultado pela assistente traz só horários em aberto.
- No assistente de chat do painel (usado pela equipe), as ferramentas que listam ou consultam
  clientes entregam ao provedor só o primeiro nome e uma referência interna (`client_id`), sem
  telefone, sobrenome nem o código do botão de confirmação; ao preparar uma mensagem, o servidor
  resolve o telefone pela ficha da própria loja (`src/lib/sofia/sofia-chat-visao-do-modelo.ts`).

## O que o código NÃO garante

- O que a própria pessoa escreve nas mensagens vai como está (o próprio nome completo, nomes de
  terceiros, saúde).
- No chat do painel, o que a equipe digita (um nome completo, um telefone colado) vai como está, e
  o assistente mostra só o primeiro nome dos clientes, então dois clientes com o mesmo primeiro
  nome aparecem iguais no texto.
- Telefones de terceiros escritos na conversa não são retirados.
- Imagens seguem para o provedor.
