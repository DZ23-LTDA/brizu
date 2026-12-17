# Roteiro: passar o Brizu com o leitor de tela NVDA

Para a dona (ou quem for executar). Não precisa saber programar. Reserve cerca de 40 minutos, com o
som ligado. O NVDA é gratuito e fala em voz alta o que está na tela.

**De onde vieram as falas esperadas:** da árvore de acessibilidade das telas, lida no navegador de
teste sobre o build do commit `62023a1` (partes 1 a 3; as falas de confirmar, passos 3.6 a 3.8, vêm do código e do teste e2e que passou, não da leitura da árvore) e dos testes de acessibilidade (partes 4 a
7). **Não são de uma escuta real.** A ordem das palavras no NVDA pode variar; o que importa é a
informação chegar. Se a tela mudou desde então, anote o que ouviu.

## Antes de começar

1. Baixe o NVDA em <https://www.nvaccess.org/download/>. Na instalação, "Criar cópia portátil" não
   mexe no resto do computador.
2. Abra o NVDA. A tecla "NVDA" é a tecla **Insert**.
3. Ligue o registro escrito da fala: Insert + N → Ferramentas → **Visualizador de fala**. É de lá
   que se copia o que anotar.
4. Teclas: **Tab** (próximo botão ou campo), **Shift + Tab** (anterior), **Enter** (acionar),
   **Espaço** (marcar), **setas** (ler linha a linha; trocar de guia), **H** (próximo título),
   **D** (próxima região), **Esc** (fechar), **Ctrl** (calar o NVDA).
5. Use o Chrome, sem mouse.
6. Você vai precisar do endereço do sistema, de uma **loja de teste** e do login de dona dela (peça
   ao orquestrador). Não use dados de cliente de verdade.

Em cada passo marque **OK** ou **FALHOU**. Se falhou, escreva o que o NVDA disse (copie do
visualizador) ou "ficou calado". Nas tabelas, o que está entre `< >` (loja, cidade,
serviço, duração, preço, profissional, cliente, dia, hora, data, nome) é o da sua loja de teste ou o
que você digitou.

Para as partes 4 a 7 (opcionais, se quiser ir além), peça também ao orquestrador:

- parte 4: uma conta de **cliente** de teste com um horário marcado;
- parte 5: o **link do lembrete** de um horário de teste (o agendamento da parte 1, sem entrar, não
  mostra esse link);
- parte 6: nada além do app já aberto pelo menos uma vez neste navegador (é o que guarda a página
  "sem conexão");
- parte 7: só quem tem a conta super_admin de teste.

## 1. Agendar pelo /agendar (como cliente, sem entrar)

| Passo | O que fazer                                                 | O que o NVDA deve dizer                                                                                                                                                                  | OK / falhou |
| ----- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 1.1   | Abrir o endereço da loja (`/<loja>`) e apertar H            | A aba diz "`<loja>` em `<cidade>` \| Brizu"; "`<loja>`, título nível 1"                                                                                                                  |             |
| 1.2   | Tab até "Agendar agora" e Enter                             | "Agendar agora, link"; a aba passa a "Agendar Horário em `<loja>` — Brizu"                                                                                                               |             |
| 1.3   | Apertar H                                                   | "Escolha o serviço, título nível 1"                                                                                                                                                      |             |
| 1.4   | Tab até o serviço                                           | "`<serviço>` `<duração>` `<preço>`, botão" (nome, duração e preço juntos)                                                                                                                |             |
| 1.5   | Enter                                                       | Se houver mais de um profissional, "Escolha o profissional"; escolha com Enter. Depois, **sem apertar nada**: "Escolha a data, título nível 1"                                           |             |
| 1.6   | Ler a tela com a seta para baixo                            | Onde você está ("Passo 3 de 4"), o serviço e o profissional escolhidos, cada um com "Trocar …, botão"                                                                                    |             |
| 1.7   | Tab até um dia e Enter                                      | "`<dia da semana>` `<dia>` `<mês>`, botão"; depois "Horários de `<dia/mês>` logo abaixo dos dias, neste passo". Apertando H: "Escolha o horário, título nível 2"                         |             |
| 1.8   | Tab até um horário e Enter                                  | "`<hora>`, botão", agrupado em "Manhã", "Tarde" ou "Noite"; depois "Resumo do agendamento, título nível 1"                                                                               |             |
| 1.9   | Seta para baixo                                             | Estabelecimento, Serviço, Profissional, Quando (data e hora) e Valor                                                                                                                     |             |
| 1.10  | Tab até "Continuar para confirmação" e Enter                | "Seus dados, título nível 1"                                                                                                                                                             |             |
| 1.11  | Tab até "Finalizar Agendamento" e Enter, sem preencher nada | Foco em "Nome", com "inválido" e "Informe seu nome"                                                                                                                                      |             |
| 1.12  | Tab até "Telefone"                                          | "Telefone, inválido", "Use um telefone do Brasil com DDD."                                                                                                                               |             |
| 1.13  | Preencher Nome e Telefone; Tab até o fim                    | "Lembrar meus dados neste aparelho, caixa de seleção"; "Pagar no estabelecimento Pague após o atendimento, botão de opção, marcado"; "Finalizar Agendamento · `<preço>` no local, botão" |             |
| 1.14  | Enter em "Finalizar Agendamento"                            | **Sozinho:** "Agendamento solicitado!, título nível 1" (ou "Agendamento confirmado!")                                                                                                    |             |
| 1.15  | Seta para baixo e Tab                                       | "A empresa recebeu sua solicitação…"; "Adicionar ao calendário, agrupamento", "Salvar no calendário", "Google Agenda", "Fazer novo agendamento"                                          |             |

**Se a loja ligou "Clientes escolhem primeiro o profissional"** (ajuste da dona no painel), os passos
1.3 a 1.5 mudam de ordem: primeiro "Escolha o profissional, título nível 1" (há também "Sem
preferência") e depois "Escolha o serviço, título nível 1". O resto é igual. Anote qual das duas
ordens a sua loja de teste usa.

## 2. Entrar no painel

| Passo | O que fazer                                      | O que o NVDA deve dizer                                                                                                                                                                              | OK / falhou |
| ----- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 2.1   | Abrir `/login` e apertar H                       | "Acesse sua conta, título nível 1" (a aba diz "Login \| Brizu — Acesse sua Conta")                                                                                                                   |             |
| 2.2   | Apertar Tab várias vezes, uma parada de cada vez | Nesta ordem: "E-mail, campo de edição", "Esqueceu a senha?, botão", "Senha, campo protegido", "Mostrar senha, botão", "Lembrar e-mail neste dispositivo, caixa de seleção, marcado", "Entrar, botão" |             |
| 2.3   | Senha errada e Enter                             | "E-mail ou senha incorretos"                                                                                                                                                                         |             |
| 2.4   | Senha certa e Enter                              | A página seguinte é anunciada; se o NVDA ficar calado, anote                                                                                                                                         |             |
| 2.5   | No painel, recarregar (F5), Tab uma vez, Enter   | "Pular para o conteúdo, link"; o foco vai ao conteúdo sem passar pelo menu                                                                                                                           |             |
| 2.6   | Apertar H                                        | "O que vamos resolver hoje?, título nível 1"; depois "Hoje, `<dia da semana>`, `<data>`, título nível 2"                                                                                             |             |
| 2.7   | Se a loja estiver em teste, ler o aviso          | "Seu período de teste termina em … dias." e "Ver planos, link"                                                                                                                                       |             |

## 3. Confirmar um agendamento

Use o horário que você pediu na parte 1 (ele entra como "Aguardando").

| Passo | O que fazer                                                                              | O que o NVDA deve dizer                                                                                                                  | OK / falhou |
| ----- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 3.1   | No menu, Enter em "Agenda" (ou abrir `/admin/agenda`)                                    | A aba diz "Agenda — Brizu"; H: "Agenda, título nível 1"                                                                                  |             |
| 3.2   | Tab até "Data"; digitar o dia, o mês e o ano do horário (dois, dois e quatro algarismos) | "Data, editar data"; cada parte digitada é lida                                                                                          |             |
| 3.3   | Tab até as guias                                                                         | "Dia, guia, selecionada"                                                                                                                 |             |
| 3.4   | Tab até "Ir para os agendamentos do dia" e Enter                                         | O foco vai ao horário: "`<cliente>` `<serviço>` Aguardando `<duração>` `<preço>`, botão"                                                 |             |
| 3.5   | Voltar às guias (Shift + Tab) e usar a seta para a direita até "Por situação"            | "Por situação, guia, selecionada"; H: "Aguardando, título nível 3"                                                                       |             |
| 3.6   | Ler o cartão com a seta para baixo                                                       | "`<hora>`, `<cliente>`", "`<serviço>`, `<preço>`", "Confirmar agendamento de `<cliente>` às `<hora>`, botão", "Concluir, botão"          |             |
| 3.7   | Tab até "Confirmar agendamento de …" e Enter                                             | "Agendamento de `<cliente>` confirmado"; o foco vai para o cartão do mesmo atendimento: "`<hora>`, `<cliente>`, Confirmado, agrupamento" |             |
| 3.8   | Seta para baixo e Tab, sem voltar ao começo                                              | O mesmo horário, agora na coluna "Confirmado", só com "Concluir, botão"                                                                  |             |

**Anote como falha** se, depois de confirmar, a leitura voltar ao começo da página ou o aviso não
disser o nome do cliente.

## 4. Cliente: Minha conta (entre com uma conta de cliente que tenha um horário marcado)

| Passo | O que fazer                                                                     | O que o NVDA deve dizer                                                                    | OK / falhou |
| ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------- |
| 4.1   | Abrir "Minha conta" e apertar Tab                                               | "Pular para o conteúdo, link" antes de tudo                                                |             |
| 4.2   | Apertar H                                                                       | "Próximos agendamentos, título nível 1"                                                    |             |
| 4.3   | Tab até o menu de baixo                                                         | "Minha conta, navegação"; **só** a aba da tela em que você está é dita como "página atual" |             |
| 4.4   | Abrir Agendar, Histórico, Pacotes, Fidelidade e Perfil, apertando H em cada uma | Cada tela começa com o próprio nome como título nível 1, mesmo vazia                       |             |
| 4.5   | No Histórico, ler um item                                                       | O estado em português ("Confirmado", "Cancelado"), nunca em inglês                         |             |
| 4.6   | Em Início, Tab até "Remarcar" e Enter; depois Esc                               | "Remarcar agendamento, diálogo"; o foco volta ao botão "Remarcar"                          |             |
| 4.7   | Tab até "Cancelar" e Enter                                                      | "Cancelar agendamento, diálogo", com a data e se há cobrança                               |             |
| 4.8   | Confirmar o cancelamento                                                        | "Agendamento cancelado", e a leitura continua na página (não some)                         |             |

## 5. Cliente sem conta: link do horário (o que vem no lembrete)

| Passo | O que fazer                                                 | O que o NVDA deve dizer                                                               | OK / falhou |
| ----- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------- |
| 5.1   | Abrir o link do lembrete e apertar H                        | O dia e a hora do horário, título nível 1                                             |             |
| 5.2   | Tab até "Vou comparecer" e Enter                            | "Presença confirmada. Até lá!"; a leitura vai para o título                           |             |
| 5.2a  | Tab até "Remarcar" e Enter; depois "Manter o horário atual" | "Escolha o novo horário, título nível 2"; ao fechar, o foco volta a "Remarcar"        |             |
| 5.2b  | Remarcar de verdade: escolher data, horário e confirmar     | A pergunta com data e hora; depois "Horário remarcado. Até lá!" e a leitura no título |             |
| 5.3   | Tab até "Cancelar horário" e Enter; depois Esc              | "Cancelar este horário?, diálogo de alerta"; o foco volta ao botão                    |             |
| 5.4   | Cancelar de verdade                                         | "Horário cancelado, título nível 1", sem precisar procurar                            |             |
| 5.5   | Abrir o mesmo link de novo                                  | O NVDA diz que o horário está cancelado ou que o link não vale mais                   |             |

## 6. Sem internet (aplicativo instalado ou site; desligue o Wi-Fi do computador)

| Passo | O que fazer                                                            | O que o NVDA deve dizer                                                                                     | OK / falhou |
| ----- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------- |
| 6.1   | Com qualquer tela do app aberta, desligar o Wi-Fi                      | "Você está sem conexão. Agendar, salvar e carregar só funcionam com internet." (sozinho, sem mexer no foco) |             |
| 6.2   | Ligar o Wi-Fi de novo                                                  | "A conexão voltou." (e o aviso some em poucos segundos)                                                     |             |
| 6.3   | Com o Wi-Fi desligado, abrir /agendar/<loja> ou o painel numa aba nova | Título "Sem conexão com a internet", nível 1; o Tab chega em "Tentar novamente, link"                       |             |
| 6.4   | Apertar Enter em "Tentar novamente" ainda sem internet                 | "Tentando conectar…" e a página continua a mesma                                                            |             |
| 6.5   | Ligar o Wi-Fi com essa página aberta                                   | "A conexão voltou. Abrindo a página…" e a tela de verdade abre sozinha                                      |             |

## 7. Plataforma (só quem é super_admin; use a conta de teste, nunca a real em produção)

| Passo | O que fazer                                                         | O que o NVDA deve dizer                                                                              | OK / falhou |
| ----- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------- |
| 7.1   | Abrir /platform com a conta que ainda não passou pelo segundo fator | "Código de verificação, título nível 1"; o foco já está no campo "Código"                            |             |
| 7.2   | Digitar o código de 6 dígitos e Enter em "Verificar"                | A área abre; "Navegação de Brizu" existe como região                                                 |             |
| 7.3   | Apertar Tab uma vez                                                 | "Pular para o conteúdo, link"; Enter leva a leitura ao conteúdo (a lista de abas não é lida de novo) |             |
| 7.4   | Em Empresas: Tab pela tabela                                        | Cada linha diz "Mostrar <loja> na vitrine, interruptor" e "Ações de <loja>, botão"                   |             |
| 7.5   | Em Usuários: Tab pela tabela                                        | "Ver detalhes de <nome>, botão" em cada linha; o filtro diz "Filtrar por função"                     |             |
| 7.6   | Em Licenças                                                         | Cada barra diz "Profissionais em uso em <loja>" com a porcentagem                                    |             |

## Ao terminar

Mande ao orquestrador as linhas marcadas "falhou", com o que o NVDA disse. Desligue o NVDA com
Insert + Q.

## Outras coisas que já se sabe (anote se incomodou de verdade)

- Na grade do dia há um botão a cada 15 minutos (o atalho do passo 3.4 pula todos).
- Depois de trocar de tela pelo menu, o foco continua no menu (use D ou H para ir ao conteúdo).
- A região de avisos do sistema se chama "Avisos alt+T".

Os passos 4 a 7 são os itens 5.9 a 5.12 da pendência do NVDA.
