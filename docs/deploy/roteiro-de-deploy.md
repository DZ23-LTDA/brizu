# Roteiro de deploy do Brizu

Passo a passo único para a dona e o operador levarem o Brizu para produção.
Junta, numa ordem só, o que os lotes deixaram registrado em `docs/deploy/`. Os
documentos detalhados continuam valendo, e este roteiro aponta para eles:

- `docs/deploy/pre-voo.md` e `docs/deploy/pre-voo-migracoes.sql`;
- `docs/deploy/coolify-variaveis.md`;
- `docs/deploy/cobranca-cliente-final.md`;
- `docs/deploy/pre-voo-indices-20261124002670-concurrently.sql` (etapa 2.3, antes do push);
- `docs/deploy/indices-pos-deploy.sql` e `docs/deploy/pos-voo-migracoes.sql`;
- `supabase/verificacoes/deploy-rotinas-agendadas.sql`;
- `scripts/cutover/reconciliar-acl-funcoes.sql`.

Riscos do `PLANO-BRIZU.md` cobertos aqui: **R2** (Pix pendente duplicado),
**R7** (sessões da Stripe abertas), **R9** (lojas fora de America/Sao_Paulo),
**R12** (segredo trocado depois do agendamento) e **R16** (rota de push nativo
continua desligada).

## Como ler este roteiro

Cada passo traz cinco coisas:

- **Fazer:** a ação.
- **Comando:** o que rodar.
- **Esperado:** o resultado certo.
- **Se der diferente:** o que fazer.
- **Voltar atrás:** como desfazer.

**BLOQUEADOR** quer dizer: pare e não siga para o próximo passo até resolver.

**Conexão com o banco de produção.** Use `psql` com a conexão em
`PGHOST`, `PGPORT`, `PGUSER=postgres` e `PGDATABASE`, e a senha no
`~/.pgpass`. **Nunca** cole a URL com senha na linha de comando, em
mensagem ou em arquivo: ela fica no histórico do terminal. Onde um documento
antigo mostra `psql "$DATABASE_URL"`, use a forma acima.

**Quem faz o quê.**

- **Dona:** as decisões, o painel da Stripe, o painel da Woovi, a aprovação
  da limpeza da Woovi e o aviso às lojas.
- **Operador:** os comandos.

Este roteiro não guarda nenhum segredo. Os valores ficam no Coolify e no Vault
do Supabase.

## Visão geral (a ordem que não pode mudar)

1. **Dias antes (etapa 0):** variáveis, segredos do Vault, TOTP do
   super_admin, CI verde, ensaio da volta das migrações pendentes (0.4b),
   backup e configuração do Supabase Auth (incluindo o modelo de e-mail com
   o código).
2. **Pré-checagens, só leitura (etapa 1):** `pre-voo-migracoes.sql` e
   `scripts/deploy/pre-checagens.sql`.
3. **Janela de manutenção (etapa 2):** o app antigo é **parado** antes de
   tudo.
4. **Migrações (etapa 3):** na ordem dos arquivos, com o caso especial da 001600.
5. **ACL do corte (etapa 4):** logo depois das migrações; em seguida, o
   esquema do PostgREST é recarregado e os payloads da agenda são ensaiados
   contra a base migrada (4.1).
6. **Servidor novo (etapa 5):** sobe só agora, logo depois da ACL e do 4.1.
7. **Depois do deploy (etapa 6):** índices, pós-voo, rotinas agendadas,
   teste de fumaça e conferências.

**Por que o app antigo para antes das migrações.** Quatro exigências dos lotes
só são cumpridas com as duas versões nunca no ar ao mesmo tempo, e com o
código antigo nunca rodando sobre o banco novo:

- **Sem sobrepor versões (001740):** a versão antiga não enxerga as chaves de
  repetição novas, e um reembolso repetido seria executado duas vezes
  (`docs/deploy/coolify-variaveis.md`, seção 4).
- **Fidelidade (001800 a 001840):** essas migrações vão juntas, antes do
  código, com o resgate parado (`docs/deploy/pre-voo.md`, "Exigências de
  ordem").
- **Convite do pré-cadastro (002080), sem período de convivência:** a ordem é
  migração, depois ACL do corte, depois servidor novo, sem intervalo. Com o
  código antigo sobre o banco novo, toda emissão de convite falha (a função
  passou de quatro para oito argumentos). Na ordem inversa, a lista do
  `/platform/activations` cai inteira (pede a coluna `invite_version`, que só
  existe depois da migração) e a ACL do corte falha.
- **Barreira contra Pix novo (R2):** com o app antigo parado, nenhum Pix
  nasce entre a conferência e a 001400 (`docs/deploy/pre-voo.md`, "Barreira
  contra Pix novo na janela").

**Custo:** o site fica fora do ar durante a janela. Avise as lojas e escolha
um horário de pouco movimento. Os avisos que chegarem com o site fora do ar:

- os da Stripe são reenviados por ela, e a etapa 6.5b confere os pagamentos;
- os da Woovi podem se perder, e a etapa 6.5 pergunta à Woovi o estado real
  de todos os Pix pendentes.

---

## Etapa 0 — Dias antes

### 0.1 Variáveis do Coolify

- **Fazer:** acertar as variáveis do ambiente de produção conforme
  `docs/deploy/coolify-variaveis.md`, seções 1 a 3. Para a cobrança do
  cliente final, ver também `docs/deploy/cobranca-cliente-final.md`, seção 2.
  As mais críticas:
  - `TURNSTILE_SECRET` e `TURNSTILE_SITE_KEY`: sem elas, o agendamento e o
    login por WhatsApp são recusados;
  - `STRIPE_ENV`: sempre definida;
  - `NODE_ENV=production`: só em execução, não no build;
  - `STRIPE_LIVE_API_KEY`;
  - `CRON_SECRET`: o mesmo valor do Vault (0.2);
  - as quatro variáveis de origem do site (`SITE_ORIGIN`, `PUBLIC_APP_URL`,
    `PUBLIC_SITE_URL`, `PUBLIC_APP_HOST`), todas iguais;
  - `PLATFORM_FEE_*` válidas, ou `PLATFORM_FEE_MODE=NONE`;
  - `TRUSTED_IP_HEADER` vazio;
  - `SUPABASE_SERVICE_ROLE_KEY` no formato novo de chaves do Supabase: o
    banco precisa recebê-la como `auth.role() = 'service_role'` (a
    conferência de faltas na Stripe da 001710 e as funções só para
    `service_role` dependem disso). Confira com uma chamada de teste do
    servidor antes de abrir a janela;
  - `HSTS_ENABLED=true` só depois de confirmar que o domínio abre só em https;
  - `BRIZU_TESTE_SEM_BANCO` **ausente**. É a válvula que só os testes do build
    usam para subir sem banco; em produção ela não pode existir. Se aparecer, a
    partida falha: ela só vale com o servidor escutando no endereço local
    (`NITRO_HOST` ou `HOST`) e sem nenhuma configuração do
    Supabase, nem a embutida no build. O servidor confere, ao subir, as
    obrigatórias `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` e
    `SUPABASE_SERVICE_ROLE_KEY`: se faltar uma, ele não sobe e o log diz o nome
    (`src/lib/config/ambiente.server.ts`). Opcional com formato errado aparece
    no log como aviso, com o nome e sem o valor.
  - `STRIPE_API_SIMULADA_URL` **ausente** (bloqueador, como a válvula sem banco).
    É a válvula que só o e2e usa para o cliente da Stripe falar com a Stripe
    simulada local; em produção ela não pode existir. Se aparecer, a partida
    falha e toda criação do cliente da Stripe também: ela só vale com as seis
    condições juntas (servidor no endereço local, URL http local, `STRIPE_ENV`
    sandbox, nenhuma chave live, só a chave do e2e, `sk_test_e2e` + hex, e só o
    segredo de webhook do e2e, `whsec_e2e` + hex, sem segredo live), e produção
    não tem a configuração da Stripe inteira falsa
    (`src/lib/config/ambiente.server.ts`, `conferirStripeSimulada`);
  - **Linha vazia (`NOME=`) agora vale o padrão** (M10-A, A7), não "desligado".
    Confira as duas que têm custo: `AI_ENABLE_FALLBACKS` vazia passa a ligar os
    provedores reservas de IA (use `false` para desligar) e `BLOG_IMAGE_PROVIDER`
    vazia passa a gerar capa pela OpenAI quando há `OPENAI_API_KEY` (use `none`
    para desligar).
- **Comando:** nenhum. É feito no painel do Coolify.
- **Esperado:** cada variável da seção 1 corrigida e as da seção 2 removidas.
- **Se der diferente:** não siga para a janela. Uma variável faltando faz uma
  parte do app recusar pedidos de propósito.
- **Voltar atrás:** o Coolify guarda o valor anterior. Como o app novo ainda
  não subiu, trocar uma variável agora não muda nada no ar.

### 0.2 Segredos do Vault: `CRON_SECRET`, `BARBER_HOOK_BASE_URL` e a chave dos tokens

- **Fazer:** gravar os dois segredos das rotinas no Vault do Supabase de
  produção, **uma linha de cada** (a chave dos tokens vem logo abaixo).
  - `CRON_SECRET`: 32 caracteres ou mais, sem espaço, gerado com
    `openssl rand -hex 32`. É o **mesmo** valor da variável `CRON_SECRET` do
    app.
  - `BARBER_HOOK_BASE_URL`: só `https://dominio`, sem barra no fim e sem
    caminho.
- **Comando:** no painel do Supabase, Vault. Conferir com o passo 9 de
  `scripts/deploy/pre-checagens.sql` (etapa 1).
- **Esperado:** passo 9 com `ok` nas duas linhas.
- **Se der diferente:** corrija o segredo. Sem ele, as migrações que agendam
  rotinas só avisam e não agendam, e a trava da etapa 6 bloqueia o deploy.
- **Voltar atrás:** editar o segredo no Vault. Se já houver rotinas
  agendadas, rode de novo a trava da etapa 6.3 (risco R12).

**`QUEST_TOKEN_ENCRYPTION_KEY`** (cifra os tokens do Google Agenda e as
credenciais do WhatsApp oficial; sem ela, conectar qualquer um dos dois falha):

- **Fazer:** conferir com o passo 9b de `scripts/deploy/pre-checagens.sql`.
  Só gravar uma chave nova se `valores_cifrados` for 0 ou `nao_existe_ainda`,
  gerada com `openssl rand -hex 32`.
- **Esperado:** `situacao` = `ok`; chave gerada agora aparece com `formato` =
  `64 hex`. `texto livre` numa chave que deveria ser hex indica colagem cortada:
  corrigir ANTES do primeiro uso.
- **Se houver duas linhas com valores diferentes:** não apagar nenhuma antes de
  saber qual abre os tokens já guardados (testar em cópia do banco). Com o mesmo
  valor nas duas, deixar uma só.
- **Se der diferente e `valores_cifrados` > 0:** NÃO gerar outra chave nem editar
  a atual. Recuperar a chave usada antes (cofre ou backup): com outra, o que já
  foi cifrado fica ilegível e cada profissional teria de reconectar.
- **Guardar:** uma cópia no cofre de segredos, fora do banco. Perder a chave é
  perder os tokens.
- **Voltar atrás:** restaurar a chave anterior no Vault e reiniciar o app (ele
  guarda a chave em memória).

### 0.3 Segundo fator do super_admin (migração 002100)

- **Fazer:** quem tem o papel super_admin cadastra o TOTP (aplicativo
  autenticador) **antes** do deploy. Depois da 002100, o super_admin só age
  como tal com o segundo fator completado.
- **Comando:** passo 5 de `scripts/deploy/pre-checagens.sql`, que lista, e o portão, que reprova:
  `psql -X -v ON_ERROR_STOP=1 -f scripts/deploy/conferir-super-admin.sql`. Rode o portão antes do deploy, depois dele
  e sempre que alguém receber o papel.
- **Esperado:** nenhuma linha no passo 5 e `ok: N super_admin, todos com segundo fator verificado` no portão.
- **BLOQUEADOR:** `REPROVADO`. A conta com o papel e sem fator cadastra o próprio TOTP só com a senha: quem tiver a
  senha dela vira super_admin. O que fazer depende de quem é:
  - **a dona da plataforma, ou a única conta com o papel: NÃO retire o papel** (ninguém conseguiria devolvê-lo pela tela).
    Ela entra em `/platform`, toca em "Ativar o segundo fator", lê o QR com o aplicativo autenticador e digita o código.
    A plataforma abre em seguida. Faça isso antes de abrir ao público, com uma senha que só ela saiba;
  - **outra pessoa:** retire o papel, ela ativa o fator em `/conta/segundo-fator` (com a conta comum), e só então o papel
    volta. Conta nova segue a mesma ordem: fator primeiro, papel depois.
    Rode o portão de novo depois.
- **Se der diferente:** cada linha é uma pessoa que perde o acesso à
  `/platform` até cadastrar o TOTP. Cadastrar antes da janela.
- **Voltar atrás:** não se aplica, porque nada é alterado.

### 0.4 CI verde e ACL do corte conferida

- **Fazer:** confirmar que o commit que vai para produção passou na CI do
  GitHub. Os jobs `quality-gate`, `banco-descartavel` e `release-gate` têm de
  estar verdes. O `banco-descartavel` recria o banco só com as migrações e
  roda o portão da ACL (`scripts/cutover/conferir-acl-gerado.sh`).
- **Comando:** se for preciso rodar o portão à mão, num banco recriado só
  com as migrações (nunca no de produção; o roteiro recusa o que não for
  banco descartável):
  `BRIZU_DB_CONTAINER=<contêiner descartável> sh scripts/cutover/conferir-acl-gerado.sh`
- **Esperado:** `OK: roteiro de ACL do corte igual ao gerado das migrações
(N rotinas)`.
- **Se der diferente:** **BLOQUEADOR**. O roteiro de ACL não espelha as
  migrações. Regere-o no banco recriado (comando na mensagem do portão),
  faça commit e espere a CI de novo (risco R14).
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 0.4b Ensaio da volta das migrações pendentes

O ensaio roda **só num banco descartável**: o do
`scripts/db/ensaio-descartavel.sh` no PC, ou o do CI numa máquina do GitHub.
**Nunca** aponte o `ensaio-reversao.sh` para produção nem para o banco
compartilhado do PC: ele aplica os rollbacks e grava no banco. O roteiro passa
pela guarda comum (`scripts/db/alvo-do-banco.sh`), que recusa (saída 2,
`RECUSADO: ... não é banco descartável`) todo contêiner que não seja o
descartável do ensaio.

- **Fazer:** provar, antes da janela, que cada migração que vai para produção
  volta atrás pelo rollback dela (`docs/deploy/rollback/`) e que, reaplicada,
  chega ao mesmo esquema. O job `reversao-das-migracoes` da CI já faz isso para
  as migrações novas de cada mudança; aqui o ensaio cobre o lote inteiro deste
  deploy, a partir do ponto em que produção está.
- **Quais versões:** as que vão ser aplicadas neste deploy, ou seja, as
  `faltando` do passo 0 do pré-voo (as mesmas que a 3.1 vai listar), em ordem
  crescente. O ponto de partida (`ENSAIO_ATE`) é a última versão que produção
  já aplicou: a linha `ultima` de `docs/deploy/migracoes-em-producao.txt`
  (etapa 6.10). No primeiro deploy esse arquivo ainda não existe: use a última
  `aplicada` do passo 0 do pré-voo.
- **Comando** (no PC, na raiz do repositório, no commit que vai para
  produção):
  1. `ENSAIO_MANTER=1 ENSAIO_SESSAO=deploy ENSAIO_ATE=<última em produção> sh scripts/db/ensaio-descartavel.sh`
     sobe o banco descartável com as migrações até essa versão e termina com
     `pronto até <versão>: contêiner <nome>`;
  2. `sh scripts/db/ensaio-reversao.sh <nome do contêiner> <versões pendentes>`;
  3. no fim, `docker rm -f -v <nome do contêiner>`.
- **Esperado:** a última linha é
  `ok: reversão conferida em: <versões>`, com saída 0. No caminho:
  - `rollback de <versão>: <arquivos>`: o rollback que vai ser usado;
  - `sem rollback por desenho: <versão> (<motivo>)` e, adiante,
    `aplicada sem prova (sem rollback por desenho): <versão>`: essa versão
    não tem a volta provada e só volta pelo backup da 0.5;
  - `as migrações ... mudaram N linha(s) do esquema`: a comparação vale;
  - `aviso: as migrações ... não mudaram o esquema`: são migrações só de dado;
    a volta do dado não é conferida por este ensaio (só a do esquema).
- **Se der diferente:** **BLOQUEADOR** para qualquer saída diferente de 0.
  - `ACHADO: depois do rollback de <versão> o esquema não é o de antes dela`,
    seguido do diff (`-` esperado, `+` obtido): o rollback daquela versão não
    desfaz tudo (um GRANT, um dono, uma política, um gatilho, uma rotina do
    `pg_cron`). Corrija o rollback.
  - `ACHADO: reaplicada depois do rollback, <versão> ...`: a migração não é
    repetível depois da volta. Corrija o rollback ou a migração (enquanto ela
    não estiver em produção).
  - `ACHADO: o rollback <arquivo> não rodou` ou
    `ACHADO: a migração <versão> não aplicou` (ou `não reaplicou`): o erro do
    Postgres vem logo abaixo.
  - `ACHADO: <versão> não tem rollback em docs/deploy/rollback/ ...` ou
    `... a ordem não está (inteira) em ...ordem-dos-rollbacks.txt`, seguido de
    `FALHA: faltam arquivos; o ensaio no banco não roda`: escreva o rollback,
    complete a ordem, ou ponha a versão em `sem-rollback-por-desenho.txt`, com
    o motivo (aí ela só volta pelo backup).
  - `RECUSADO: ... não é banco descartável`: o contêiner não é o do
    `ensaio-descartavel.sh`. Use o nome que o passo 1 imprimiu.
  - Depois da correção: commit, CI verde e ensaio de novo, num contêiner novo.
- **Voltar atrás:** não se aplica a produção, porque nada é alterado nela.
  Apague o contêiner descartável.

### 0.5 Backup

- **Fazer:** confirmar no painel do Supabase de produção (Database, Backups)
  que há um backup recente e que a restauração para um ponto no tempo está
  disponível. Anote a hora exata do início da janela: ela é o ponto de volta.
- **Comando:** nenhum. É feito no painel.
- **Esperado:** backup do dia, ou restauração para um ponto no tempo ativa.
- **Se der diferente:** **BLOQUEADOR**. Sem backup não há como voltar atrás
  das migrações.
- **Voltar atrás:** não se aplica.

---

### 0.6 Supabase Auth: confirmação automática desligada e JWT de 600 s

- **Fazer:** no painel do Supabase de produção (Authentication), deixar a
  confirmação automática DESLIGADA para e-mail e para telefone ("Confirm
  email" e "Confirm phone" ligados) e o tempo de vida do JWT em 600 s
  (`GOTRUE_JWT_EXP`). Ver `docs/deploy/coolify-variaveis.md`, seção 5.
  Por quê: a mitigação do pré-sequestro (migração 20261124002130) só atua quando
  a conta é confirmada por código/link enviado; com a confirmação automática, a
  conta de quem cadastrou o e-mail/telefone de outra pessoa já nasce
  confirmada. E o desarme apaga sessões e refresh tokens, mas o JWT já emitido
  vale nas APIs até expirar: 600 s encurtam essa janela. Os 600 s são também o
  limite do que escapa do bloqueio de conta (1.81): uma tela aberta antes do
  bloqueio recebe avisos em tempo real por no máximo esse tempo.
- **Comando:**
  `SUPABASE_URL=https://<projeto>.supabase.co SUPABASE_PUBLISHABLE_KEY=<chave pública> node scripts/deploy/conferir-auth.mjs`
  (só lê `GET /auth/v1/settings`: além das duas confirmações e do SAML, bloqueia se `passkeys_enabled` não vier `false`; ou, à mão,
  `curl -fsS -H "apikey: <chave pública>" https://<projeto>.supabase.co/auth/v1/settings`
  e conferir `"mailer_autoconfirm":false`, `"phone_autoconfirm":false` e
  `"saml_enabled":false`). O JWT de 600 s é conferido no painel (o `settings`
  não o mostra). O SSO corporativo (SAML) fica desligado: o Brizu não o usa e
  a regra que o exclui da ligação conta-ficha não tem prova no GoTrue real
  (R20). O script bloqueia se `saml_enabled` não vier `false`, inclusive se o
  campo faltar.
- **Esperado:** saída 0, com a linha
  `ok: confirmação automática desligada; SAML e chaves de acesso do Auth desligados`,
  e o JWT em 600 s.
- **Só no painel:** "Allow manual linking" (vínculo manual de identidades) DESLIGADO, que é o padrão. O Brizu não o usa, e ligado ele
  deixaria uma sessão aberta juntar um Google à conta. **BLOQUEADOR** da espera de 30 segundos do item 1.202. O `settings` não o mostra: o script lista o item em "NÃO PROVADO".
- **Chaves de acesso do próprio Auth DESLIGADAS** (Authentication > Passkeys). A chave de acesso do Brizu é outra; a do Auth abriria uma
  porta fora das travas do segundo fator (1.202).
- **Se der diferente:** saída 1 é BLOQUEADOR: desligar a confirmação automática (ou as chaves de acesso do Auth)
  e rodar de novo. Se o bloqueio for "SSO SAML ligado", desligar o SSO SAML
  no painel e rodar de novo; religá-lo exige antes o lote do R20 e uma versão
  nova do script. Se for "não dá para provar que o SSO SAML está desligado", o
  Auth não devolveu `saml_enabled`: rodar o `curl` acima e ver se o campo
  aparece. Referência: o GoTrue v2.197 devolve `"saml_enabled":false` com o
  SAML desligado (provado num Supabase descartável em 2026-12-17, R20). Se o
  campo faltar, anotar a versão do Auth do projeto (painel) e escalar ao
  responsável técnico. Esta etapa só lê: atualizar o Auth de produção não se
  faz aqui; é uma mudança própria, com versão-alvo, backup e volta. Até lá o
  deploy fica bloqueado; não pular a etapa.
  Guardar a saída do `curl` (sem a chave) como evidência da etapa.
  Atenção: com a confirmação automática desligada, o cadastro por e-mail e por
  telefone só funciona com um provedor de e-mail e de SMS configurado no Auth
  (decisão da dona, pré-requisito de lançamento; ver o PLANO-BRIZU).
- **Voltar atrás:** não se aplica ao comando, que só lê. A configuração do
  Auth volta pelo mesmo painel.

### 0.6a Supabase Auth: senha (R64-A)

- **Fazer (a dona, no painel de produção, Authentication):**
  1. **"Secure password change" LIGADO** (`security_update_password_require_reauthentication`). O app já pede login de
     até 15 minutos para trocar a senha, mas só o Auth recusa quem chama a API direto com uma sessão de mais de 24 h.
  2. **"Require current password" LIGADO** (`security_update_password_require_current_password`). Sessão que entrou com
     senha ou pelo Google só troca a senha com a atual, inclusive chamando a API direto. Com ele DESLIGADO o Auth ignora
     a senha atual que a tela manda: é a opção que fecha a falha, não a tela.
  3. **"Leaked password protection" LIGADO, se o plano for Pro ou maior** (o plano gratuito não tem). O app confere
     por conta própria no cadastro e na troca; no Auth, vale também para quem chama a API direto.
  4. **Avisos "Password changed", "Phone number changed", "Email address changed", "MFA factor enrolled" e "MFA factor
     unenrolled" LIGADOS** (Email Templates, parte de segurança; `mailer_notifications_password_changed_enabled`,
     `mailer_notifications_phone_changed_enabled`, `mailer_notifications_email_changed_enabled`,
     `mailer_notifications_mfa_factor_enrolled_enabled` e `mailer_notifications_mfa_factor_unenrolled_enabled`; o de e-mail
     vai para o endereço ANTIGO), com o assunto e o
     corpo de `modelos-de-email-do-auth.md`: sem colar, saem em inglês. É como o dono da conta fica sabendo de uma troca
     feita direto no Auth.
  5. **"Minimum password length" = 8** (Sign In / Providers > Email). As telas pedem 8 na senha nova; no Auth, o
     número vale também para quem chama a API direto. Quem já tem senha de 6 ou 7 continua entrando.
- **Comando:** nenhum. O `/auth/v1/settings` público não mostra estes campos: **NÃO PROVADO por script**,
  conferir no painel e guardar a captura.
- **Medido no GoTrue v2.197.0, com 1 e 2 ligados:** sessão de senha ou do Google, sem a atual ou com a atual errada:
  recusa. Sessão de link ou de código (recuperação, convite, link mágico, WhatsApp, passkey): troca sem a atual, até 24 h
  depois do login. Conta com segundo fator: só troca com o código conferido. A troca encerra as outras sessões.
  Com o 4 ligado, o aviso de senha sai em qualquer dessas trocas, menos nas feitas pela administração; o de telefone sai
  quando a conta já tinha um número, e **não sai** quando ela ganha o primeiro.
- **Esperado:** os cinco como acima. **BLOQUEADOR** antes de abrir ao público, com uma conta de teste que entra com senha: em
  `/reset-password`, senha atual errada responde "A senha atual não confere". Se trocar mesmo assim, o item 2 está
  desligado. Depois, trocar pelo link "Esqueci minha senha", que não pede a atual: o aviso em português chega ao e-mail.
- **O que sobra:** quem roubar uma sessão aberta por link ou código ainda troca a senha direto no Auth por até 24 h. A tela
  exige login de até 15 minutos, mas o Auth não; o dono recebe o aviso do item 4. Quem entrou só pelo WhatsApp tem
  endereço interno (`@dz23.local`): o aviso não chega e volta como erro de entrega. E, sem resposta do serviço de senhas vazadas, a troca segue.
- **Voltar atrás:** pelo mesmo painel.

### 0.6b SMS do Auth: Send SMS Hook com a SMS Dev (F23 passo 2)

- **Fazer (a dona):** criar a chave na SMS Dev e pôr em `SMSDEV_API_KEY` no
  Coolify. No painel do Supabase de produção: Authentication → Hooks → Send
  SMS → HTTPS, URL `https://<domínio do app>/api/public/hooks/auth-sms`, e
  gerar o segredo. O mesmo valor (`v1,whsec_...`) vai em
  `SUPABASE_SEND_SMS_HOOK_SECRET` no Coolify. Nunca no repositório, no chat
  ou em log.
- **Comando:** depois do deploy, pedir um código pela tela de troca de
  telefone com um número de teste da dona e conferir o log do app:
  `[auth-sms] SMS enviado` com só os 4 últimos dígitos.
- **Esperado:** o SMS chega ao número novo; o log não mostra código, número
  inteiro nem chave.
- **Se der diferente:** `sem_chave_smsdev` ou `sem_segredo_do_hook` no log:
  falta a variável (a tela mostra "Não conseguimos enviar o SMS agora").
  401 no hook: o segredo do Coolify não é o do painel. Sem as duas variáveis
  nenhum SMS sai e o cadastro e a troca por telefone ficam parados (não é
  bloqueador do deploy; é da dona, antes de liberar o telefone).
- **No painel (a dona):**
  1. "SMS OTP Expiry" = 600 (Authentication > Sign In / Providers > Phone; `sms_otp_exp`): o código por SMS vale 10 minutos.
  2. Limites por hora do projeto inteiro (Authentication > Rate Limits; o padrão é 30). Confirme se o Supabase hospedado aceita os valores:
     - SMS (`rate_limit_sms_sent`) = 30000. O Auth gasta esse limite mesmo quando o hook recusa. O teto de custo é o do hook: 120 por hora e
       600 por dia.
     - e-mails (`rate_limit_email_sent`) = 1000 enquanto o gancho de e-mail (1.317) estiver desligado, nunca acima do que o provedor aceita por
       hora: sem o gancho, é o único teto do que sai do nosso domínio. Com o gancho ligado, 30000.
- **NÃO PROVADO por script:** o `settings` não mostra esses três; o `conferir-auth.mjs` só os lembra.
- **Limite:** quem tem uma sessão ainda pode esgotar o limite de SMS do projeto, com cerca de 9 pedidos por segundo durante uma hora. Nenhum
  SMS sai, mas a troca de telefone de todos para até a hora virar.
- **Voltar atrás:** desligar o hook no painel do Supabase (o Auth volta ao
  provedor de SMS dele, se houver) e apagar as duas variáveis.

### 0.6c Supabase Auth: captcha (R64-A)

- **Fazer (a dona, com o app novo no ar):** no painel, Authentication > Bot and Abuse Protection, ligar o captcha
  (Turnstile) com o segredo do MESMO widget do app; em seguida, no Coolify, `TURNSTILE_SUPABASE=1` e reiniciar.
  Entre um passo e o outro o login por e-mail é recusado: fazer os dois juntos, com pouca gente usando.
- **Comando:** o do 0.6 com `--captcha` no fim: `node scripts/deploy/conferir-auth.mjs --captcha`. Ele tenta um
  login com um e-mail que não existe e sem captcha; nada é gravado.
- **Esperado:** saída 0, com a linha `ok: captcha ligado no Auth`. Depois, entrar pela tela com uma conta de teste.
- **Se der diferente:** saída 1 = o Auth aceitou a tentativa sem captcha: ligar no painel e rodar de novo. Login pela
  tela recusado = falta `TURNSTILE_SUPABASE=1` ou o segredo é de outro widget.
- **Voltar atrás:** desligar no painel e pôr `TURNSTILE_SUPABASE=0`.

### 0.6d E-mail: remetente próprio, SPF, DKIM e DMARC (R64-A)

- **Fazer (a dona):**
  1. No Resend, adicionar o domínio e publicar no DNS os registros que ele mostrar: SPF (TXT e MX em `send`) e DKIM
     (`resend._domainkey`). Esperar o domínio ficar "Verified".
  2. Publicar o DMARC em `_dmarc`: começar com `v=DMARC1; p=none; rua=mailto:<caixa da dona>`, conferir nos
     relatórios que todo e-mail legítimo do domínio passa (inclusive as caixas da empresa) e, antes de abrir ao
     público, trocar para `p=quarantine`.
  3. No Coolify, `EMAIL_FROM` com um endereço desse domínio. **Sem ele, em produção, o app recusa todo envio** (e
     registra `[email] envio recusado`): não usa mais o endereço de teste do Resend.
  4. No painel do Supabase, Authentication > SMTP, o mesmo domínio: os e-mails de convite e de senha saem de lá.
- **Comando:** `EMAIL_FROM="Brizu <endereço>" node scripts/deploy/conferir-email-dns.mjs` (só lê o DNS).
  Rodar depois de trocar para `p=quarantine`: na fase `p=none` ele bloqueia de propósito.
- **Esperado:** saída 0, com `ok: SPF, DKIM e DMARC publicados`. **NÃO PROVADO** pelo script: que a chave é a da
  nossa conta (painel do Resend, "Verified") e o SMTP do Supabase. Mandar um convite de teste para uma caixa de
  fora e conferir, no original da mensagem, `spf=pass`, `dkim=pass` e `dmarc=pass`.
- **Se der diferente:** saída 1 = BLOQUEADOR, com o registro que falta; o DNS pode levar horas para propagar. Saída 2 =
  não leu: tentar de novo, não conta como prova.
- **O que o script não olha:** o DMARC herdado do domínio pai, quando o endereço usa um subdomínio sem registro próprio
  (ele bloqueia: publicar o `_dmarc` do subdomínio), e se o domínio é mesmo o do Brizu. Conferir à mão o domínio de
  `EMAIL_FROM`.
- **Voltar atrás:** e-mail legítimo caindo no spam por causa do DMARC: voltar para `p=none` e corrigir a origem.

### 0.6e O que o Auth ainda conta sobre a existência da conta

As telas de entrada, cadastro, senha nova, link de acesso e código do WhatsApp dão a mesma resposta para quem tem e para quem não
tem conta (`src/lib/conta/resposta-igual.ts`, com teste). O corpo da resposta do próprio Supabase Auth ainda difere nos casos
abaixo, para quem abre a rede do navegador ou chama o Auth direto. O nosso código não alcança essa resposta (lido no GoTrue
v2.197.0):

| Caminho                        | Diferença                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `/signup`                      | conta que já existe volta com `identities` vazio                                      |
| `/recover` e `/otp`            | segundo pedido em menos de 60 s: 429 só se a conta existe                             |
| `/otp` com `create_user` falso | `otp_disabled` se a conta não existe                                                  |
| `/token` com senha             | conta suspensa: `user_banned`, sem conferir a senha; e a conta que existe demora mais |

- **Configuração que contém isso (toda obrigatória):** captcha do Auth ligado (0.6c); confirmação de e-mail ligada, porque sem ela
  o `/signup` responde "já existe" (o `conferir-auth.mjs` do 0.6 reprova); Authentication > Rate Limits nos valores padrão: 30
  pedidos a cada 5 minutos por IP em cadastro, link e senha nova, e 150 no `/token`.
- **Intervalo entre e-mails:** manter 60 s. Baixar tiraria o 429, mas deixaria encher a caixa de entrada de alguém.
- **Tempo de resposta do `/token`:** no computador de desenvolvimento, em carga, mediana de 369 ms com conta e 89 ms sem conta (25
  pedidos de cada). É o custo de conferir a senha, dentro do Auth.

### 0.7 Supabase Auth: modelo "Magic Link" com o código (R111, junto da D8)

- **Fazer:** com o provedor de e-mail da D8 já configurado no Auth, no painel do
  Supabase de produção (Authentication, Email Templates, "Magic Link"), pôr o
  assunto `Seu acesso ao Brizu` e colar como corpo o arquivo inteiro
  `supabase/templates/link-magico.html` (os outros modelos do Auth, do mesmo
  jeito: `docs/deploy/modelos-de-email-do-auth.md`).
  Por quê: o cadastro de passkey (R111) só abre depois de um código enviado ao
  e-mail da conta, e o modelo padrão do Supabase manda só o link, sem
  `{{ .Token }}`. Com o modelo padrão, ninguém cadastra passkey. O login por
  link continua igual: o modelo novo traz o link e o código.
- **Comando:** nenhum; a conferência é de ponta a ponta. Numa conta de teste
  com e-mail confirmado, abrir o perfil, "Adicionar nova chave de acesso",
  "Enviar código", e ler o e-mail recebido.
- **Esperado:** o e-mail chega em português, com o botão "Entrar no Brizu" e um
  código numérico, e o código cadastra a passkey. Depois, remover a passkey de
  teste no mesmo cartão.
- **Se der diferente:** e-mail sem código é BLOQUEADOR para o R111 (o cadastro
  de passkey fica impossível; a lista e a remoção seguem funcionando). E-mail
  que não chega volta à D8 (provedor de e-mail do Auth).
- **Voltar atrás:** o painel tem "Reset to default" no mesmo modelo; com isso o
  cadastro de passkey deixa de funcionar.

### 0.8 Stripe: troca de dona com a chave de teste (migração 003327)

- **Por quê:** os testes do repositório simulam a Stripe. A chamada real só é provada aqui.
- **Fazer:** num ambiente que não seja o de produção, com este código, `STRIPE_ENV=sandbox` e a chave de teste. Crie
  lojas com assinatura de teste e troque a dona de cada uma em /platform.
- **Esperado, no painel de teste da Stripe:**
  1. período pago: a assinatura fica marcada para não renovar, sem devolução nem cobrança nova;
  2. fatura em aberto: a assinatura fica cancelada e a fatura, anulada;
  3. checkout aberto e não pago: a sessão fica expirada.
  4. Nos três casos, `select * from public.brizu_cobrancas_a_encerrar_presas();` vem vazio. No Perfil, quem saiu vê
     as faturas que pagou e o PDF abre.
- **Se der diferente:** BLOQUEADOR para trocar a dona de loja com assinatura. O resto do deploy pode seguir.

### 0.9 Sofia: conversa de prova com os modelos novos (BLOQUEADOR para ligar a Sofia ao público)

- **Por quê:** os testes do repositório simulam o provedor; nenhum fala com o modelo de verdade. Os modelos antigos saíram
  do ar e os novos usam as ferramentas da agenda de outro jeito.
- **Quando:** com o app novo no ar e antes de ligar a Sofia para os clientes.
- **Quem:** a dona, com um celular que **não** seja o do estabelecimento, e quem cuida do servidor ao lado. Leva cerca de 30
  minutos.
- **Preparar:**
  1. crie um estabelecimento só para a prova (por exemplo, "Prova da Sofia"), com um serviço, dois profissionais,
     os dois atendendo amanhã das 9h às 18h, conecte o WhatsApp dele e ligue a Sofia;
  2. quem cuida do servidor confere que `OPENAI_API_KEY` e `GEMINI_API_KEY` estão preenchidas e que `OPENAI_MODEL_*` e
     `GEMINI_MODEL_*` estão **ausentes** (o padrão do código é o que se quer provar);
  3. anote a hora de início.
- **Conversar, pelo celular, uma mensagem de cada vez.** Marque ao lado o que aconteceu:
  1. "Oi, quais profissionais atendem aí, e que horários o primeiro tem amanhã?" A resposta traz nomes e horários que
     existem mesmo na agenda (são duas consultas seguidas da Sofia);
  2. "Quero marcar às 10h com ele." Ela manda o resumo; responda "sim". O horário aparece na agenda do painel;
  3. "Preciso mudar para as 11h." Responda "sim" ao resumo. Na agenda, o das 10h some e o das 11h aparece;
  4. "Quero cancelar." Responda "sim". O horário sai da agenda;
  5. no painel, abra o chat da Sofia e pergunte "quem está agendado amanhã?". A resposta bate com a agenda;
  6. pelo celular, mande "teste para apagar", espere aparecer em Atendimento e apague a mensagem **para todos**. No
     painel, no lugar do texto fica "Mensagem apagada". O apagamento de verdade nunca foi provado sem um aparelho
     conectado, e o motor do WhatsApp pode não avisar de mensagem que ele não guardou.
- **Derrubar o principal de propósito, para ver a reserva assumir:**
  1. quem cuida do servidor cria `OPENAI_MODEL_FAST=modelo-de-prova` e `OPENAI_MODEL_PRIMARY=modelo-de-prova` no
     Coolify e publica de novo;
  2. a dona repete a conversa inteira, os cinco passos. Tudo tem de funcionar igual: agora quem responde é o Gemini;
  3. em Plataforma > Notificações aparece "Provedor de IA recusou o modelo", com o nome `modelo-de-prova`, uma vez por
     variável ou menos, e não uma por mensagem;
  4. quem cuida do servidor **apaga as duas variáveis**, publica de novo, e a dona manda mais um "oi" para confirmar a
     volta. Resolva o aviso.
- **Quanto custou:** no SQL Editor, trocando a data e a hora de início (o -03 é Brasília):

  ```sql
  select u.provider, u.model, u.feature, u.status, count(*) as chamadas,
         sum(u.prompt_tokens) as entrada, sum(u.completion_tokens) as saida,
         round(sum(coalesce(u.prompt_tokens, 0) * p.entrada + coalesce(u.completion_tokens, 0) * p.saida)
               / 1000000 * 5.6779, 4) as reais
    from public.ai_usage_logs u
    join public.shops s on s.id = u.shop_id
    left join (values ('gpt-6-luna', 0.10, 0.50), ('gemini-3.5-flash-lite', 0.30, 2.50), ('gemini-3.6-flash', 1.50, 7.50))
         as p(model, entrada, saida) on p.model = u.model
   where s.name = 'Prova da Sofia' and u.created_at >= 'AAAA-MM-DD HH:MM-03'
   group by 1, 2, 3, 4 order by 1, 2, 3, 4;
  ```

  As linhas `sofia_whatsapp` com `gpt-6-luna` somadas são o custo da primeira conversa; as com Gemini, o da segunda.
  Anote os dois. Linha sem valor em `reais` é modelo sem preço na lista, não custo zero. Preços em dólar por milhão de
  tokens, lidos em 27/12/2026 em developers.openai.com/api/docs/pricing e aistudio.google.com/docs/pricing (o do
  `gemini-3.6-flash` é o que vale a partir de 01/01/2027); dólar a R$ 5,6779, PTAX de venda de 24/12/2026 do Banco
  Central. A conta ignora o desconto de cache: o valor real é igual ou menor.

- **Comparar com a fatura:** no dia seguinte, veja no painel de uso da OpenAI e no do Google quanto foi cobrado no horário da
  prova e compare com os dois valores anotados. A documentação do Google não diz se a API usada aqui informa o raciocínio do
  modelo dentro da saída; o código usa o total quando ele é maior. Cobrança do Google acima do calculado: avise quem
  desenvolve antes de confiar na tela de custos. Não bloqueia ligar a Sofia.

- **Esperado:** os cinco passos certos nas duas rodadas, com as respostas inteiras (sem frase cortada), e só as linhas de
  `modelo-de-prova` com `status = 'error'`.
- **Se der diferente:** BLOQUEADOR: deixe a Sofia desligada e guarde a hora da mensagem que falhou. Resposta cortada ou
  vazia, horário errado ou "instabilidade" na conversa são falha, mesmo que a mensagem seguinte funcione.
- **Capa do blog:** se for usada, gere uma. A OpenAI pode exigir a verificação da organização; sem ela, entra a capa padrão.
  Não bloqueia.
- **No fim:** desligue a Sofia no estabelecimento da prova e desconecte o WhatsApp dele.
- **Modelos com data para sair** (páginas oficiais, consulta de 27/12/2026; rever antes do deploy):

  | Modelo                         | Onde é usado                                 | Sai em               | Fonte                                          |
  | ------------------------------ | -------------------------------------------- | -------------------- | ---------------------------------------------- |
  | `openai/gpt-4o-mini-tts`       | voz, só com `AI_ALLOW_LOVABLE_FALLBACK=true` | 06/01/2027           | docs.lovable.dev/features/ai-deprecated-models |
  | `google/gemini-3.1-flash-lite` | gateway da Lovable, só com a mesma variável  | 07/05/2027 no Google | aistudio.google.com/docs/deprecations          |

  Depois de 06/01/2027, a voz depende só do gateway próprio (`SOFIA_SPEECH_URL`).

## Etapa 1 — Pré-checagens (só leitura)

Duas fontes, as duas somente leitura:

- `docs/deploy/pre-voo-migracoes.sql`: migrações pendentes, Pix, grants e
  grupos de clientes.
- `scripts/deploy/pre-checagens.sql`: o que o pré-voo não cobre, mais um
  resumo de R2, R7 e R9.

Para rodar inteiro:
`psql -X -v ON_ERROR_STOP=1 -f scripts/deploy/pre-checagens.sql`.

- O arquivo roda dentro de uma transação somente leitura, aberta na primeira
  linha e desfeita no fim (`ROLLBACK`).
- O último resultado, `nada_gravado`, tem de ser `t` (true).
- A sessão **não** fica presa em modo somente leitura: os passos de escrita das
  etapas seguintes podem rodar no mesmo psql.

No SQL Editor do Supabase, rode um passo por vez, porque ele só mostra o
resultado do último comando. Cada passo é um `select` e não grava nada, mas a
proteção da transação somente leitura vale só para o arquivo inteiro pelo
psql: no editor, não rode o `BEGIN` e o `ROLLBACK` como passos soltos.

### 1.1 Pré-voo das migrações

- **Fazer:** rodar `docs/deploy/pre-voo-migracoes.sql` passo a passo e
  seguir a tabela de `docs/deploy/pre-voo.md`, seção 1.
- **Esperado:**
  - **Passo 0:** só `aplicada` ou `faltando`.
  - **Passo 0b:** vazio (nenhum par de deploy pela metade e nenhuma versão
    faltando abaixo da maior já aplicada). O 0b confere só os pares
    2300/2310, 2250/2330 e 2320/2370 e as versões da lista dele (2250 a
    2370); não é a lista completa. A conferência de todas as migrações é a
    do passo 0.
  - **Passos 1, 4 e 5:** vazios.
  - **Passo 1c:** antes da 001530, aparece `authenticated`. Isso é o
    esperado.
  - **Passo 6:** exatamente seis linhas, todas com `tem = true` (o `postgres` precisa de SELECT e
    UPDATE em `auth.users` e de DELETE em `auth.sessions`,
    `auth.refresh_tokens`, `auth.mfa_factors` e `auth.identities`; sem isso o
    desarme do pré-sequestro da 002130 falha fechado).
- **Se der diferente:**
  - `inesperada` no passo 0, ou ausência da tabela de histórico:
    **BLOQUEADOR**, conferir à mão.
  - Linhas no passo 0b: **BLOQUEADOR**. Par pela metade (2300/2310,
    2250/2330, 2320/2370): as duas vão juntas, nunca uma sem a outra. Versão
    faltando abaixo da maior aplicada (ex.: 2320 e 2330 com a 2350 já
    aplicada): o `supabase db push` da etapa 3.2 recusa; aplicar com
    `supabase db push --include-all`, na ordem dos arquivos, depois de
    conferir que nenhuma das que faltam depende de outra ainda não aplicada.
  - Linhas no passo 1: ver 1.2.
  - Linhas nos passos 4 e 5: **BLOQUEADOR** da 001850. Corrigir cada vínculo
    à mão, como diz o pré-voo.
  - Passo 6 com linha `tem = false` ou com menos de seis linhas:
    **BLOQUEADOR**. Conceda o privilégio que falta antes do deploy.
  - Linhas no passo 31, ou erro `REPROVADO` no passo 31b: **BLOQUEADOR** da
    003035 (F20). Há dia aberto com abertura igual ao fechamento (09:00 às 09:00): a 003035 tiraria o
    agendamento dele sem aviso. A dona corrige o horário de cada loja listada (ou marca o dia como Fechado) e
    os passos 31 e 31b se repetem até o 31b terminar com o aviso `APROVADO`. Item 1.25.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.2 R2 — Pix pendente duplicado (migração 001400)

- **Fazer:** passo 1 de `scripts/deploy/pre-checagens.sql`. É a mesma
  consulta do passo 1 do pré-voo.
- **Esperado:** nenhuma linha.
- **Se der diferente:** **BLOQUEADOR** da 001400.
  - A dona confere cada `correlation_id` no painel da Woovi e descobre se
    algum foi pago.
  - A migração mantém pendente o Pix com `fica_pendente = true` e cancela os
    outros.
  - Se um cancelado tiver sido pago, rode a reconciliação logo depois das
    migrações (etapa 6.5). Ela registra o pagamento e manda o duplicado para
    a fila de estorno.
  - Rode o passo de novo na janela (etapa 2.2).
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.3 R9 — Lojas fora de America/Sao_Paulo (migração 001480)

- **Fazer:** passo 2 de `scripts/deploy/pre-checagens.sql`.
- **Esperado:** nenhuma linha.
- **Se der diferente:** **não bloqueia** (decisão da dona em 2026-11-26).
  - A 001480 segue e só avisa (WARNING).
  - Até conciliar, essas lojas veem horários de Brasília no painel, enquanto
    o WhatsApp e o motor usam o fuso delas.
  - Confirmar o fuso real com cada loja antes da janela. A conciliação é na
    etapa 6.7.
  - **Exceção, que bloqueia:** fuso fora da lista dos 16 do Brasil faz a 003548
    parar (`shops_fuso_chk`). Corrija antes da janela:
    a lista está em `shops_fuso_escolhido_chk` (003260) e na própria 003548,
    e a consulta do passo 2 mostra o fuso de cada loja.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.4 R7 — Sessões de checkout da Stripe abertas

- **Fazer:** passo 3 de `scripts/deploy/pre-checagens.sql`.
  - **3a:** o marco da 001410. Antes dela, aparece `nao_existe_ainda`.
  - **3b:** sessões gravadas pelo código novo nas últimas 24 h.
  - **3c:** reservas de meio de pagamento válidas.

  Sessões abertas pelo código **antigo** não ficam no banco: só aparecem no
  painel da Stripe (Pagamentos, Sessões de checkout abertas).

- **Esperado:**
  - **Antes do deploy:** a lista de sessões abertas no painel da Stripe, só
    para conhecimento, e o 3a com `nao_existe_ainda`.
  - **Depois do deploy:** o 3a mostra o marco com a hora da janela.
    - Marco mais antigo que a janela quer dizer que a 001410 já tinha
      entrado num deploy anterior. Nesse caso, a proteção das 24 h já correu.
    - Isso não abre cobrança dupla enquanto a Woovi estiver fora do checkout
      (o código novo cobra só pela Stripe), mas registre no plano.
    - Os pagamentos de sessões antigas são conferidos na etapa 6.5b.
    - `marco_ausente` (a tabela existe e o marco não): não abre cobrança dupla.
      Sem o marco, a reserva recusa a Woovi sempre (falha fechada). Mas o
      banco não está como a 001410 deixou: registre no plano e avise o
      responsável técnico.
- **Se der diferente:**
  - **Não expire sessões em massa:** isso derruba pagamento legítimo em
    andamento. O `coolify-variaveis.md` antigo mandava expirar; vale o
    `pre-voo.md`, seção "2. Stripe (R7)".
  - Expire só uma sessão identificada como obsoleta, por exemplo de uma loja
    que já pagou o período por outro meio, depois de confirmar no painel que
    ela não foi paga.
  - A proteção que vale está no banco: a 001410 impede a Woovi de reservar o
    meio antes de 24 h e 10 min do marco. Por isso, uma sessão antiga paga
    depois do deploy não gera uma segunda cobrança pela Woovi.
- **Voltar atrás:** uma sessão expirada não volta. A loja abre um checkout
  novo.

### 1.5 Limpeza da Woovi (migração 001600)

- **Fazer:** passo 4 de `scripts/deploy/pre-checagens.sql`.
- **Esperado:** `contas_com_dado_woovi = 0`. O `supabase db push` aplica a
  001600 sozinho.
- **Se der diferente:** mais que 0 exige o caminho com aprovação da dona na
  etapa 3.3. Sem ele, o `db push` para na 001600 e não apaga nada.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.5b Cobranças antigas do gateway Pix (para remover a sobra depois)

- **Fazer:** só leitura, no banco de produção:
  `select count(*) as cobrancas, count(*) filter (where status = 'pending') as pendentes from public.pix_charges;`
- **Esperado:** `cobrancas = 0`. Com zero, a remoção da sobra do Pix antigo (webhook, rotinas, tabela) pode entrar
  numa entrega posterior.
- **Se der diferente:** nada muda neste deploy; a sobra fica. Anotar os dois números.
- **Junto, a coluna `comandas.notes`** (nada grava nem mostra; só a anonimização a limpa). Só leitura, sem mostrar o texto:
  `select count(*) as comandas, count(notes) as preenchidas from public.comandas;`
  Com `preenchidas = 0`, a remoção da coluna fica liberada para uma entrega posterior. Acima de zero, a dona decide.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.6 Tokens de push duplicados (migração 002110)

- **Fazer:** passo 6 de `scripts/deploy/pre-checagens.sql`.
- **Esperado:** `tokens_duplicados = 0`.
- **Se der diferente:** não bloqueia.
  - A 002110 desativa **todas** as linhas ativas desses tokens.
  - O aparelho volta a receber push quando registrar de novo, no próximo
    login.
  - A rota de registro do push nativo segue desligada (503) até a segunda
    fatia (R16). Hoje só o Web Push funciona.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.7 Tabelas travadas pelas migrações e transações longas

- **Fazer:** passos 7 e 8 de `scripts/deploy/pre-checagens.sql`.
- **Esperado:**
  - **Passo 7:** tabelas pequenas (milhares de linhas, poucos MB).
  - **Passo 8:** nenhuma transação aberta há mais de 1 minuto.
- **Se der diferente:**
  - **Tabela grande:** escolha um horário de menos movimento.
    - A 001910 trava a `outbox_events` (espera até 10 s pela trava e 30 s no
      comando).
    - A 001850 trava `clients` e os grupos.
    - A 002110 trava a `device_tokens`.
    - A 001440 trava a `domain_events`.
    - A 001450 tem `lock_timeout` de 5 s. Com tabela grande, crie antes o
      índice com `CONCURRENTLY`, como diz o comentário da própria migração.
    - A 001710 cria o índice único de `finance_entries` sem `CONCURRENTLY`:
      a tabela fica sem escrita enquanto o índice é montado.
    - A 002020 trava `user_roles` (SHARE ROW EXCLUSIVE) até o fim da
      migração, enquanto percorre `auth.users` (as duas aparecem no passo 7).
    - A 002150 troca o gatilho de `clients` (trava a tabela durante a troca)
      e carimba todas as fichas (UPDATE em todas as linhas).
  - **Transação longa:** descubra a origem antes de aplicar. A 001530, a
    001440 e a 002110 travam a tabela sem limite de espera: com uma transação
    longa segurando a tabela, elas ficam esperando.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.8 Rotinas agendadas (antes)

- **Fazer:** passo 10 de `scripts/deploy/pre-checagens.sql`.
- **Esperado:** antes das migrações, algumas rotinas aparecem como
  `faltando`. É normal: as migrações novas agendam as suas.
- **Se der diferente:** `sem pg_cron` ou `sem pg_net` é **BLOQUEADOR**:
  ative as duas extensões no painel do Supabase antes da janela. Sem elas,
  os agendadores devolvem `false` e a trava da etapa 6.3 bloqueia com o
  site em manutenção.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.9 Financeiro: comandas fechadas sem data e valor antigo (R25 e R27)

- **Fazer:** (a) passo 7 de `docs/deploy/pre-voo-migracoes.sql` (lojas com
  comanda fechada sem `closed_at`); (b) a consulta abaixo, só leitura, como
  postgres, que lista comandas fechadas cujo `total_cents` não bate com a soma
  dos itens menos o desconto. Desde o fechamento por `dz23_close_comanda`,
  `total_cents` é sempre o líquido. Linha que não bate é dado antigo ou
  corrigido à mão: com ela, Pagamentos, os indicadores de Recebimentos e a
  Sofia mostram o valor errado.

  ```sql
  begin transaction read only;
  select c.shop_id, c.id, c.closed_at, c.total_cents, c.discount_cents,
         coalesce(sum(i.total_cents), 0) as soma_itens
    from public.comandas c
    left join public.comanda_items i on i.comanda_id = c.id and i.shop_id = c.shop_id
   where c.status = 'closed'
   group by c.id
  having c.total_cents <> greatest(0, coalesce(sum(i.total_cents), 0) - c.discount_cents)
   order by c.shop_id, c.closed_at
   limit 200;
  rollback;
  ```

- **Esperado:** as duas sem linhas.
- **Se der diferente:** não bloqueia o deploy. Guardar as duas listas para a
  etapa 6.9c. Enquanto houver comanda fechada sem data, Pagamentos e os
  indicadores de Recebimentos daquela loja mostram "Indisponível" (migrações
  20261124002160 e 20261124002180), nunca um total menor sem aviso.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.10 Leases da Evolution criados por leitura (migração 002760)

- **Fazer:** a consulta abaixo, só leitura, como postgres. Lista leases com
  geração 0 e estado `present` sem operação em andamento: são as linhas que a
  leitura antiga do status (antes da 002760) criava para lojas com instância e
  sem lease. Elas não são reparadas pela migração; a consulta confirma que nada
  restou no banco de produção antes do corte.

  ```sql
  begin transaction read only;
  select l.shop_id, l.generation, l.desired_state, l.instance_name,
         l.lease_token is not null as com_token, l.updated_at
    from public.evolution_instance_operation_leases l
   where l.generation = 0
     and l.desired_state = 'present'
     and not coalesce(l.lease_token is not null and l.lease_expires_at > now(), false)
   order by l.updated_at
   limit 200;
  rollback;
  ```

- **Esperado:** sem linhas. O Brizu ainda não está em produção, então o
  esperado é vazio; a conferência vale para o corte.
- **Se der diferente:** linhas são lojas que tiveram leitura do status antes da 002760. Não é bloqueador só se a decisão de não reparar (registrada no commit
  48af053, aprovada pelo orquestrador) continuar valendo; senão, decidir antes
  do corte.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 1.11 Receita de comanda em dobro (migração 002790)

- **Fazer:** o passo 19 do pré-voo (`docs/deploy/pre-voo-migracoes.sql`), só
  leitura. Ele conta os lançamentos que o gatilho antigo `comandas_on_close`
  gravava (descrição "Comanda xxxxxxxx • forma", ou só "Comanda xxxxxxxx", sem
  sessão, sem forma de pagamento e sem autor) e os da RPC (descrição, o mesmo formato antes e depois da 2790: "Comanda xxxxxxxx (forma)").
- **Esperado:** `lancamentos_do_gatilho_antigo` = 0. O Brizu ainda não está em
  produção, então o esperado é vazio; a conferência vale para o corte.
- **Se der diferente:** são lançamentos do gatilho antigo gravados antes da 2790. Com caixa aberto, cada um é a duplicata do lançamento da RPC da mesma
  comanda; com caixa fechado, é o único lançamento da comanda, com o desconto
  subtraído duas vezes e sem forma de pagamento (não é duplicata, é valor
  errado). A 2790 não as corrige. Não
  apagar à mão: levar ao orquestrador, que decide a correção pelo roteiro de
  relatório e lista revisada descrito no G0 da receita em dobro (G0-b).
- **Limite conhecido:** a conclusão do atendimento continua lançando o preço do
  agendamento; se o mesmo serviço for cobrado numa comanda, a receita sai duas
  vezes até o G0-b.
- **Voltar atrás:** `docs/deploy/rollback/20261124002790-desfaz-uma-receita-por-comanda.sql`
  (volta a receita em dobro; o vínculo `finance_entries.comanda_id` se perde).
  No mesmo procedimento: reverter o commit da 2790, que tira o arquivo
  `supabase/migrations/20261124002790_brizu_uma_receita_por_comanda.sql` e a
  versão `20261124002790` da lista do passo 0 de `docs/deploy/pre-voo-migracoes.sql`.
  Sem isso, o pré-voo acusa a versão faltando e o CLI tenta reaplicá-la.

### 1.12 Trava temporária de horário (migração 002810)

- **Fazer:** depois de aplicar, o passo 22 do pré-voo (só leitura).
- **Esperado:** `funcoes_de_trava` = 0, e `travas_validas` = 0 em até 10 minutos
  (a migração não apaga travas: elas vencem sozinhas).
- **Ordem:** a migração vai junto ou depois do app sem a tela Resumo; um app
  anterior chamaria `hold_slot` e o agendamento público falharia. Uma aba aberta
  antes do deploy ainda tem o app anterior e falha ao segurar o horário até
  recarregar.
- **Voltar atrás:** `docs/deploy/rollback/20261124002810-desfaz-sai-trava-de-horario.sql`
  e reverter o commit da 2810.

### 1.13 Limite da consulta de horários (migração 002820) e IP atrás de proxy

A consulta pública de horários limita pedidos por IP (IPv6 por /64). Se o IP
vier errado, o limite ou não vale nada ou barra clientes de verdade.

- **Só Traefik/Coolify (o desenho atual):** `TRUSTED_IP_HEADER` vazio; vale o
  último salto do `x-forwarded-for`.
- **Porta do Node publicada sem proxy:** o `x-forwarded-for` é todo do cliente e
  o limite é inútil. Não publicar a porta do contêiner para fora.
- **Cloudflare na frente:** o último salto é a borda da Cloudflare, e muitos
  clientes cairiam no mesmo balde. Preencher
  `TRUSTED_IP_HEADER=cf-connecting-ip` E restringir a origem às faixas da
  Cloudflare; sem a restrição, qualquer um escreve o cabeçalho.
- **Fazer (antes):** `node --env-file=<ambiente> scripts/deploy/conferir-proxy.mjs`.
  Saída 1 é BLOQUEADOR: `TRUSTED_IP_HEADER` preenchido sem
  `TRUSTED_IP_ORIGEM_RESTRITA` dizendo como a origem foi restringida. Saída 0 só
  diz que a declaração existe; não prova a restrição.
- **Fazer (depois de publicar), com `TRUSTED_IP_HEADER` preenchido,
  OBRIGATÓRIO:** de uma rede fora do proxy, pedir a página direto no IP do
  servidor (`curl -skI --resolve <domínio>:443:<ip-do-servidor> https://<domínio>/`).
  **Esperado:** a conexão é recusada ou expira. Se responder, a origem está
  aberta: esvaziar `TRUSTED_IP_HEADER` ou fechar o firewall antes de seguir.
- **Fazer (depois de publicar), prova no ar:** abrir o agendamento de uma loja,
  escolher uma data e rodar no banco
  `select key, count from public.rate_limit_buckets where key like 'horarios:%' order by updated_at desc limit 4;`.
  Repetir o mesmo pedido pelo terminal com `-H 'x-forwarded-for: 198.51.100.77'`
  (e, com Cloudflare, `-H 'cf-connecting-ip: 198.51.100.77'`) e rodar de novo.
- **Esperado:** as chaves têm o seu IP, o pedido com cabeçalho inventado soma no
  MESMO balde e nenhuma chave contém `198.51.100.77`.
- **Se der diferente:** não anunciar o limite como proteção; conferir o proxy.
  Chave `horarios:ip-desconhecido` = o cabeçalho configurado não está chegando.
- **O endereço chega ao app (BLOQUEADOR antes de abrir ao público, com ou sem `TRUSTED_IP_HEADER`):** depois da prova
  acima, procurar `endereco_do_cliente_ausente` no log do app. **Esperado:** nenhuma linha. O app, com
  `NODE_ENV=production`, escreve esse erro quando um pedido chega sem o endereço (no máximo uma vez por minuto em cada
  processo), e os limites por endereço deixam de valer para esse pedido. Se aparecer, conferir o proxy e o nome em
  `TRUSTED_IP_HEADER`, e repetir. A verificação de saúde do contêiner não passa por limite e não escreve a linha.
- **Rotina:** a limpeza destes contadores é a de todos os limites (1.102).
- **Voltar atrás:** primeiro o app sem o limite, depois
  `docs/deploy/rollback/20261124002820-desfaz-limpeza-dos-baldes-de-horarios.sql`.

### 1.14 Consentimento de marketing do cliente (migração 002800)

- **Antes:** o passo 0c do pré-voo tem de vir vazio (texto do aceite aprovado
  pela dona).
- **Voltar atrás:** primeiro o app sem o cartão "Avisos e ofertas", depois
  `docs/deploy/rollback/20261124002800-desfaz-consentimento-do-cliente.sql`
  (a campanha deixa de considerar qualquer aceite) e, em seguida:
  `supabase migration repair --status applied 20261124002800`
  Sem isso o próximo push reaplica a 2800. `--status reverted` NÃO serve: apaga o
  registro e o push reaplica do mesmo jeito. Para aplicar de novo, de propósito,
  aí sim `--status reverted` e o push.
  **Sempre com a versão escrita:** `migration repair` sem versão reescreve o
  histórico inteiro.

### 1.15 Alertas de log (R35 e R22)

Falhas que não derrubam a página e por isso só aparecem no log do servidor. No
monitoramento, criar um alerta para cada começo de mensagem (texto fixo):

| Começo da mensagem                  | O que aconteceu                                      | O que o cliente vê                      |
| ----------------------------------- | ---------------------------------------------------- | --------------------------------------- |
| `[vitrine-da-loja]`                 | a vitrine da loja não carregou                       | página sem fidelidade, clubes e pacotes |
| `[marketplace]`                     | avaliações, serviços ou profissionais não carregaram | lista ou loja sem esses dados           |
| `[sitemap]`                         | o sitemap saiu incompleto, demorou ou não carregou   | nada (afeta a busca)                    |
| `[sessao] conferência indisponível` | o app não conseguiu conferir a sessão (R18)          | "indisponível" nas telas logadas        |

- **Esperado:** nenhuma ocorrência em operação normal.
- **Se disparar:** olhar o `code` no log e a saúde do banco e do PostgREST.

### 1.16 Sessão revogada barrada (migração 002830)

Token de quem saiu (ou de sessão desarmada) deixa de valer na hora, no app e na
API direta.

- **Ordem:** migração ANTES do app. O app novo chama `brizu_sessao_viva` em toda
  função logada; sem a função, todas respondem "Unavailable".
- **Fazer:** depois de aplicar, o passo 24 do pré-voo.
- **Esperado:** `funcoes` = 2 e `gancho_ligado` = true.
- **Se `gancho_ligado` = false** (o banco recusou o `ALTER ROLE authenticator`):
  o app continua barrando sozinho (servidor), mas a API do Supabase aceita o token
  antigo até ele expirar. Ligar o gancho pelo painel ou pelo suporte do Supabase
  (`pgrst.db_pre_request = public.brizu_barrar_sessao_revogada` no papel
  `authenticator`, depois `NOTIFY pgrst, 'reload config'`) e rodar o passo 24 de
  novo. Enquanto não ligar, manter o JWT curto (600 s, etapa 0.6).
- **Prova no ar:** entrar com uma conta de teste, copiar o token, sair, e repetir
  um pedido à API com ele: **esperado** 401 com `gancho_ligado` = true. Com
  false, a API direta ainda responde 200 até o token expirar; o que tem de
  recusar é uma função logada do app.
- **Se a API logada passar a responder 401 ou 500 para todos:** desligar o gancho
  com `ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';`.
- **Fica de fora:** nada; o Storage recusa com a 1.28 e o Realtime com a
  1.29.
- **Voltar atrás:** `docs/deploy/rollback/20261124002830-desfaz-barrar-sessao-revogada.sql`.

### 1.17 O código do WhatsApp prova o telefone (migração 002870)

Entrar por WhatsApp passa a confirmar o telefone e a ligar a ficha da loja com o
mesmo número. Ficha sem atividade há mais de 12 meses não liga sozinha (número
que mudou de dono; 90 dias desde a 003378, item 1.134); a equipe liga à mão.

- **Ordem:** migração ANTES do app. O app novo chama
  `brizu_confirmar_telefone_whatsapp`; sem a função, ninguém entra por WhatsApp.
- **Credencial sensível:** o WhatsApp da instância `OTP_WA_INSTANCE`. Quem lê as
  mensagens dele entra como qualquer cliente. Só a plataforma opera esse número
  (nunca o de uma loja: o app recusa enviar), acesso restrito, sem histórico
  guardado no aparelho quando der, e ele entra na lista de segredos do deploy.
- **Fazer:** o passo 25 do pré-voo, com o nome da instância.
- **Esperado:** `funcoes` = 2 e `instancia_de_loja` = 0.
- **Prova no ar:** entrar por WhatsApp com um número de teste que tenha ficha
  criada numa loja de teste e ver a ficha em `/app`.
- **Se ninguém conseguir entrar por WhatsApp:** procurar no log
  `[otp] prova do telefone falhou` e o `codigo`.
- **Voltar atrás:** primeiro o app anterior, depois
  `docs/deploy/rollback/20261124002870-desfaz-whatsapp-prova-o-telefone.sql`.
  Telefones confirmados e fichas ligadas ficam.

### 1.18 Nono dígito do celular (migração 002880)

- **Antes:** passos 26 e 26b do pré-voo (só contagens). Muitas fichas em colisão
  pedem conversa com a dona antes.
- **Fazer (depois de publicar), OBRIGATÓRIO, com um número antigo de verdade**
  (cujo WhatsApp ainda não mostra o 9): pedir que ele mande uma mensagem à loja e
  conferir que ela aparece ligada à ficha; e enviar uma mensagem da loja para a
  ficha (com o 9) e conferir que chega. Sem esta conferência, o envio e o
  casamento com número antigo NÃO estão provados.
- **Voltar atrás:** `docs/deploy/rollback/20261124002880-desfaz-nono-digito.sql` e
  depois `supabase migration repair --status applied 20261124002880` (sempre com
  a versão).

### 1.19 Telefone da ficha e da conta: conferências antes (F23)

Dois arquivos, os dois só de leitura (transação READ ONLY que termina em
ROLLBACK; rodar como postgres, com `psql -v ON_ERROR_STOP=1 -f` ou no SQL
Editor):

- `docs/deploy/f23-conferencias.sql`, só em banco **já migrado** (staging aqui;
  produção em 6.9f). Em produção antes do corte ele para no primeiro objeto
  que ainda não existe. A D2a traz ids de ficha, conta e loja (dado pessoal
  pseudonimizado): não copiar para fora do SQL Editor; para a dona, só pelo
  canal interno, e apagar depois da conferência.
- `docs/deploy/f23-antes-do-corte.sql`, em produção antes da janela: D5 e a
  lista dos ids que o R43 vai desligar (mesmo cuidado com a saída).

Os passos:

- **Em staging, com as migrações aplicadas e o Auth no ar:** rodar
  `f23-conferencias.sql`.
  - **D2c, esperado:** pelo menos uma linha com
    `usename = supabase_auth_admin`. É um retrato do instante: sem linha,
    fazer um login por SMS de teste e rodar de novo.
  - **Prova que decide (B3 da 2930):** criar em staging uma conta por SMS com
    um número de teste que tenha ficha numa loja de teste, e conferir que a
    ficha aparece em `/app`. A confirmação do cadastro por SMS só prova o
    número e liga a ficha quando chega pela conexão do Auth
    (`session_user = supabase_auth_admin`). Se a ficha não ligar: não
    publicar até explicar.
  - **D3 a D6:** o mesmo esperado de 6.9f; qualquer diferença em staging se
    resolve antes da janela.
- **Em produção, antes da janela (D5):** rodar `f23-antes-do-corte.sql`.
  - **Esperado:** as quatro funções que a 2390 tira
    (`upsert_public_booking_client`, `link_current_auth_user_clients`,
    `link_my_client_records`, `link_clients_to_auth_user`) com
    `existe = true`, `chamadas = 0` e `contagem_desde` há mais de 30 dias.
  - **Sempre, e é a prova que vale quando `chamadas` diz `não verificável` ou a
    contagem é recente:** o log da API do Supabase dos últimos 30 dias (Logs,
    API) procurando `rpc/` com cada um dos quatro nomes, e a pergunta a quem
    mantém integrações de fora (automação, conector do WhatsApp).
  - **Se der diferente:** `chamadas` acima de 0 ou nome no log: alguém de fora
    ainda chama a função; combinar a troca antes do corte (depois dele a
    chamada falha com "função não existe"). `existe = false` numa delas: a
    assinatura não bate (mudança à mão no banco) ou a função já saiu; parar e
    conferir antes de seguir.
- **R43:** antes do deploy, o passo 10 do pré-voo conta os vínculos de conta de
  fora do Brasil, e a segunda consulta de `f23-antes-do-corte.sql` lista os
  ids das fichas que a 2440 vai desligar (esperado: o mesmo número de
  `fichas_a_desligar`). Guardar essa saída no canal interno do deploy: o
  rollback não religa, e religar uma ficha é à mão, pela dona, depois de
  conferir com a pessoa (os ids também ficam em
  `private.brizu_r43_fichas_desligadas`). Os que ficam saem da D2a, em 6.9f.
  Não trava o deploy.
- **Canônica e índice (D6):** a 2390 trava `clients` em ACCESS EXCLUSIVE com
  `lock_timeout` de 15 s (a janela é curta, mas nada grava fichas nem
  agendamentos enquanto dura); se a trava não vier, a migração falha inteira e
  é só rodar de novo (3.2). A 2880 muda o corpo da canônica e, por isso, tira o
  índice único antes e o recria na mesma transação. **Regra para qualquer
  migração futura que mude o corpo de `private.brizu_cadastro_fone_nacional`:**
  passo 8 do pré-voo antes (com a cópia literal do corpo novo nele), e
  `DROP INDEX` + recriação (ou `REINDEX`) de `clients_shop_fone_nacional_uniq`
  na mesma migração, como a 2880. Sem isso, o índice guarda valores da regra
  antiga e deixa passar duplicadas.
- **Voltar atrás:** não se aplica (só leitura).

### 1.20 Idade máxima da fila da Sofia e limpeza diária (migração 002960, R50)

A resposta da Sofia recebida há mais de 15 minutos não sai mais (conferido no
claim e de novo no banco logo antes de reservar e de cada envio): depois de uma
queda do app, o cliente não recebe resposta fora de contexto. Exceção: a
confirmação de uma reserva, remarcação ou cancelamento já feito no prazo não
morre por idade; a nova tentativa reenvia o texto guardado (até 5 vezes, no
máximo até 1 hora depois da ação) e, se ainda assim não sair, a conversa vai
para a fila da equipe com o aviso
"Confirmação não enviada". A mensagem dele
continua no Atendimento para a equipe responder à mão, e a página de saúde da
Sofia (`/platform/sofia-qualidade`) mostra quantas expiraram nas últimas 24 h.
A rotina `brizu-limpeza-sofia` (03:30 no fuso do pg_cron, GMT no Supabase; só
SQL) zera em 7 dias a cópia da
mensagem nas respostas já entregues ou mortas e apaga em 30 dias as prévias de
envio e de ação usadas ou vencidas. As outras limpezas da Sofia ficam
desligadas até a dona dar o prazo (a Política de Privacidade não promete
prazo); ligar uma é uma migração nova.

- **Ordem:** migração ANTES do app. O painel novo chama
  `brizu_saude_da_fila_da_sofia`; sem ela, a limpeza aparece "estado não lido".
- **Fazer:** os índices no passo 2.4 (antes do push); depois das migrações, o
  passo 27 do pré-voo e a trava de rotinas (passo 10).
- **Esperado:** `funcoes` = 7, `tabela_de_prazos` = 1, `itens_ligados` = 2
  (14 depois da 002990, item 1.22),
  `indices_validos` = 4, `fuso_do_cron` = GMT ou UTC, `rotina` = 1 e
  `velhas_na_fila` = 0 um minuto depois de a fila rodar. Outro fuso muda só o
  horário da rotina (não o prazo); a página mostra o fuso real.
- **Prontidão:** até a primeira execução da limpeza (03:30 GMT), o painel
  mostra "em espera" (item da rotina "unknown"). Depois, sem execução
  bem-sucedida em 30 h, com falha ou desagendada, o item vira "fail", a
  prontidão fica "em espera" e a limpeza aparece desligada, com o motivo.
- **Prova no ar, logo depois do deploy:** na página de saúde da Sofia,
  "Limpeza" mostra `rotina brizu-limpeza-sofia agendada (03:30, fuso do
pg_cron: GMT), ainda sem execução concluída` (não "não lido" nem "não
  agendada") e a linha de expiradas mostra um número.
- **Prova no ar, depois das 03:30 GMT seguintes:** "Limpeza" mostra
  `brizu-limpeza-sofia diária às 03:30 (fuso do pg_cron: GMT)` com a data da
  última execução
  bem-sucedida, e a prontidão fica "pronta".
- **Se a página mostrar a limpeza "não agendada":** `select
public.brizu_agendar_limpeza_sofia();` tem de devolver true. **Se mostrar
  "a última execução falhou":** ver o erro em `cron.job_run_details` da rotina.
- **Voltar atrás:** primeiro o app anterior, depois
  `docs/deploy/rollback/20261124002960-desfaz-idade-e-limpeza-da-sofia.sql`.
  Payloads já zerados não voltam. Os índices ficam (não atrapalham); para
  tirá-los sem travar a fila,
  `docs/deploy/rollback/20261124002960-desfaz-indices-concurrently.sql`.

### 1.21 Reserva do envio por item da fila da Sofia (migração 002970, R50)

A mesma resposta da Sofia não sai duas vezes ao cliente. Antes de enviar ao
WhatsApp, o worker reserva o envio no item da fila. Se a tentativa cai ou perde
a vez depois de reservar e sem gravar a mensagem, a próxima tentativa não
reenvia às cegas: a resposta vai para revisão, a conversa vai para a fila da
equipe com o aviso "Resposta a conferir" e a página de saúde da Sofia conta
"Respostas a conferir com o cliente (24 h)". Os itens que estavam em
processamento quando o app antigo parou (passo 2.1) recebem a reserva sem dono
e seguem a mesma regra.

- **Ordem:** migração ANTES do app. O worker novo chama
  `brizu_sofia_reservar_envio` e `brizu_sofia_liberar_envio`; sem elas, a
  resposta falha e volta à fila.
- **Fazer:** o índice no passo 2.5 (antes do push); depois das migrações, o
  passo 28 do pré-voo.
- **Esperado:** `funcoes` = 5, `colunas` = 3, `gatilhos` = 2, `indices_validos` = 1,
  `reservas_sem_dono` = 0 poucos minutos depois de a fila rodar e
  `a_revisar_24h` = 0 em regime.
- **Se `a_revisar_24h` subir:** cada uma é uma conversa na fila da equipe com
  o aviso "Resposta a conferir"; o evento `envio_a_revisar` em
  `integration_logs` traz o item e a hora da reserva. Muitas seguidas indicam o
  worker caindo no meio do envio (ver o log do servidor).
- **Voltar atrás:** primeiro o app anterior, depois
  `docs/deploy/rollback/20261124002970-desfaz-reserva-do-envio-da-sofia.sql`.
  Sem a reserva, volta o risco do envio duplo. O índice fica (não atrapalha);
  para tirá-lo sem travar,
  `docs/deploy/rollback/20261124002970-desfaz-indices-concurrently.sql`.

### 1.22 Prazos de retenção da Sofia ligados (migração 002990, R50)

Os 14 prazos de `private.brizu_retencao_sofia` passam a valer (decisão da dona
de 21/12/2026): fila 7 dias, confirmações 30, eventos de qualidade 90;
auditoria, recomendações, oportunidades e dicas de relacionamento 180; perfis,
fotografias da gerência, saúde do relacionamento, retorno previsto e medido,
conversas da equipe sem mensagem nova e ações terminadas 365. A Política de
Privacidade (seção 6) mostra os mesmos prazos. A rotina `brizu-limpeza-sofia`
(03:30 no fuso do pg_cron) já apaga o que passou do prazo na primeira noite.

- **Ordem, sem exceção:** este item inteiro vem ANTES do push da 002990. A
  migração só sobe depois do passo 29b aprovado; sem ele, não há push. O app
  novo traz a política e a página de saúde com os prazos e a última execução.
- **1. Medir:** o passo 29 do pré-voo conta, item a item, o que a primeira
  execução vai apagar; a primeira linha é o pior item, e a última o total (a
  rotina roda os 14 itens numa transação só, cada um num DELETE só, e as
  mensagens das conversas saem junto, em cascata).
- **2. Limpar, se preciso:** se algum item ou o total passar de 100 mil linhas
  (`acima_de_100_mil` = true), rode
  `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/limpeza-sofia-em-lotes-20261124002990.sql`
  (fora de transação; um lote de cerca de 5000 linhas por comando; as
  conversas da equipe saem com as mensagens no mesmo lote, travadas e
  reconferidas; pode interromper, o que saiu fica apagado) e volte ao passo 29.
- **3. Portão:** o passo 29b tem de terminar sem erro, com o aviso
  `APROVADO`. Erro `REPROVADO` = volte ao passo 2. Só então o push da 002990.
- **Margem:** 29 e 29b contam com a hora em que rodam; até as 03:30 entra o
  que envelhecer nesse meio-tempo (no máximo um dia de entradas). Rode os dois
  logo antes do push e, se o total passar de 90 mil, faça o passo 2 mesmo com
  o 29b aprovado.
- **Se a 002990 subiu sem o 29b aprovado:** é incidente. Rode o roteiro em
  lotes na hora, antes das 03:30 seguintes, e confirme com o 29b.
- **Depois das migrações:** o passo 27 do pré-voo mostra `itens_ligados` = 14.
- **Prova no ar:** na página de saúde da Sofia, a limpeza lista os 14 itens
  com o prazo de cada um; depois das 03:30 seguintes, a última execução
  bem-sucedida.
- **Voltar atrás:**
  `docs/deploy/rollback/20261124002990-desfaz-prazos-de-retencao-da-sofia.sql`
  (volta ao estado da 002960: só fila e confirmações). O que a limpeza já
  apagou não volta (só de backup). Volte o app junto: a política nova promete
  prazos que o banco deixaria de cumprir.

### 1.23 Exceções de agenda mortas removidas (migração 003010, R52)

A tabela `public.professional_schedule_exceptions` e as funções
`dz23_upsert_professional_exception` e `dz23_delete_professional_exception`
saem do banco. O app nunca as leu nem gravou (a folga do profissional é um
bloqueio em `barber_schedule_blocks`), mas qualquer conta logada podia gravar
nelas pela política "pse: owner write", pelo GRANT da tabela e pelas duas
funções.

- **Antes do push da 003010:** o passo 30 do pré-voo tem de terminar sem erro,
  com o aviso `APROVADO`. A migração também recusa rodar com linha na tabela
  (a transação volta inteira).
- **Se o passo 30 reprovar:** não suba a 003010. Exporte as linhas com
  `\copy (select * from public.professional_schedule_exceptions) to 'excecoes-de-agenda.csv' csv header`,
  guarde o arquivo fora do repositório (é dado de loja) e mostre à dona. Ela decide se cada folga vira um bloqueio
  na agenda (Agenda, bloquear horário) ou se pode ser descartada. Só depois de
  a tabela ficar vazia, rode o passo 30 de novo e suba a migração.
- **Depois das migrações:** o passo 30 mostra `APROVADO` (a tabela já não
  existe), e a ACL do corte (Etapa 4) já não lista as duas funções.
- **Voltar atrás:**
  `docs/deploy/rollback/20261124003010-recria-excecoes-de-agenda.sql` recria a
  tabela, as políticas, os grants e as funções como eram; isso só reabre a
  escrita exposta. Depois, regere a ACL do corte.

### 1.24 Expediente com abertura igual ao fechamento (migração 003030, F20)

A migração só acrescenta o CHECK `business_hours_duracao_check` (NOT VALID) e faz a
`salvar_expediente_cas` recusar a duração zero com a frase certa. Não altera nem apaga
nenhuma linha. Fechar depois da meia-noite (18:00 às 02:00) é válido e continua como é.

- **Antes do push da 003030:** rode o passo 31 do pré-voo (só leitura). Vazio = nada a
  fazer. Cada linha é uma loja com dia aberto de abertura igual ao fechamento (ex.: 09:00 às 09:00).
- **O que o motor faz hoje com essa linha (não muda nesta migração):** um dia aberto com abertura igual ao
  fechamento (09:00 às 09:00) é lido pelo motor como "fecha no dia seguinte", ou seja, 24 horas de
  agendamento. A tela e a grade passam a dizer que o horário é inválido, mas o motor segue como antes até a
  dona corrigir a linha; por isso o passo 31 existe e a lista tem de ir à dona antes do uso normal.
- **Se o passo 31 listar lojas:** a migração sobe do mesmo jeito (o CHECK não valida o que já existe),
  mas a loja listada não consegue mais salvar aquele dia sem corrigir o horário (a tela explica).
  Mostre a lista à dona: ela corrige o horário de cada loja (ou marca o dia como Fechado). Só quando o
  passo 31 voltar vazio vale pensar numa migração `VALIDATE CONSTRAINT` (não é obrigatória).
- **Voltar atrás:** `docs/deploy/rollback/20261124003030-desfaz-duracao-do-expediente.sql`
  tira o CHECK e devolve a `salvar_expediente_cas` da 001490.

### 1.25 O motor deixa de agendar o dia com abertura igual ao fechamento (migração 003035, F20)

A 003035 troca o corpo de sete funções (mesma assinatura, ACL idêntica). Decidem expediente e passam a tratar o
dia de abertura igual ao fechamento como sem expediente: `private.brizu_no_expediente`,
`private.brizu_remarcar_nucleo`, `public.dz23_validate_public_booking` (a reserva pública), `public.shop_ready_for_bookings`,
`public.barber_onboarding_readiness` e `public.complete_beauty_onboarding`; a `public.salvar_expediente_cas` passa a
conferir também o intervalo. ATENÇÃO, mudança além da duração zero: a `barber_onboarding_readiness` tinha uma regra
escondida "abre < fecha" e passa a aceitar 18:00 às 02:00 e 09:00 às 00:00 como agenda válida (lojas antes
bloqueadas nesse ponto do onboarding passam). MUDANÇA VISÍVEL: a `shop_ready_for_bookings` também aceita esses
horários, então uma loja que hoje aparece como "não pronta" por causa deles passa a ficar pronta e a aparecer na
vitrine e na reserva pública depois do deploy; avise a dona antes. Um dia aberto com abertura IGUAL ao fechamento (09:00 às 09:00; fora
00:00 às 00:00, que segue sendo 24 h) passa a valer como **sem expediente**: o painel pede confirmação, a Sofia
não marca e o cliente não remarca nesse dia. Antes, o motor lia essa linha, por acidente, como 24 horas.
Fechar depois da meia-noite (18:00 às 02:00) segue como era. Nenhuma linha é alterada.

- **BLOQUEADOR, antes do push da 003035:** o passo 31 do pré-voo tem de estar **vazio** e o passo 31b (bloco
  `DO`, que reprova com erro) tem de terminar com o aviso `APROVADO`. Se listar lojas, a dona
  corrige o horário de cada uma (ou marca o dia como Fechado) ANTES; senão aquele dia deixa de agendar
  no mesmo instante em que a migração entrar.
- **Depois:** o passo 31 continua vazio e o calendário da loja mostra esse dia como fechado.
- **Voltar atrás:** `docs/deploy/rollback/20261124003035-desfaz-duracao-zero-no-motor.sql` devolve os corpos
  das sete funções (002370, 002570, 003030 e os do catálogo anterior). O rollback é só de banco: o código do app
  (`diaTemExpediente` e `temDiaAberto`) segue tratando a abertura igual ao fechamento como dia fechado, e
  `salvar_expediente_cas` volta a não conferir o intervalo; volte o app junto. Depois do rollback,
  a linha de abertura igual ao fechamento volta a valer como 24 h no motor.

### 1.26 Saem as funções de onboarding de horário que ninguém chama (migração 003050, limpeza)

`public.sync_beauty_onboarding_schedule` e a `_v2` (onboarding de salão e estética) são apagadas. Nenhuma
tela, função do servidor, teste ou gatilho as chama (varredura no repositório e no banco; a v2 só chamava a
v1), e elas guardavam uma segunda regra de horário (abertura menor que fechamento) que recusava fechar
depois da meia-noite. A migração PARA, sem apagar nada, se alguma outra função ainda as mencionar.

- **Antes do push:** o passo 34 do pré-voo tem de terminar com `APROVADO` (nenhum job do pg_cron menciona as
  funções removidas). Não há dado a conferir. Depois, regere a ACL do corte (Etapa 4): as duas linhas
  saem de `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003050-recria-sync-beauty-onboarding-schedule.sql` recria as duas
  funções e os GRANTs como eram.

### 1.27 Saem mais três funções de onboarding que ninguém chama (migração 003070, limpeza)

`public.read_beauty_onboarding_schedule_v2`, `public.sync_beauty_onboarding_services` e
`public.sync_beauty_onboarding_team` são apagadas. Nenhuma tela, função do servidor, teste, script, workflow ou
Edge Function as chama (varredura no repositório e no banco; a leitura da agenda só era chamada pela
`sync_beauty_onboarding_schedule_v2`, que saiu na 003050). A migração PARA, sem apagar nada, se alguma outra
função ou procedimento, em qualquer esquema que não seja de sistema, ainda as mencionar. Ficam, também sem
chamador, `read_beauty_onboarding_schedule`, `read_beauty_onboarding_services` e `read_beauty_onboarding_team`
(saem na 003090, item 1.30).

- **Antes do push:** o passo 34 do pré-voo (bloco `DO`, só leitura) tem de terminar com `APROVADO`: reprova se um
  job do pg_cron (que o repositório pode não conhecer) agendar o nome de uma função removida pela 003050, pela
  003070 ou pela 003090 (item 1.30); a própria 003070 também para nesse caso. Rode o pré-voo com
  `psql -v ON_ERROR_STOP=1`, no banco de metadados do cron. Não há dado a conferir. Depois, regere a ACL do corte (Etapa 4): as três rotinas
  saem de `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003070-recria-funcoes-onboarding-sem-chamador.sql` recria as
  três funções e os GRANTs como eram. Para desfazer a 003050 também, desfaça esta primeiro (a v2 da 003050 chama
  a `read_beauty_onboarding_schedule_v2`).

### 1.28 Storage recusa token de sessão apagada (migração 003080, R094)

Completa a 1.16: o token de quem saiu deixa de valer também nos arquivos
(fotos, galeria, anexos), não só na API e nas funções do app.

- **Ordem:** qualquer uma; a migração não depende do app e o app não muda.
  Precisa da 002830 (usa `brizu_sessao_viva`).
- **Fazer:** depois de aplicar, o passo 32 do pré-voo.
- **Esperado:** `politicas` = 2.
- **Se `politicas` = 0** (o banco recusou criar política no Storage, a migração
  avisou): os arquivos aceitam o token antigo até ele expirar (600 s, etapa
  0.6), como antes. Criar as duas políticas pelo painel do Supabase com o texto
  da migração e rodar o passo 32 de novo.
- **Prova no ar:** entrar com uma conta de teste, copiar o token, sair, e pedir
  com ele a lista de um bucket ou uma URL assinada:
  **esperado** lista vazia ou "não encontrado"; com a sessão viva, o mesmo
  pedido funciona.
- **Se os arquivos pararem de abrir para todos os logados:** conferir se a
  1.16 está aplicada (`funcoes` = 2 no passo 24); em último caso, o rollback.
- **Fica de fora:** nada; o Realtime está na 1.29.
- **Limite (por desenho):** uma URL assinada emitida ANTES do "sair" é um link
  portador, sem sessão: segue abrindo o arquivo até vencer (5 min na foto de
  perfil, 1 h no logo das configurações). A política barra só pedidos novos
  feitos com o token antigo (listar, enviar, assinar de novo).
- **Voltar atrás:** `docs/deploy/rollback/20261124003080-desfaz-storage-barra-sessao.sql`.

### 1.29 Realtime para de entregar à sessão apagada (migração 003085, R094)

Completa a 1.16 e a 1.28: o aparelho que perdeu a sessão (saiu, "sair de
todos", desarme, conta excluída) para de receber as atualizações da agenda e dos
alertas na hora, e o token antigo não se inscreve de novo.

- **Ordem:** qualquer uma; não depende do app. Precisa da 002830.
- **Fazer:** depois de aplicar, o passo 33 do pré-voo.
- **Esperado:** `gatilho_logout` = 1 e `gatilho_inscricao` = 1. Sem o
  Realtime no ar (banco novo, ou o banco do CI), `gatilho_logout` = 1 e
  `gatilho_inscricao` = 0: a tabela `realtime.subscription` ainda não existe.
- **Se algum for 0 com o Realtime no ar** (`gatilho_logout` = 0 em qualquer
  caso, ou `gatilho_inscricao` = 0 com `realtime.subscription` existindo: o
  banco recusou o gatilho, a migração avisou): o Realtime segue entregando ao
  aparelho até o JWT expirar (600 s, etapa 0.6), como antes. Pedir ao suporte
  do Supabase o privilégio `TRIGGER` nas duas tabelas e religar com
  `select private.brizu_realtime_ligar_gatilhos();` (devolve quantos ficaram
  ligados, 0 a 2; pode repetir). O gatilho da inscrição só liga se o dono dele
  (`postgres`) tiver UPDATE e SELECT em `auth.sessions`, passar pela RLS dela
  (BYPASSRLS, como o `postgres` do Supabase) e tiver EXECUTE em
  `brizu_sessao_viva`; sem isso, ele fica desligado (e sai, se estava ligado),
  para não recusar a inscrição de quem está logado. Se o religar avisar que
  "CONTINUA ligado" (quem chamou não é dono da tabela), remover já com o dono de
  `realtime.subscription`:
  `DROP TRIGGER brizu_realtime_recusa_sessao_apagada ON realtime.subscription;`.
- **Banco novo, Realtime ainda não subiu:** a tabela `realtime.subscription` só
  existe depois que o Realtime sobe a primeira vez. A migração liga mesmo assim o
  gatilho do logout (que não faz nada enquanto a tabela faltar) e avisa com um
  `NOTICE`; o da inscrição precisa da tabela. Com o Realtime no ar, religar com
  o mesmo `select` e rodar o passo 33: ele confere de novo os privilégios
  (desliga o gatilho do logout se o dono não puder ler e apagar as inscrições), e
  `dono_apaga_inscricoes` tem de ser `t`.
- **Depois de toda atualização do Supabase:** rodar o passo 33 de novo. Uma
  atualização pode recriar `realtime.subscription` sem o gatilho; aí
  `gatilho_inscricao` volta a 0, e o mesmo `select` religa.
- **O logout nunca falha por causa do Realtime:** com a tabela do Realtime
  travada, ausente ou sem permissão, a sessão é apagada assim mesmo (o gatilho
  desiste da trava em 200 ms e só deixa um `WARNING brizu: inscrições do
Realtime da sessão apagada ficaram` no log). Esse aviso repetido indica o
  Realtime em manutenção ou sem permissão. A única espera é por uma inscrição
  da MESMA sessão que esteja entrando naquele instante (milissegundos): ela
  trava a sessão até confirmar, para o logout vê-la e apagá-la.
- **Prova no ar:** entrar com uma conta de teste em dois aparelhos com a agenda
  aberta, "sair de todos" em um, e mudar um horário: **esperado** o outro
  aparelho não recebe a mudança e vai para o login no próximo refresh.
- **Se o logout ficar lento ou o Realtime recusar inscrições de quem está
  logado:** os dois `DROP TRIGGER` do começo do rollback já resolvem.
- **Voltar atrás:** `docs/deploy/rollback/20261124003085-desfaz-realtime-barra-sessao.sql`.

### 1.30 Saem as três leituras de onboarding que ninguém chama (migração 003090, limpeza)

`public.read_beauty_onboarding_schedule`, `public.read_beauty_onboarding_services` e
`public.read_beauty_onboarding_team` são apagadas. Só eram chamadas pelas `sync_beauty_onboarding_*` que saíram
na 003050 e na 003070; nenhuma tela, função do servidor, teste, script, workflow ou Edge Function as chama
(varredura no repositório e no banco). A migração PARA, sem apagar nada, se alguma outra função ou procedimento,
em qualquer esquema que não seja de sistema, ou algum job do pg_cron as mencionar.

- **Antes do push:** o passo 34 do pré-voo tem de terminar com `APROVADO` (agora cobre também estes três nomes).
  Não há dado a conferir. Depois, regere a ACL do corte (Etapa 4): as três rotinas saem de
  `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003090-recria-leituras-onboarding-sem-chamador.sql` recria as três
  e os GRANTs. Para desfazer também a 003070 e a 003050, desfaça PRIMEIRO esta: as `sync_*` que elas recriam
  chamam estas leituras. Ordem: 003090, 003070, 003050.

### 1.31 Só atendimento individual: saem os ramos aulas e cursos (migração 003095, R56)

A regra `shops_ramos_validos` passa a aceitar 15 ramos (sem `aulas` e `cursos`) e o texto de busca do ramo
`academia` fica só "academia pilates personal trainer" (yoga, musculação, crossfit, funcional e treino deixam de
achar loja pelo ramo; o nome do serviço segue indexado). A interface que já não oferece esses ramos entra antes ou
junto. A migração trava `public.shops` (lock_timeout de 5 s) e PARA, sem mudar nada, se alguma loja ainda tiver
`aulas` ou `cursos`, ou com mais de 15 posições em `ramos` (o novo máximo), dizendo quantas.

- **Antes do push:** o passo 35 do pré-voo tem de mostrar `lojas_com_aulas_ou_cursos = 0` e
  `lojas_com_mais_de_15_ramos = 0`. Se mostrar mais, troque o ramo (ou tire os repetidos) de cada loja listada
  antes (é decisão do negócio; a migração não reclassifica). Depois, regere a ACL do corte (Etapa 4): nenhuma
  rotina entra nem sai.
- **Se der diferente:** `lock_timeout` estourado = havia transação longa em `shops`; espere ela terminar e rode de
  novo (a migração é uma transação só: nada ficou pela metade).
- **Voltar atrás:** `docs/deploy/rollback/20261124003095-volta-ramos-aulas-e-cursos.sql` devolve a regra de 17
  ramos e o texto de busca antigo. Não há dado a desfazer.

### 1.32 Busca da vitrine com o dia e busca perto com caixa (migração 003100, R57 F1)

As duas buscas da vitrine (`search_barber_catalog` e `search_barber_catalog_nearby`) ganham o parâmetro
`_data` (dia local da loja): com ele, só entram lojas com agendamento online na vitrine que, naquele dia,
abrem no dia da semana, não estão fechadas o dia inteiro e têm um serviço (o pedido) feito por alguém ativo.
A conferência é `public.brizu_catalogo_atende_no_dia` (SECURITY DEFINER, só devolve verdadeiro ou falso; a
busca roda como anon). A busca perto ganha uma caixa de latitude/longitude antes do haversine (mesmo
resultado) e dois índices btree (`idx_shops_lat_lon`, `idx_prb_lat_lon`). A assinatura muda: DROP das antigas e
CREATE com os mesmos GRANTs (busca: anon, authenticated, service_role; perto: só service_role).

- **Antes do push:** nada a conferir em dados. Os dois `CREATE INDEX` (não concorrentes) seguram gravações em
  `shops` e `pre_registered_businesses` por instantes (tabelas pequenas). O código que chama as buscas manda os
  argumentos por nome: sem `_data`, o comportamento é o de antes. Depois, regere a ACL do corte (Etapa 4): as
  duas assinaturas mudam e entra `brizu_catalogo_atende_no_dia`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003100-desfaz-busca-tem-horario.sql` (antes, o servidor não pode
  estar mandando `_data`). Depois dele, o roteiro de ACL do corte tem de ser o da versão anterior (ou tire dele
  as 6 linhas das assinaturas novas e da `brizu_catalogo_atende_no_dia` e devolva as 4 das assinaturas antigas):
  o desta versão cita rotinas que o rollback apaga e falharia.

### 1.33 Cancelar pelo QR do check-in segue a regra do link do horário (migração 003105, achado C)

Cria `public.brizu_cancelar_pelo_checkin(text)`, só para o service_role. É a mesma regra de
`brizu_link_cancelar`, e o QR passa a recusar o horário que já começou, o que está dentro da janela em
que a loja cobra taxa, o pago pela internet e o da loja sem plano. Ordem: a migração ANTES do app novo
(`cancelByToken` chama a função; sem ela, todo cancelamento pelo QR falha). Até o app novo subir, o app antigo
segue cancelando pelo `cancel_appointment` direto, ou seja, a brecha só fecha com a troca do app. Não muda
tabela nem dado.

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4): a rotina nova
  entra em `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Se der diferente:** a migração é uma transação só; um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003105-desfaz-cancelar-pelo-checkin.sql` apaga a função.
  Volte o app ANTES (o app novo chama a função). Os cancelamentos já feitos ficam, com
  `cancellation_reason = 'cliente_link'`. Depois, regere a ACL do corte a partir do banco
  (`gerar-reconciliar-acl-funcoes.sql`) ou volte o commit: o `reconciliar-acl-funcoes.sql` deste commit
  ainda cita a rotina e falha sem ela.

### 1.34 Busca da vitrine sem acento nem caixa (migração 003115)

"ceilandia" acha Ceilândia, "SAO PAULO" acha São Paulo, "degrade" acha Degradê: cidade, bairro, texto livre e
serviço nas duas buscas e na conferência do dia. Entram `private.brizu_normalizar_busca` (IMMUTABLE; anon,
authenticated e service_role executam, porque as buscas rodam como quem chama), as colunas geradas STORED
`shops.cidade_busca`, `pre_registered_businesses.cidade_busca` e `bairro_busca`, o índice `idx_shops_cidade_busca` e
as duas colunas no fim das três views do catálogo (formas normalizadas de `city` e `neighborhood`, que a view já
mostra; as buscas não as devolvem). Cidade e bairro passam a ser por igualdade, não mais `ILIKE` (um `%` vindo
do usuário deixa de ser curinga). As assinaturas não mudam.

- **Antes do push:** contar as linhas (`select count(*) from public.shops;` e o mesmo em
  `pre_registered_businesses`). O `ADD COLUMN ... STORED` **reescreve** as duas tabelas e segura o lock ACCESS
  EXCLUSIVE durante a reescrita inteira, não só para obtê-lo: rode na janela da Etapa 2, com o app parado e em
  horário de pouco movimento, para que ninguém espere. Medido em banco descartável, no PC carregado, com 10.000 lojas e 5.000 pré-cadastros: 2,3 s a 3,1 s em
  `shops`, 1,8 s a 1,9 s em `pre_registered_businesses`, 0,1 s no índice. A migração tem dois prazos:
  `lock_timeout` de 5 s (só a ESPERA pelo lock) e `statement_timeout` de 60 s (cada comando, a reescrita
  inclusive). Estourou qualquer um, a transação inteira volta e nada muda. Se falhar por lock, encerre a sessão
  que segura e rode de novo; se falhar pelo prazo de 60 s (tabela muito maior que a medida), pare e reavalie a
  janela antes de aumentar o prazo. A ACL do corte não muda (o roteiro cobre só rotinas de `public`; a função
  nova é de `private`, com o EXECUTE dado na própria migração).
- **Voltar atrás:** `docs/deploy/rollback/20261124003115-desfaz-busca-sem-acento.sql`, com os mesmos dois prazos.
  O `DROP COLUMN` não reescreve a tabela (só marca a coluna; medido em cerca de 1 ms cada, nas mesmas 10.000
  lojas). Ele recria as três views e a política `public read active news` de `shop_news`, que lê a view
  pública. O roteiro de ACL do corte vale antes e depois dele. **Só rode o rollback logo depois da 3115**, antes
  de qualquer migração posterior que toque essas três views, a política de `shop_news` ou os grants delas: ele
  recria as views com a lista de colunas de antes da 3115 e desfaria a migração mais nova sem dar erro. Se uma
  dessas já tiver rodado, o rollback precisa ser reescrito sobre o estado dela. A tabela
  `supabase_migrations.schema_migrations` guarda versões, não a ordem em que foram aplicadas, então ela não
  prova isso sozinha. Rode o rollback na mesma janela da 3115, com a saída do `supabase db push` dessa janela
  mostrando a 3115 como última. Fora disso, levante pelo histórico de deploy tudo o que foi aplicado depois
  dela, inclusive versões menores aplicadas fora de ordem. Procure nessas migrações `barber_catalog_profiles`,
  `shop_news` e os grants delas, e não rode o rollback sem essa conferência.
- **Mudar o normalizador depois:** `cidade_busca` e `bairro_busca` são STORED, gravadas com o corpo de
  `private.brizu_normalizar_busca` vigente na escrita, e o índice `idx_shops_cidade_busca` vem delas. Alterar o
  corpo da função (outra tabela de acentos, outro tratamento de espaço) exige, na mesma migração, recriar as
  colunas geradas (DROP e ADD COLUMN, com a mesma reescrita e o mesmo lock) e o índice. As três views do
  catálogo leem essas colunas e a política `public read active news` de `shop_news` lê a view pública: o DROP
  COLUMN falha enquanto elas existirem, então a mesma migração as derruba e recria, com os grants, como a 3115
  fez. Sem isso, as linhas
  antigas ficam com a forma velha, e a busca, que normaliza o texto digitado com a forma nova, deixa de achá-las
  sem erro algum.

### 1.35 Convidar e revogar o acesso do profissional numa transação (migração 003120)

O convite do profissional liga uma conta a `professionals.user_id`. A migração cria duas funções só para o
`service_role`: `public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid)` (o convite numa transação: membro e
ligação juntos, ou nada; trava por loja e conta e recusa, com 23505, a conta que já está em outra ficha da loja,
mesmo com dois convites ao mesmo tempo) e `public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid)` (pega a
mesma trava, solta a conta e remove o membro que era apenas `professional` e que nenhuma outra ficha usa). Não há
índice único: a conta do DONO primário (`shops.owner_id`) pode estar em mais de uma ficha da loja (Google
Contatos), e essa é a única exceção da função.

- **Diagnóstico (informativo, não bloqueia):** quantas contas estão em mais de uma ficha da mesma loja. Esperado:
  só a conta do dono. Outra conta aparecendo é herança de escrita direta e não impede a migração.

  ```sql
  SELECT p.shop_id, p.user_id, count(*) AS fichas, (p.user_id = s.owner_id) AS e_o_dono
    FROM public.professionals p JOIN public.shops s ON s.id = p.shop_id
   WHERE p.user_id IS NOT NULL
   GROUP BY p.shop_id, p.user_id, s.owner_id HAVING count(*) > 1
   ORDER BY e_o_dono, fichas DESC;
  ```

- **Ordem:** a migração ANTES do app (o app novo chama as duas funções; sem elas o convite e a revogação do
  acesso falham). Depois, regere a ACL do corte (Etapa 4): entram as duas funções.
- **Voltar atrás:** `docs/deploy/rollback/20261124003120-desfaz-profissional-conta-unica.sql` (antes, o servidor
  precisa voltar: ele chama as funções). O roteiro de ACL do corte tem de ser o da versão anterior (ou sem as
  linhas das duas funções).
- **Limite aceito:** dono e administrador ainda gravam `professionals.user_id` direto pela API (política
  "Pro: owner write"); a regra "uma conta, uma ficha" vale só pelas funções. Fechado pela migração 003145
  (item 1.82).

### 1.36 Posse do número do WhatsApp da Meta (migração 003122, B2)

Um `phone_number_id` não-vazio passa a caber em uma linha só de WhatsApp (índice único) e a linha ganha
a posse provada: quando, por qual WABA e por qual usuário. Quem prova é o servidor, ao salvar as
credenciais e ao testar a conexão, perguntando à Graph API, com o token da loja, se o número está no WABA.
O webhook da Meta só entrega mensagem para linha com posse provada. As linhas que já existem ficam
**a confirmar**: a migração não as marca como provadas. A **prova em lote** (passo 3 abaixo) prova de uma
vez, com o token já salvo de cada loja, as que a Meta confirmar. Trocar o número, o WABA ou o token da
linha sem prova nova na mesma gravação apaga a posse (o gatilho faz isso para qualquer um). Sessão direta
de administrador no banco passa pelo gatilho: não use para marcar posse sem prova.

- **Antes do push:** pré-voo, passo 36: `ids_repetidos = 0`. Se der mais, confirme com as lojas de quem é
  o número e limpe o id da linha errada; a migração para sem mudar nada enquanto houver repetido.
- **Ordem exata, em horário de pouco movimento:**
  1. Aplicar a migração 003122. Entre ela e o app novo nada muda para a loja: o app antigo não olha a
     posse.
  2. Subir o app novo. **A partir daqui, mensagem para número "a confirmar" não é entregue** (pelo app da
     plataforma a Meta recebe 200 e não reenvia): é a janela, e ela dura até o passo 3 terminar. Se o
     deploy permitir subir o app novo antes de virar o tráfego, rode o passo 3 contra ele antes da
     virada: a janela some.
  3. Logo em seguida, a prova em lote, até o cursor voltar vazio. Quem chama: o serviço, com a chave
     service_role lida do ambiente (nunca colada no terminal), ou a dona da plataforma logada com o
     segundo fator. É reexecutável: rodar de novo só reconfere as que ficaram a confirmar.

     ```sh
     set -eu
     cursor=null
     esperas=0
     passada=1
     voltar=false
     while :; do
       # -f: erro de HTTP (401/403/5xx, tempo esgotado) para o laço em vez de recomeçar do começo
       r=$(curl -fsS -X POST "$BRIZU_URL/api/internal/whatsapp/prova-de-posse" \
         -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" -H 'Content-Type: application/json' \
         -d "$(jq -cn --argjson c "$cursor" '{depois: $c}')")
       [ "$(echo "$r" | jq -r '.ok')" = true ] || { echo "falhou: $r"; exit 1; }
       echo "$r" | jq '.data | {conferidas, provadas, aConfirmar, interrompidaPelaMeta, voltarDoComeco, comTokenEmTextoPuro}'
       parou=$(echo "$r" | jq -r '.data.interrompidaPelaMeta')
       [ "$(echo "$r" | jq -r '.data.voltarDoComeco')" = true ] && voltar=true
       cursor=$(echo "$r" | jq -c '.data.proximo')
       if [ "$parou" = true ]; then
         # a Meta segue fora por 30 min: pare, registre e rode de novo mais tarde (é reexecutável)
         esperas=$((esperas + 1)); [ "$esperas" -le 6 ] || { echo "Meta fora do ar"; exit 1; }
         sleep 300; continue
       fi
       esperas=0
       [ "$cursor" = null ] || continue
       # fim da varredura: houve falha passageira nela? nova passada do começo, até 3 passadas
       [ "$voltar" = true ] || break
       passada=$((passada + 1)); [ "$passada" -le 3 ] || { echo "falha passageira em 3 passadas"; break; }
       voltar=false; sleep 60
     done
     ```

     Cada chamada prova até 25 lojas, uma por vez, com meio segundo entre elas, e para perto de 50 s devolvendo o
     cursor (o laço segue dele). `interrompidaPelaMeta`
     quer dizer que a Meta parou de responder (fora do ar ou limite estourado): o laço espera 5 minutos e
     retoma do mesmo ponto. `voltarDoComeco` quer dizer que alguma loja da chamada ficou a confirmar por
     falha passageira (`indisponivel` ou `mudou_durante`); como o cursor segue adiante, o laço faz uma nova
     passada do começo ao fim da varredura (até 3), para essas lojas terem nova tentativa. O relatório lista as que ficaram a confirmar com a loja, o motivo e só os 4
     últimos dígitos do número.

  4. Conferir quantas ficaram a confirmar:

     ```sql
     select shop_id from public.integration_providers
      where kind = 'whatsapp' and enabled
        and coalesce(config->>'phone_number_id', '') <> ''
        and phone_ownership_verified_at is null;
     ```

  5. Anotar a pendência dos tokens em texto puro: o relatório traz `comTokenEmTextoPuro` (quantas linhas
     de WhatsApp da Meta ainda guardam o token em `secret_refs`, só a contagem). A prova não move
     credencial de lugar; essas lojas seguem funcionando (o envio lê o texto puro como linha antiga) e o
     token vai para o cifrado quando a dona salvar as credenciais de novo. A mesma contagem no banco:

     ```sql
     select count(*) from public.integration_providers
      where kind = 'whatsapp' and provider = 'cloud_api'
        and coalesce(secret_refs->>'access_token', '') <> '';
     ```

     Não bloqueia o deploy. Saída: a dona salva de novo, ou uma fatia futura de migração de credenciais.

- **Critério de aceite:** a consulta do passo 4 devolve zero linhas, ou cada loja que sobrou está no
  relatório com um motivo explicado: `token_invalido`, `token_ilegivel`, `nao_pertence` ou
  `dados_incompletos` (inclusive id antigo com espaço em volta) são da loja (avise a dona para salvar as
  credenciais da Meta de novo; até lá ela não recebe, e o painel mostra o aviso "a confirmar");
  `sem_permissao` também é da loja, mas salvar com o mesmo token não basta: ela gera um token do System
  User com a permissão `whatsapp_business_management` e salva de novo; `indisponivel` e `mudou_durante` pedem rodar o passo 3
  de novo. Sobrou loja sem motivo explicado: pare e investigue antes de liberar.
- **Se der diferente:** a migração é uma transação só; um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003122-desfaz-posse-do-numero-whatsapp.sql` apaga o
  gatilho, o índice e as colunas. Volte o app ANTES. A função do gatilho fica no esquema private, fora da
  ACL do corte. **O app antigo lê o token da Meta só de `secret_refs`**, e o app novo o grava só cifrado em
  `credentials_enc`: depois de voltar o app, as lojas que salvaram a Meta no app novo ficam sem envio até
  salvarem o token de novo, digitando-o. A lista sai de `select shop_id from public.integration_providers
where kind = 'whatsapp' and not (secret_refs ? 'access_token') and credentials_enc ? 'accessToken'`.

### 1.37 Matriz de papéis: o servidor fecha eventos de falta, pacotes vendidos e a prévia do caixa (migração 003125, R59 itens 12 a 14)

Muda políticas e GRANTs,
cria três rotinas e troca o corpo de `dz23_close_cash_session` (mesmo resultado). Não muda dado.

- Eventos de falta (`barber_no_show_events`): só a dona lê (`public.brizu_dona_da_loja`, o mesmo
  predicado da tela /admin/protecao). Saem "members read no_show" e "owners write no_show" (esta só dava
  leitura ao admin; não há GRANT de escrita).
- Pacotes vendidos (`client_packages`): vender e cancelar só a gestão (`is_shop_manager`); ninguém
  apaga (REVOKE DELETE); UPDATE só da coluna `status`, e o saldo (`sessions_used`) só anda por
  `consume_package_session`.
- Caixa: a conta do esperado vai para `private.brizu_esperado_do_caixa`, usada pelo fechamento e pela
  prévia nova `public.brizu_previa_do_caixa` (só a equipe que opera o caixa).

Ordem: a migração ANTES do app novo (a tela do caixa chama `brizu_previa_do_caixa`; sem ela a prévia
mostra a ressalva "Não foi possível conferir o esperado agora" e o fechamento continua). O app antigo segue
funcionando com a migração: a recepção perde vender e cancelar pacote, que a tela dela já não oferecia, e a
prévia antiga continua saindo sem as vendas em dinheiro para quem não é a dona, até a troca do app.

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4): as duas rotinas
  públicas novas (`brizu_dona_da_loja` e `brizu_previa_do_caixa`) entram em
  `scripts/cutover/reconciliar-acl-funcoes.sql`. A `private.brizu_esperado_do_caixa` fica fora por desenho
  (o gerador cobre só `public`); o EXECUTE dela é tirado de todos na própria migração.
- **Se der diferente:** a migração é uma transação só (com `lock_timeout` de 10 s nas tabelas); um erro
  não deixa nada pela metade. Se o tempo de trava estourar, rode de novo fora do horário de movimento.
- **Voltar atrás:** `docs/deploy/rollback/20261124003125-desfaz-matriz-de-papeis.sql` devolve as políticas,
  os GRANTs e o `dz23_close_cash_session` de antes e apaga as três rotinas. Volte o app ANTES (a tela do
  caixa chama a prévia). Depois, regere a ACL do corte a partir do banco
  (`gerar-reconciliar-acl-funcoes.sql`) ou volte o commit: o `reconciliar-acl-funcoes.sql` deste commit
  cita as rotinas novas e falha sem elas.

### 1.38 Dezoito rotinas sem chamador perdem o EXECUTE do navegador (migração 003140, limpeza)

Dezoito funções de `public` (clube, fichas técnicas de beleza, o onboarding e o atendimento antigos do
WhatsApp, `dz23_record_cash_entry`, `dz23_replace_professional_schedule`, `dz23_set_client_archived`,
`check_slot_conflict`, `request_refund`, `create_shop_with_owner` e outras; a lista está no cabeçalho da migração) tinham EXECUTE para `authenticated` e nenhum chamador:
nem o app, nem outra função, política ou gatilho. A migração só faz REVOKE de `PUBLIC`, `anon` e
`authenticated`; **não apaga nada** (apagar é decisão da dona depois da homologação) e o `service_role`
mantém o que tinha. Ficam de fora `save_professional_with_services` (sai no gatilho de `professionals.user_id`)
e `brizu_definir_feriados_fechados` (invoker; os testes de paridade a executam como `authenticated`).

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4): as dezoito deixam
  de ter `authenticated` em `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Depois da migração:** o passo 4 do `pos-voo-migracoes.sql` dá ERRO se alguma ainda for executável.
- **Quando uma tela voltar a usar uma delas:** migração própria com o GRANT, e o chamador (arquivo) entra em
  `tests/unit/rotinas-expostas.json`; sem isso o teste `rotinas-expostas` reprova.
- **Voltar atrás:** `docs/deploy/rollback/20261124003140-desfaz-revoga-rotinas-sem-chamador.sql` devolve o
  GRANT a `authenticated`. Depois, regere a ACL do corte ou volte o commit.

### 1.39 Migrações 002410 e 002850: a 002410 ganhou rollback, a 002850 fica sem, por desenho

Levantamento M10 (24/12), lendo as duas migrações que a D9 deixou sem rollback:

- **002410, fila de mídia do WhatsApp:** só CRIA objetos (a tabela `whatsapp_media_pedidos`, cinco funções e a
  rotina `brizu-expirar-pedidos-de-midia`). A volta é simples e está em
  `docs/deploy/rollback/20261124002410-desfaz-fila-de-midia-whatsapp.sql`: desagenda a rotina, apaga as cinco
  funções e a tabela. Volte o app ANTES (o envio de mídia chama as funções). Perde só o registro dos pedidos
  (aberto some; o anexo sobra no bucket e sai pela retenção); as mensagens já enfileiradas seguem. Depois, regere a
  ACL do corte. A versão saiu de `sem-rollback-por-desenho.txt` e o ensaio de volta passa a cobri-la.
- **002850, rotinas agendadas do app (R45):** NÃO tem rollback simples, e por isso continua em
  `sem-rollback-por-desenho.txt`. A parte de esquema volta (apagar as oito funções e desagendar as nove rotinas
  `brizu-lembretes`, `brizu-pedidos-de-avaliacao`, `brizu-sofia-insights`, `brizu-sofia-conteudo`,
  `brizu-sofia-alertas-retorno`, `brizu-sofia-backtest-retorno`, `brizu-fila-da-sofia`, `brizu-blog` e
  `brizu-limpeza-plataforma`), mas a migração também (1) desagenda do `cron.job` as rotinas do legado que chamam a
  MESMA rota com outro nome (o comando delas não está no repositório e não dá para recriar) e (2) expira as
  respostas antigas da Sofia que estavam na fila (`brizu_expirar_fila_da_sofia_antiga`: é dado, não esquema).
  Voltar a "nada agendado" deixaria o app sem lembretes, pedidos de avaliação, respostas da Sofia e faxina. A volta
  é o backup do passo 3.2.

### 1.40 Fichas de saúde fechadas para o navegador (migração 003142, ALTO, LGPD art. 11)

Dezenove tabelas de ficha e de saúde do protótipo (anamnese, alergias, histórico químico, fotos antes e depois,
mapas de cílios e sobrancelhas, unhas, fórmulas de cor, protocolos; a lista está no cabeçalho da migração)
tinham SELECT, INSERT, UPDATE e DELETE para `authenticated` e RLS por `is_shop_member`, que inclui o
profissional e a recepção: pela API direta qualquer membro lia e gravava a ficha de saúde de todos os clientes
da loja. O bucket privado `before-after` tinha a mesma regra. A migração faz REVOKE ALL das 19 tabelas de
`PUBLIC`, `anon` e `authenticated` e fecha as quatro políticas do bucket (`USING`/`WITH CHECK (false)`, sem DROP).
O `service_role` e o dono ficam: a exportação, a anonimização e o descarte da LGPD seguem. `client_consents`
fica fora. Nenhuma tela usa as tabelas; as telas de ficha virão por RPC, com regra de papel própria.

- **Antes do push:** nada a conferir em dados. Não muda dado. A migração PARA (sem mudar nada) se existir, em
  `storage.objects`, outra política fora das quatro `DZ23 before-after member` que cite o bucket `before-after`
  (criada pelo painel, por exemplo): revise-a e feche-a antes de aplicar de novo. Também PARA se o bucket `before-after` estiver público
  (`storage.buckets.public`), o que serviria os arquivos sem passar por política.
- **Depois da migração:** o passo 5 do `pos-voo-migracoes.sql` dá ERRO se alguma tabela ainda for acessível ao
  navegador ou se uma política do bucket ainda abrir acesso.
- **Voltar atrás:** `docs/deploy/rollback/20261124003142-desfaz-fecha-fichas-de-saude.sql` devolve o GRANT e as
  políticas. ATENÇÃO: isso REABRE as fichas a qualquer membro da loja pela API; só se uma tela depender disso.

### 1.41 A observação da ficha sai de `clients`, e o e-mail da equipe deixa de ligar conta (migração 003143)

- **O que muda:** a observação vai de `clients.notes` para `brizu_observacoes_da_ficha`, que só a equipe da loja
  lê (o cliente com conta lia a própria linha de `clients` pela API). A coluna antiga fica vazia e recusa texto
  novo; o DROP é de outra migração. O e-mail digitado pela equipe não liga mais a ficha a uma conta: só o que o
  próprio cliente informou no agendamento, e com a posse provada pela conta.
- **Antes do push:** conte as fichas com observação e guarde o número:
  `select count(*) from public.clients where btrim(coalesce(notes, '')) <> '';`
- **Ordem:** migração primeiro, app logo depois. Entre uma e outro, o app antigo não mostra a observação e, ao
  salvar uma ficha com observação, responde "Nada foi salvo. Atualize a página para gravar a observação."
- **Trava:** a migração segura `clients` enquanto move os textos (`lock_timeout` de 10 s). Se não conseguir a
  trava, nada é aplicado: rode de novo fora do horário de movimento.
- **Depois da migração:** o passo 6 do `pos-voo-migracoes.sql` responde "ok" com o mesmo número de fichas.
- **Efeito esperado:** ficha que já tinha e-mail e ainda não estava ligada a uma conta passa a se ligar só pelo
  telefone provado. As que já estavam ligadas continuam ligadas.
- **Voltar atrás:** volte o app ANTES. `docs/deploy/rollback/20261124003143-desfaz-observacao-da-equipe.sql`
  devolve os textos a `clients.notes`. Depois, regere a ACL do corte ou volte o commit.

### 1.42 "Vou comparecer" pela conta sem criar link (migração 003151)

Em Meus agendamentos, a conta logada confirma presença por `brizu_confirmar_presenca_do_cliente`: a posse é o
predicado `eh_agendamento_do_usuario` (ficha da conta ou agendamento feito logado; a equipe da loja não passa), a
linha é travada (toque duplo dá uma só confirmação) e nenhum link do horário é criado. A versão anterior do app
criava, a cada confirmação, um link descartável em `private.brizu_links_do_horario`; a migração REVOGA os que
já existem (`revogado_em`; nada é apagado) pela regra "criado em até 2 segundos antes da própria confirmação":
link de lembrete é criado muito antes e não entra.

- **Ordem:** aplique a migração ANTES de subir o app novo (o app novo chama a função). Com o app antigo no ar a
  função nova só fica sem uso.
- **Antes do push:** nada a conferir em dados.
- **Depois da migração:** o aviso `links órfãos de presença revogados: N` diz quantos foram revogados (em produção
  esperado 0, pois o caminho antigo só existiu em teste).
- **Voltar atrás:** `docs/deploy/rollback/20261124003151-desfaz-confirmar-presenca-do-cliente.sql` remove as duas
  funções (volte o app antes). O descarte não se desfaz.

### 1.43 Fuso sugerido pelo município e confirmado pela loja (migração 003260)

Só acrescenta: o fuso de cada município, as colunas `fuso_escolhido` e `fuso_confirmado_em` em `shops`, um
gatilho e a função `brizu_confirmar_fuso_da_loja`. Não muda `shops.timezone` nem bloqueia agendamento.

- **Ordem:** a migração ANTES do app novo (o painel passa a ler as duas colunas; sem elas a loja não carrega).
- **Lojas que já existem:** as que têm município definido com o mesmo relógio de Brasília saem confirmadas. As
  outras respondem à pergunta em Configurações.
- **Depois da migração:** quantas lojas ainda vão responder:
  `select count(*) from public.shops where fuso_confirmado_em is null;`
- **ACL do corte:** entra `brizu_confirmar_fuso_da_loja` (só `authenticated`) em
  `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003260-desfaz-fuso-sugerido-e-confirmado.sql`. Perde as respostas das lojas.

### 1.44 Duas rotinas e cinco tabelas sem chamador perdem o acesso do navegador (migração 003144, limpeza)

`public.complete_barber_onboarding(uuid)` só é chamada por `public.brizu_assistente_publicar`, que é
SECURITY DEFINER (executa como dono), e `public.beauty_team_has_dependencies(uuid, uuid[])` não tem chamador
nenhum. Cinco tabelas com dado de cliente (`coupon_redemptions`, `marketplace_leads`, `recovery_log`, `referrals`,
`subscriptions`) não têm uso no app e nenhum leitor que dependa do privilégio de
quem chama (conferido no banco). A migração só faz REVOKE de `PUBLIC`, `anon` e `authenticated` (o `service_role` e o
dono ficam; nada é apagado) e prova na própria transação. O selo de assinante da agenda continua: ele vem de
`brizu_clientes_com_clube`, SECURITY DEFINER. O registro `tests/unit/rotinas-expostas.json` passa a exigir, no
chamador "sql", um objeto de banco de verdade (função, política, gatilho ou view que chama a rotina), e dá erro se
esse objeto for apagado numa migração posterior.

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4).
- **Depois da migração:** o passo 4 do `pos-voo-migracoes.sql` cobre as 19 rotinas (a vigésima, `create_shop_with_owner`, sai na 003451) e o passo 7 as cinco tabelas.
- **Voltar atrás:** `docs/deploy/rollback/20261124003144-desfaz-revoga-rotinas-e-tabelas-sem-chamador.sql` devolve os
  privilégios. ATENÇÃO: reabre dado de cliente à API direta; só se uma tela depender disso.

### 1.45 Conta por e-mail numa leitura (migração 003152, R63 lote 2)

Quatro caminhos do servidor perguntavam "esse e-mail já tem conta?" varrendo o Auth com `listUsers`: três liam só a
primeira página (200 a 1.000 contas) e o acesso do profissional parava em 20 páginas, e todos tratavam erro de leitura
como "não existe". Passam a chamar `public.brizu_conta_por_email` (só `service_role`): e-mail normalizado dos dois
lados, conta apagada não conta, e-mail com conta comum e SSO devolve a comum. Erro de leitura agora PARA a operação.

- **Ordem:** aplique a migração ANTES de subir o app novo (o app novo chama a função).
- **Antes do push:** nada a conferir em dados. Não muda dado.
- **Voltar atrás:** `docs/deploy/rollback/20261124003152-desfaz-conta-por-email.sql` remove a função (volte o app antes).

### 1.46 Um atendimento, uma receita, no dia da loja (migração 003148)

Concluir o atendimento e cobrar na comanda lançava duas receitas, e das 21h em diante (Brasília) a receita caía
no dia seguinte. A migração liga a comanda ao atendimento (`brizu_abrir_comanda_do_atendimento`), deixa uma
receita por atendimento (índice único), guarda em `brizu_historico_do_livro` o que a comanda muda ou tira do
livro, e usa o fuso da loja no dia do lançamento. Não corrige o passado.

- **Antes do push:** pré-voo, passo 37: as duas linhas com `repetidos = 0` (com mais, a migração PARA sem mudar
  nada). Rode também `docs/deploy/relatorio-receita-do-atendimento.sql` (só leitura) e guarde a saída: é o que a
  dona da loja precisa para decidir sobre as receitas em dobro e os dias trocados de antes.
- **Ordem:** a migração ANTES do app novo (os botões "Abrir comanda" chamam a função). O app antigo segue
  funcionando com ela: comanda avulsa e conclusão continuam como eram, e o lançamento manual sem data passa a
  cair no dia da loja.
- **Depois:** regere a ACL do corte (Etapa 4): entra `brizu_abrir_comanda_do_atendimento`.
- **Voltar atrás:** volte o app ANTES e rode
  `docs/deploy/rollback/20261124003148-desfaz-uma-receita-por-atendimento.sql`. Volta a receita em dobro; os
  lançamentos já gravados ficam como estão, e a tabela do histórico só sai se estiver vazia.

### 1.47 O que já foi pago online desconta na comanda (migração 003149)

A comanda pedia o total cheio de quem já tinha pago o sinal pelo site, e o caixa esperava em dinheiro um valor que
nunca passou pela gaveta. A migração guarda em `pago_online_cents` (comandas e livro) quanto do total veio online:
é parte do valor, nunca soma. O caixa espera só o resto. Cancelar o atendimento ou marcar falta cancela junto a
comanda aberta que só tem o serviço dele. Não corrige comandas já fechadas.

- **Antes do push:** nada a conferir em dados. Exige a 003148.
- **Ordem:** a migração ANTES do app novo: a tela lê a coluna e chama `brizu_pago_online_da_comanda`. A tela
  antiga (aba ou aplicativo aberto desde antes) segue fechando comanda sem pagamento online; com ele o banco
  recusa e nada é cobrado errado: basta recarregar.
- **Depois:** regere a ACL do corte (Etapa 4): entra `brizu_pago_online_da_comanda` e muda a assinatura de
  `dz23_close_comanda`.
- **Voltar atrás:** feche antes os caixas abertos (sem a migração, o esperado em dinheiro volta a contar a parte
  paga online das comandas já fechadas nessa sessão) e as comandas abertas com pagamento online (voltam a pedir o
  total cheio), volte o app e rode `docs/deploy/rollback/20261124003149-desfaz-pago-online-na-comanda.sql`. Se
  sobrar alguma comanda dessas, ele avisa com os ids e segue: numa emergência a volta não pode travar.

### 1.48 Registros internos fechados ao navegador (migração 003159)

Seis tabelas de registro interno eram legíveis por todo membro da loja (profissional e recepção inclusos) pela API:
`whatsapp_message_logs` (telefone, nome e trecho da mensagem; estava no realtime), `whatsapp_audit_logs`, `integration_logs`
(plano, vencimento e ids da assinatura; o INSERT também era de qualquer membro), `audit_logs`, `error_logs` (pilha e contexto do
servidor) e `ai_usage_logs`, em que as linhas SEM loja eram legíveis por qualquer conta autenticada, cliente inclusive. Nenhuma tela
lê nem grava essas tabelas com a sessão da pessoa (as da plataforma leem por `supabaseAdmin` depois de `assertSuperAdmin`), então
a migração as fecha POR COMPLETO: apaga as políticas, tira todo privilégio de `PUBLIC`, `anon` e `authenticated` (tabela e coluna),
deixa a RLS ligada com zero políticas e tira `whatsapp_message_logs` da publicação `supabase_realtime`. `service_role`, funções
SECURITY DEFINER e o dono seguem gravando. Se uma tela da dona precisar desse histórico, ela ganha uma RPC própria (ou a política
nasce junto com a tela). A migração prova tudo na própria transação e para se algo estiver diferente. Vem DEPOIS do commit de
aplicativo que passou o registro de uso de IA do chat e o aviso de falha no envio de mídia para o servidor (esses dois já eram
negados pela sessão).

- **Antes do push:** nada a conferir em dados.
- **Depois da migração:** o passo 10 do `pos-voo-migracoes.sql` responde `ok: 6 registros internos fechados ao navegador`. Nada muda
  na ACL de funções (a migração não cria nem altera função).
- **Voltar atrás:** `docs/deploy/rollback/20261124003159-desfaz-fecha-registros-internos.sql` devolve as políticas, os privilégios e
  a publicação do schema inicial. ATENÇÃO: reabre telefone, mensagem, assinatura e pilhas de erro à API direta (e as linhas de IA
  sem loja a qualquer conta); só se uma tela depender disso.

---

### 1.49 Prontidão gravada, cursor nas buscas e cidades da vitrine (migração 003150, R58 F1)

Cria `private.brizu_prontidao_loja` (a prontidão de cada loja e o instante em que ela pode virar sozinha),
os gatilhos que a recalculam nas sete tabelas que a regra lê, a rotina `brizu-reavaliar-prontidao` (a cada
15 min) e troca a leitura da view do catálogo, de `marketplace_shops` e de `brizu_catalogo_atende_no_dia`:
a linha vale até o prazo; depois, ou sem linha, a função (o valor exato). As buscas ganham `_cursor`,
`tem_mais` e `proximo_cursor` (o `_page` continua aceito); entra `brizu_cidades_do_catalogo`.

- **Antes do push:** contar as lojas: `select count(*) from public.shops;`. Até 2.000, a própria migração
  preenche (cerca de 10 ms por loja, dentro do prazo de 180 s por comando). Acima disso ela só avisa
  (NOTICE) e não preenche: a leitura fica exata pela função, com o custo de antes, até o passo abaixo.
- **Depois da migração, acima de 2.000 lojas:** rodar em laço, cada chamada uma transação, até devolver 0:
  `select public.brizu_reavaliar_prontidao(2000);` (cada chamada trava no máximo 2.000 linhas por alguns
  segundos; quem mexer numa dessas lojas no mesmo instante espera esse tempo). Conferir:
  `select count(*) from public.shops s where not exists (select 1 from private.brizu_prontidao_loja pr where pr.shop_id = s.id);`
  tem de dar 0.
- **Rotina:** `select public.brizu_agendar_reavaliacao_prontidao();` tem de devolver true (sem pg_cron ela só
  avisa; a verificação `supabase/verificacoes/deploy-rotinas-agendadas.sql` cobra a rotina). Depois, regere
  a ACL do corte (Etapa 4): as rotinas públicas novas (`brizu_reavaliar_prontidao`,
  `brizu_agendar_reavaliacao_prontidao`, `brizu_cidades_do_catalogo`) e as duas buscas com assinatura nova
  entram em `scripts/cutover/reconciliar-acl-funcoes.sql`. As `private.*` ficam fora por desenho (o gerador
  cobre só `public`); o EXECUTE delas é tirado de todos na própria migração.
- **Paridade (pós-voo):** `select count(*) from private.brizu_prontidao_loja pr where pr.reavaliar_em > now()
and pr.pronta is distinct from public.dz23_shop_ready_for_booking(pr.shop_id);` tem de dar 0.
- **Ordem com o app:** a migração vem antes ou junto do app; o app atual chama as buscas por nome de
  argumento e continua funcionando (o `_cursor` tem padrão nulo).
- **Se der diferente:** uma transação só (`lock_timeout` de 5 s para os gatilhos e as views): um erro não
  deixa nada pela metade. Se a trava estourar, veja quem segura (uma rotina do pg_cron ou uma sessão com
  transação aberta) e rode de novo quando ela terminar:
  `select pid, application_name, state, now() - xact_start as ha, left(query, 80) from pg_stat_activity where xact_start < now() - interval '5 seconds' order by xact_start;`.
- **Mudar a regra da prontidão depois:** toda migração que recriar `dz23_shop_ready_for_booking`,
  `shop_ready_for_bookings`, `brizu_plano_acesso`, `brizu_recurso_liberado`, `get_effective_plan` ou
  `dz23_vertical_for_business_type` chama `private.brizu_invalidar_prontidao()` na mesma migração
  (`tests/unit/prontidao-gravada.test.ts` cobra).
- **Voltar atrás:** `docs/deploy/rollback/20261124003150-desfaz-prontidao-gravada-e-cursor.sql` volta as
  leituras à função, as buscas à assinatura sem `_cursor` (mesmos GRANT), tira as cidades, a rotina, os
  gatilhos e a tabela. Volte o app ANTES se ele já chamar `_cursor` ou as cidades. Depois, volte o commit
  antes de rodar qualquer checagem: a ACL do corte, o passo 8 do pós-voo, a versão no pré-voo e a rotina em
  `pre-checagens.sql` e `deploy-rotinas-agendadas.sql` só valem com a 3150 aplicada e reprovariam sem ela.

### 1.50 Comissões somadas e pagas no banco (migração 003146, R63 itens 5 e 6)

Cria quatro rotinas de `public` (`brizu_comissoes_resumo`, `brizu_comissoes_minhas`, `brizu_comissoes_lista` e
`brizu_comissoes_pagar_todas`) e muda três regras. Não muda índice nem dado:

- **régua da dona:** leitura de `commissions`, leitura e inclusão em `finance_entries` e `finance_categories`, e
  `dz23_pay_commissions` passam de `is_shop_primary_owner` para `brizu_dona_da_loja` (a dona principal ou o
  membro com papel `owner`), a mesma das telas. Antes, o sócio abria a tela e não via nada;
- **excluir profissional:** o gatilho `professionals_05_historico_nao_se_apaga` recusa o DELETE de quem tem
  atendimento ou comissão (antes, a comissão pendente sumia por cascata). Excluir a loja inteira continua passando.

Ordem: a migração ANTES do app novo (as duas telas de comissões só leem por estas rotinas). O app antigo segue
funcionando com a migração.

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4): as quatro rotinas entram
  em `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **O que a dona vai notar:** quem tinha mais de 500 comissões passa a ver um total pendente MAIOR do que antes.
  É o valor certo: a tela antiga somava só as 500 mais recentes, e as pendências antigas ficavam de fora.
- **Se der diferente:** a migração é uma transação só (com `lock_timeout` de 10 s nas tabelas); um erro não deixa
  nada pela metade. Se o tempo de trava estourar, rode de novo fora do horário de movimento.
- **Voltar atrás:** `docs/deploy/rollback/20261124003146-desfaz-comissoes-somadas-no-banco.sql` apaga as quatro
  rotinas e o gatilho e devolve as políticas e o pagamento só à dona principal. Volte o app ANTES. Depois, regere a ACL do corte ou volte o commit.

### 1.51 Na troca de dona, a anterior sai da equipe e a nova entra (migração 003158, R63, ALTO)

Cria o gatilho `shops_50_troca_de_dona_na_equipe`: quando `shops.owner_id` é gravado, por qualquer caminho, a linha de
papel `owner` da dona anterior naquela loja sai de `shop_members` e a nova entra como `owner`, na mesma transação. Antes,
a anterior continuava na equipe e seguia vendo o dinheiro da loja e pagando comissão. Não muda dado existente.

Ordem: a migração ANTES do app novo (o servidor novo só grava `owner_id` e conta com o gatilho para a equipe). O app
antigo segue funcionando com a migração.

- **Antes do push:** passo 38 do `pre-voo-migracoes.sql`. Se `membros_owner` for maior que zero, confirme com cada
  loja quem é sócio e quem é ex-dona, e tire a ex-dona da equipe; comece por `ex_donas_no_registro`.
- **Se a dona anterior deve continuar na loja:** a nova dona a inclui de novo em Acessos, com o papel certo.
- **Se der diferente:** a migração é uma transação só (com `lock_timeout` de 10 s); um erro não deixa nada pela
  metade. Se o tempo de trava estourar, rode de novo fora do horário de movimento.
- **Voltar atrás:** `docs/deploy/rollback/20261124003158-desfaz-troca-de-dona-na-equipe.sql`. Volte o app ANTES. Quem
  já saiu da equipe continua fora, e a cada troca a ex-dona volta a ter de sair à mão.

### 1.52 As funções do plano em PL/pgSQL (migração 003160, R58)

`get_effective_plan`, `brizu_plano_acesso` e `brizu_recurso_liberado` (a de `private`) passam de `sql` para
`plpgsql`, com as mesmas consultas: o Postgres guarda o plano na sessão em vez de refazê-lo a cada chamada. A
resposta não muda (`tests/sql/plano-em-plpgsql.sql` compara as duas versões). Permissões e assinaturas ficam.

- **Depois da migração:** ela invalida a prontidão gravada (regra do item 1.49). Até a rotina passar, a leitura
  usa a função, com o valor exato. Com mais de 2.000 lojas, rode o laço do item 1.49.
- **Escritas paradas:** a invalidação trava a tabela da prontidão até a migração terminar; quem mexer em
  serviço, equipe, horário, plano ou dados de uma loja nesse instante espera. Medido com 10 mil lojas: menos de 1 s. Aplique fora do pico.
- **Se der diferente:** uma transação só, com `lock_timeout` de 5 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003160-desfaz-plano-em-plpgsql.sql`; o app não muda.

### 1.53 Bloqueio que repete toda semana, e bloqueio pela gerência (migração 003180)

- **O que muda:** a loja lança a folga fixa uma vez (`brizu_bloqueios_semanais`) e o banco cria uma linha por data
  em `barber_schedule_blocks`, 12 meses à frente. Gerente passa a lançar e remover bloqueio; recepção continua sem.
  Pela API ninguém grava mais motivo com a marca do sistema (`gcal:`, `feriado...:`, `dia_fechado:`).
- **Ordem:** migração primeiro, app depois. O app antigo segue funcionando com o banco novo.
- **Rotina nova:** `brizu-bloqueios-semanais`, todo dia às 05:07 UTC. A migração já agenda; se a verificação
  `deploy-rotinas-agendadas.sql` reclamar, rode `select public.brizu_agendar_bloqueios_semanais();` (tem de devolver
  true). Parada, nada fecha errado: as folgas já criadas valem por até 12 meses.
- **Depois da migração:** o passo 9 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** volte o app ANTES. `docs/deploy/rollback/20261124003180-desfaz-bloqueio-semanal.sql` tira a
  repetição e mantém as datas já criadas como bloqueios avulsos. Depois, regere a ACL do corte ou volte o commit.

### 1.54 Comprovante do sinal pago (migração 003270)

O cliente pagava o sinal e não tinha nada para guardar. `brizu_comprovante_do_sinal(agendamento)` e
`brizu_agendamentos_com_comprovante(ids)` (só `authenticated`) devolvem o comprovante da própria conta, sem id do
provedor e com o estorno à vista. Leva CNPJ e razão social do estabelecimento quando cadastrados (a razão social de
MEI antiga perde o CPF do fim do nome no banco); a frase "não é nota fiscal" mora num lugar só do app
(`src/lib/cliente/comprovante.ts`).

- **Ordem:** a migração ANTES do app novo (a tela chama as funções). Sem ela o botão não aparece (a lista volta vazia).
- **Antes do push:** nada a conferir em dados. Não muda dado.
- **Voltar atrás:** `docs/deploy/rollback/20261124003270-desfaz-comprovante-do-sinal.sql` remove as funções (volte o app antes).

### 1.55 Comprovante do sinal para quem pagou sem conta (migração 003271)

`brizu_comprovante_do_convidado(agendamento, loja, ficha)`, só `service_role`: a tela do pagamento prova a posse pelo
token que já existe (2 horas, só na sessão do navegador de quem agendou) e o servidor passa a loja e a ficha que
saíram do token. Devolve o MESMO comprovante da conta (`private.brizu_montar_comprovante`, migração 003270).

- **Ordem:** a migração ANTES do app novo. Depende da 003270.
- **Antes do push:** nada a conferir em dados. Não muda dado.
- **Voltar atrás:** `docs/deploy/rollback/20261124003271-desfaz-comprovante-do-convidado.sql` remove a função (volte o app antes).

### 1.56 Preço e duração por profissional, e valor final do atendimento (migração 003200, R62 F1)

O vínculo do profissional com o serviço ganha preço e duração próprios (vazio = o do serviço), e o serviço diz se o
preço é fixo, "a partir de" ou "a combinar". Nos dois últimos o atendimento nasce com o valor a confirmar: não conclui
nem abre comanda até a equipe fixar o valor final, que é o que vira receita, comissão e "Falta receber". Nada muda
para a loja que não usa.

- **Antes do push:** nada a conferir em dados. Exige a 003148, a 003149 e a 003150.
- **Ordem:** a migração ANTES do app novo (as telas leem as colunas novas e chamam
  `brizu_confirmar_preco_do_atendimento` e `list_public_booking_prices`). O app antigo segue funcionando com ela.
- **Depois:** regere a ACL do corte (Etapa 4): entram as duas rotinas acima. No pós-voo, o passo 56.
- **Se der diferente:** a migração é uma transação só (com `lock_timeout` de 5 s); um erro não deixa nada pela
  metade. Se o tempo de trava estourar, rode de novo fora do horário de movimento.
- **Voltar atrás:** volte o app ANTES. `docs/deploy/rollback/20261124003200-desfaz-preco-por-profissional.sql`
  RECUSA enquanto houver atendimento em aberto com valor a confirmar (fixe o valor ou cancele) e apaga os valores
  próprios e o registro de quem fixou cada valor: as cópias a guardar antes estão no topo do arquivo. Depois, volte
  o commit antes de rodar qualquer checagem: a ACL do corte e o passo 56 do pós-voo reprovariam.

### 1.57 O mês do Financeiro somado no banco e régua da dona (migração 003153, R63)

Cria duas rotinas de `public` (`brizu_financeiro_do_mes` e `brizu_financeiro_lancamentos`) e muda duas regras. Não
muda índice nem dado:

- **régua da dona:** Recebimentos, Pagamentos e a receita pela Sofia passam para `brizu_dona_da_loja` (a dona
  principal ou o membro com papel `owner`). Antes, o sócio era recusado;
- **percentual de comissão:** `professionals` e `services` só aceitam de 0 a 100 (`NOT VALID`: o dado antigo não
  trava a migração).

Ordem: a migração ANTES do app novo (`/admin/financeiro` só lê por estas rotinas). O app antigo segue funcionando.

- **Antes do push:** passo 39 do `pre-voo-migracoes.sql` (percentuais de comissão fora de 0 a 100; esperado 0) e o
  passo 38: o membro com papel `owner` passa a ver Recebimentos e Pagamentos, inclusive a ex-dona de uma troca antiga
  que ainda esteja na equipe. Confirme cada nome e tire a ex-dona ANTES do push. Depois, regere a ACL do corte (Etapa 4).
- **O que a dona vai notar:** quem tinha mais de 500 lançamentos no mês passa a ver receitas e despesas MAIORES; e
  lançamento com data do mês seguinte deixa de entrar no "mês atual".
- **Se der diferente:** a migração é uma transação só (com `lock_timeout` de 10 s); um erro não deixa nada pela
  metade. Se o tempo de trava estourar, rode de novo fora do horário de movimento.
- **Voltar atrás:** `docs/deploy/rollback/20261124003153-desfaz-financeiro-somado-no-banco.sql`. Volte o app ANTES.
  Depois, regere a ACL do corte ou volte o commit.

### 1.58 As contas de Relatórios no banco (migração 003154, R63)

Cria a rotina `brizu_relatorio_da_loja` de `public`, só da dona (`brizu_dona_da_loja`). Não muda tabela, índice nem dado.

Ordem: a migração ANTES do app novo (`/admin/relatorios` só lê por esta rotina). O app antigo segue funcionando.

- **Antes do push:** nada a conferir em dados. Depois, regere a ACL do corte (Etapa 4).
- **O que a dona vai notar:** loja com mais de 1.000 atendimentos, lançamentos ou clientes passa a ver números MAIORES.
  São os certos: a tela antiga fazia a conta só com as 1.000 primeiras linhas.
- **Se der diferente:** a migração é uma transação só; um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003154-desfaz-relatorios-somados-no-banco.sql`. Volte o app ANTES.
  Depois, regere a ACL do corte ou volte o commit.

### 1.59 O fuso da loja nas telas do cliente (migração 003261)

Acrescenta `timezone` à view `client_booked_shops` e `loja_fuso` ao retorno de `brizu_meus_pacotes()`, que é
recriada na mesma transação com a mesma permissão. Quem vê o quê não muda.

- **Ordem:** a migração ANTES do app novo. Sem ela, Meus agendamentos abre sem o nome da loja (com o aviso de
  "Tentar de novo") e mostra a hora do aparelho.
- **ACL do corte:** não muda.
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003261-desfaz-fuso-da-loja-para-o-cliente.sql`. Nada gravado se perde.

### 1.60 A API não cria nem apaga estabelecimento direto (migração 003330, R64)

Falha crítica fechada: uma conta logada podia gravar em `/rest/v1/shops` um estabelecimento já com plano pago ou com
teste sem fim. Saem o INSERT e o DELETE de `authenticated` e as duas políticas; um gatilho recusa os dois comandos vindos da
API mesmo que o acesso seja devolvido por engano. O cadastro (`brizu_criar_empresa`), a reivindicação e a plataforma
seguem iguais. A importação do marketplace e o desfazer dela passam a gravar com a chave de serviço.

- **Ordem:** o app antes ou junto. O app antigo com o banco novo só perde a importação do marketplace e o desfazer
  dela, em `/platform/imports`; cadastro e painel não mudam.
- **Antes do push:** passo 40 do `pre-voo-migracoes.sql` lista quem tem plano pago, teste longo ou marca da plataforma sem assinatura,
  Pix ou concessão vigentes nem ato da plataforma. Esperado: nenhuma linha. Não bloqueia; confirme cada linha com a dona da plataforma e corrija
  por `/platform`. A migração fecha a porta, mas não mexe em quem já entrou por ela.
- **Depois da migração:** o passo 11 do `pos-voo-migracoes.sql` responde "ok".
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003330-desfaz-estabelecimento-so-pelo-servidor.sql` REABRE a falha. Voltar
  o app não exige rodá-lo.

### 1.61 A API só altera as colunas do estabelecimento que uma tela grava (migração 003331, R64)

Falha crítica fechada: a dona podia gravar pela API o nome da conexão de WhatsApp da plataforma no próprio estabelecimento
e, com isso, ler o código de login de outra pessoa, desconectar ou apagar a conexão, ou parar o login por WhatsApp de
todos. O UPDATE de `public.shops` passa a valer só para 28 colunas, e coluna nova nasce fechada. O servidor também só usa
conexão com o nome derivado do próprio estabelecimento, sem depender do banco.

O campo "WhatsApp de contato" de Configurações passa a gravar em `shops.whatsapp`; o número já digitado é copiado para
lá, onde a equipe do estabelecimento passa a vê-lo, e a coluna antiga não é apagada. O campo "Domínio customizado" sai da
tela: nada atendia pelo domínio digitado.

- **Ordem:** app e banco juntos, app primeiro. O app antigo com o banco novo não salva Configurações.
- **Antes do push:** preencha e rode o passo 41 do `pre-voo-migracoes.sql`. Ele só lista; quem decide é uma pessoa. O nome
  da conexão sai de `select id, whatsapp_instance_name from public.shops where id = '<id>'`:
  - "nome antigo": avise a dona de que ela vai precisar ler o QR de novo e anote o nome da conexão, que o QR novo troca.
    Depois de subir o app, apague essa conexão na Evolution: o app já não a enxerga, e a sessão antiga segue ligada ao
    WhatsApp do estabelecimento mesmo depois do QR novo. Antes de apagar, confira no painel que o número ligado é o dele.
  - "conexão da plataforma": NÃO apague na Evolution, ou o login por WhatsApp para para todos. Descubra quem gravou o
    nome, trate como possível abuso e troque a chave da Evolution se houver sinal de uso. O app novo já ignora o nome.
  - "conexão de outro estabelecimento": NÃO apague na Evolution, ou o outro fica sem atendimento. Descubra quem gravou o
    nome e avise o estabelecimento dono da conexão se houver sinal de uso. O app novo já ignora o nome.
  - "contato fora do formato": nada a apagar; confira o texto à mão e peça o número certo à dona.
- **Depois da migração:** o passo 12 do `pos-voo-migracoes.sql` responde "ok".
- **Nome da conexão dos códigos de login:** `OTP_WA_INSTANCE` não pode ter o formato reservado aos estabelecimentos, `dz23_`
  seguido só de letras e números, com ou sem `_r` e um número no fim (`_r2`, `_r10`). Use, por exemplo, `plataforma-otp`.
  Com o formato reservado o login por WhatsApp fica desligado, e o log da partida mostra `[ambiente] variáveis com formato
fora do esperado` com `OTP_WA_INSTANCE`. Confira esse log depois de subir o app.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003331-desfaz-colunas-do-estabelecimento-pela-api.sql` REABRE a falha no
  banco. É preciso rodá-lo só para voltar ao app anterior.

### 1.62 A fila de eventos é só do servidor (migração 003332, R64)

Falha alta fechada: qualquer pessoa da equipe podia pôr uma mensagem direto na fila do WhatsApp pela API, com destino,
texto e lugar na fila à escolha, e ler o telefone e o texto das mensagens dos clientes. `outbox_events` e as duas cópias
do mesmo dado, `domain_events` e `dead_letter_events`, ficam sem nenhum acesso pela API. O consumidor passa a tirar o
destino da conversa gravada e só envia o texto ou a legenda se forem os da mensagem gravada.

- **Ordem:** tanto faz: nenhuma tela usa essas tabelas pela API.
- **Antes do push:** o passo 42 do `pre-voo-migracoes.sql` lista respostas postas na fila por fora do sistema.
  Esperado: nenhuma linha. Não bloqueia.
- **Depois da migração:** o passo 13 do `pos-voo-migracoes.sql` responde "ok".
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003332-desfaz-fila-de-eventos-so-pelo-servidor.sql` REABRE a falha. Voltar
  o app não exige rodá-lo.

### 1.89 Script da página só com o código da resposta (CSP com nonce, sem migração, R64)

O servidor sorteia um código por página e só o script que o traz roda. Um script que alguém consiga pôr no HTML não roda.

- **Cache:** toda página sai com `Cache-Control: private, no-cache`. Se houver Cloudflare na frente, não pode existir regra
  "Cache Everything" nem regra que ignore o cabeçalho de origem para HTML: uma página guardada iria com código velho, igual
  para todo mundo. O Traefik do Coolify não guarda página.
- **Depois do app:** `curl -sI https://brizu.com.br/ | grep -iE 'content-security-policy|cache-control'` duas vezes. O
  `nonce-...` tem de mudar de uma para a outra, e `script-src` não pode ter `unsafe-inline`. Abra a página inicial, um
  agendamento e o painel com o console do navegador aberto: nenhuma linha "Refused to execute".
- **Google Tag Manager, a dona confere:** no contêiner do GTM, em Tags, procure as do tipo "HTML personalizado". Elas são
  BLOQUEADAS, porque o código delas não tem o nonce; e variável do tipo "JavaScript personalizado" já não rodava. As tags do
  próprio Google (GA4, conversão) seguem funcionando. Se alguma HTML personalizado for necessária, troque pela tag oficial
  ou por um modelo da galeria: a regra não é afrouxada por causa dela.
- **Aplicativo:** abre a página do servidor, então recebe a regra junto. Num Android antigo, abra o app e confira login e
  notificação.
- **Voltar atrás:** só o app.

### 1.85 Trocar para a Meta pela tela (migração 003385, R64)

A troca de provedor procurava o token da Meta só no campo antigo (`secret_refs`), e salvar pela tela grava no campo cifrado
(`credentials_enc`): trocar para a Meta falhava sempre. A função passa a aceitar o campo atual (e o antigo, das linhas de antes da
cifra) e a exigir a posse provada do número (migração 003122), porque sem ela o webhook não entrega mensagem.

- **Ordem:** depois da 003122. O app novo e o antigo funcionam com as duas versões; o novo mostra o motivo da recusa.
- **Depois da migração:** o passo 85 do `pos-voo-migracoes.sql` responde `ok: a troca para a Meta usa o token cifrado e exige a
posse do número`. Quem já está na Meta não muda.
- **ACL do corte:** não muda (mesma assinatura e mesma permissão).
- **Voltar atrás:** `docs/deploy/rollback/20261124003385-desfaz-troca-para-meta-com-posse.sql` devolve a função antiga; a troca pela
  tela volta a falhar.

### 1.86 Teto da resposta do WhatsApp e credencial fora da API (migração 003386, R64)

O teto de 60 mensagens por minuto por conta (240 por loja) só existia no app; pela API a recepção passava dele. Agora vale na função
`enqueue_whatsapp_reply`. E a dona deixa de ler pela API as colunas `credentials_enc`, `secret_refs` e `config` de
`integration_providers` (nas linhas antigas, `config` também guarda segredo): a leitura do navegador passa a ser por coluna.

- **Ordem:** com o app antigo parado (etapa 2), como as demais: ele pede todas as colunas na Central de Integrações e `config` na tela do WhatsApp, e mostraria erro.
  O app novo funciona com e sem a migração.
- **Depois da migração:** o passo 86 do `pos-voo-migracoes.sql` responde `ok: teto da resposta na função e credencial fora da API`.
- **ACL do corte:** não muda (mesma assinatura e mesma permissão da função).
- **Voltar atrás:** `docs/deploy/rollback/20261124003386-desfaz-teto-da-resposta-e-credencial.sql`, antes de voltar o app.

### 1.87 Logo e capa só do próprio estabelecimento (migração 003387, R64)

Logo e capa aceitavam o caminho do arquivo de outro estabelecimento, e o servidor assinava o link: com o caminho em mãos, dava para
publicar a foto de um estabelecimento oculto. Agora o banco só aceita arquivo da pasta do próprio (ou link externo, ou a foto da
importação com o slug dele), e o servidor confere de quem é antes de assinar.

- **Antes:** passo 87 do `pre-voo-migracoes.sql`. Esperado `fora_da_pasta = 0`. Os casos listados não travam a migração, mas a foto
  deixa de aparecer com o app novo: resolva com a dona antes.
- **Depois da migração:** o passo 87 do `pos-voo-migracoes.sql` responde `ok: logo e capa só da pasta do próprio estabelecimento`.
- **ACL do corte:** não muda (funções no esquema `private`).
- **Voltar atrás:** `docs/deploy/rollback/20261124003387-desfaz-logo-e-capa-da-propria-pasta.sql`. O app novo segue sem assinar o
  arquivo alheio.

### 1.88 A gerente desativa e reativa profissional (migração 003388, R64)

A escrita em `professionals` é da dona e da sócia. A gerente desativava, nada mudava no banco e a tela dizia que deu certo. Decisão da
dona: a gerente pode desativar e reativar, e só isso. A função `brizu_ativar_profissional` confere o papel naquela loja, recusa loja
em modo de leitura e, ao reativar, respeita o limite de profissionais do plano. As políticas da tabela não mudam.

- **Ordem:** antes do app novo (a tela chama a função).
- **Depois da migração:** o passo 88 do `pos-voo-migracoes.sql` responde `ok: a gerente ativa e desativa profissional só pela função`.
- **ACL do corte:** função nova; `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003388-desfaz-gerencia-ativa-profissional.sql`. Quem foi
  desativado continua assim.

### 1.83 A Sofia só age no WhatsApp depois do "sim" (migração 003350, R64)

Até aqui quem decidia marcar, remarcar ou cancelar pelo WhatsApp era o modelo de IA. Agora a ferramenta dele só prepara o
pedido: o servidor escreve o resumo (serviço, profissional, dia, hora e preço), grava a proposta por 30 minutos e só executa
quando a resposta do cliente é uma confirmação da lista do programa ("sim", "confirmo", "ok"; para cancelar, só "sim",
"confirmo" ou "pode cancelar"). Tudo é conferido de novo na hora.

- **Ordem:** a migração ANTES do app. O app novo sem ela não consegue gravar a proposta: responde que está com
  instabilidade e não marca. A migração com o app antigo não muda nada.
- **Na subida:** o app novo grava na fila os ids das mensagens que o cliente citou. O "sim" que o app antigo recebeu não tem
  essa lista, então não vale: a Sofia manda o resumo de novo e o cliente confirma outra vez.
- **Depois da migração:** o passo 83 do `pos-voo-migracoes.sql` responde "ok".
- **Depois do app:** peça um horário à Sofia por um celular de teste. O resumo tem de chegar, o horário só pode aparecer na
  Agenda depois do "sim", e responder "sim, mas às 15h" tem de gerar um resumo novo, sem marcar.
- **ACL do corte:** muda (cinco funções novas do servidor); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003350-desfaz-confirmacao-no-whatsapp.sql`. O app
  anterior volta a deixar o modelo agir sozinho.

### 1.95 Fila de eventos: retomada do que não começou (A3, sem migração)

O app novo devolve à fila o evento reservado (`PROCESSING`) cuja entrega não começou, pela coluna
`delivery_started_at`. O app antigo não preenchia essa coluna fora das campanhas, então as linhas presas por ele
pareceriam "não começadas".

- **Se for esquecido:** o app novo reenvia o que o antigo já tinha enviado, e o cliente recebe a mensagem em dobro.
- **Fazer:** com o app antigo PARADO (2.1) e antes de subir o novo (etapa 5), rodar uma vez:

  ```sql
  UPDATE public.outbox_events
     SET delivery_started_at = coalesce(claimed_at, created_at)
   WHERE status = 'PROCESSING' AND delivery_started_at IS NULL
     AND event_type <> 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED';
  ```

- **Esperado:** `UPDATE` com o número de linhas presas (0 em banco novo). Elas seguem para conferência manual, como hoje.
- **Trava:** logo depois, o passo 95 do `pre-voo-migracoes.sql` tem de terminar com APROVADO. Com REPROVADO, não suba o
  app novo. Com o app antigo ainda ligado ele pode reprovar por uma entrega em andamento: só vale com ele parado.
- **Voltar atrás:** nada a desfazer; o app antigo ignora a coluna.

### 1.90 Preferências de aviso do cliente e link de saída do e-mail (migração 003275, provisória)

O lembrete de 24 h e de 2 h só saía por WhatsApp. Duas tabelas em `private` (`brizu_canais_de_aviso`: a escolha por
canal, da conta ou da ficha; `brizu_links_de_saida`: o token do link "não quero mais lembretes por e-mail") e cinco
funções: `brizu_meus_canais_de_aviso` e `brizu_definir_canal_de_aviso` (`authenticated`, a própria conta) e
`brizu_aviso_do_atendimento`, `brizu_link_de_saida_do_atendimento` e `brizu_sair_pelo_link` (só `service_role`).
Quem recebe: `appointments.agendado_por` quando existe (a ficha não entra), senão a ficha do atendimento. O e-mail
só vai para o endereço CONFIRMADO da conta ou, sem conta, para o que o próprio cliente informou; o digitado pela
equipe nunca recebe. A anonimização da ficha apaga o que é dela (gatilho), excluir a conta apaga o que é da conta
e a exportação do titular traz a escolha. Redefine `private.lgpd_decisao_por_tabela()` e
`public.exportar_dados_do_titular` a partir da 003143: se a 003176 entrar antes, reaplique as duas linhas "apagar"
pelo auxiliar dela.

- **Ordem:** a migração ANTES do app novo. Depende da 003143 e da 002330.
- **E-mail (app, sem migração):** o lembrete por e-mail só sai com `RESEND_API_KEY`, `EMAIL_FROM` num domínio
  verificado no Resend (SPF e DKIM) e a origem pública do site configurada. O link de saída é
  `/lembretes/sair/<token>` (o botão do Gmail exige o token no endereço): o proxy não deve guardar o caminho
  completo nos logs.
- **Antes do push:** nada a conferir em dados. Não muda dado existente.
- **Voltar atrás:** `docs/deploy/rollback/20261124003275-desfaz-canais-de-aviso.sql` (volte o app antes; as escolhas
  e os tokens somem com as tabelas; as duas funções de LGPD voltam à definição da 003143).

### 1.73 Agendar para outra pessoa: o banco (migração 003165)

O horário pode ser de outra pessoa que não o dono da ficha ("Pedro, por João"). A migração cria
`public.atendidos_da_ficha` (as pessoas que a ficha agenda, só o apelido; até 6 ativas por ficha; leitura pela
equipe da loja, ninguém grava pela API), as colunas `appointments.atendido_nome` e `appointments.atendido_id`
(com as checagens e o índice parcial), a prova da confirmação de quem agenda (`atendido_declaracao_em` e
`atendido_declaracao_versao`, amarradas ao nome por um CHECK) e a função das versões aceitas do texto
(`private.brizu_declaracao_versao_aceita`). Recria as três reservas do convidado (`book_appointment_guest`,
`book_appointment_guest_com_reserva` e `book_appointment_whatsapp`, só `service_role`) e a do cliente logado
(`book_appointment_customer`, `authenticated` e `service_role`) com `_atendido_nome` e `_declaracao_versao` no
fim, por DROP + CREATE (a assinatura muda; a antiga não fica; os GRANT são repetidos). Com o nome, o banco recusa
sem a confirmação (`declaracao_obrigatoria`) ou com versão que não é aceita (`declaracao_desatualizada`).
Recria também a decisão da anonimização e a exportação do titular, com a tabela nova e a confirmação.

**Trocar o texto da confirmação:** (1) migração que acrescenta a versão nova em
`private.brizu_declaracao_versao_aceita` (as duas valem); (2) deploy do app com o texto novo
(`src/lib/atendimento/declaracao-do-responsavel.ts`); (3) migração que tira a versão antiga. A página aberta com
a antiga recebe a recusa com o texto novo e a caixa volta desmarcada.

- **Diagnóstico (informativo):** o tamanho de `appointments`. As duas colunas são novas e nulas (sem reescrita);
  as checagens entram `NOT VALID` e são validadas em seguida; o índice parcial
  (`WHERE atendido_id IS NOT NULL`) lê a tabela uma vez com trava de escrita. Em tabela grande, rode fora do
  horário de movimento (`lock_timeout` de 10 s: se estourar, nada fica pela metade; rode de novo).

  ```sql
  SELECT pg_size_pretty(pg_total_relation_size('public.appointments')) AS tamanho,
         (SELECT reltuples::bigint FROM pg_class WHERE oid = 'public.appointments'::regclass) AS linhas_estimadas;
  ```

- **Ordem:** a migração ANTES do app. O app atual chama as reservas sem `_atendido_nome` e
  `_declaracao_versao` (os argumentos têm padrão NULL) e continua funcionando; o app novo os passa. Depois,
  regere a ACL do corte (Etapa 4): as quatro assinaturas mudam.
- **Antes do push:** sem pré-voo próprio: a tabela e as colunas nascem vazias, os CHECKs validam colunas todas nulas e os gatilhos só agem em horário com atendido, que nenhuma linha antiga tem.
- **Depois da migração:** o passo 73 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** `docs/deploy/rollback/20261124003165-desfaz-atendido-da-ficha.sql`. PERDE os nomes de quem
  foi atendido e por isso recusa quando há algum, a menos que a sessão faça antes
  `SET brizu.desfazer_3165_apaga_atendidos = 'sim';`. Volte o app ANTES (o app novo passa `_atendido_nome` e
  `_declaracao_versao`, que a reserva antiga não aceita). O `reconciliar-acl-funcoes.sql` deste commit cita as assinaturas novas: use o da
  versão anterior.

---

### 1.74 Conversas só da equipe de atendimento e avisos sem escrita do navegador (migração 003360, R64-C)

O profissional lia todas as conversas do WhatsApp da loja (nome, telefone, texto) pela API e pelo realtime, e qualquer membro
alterava qualquer coluna dos avisos da plataforma (que trazem telefone, nome e prévia). Agora a leitura das conversas e mensagens é
só da equipe de atendimento (dona, admin, gerente e recepção) e `platform_notifications` não aceita escrita pelo navegador (só o
super admin com segundo fator lê). A tela "resolver aviso" da plataforma grava pelo servidor: o commit de aplicativo vem ANTES da
migração. Nenhuma tela do profissional usava as conversas. Os destinatários de campanha já só são lidos pela gestão (001890); a migração prova que a mídia do WhatsApp
continua sem acesso pelo navegador.

- **Antes do push:** nada a conferir em dados.
- **Depois da migração:** no `pos-voo-migracoes.sql`, o passo 74 e o 74b respondem `ok`:
  o 74 confere as conversas e os avisos; o 74b, que a mídia do WhatsApp está em bucket privado e sem política de acesso.
- **Voltar atrás:** `docs/deploy/rollback/20261124003360-desfaz-conversas-so-da-equipe.sql`. ATENÇÃO: reabre mensagem, telefone e
  nome ao profissional.

### 1.80 Papéis de uma conta mudados pela plataforma (migração 003380)

"Corrigir funções" apagava todos os papéis da conta antes de gravar os novos, sem ler o erro: um nome errado deixava
a conta sem papel nenhum, e a tela dizia que tinha corrigido. Corrigir, conceder e retirar passam pela função
`public.brizu_plataforma_mudar_papeis` (só `service_role`): lista fechada, uma transação com a auditoria dentro, e a
plataforma nunca fica sem um super_admin que consiga entrar.

- **Ordem:** a migração ANTES do app novo (o app novo chama a função; sem ela, mudar papel dá erro e nada muda).
- **Antes do push:** pré-voo, passo 80: ao menos um super_admin que consegue entrar. Não muda dado.
- **Depois:** pós-voo, passo 80 (só o servidor executa a função).
- **Depois de publicar, IP da auditoria:** a auditoria lê o IP pela mesma função do limite por IP; faça antes a prova no
  ar do item 1.13. Depois, em `/platform/sofia`, abra as ferramentas do navegador (aba Rede), pause e retome a Sofia de um
  estabelecimento de teste, copie o pedido como cURL e repita no SEU terminal com
  `-H 'x-forwarded-for: 198.51.100.77'` no fim. O cURL copiado leva a sua sessão: não cole em outro lugar. No banco:
  `select created_at, target_shop_id, ip_address from public.platform_audit_log where action = 'sofia.pause' and target_shop_id = '<ID DO ESTABELECIMENTO DE TESTE>' and created_at > now() - interval '1 hour' order by created_at desc;`
  **Esperado:** TRÊS linhas (pausa, retomada e o cURL; a retomada também é `sofia.pause`), todas com o seu IP e nenhuma com
  `198.51.100.77`. **Se der diferente:** menos de três linhas = a auditoria não gravou, a prova não vale; IP falso = o proxy
  não está escrevendo o cabeçalho; IP vazio = o cabeçalho configurado não está chegando. Nos três casos não abra ao
  público; os de IP voltam ao item 1.13.
- **ACL do corte:** regerada com a função nova.
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003380-desfaz-papeis-pela-plataforma.sql`.

### 1.84 A venda do pacote e a receita numa transação só (migração 003157)

A venda de pacote gravava o pacote e depois, "se desse", a receita, pela sessão de quem vendia. A receita ia sem
autor e a política do livro só deixa a dona primária lançar: venda feita pela gerência ficava sem receita, e o
caixa não batia. A migração cria `public.brizu_vender_pacote`: só a gestão (dona, administrador, gerente) vende, e a
receita entra na mesma transação, com a forma de pagamento, quem vendeu e o dia no fuso da loja. Em dinheiro, só
com o caixa aberto (a receita entra na sessão). O mesmo pedido não vende duas vezes, e uma receita por pacote.

- **Antes do push:** rode `docs/deploy/relatorio-venda-de-pacote-sem-receita.sql` (só leitura) e guarde a saída:
  são os pacotes vendidos com valor e sem a receita no livro (`sem_receita`) e os que pedem conferência antes de
  lançar (`conferir_outro_nome`, `conferir_repetidas`). Lançar ou não essas receitas é decisão da dona da
  loja; a migração não lança nada retroativo.
- **Ordem:** a migração ANTES do app novo (a tela de venda chama a função), os dois na mesma janela (Etapa 2, app
  parado): ela tira da gestão o INSERT direto em `client_packages`, que deixava vender sem receita pela API, e o app
  anterior vendia por ele. Entre a migração e o app novo, vender pacote dá erro e não grava nada.
- **Cancelar um pacote vendido:** hoje a receita da venda fica no livro (a gestão só muda o status para
  `canceled`); devolver o dinheiro é um lançamento manual de despesa. Não muda nesta versão.
- **Fora de ordem:** a 003157 tem número menor que várias migrações que entraram antes no repositório (da 003158 à
  003331). Num banco que já tenha uma delas, o pré-voo, passo 0b, mostra a 003157 como BLOQUEADOR (faltando abaixo da maior aplicada):
  aplicar com `supabase db push --include-all`, como diz o 1.2. A 003157 depende da 003148 (o dia da loja), que tem
  de estar aplicada; não depende das de número maior, nem elas dela.
- **Depois:** regere a ACL do corte (Etapa 4): entra `public.brizu_vender_pacote` só para `authenticated`.
- **Voltar atrás:** volte o app ANTES e rode
  `docs/deploy/rollback/20261124003157-desfaz-venda-de-pacote-com-receita.sql` (devolve o INSERT direto à gestão). As vendas e receitas gravadas
  ficam; as colunas novas só saem se estiverem vazias (com dado, guardam o pedido e a ligação da receita com o
  pacote, e o app anterior não as cita).

### 1.81 Conta bloqueada para de entrar na hora (migração 003381)

Bloquear uma conta impedia renovar o acesso, mas o token já emitido seguia valendo até expirar. `brizu_sessao_viva()`
passa a recusar conta com bloqueio vigente ou excluída. Vale na API, no Storage, em inscrição nova no Realtime e nas
funções do servidor. Bloqueio vencido ou retirado volta a valer sozinho, sem novo login.

- **Ordem:** depois das migrações 002830, 003080 e 003085; app antes ou depois. Com o app novo, a pessoa bloqueada vê
  "Sua sessão expirou" e vai para o login; com o anterior, ela só vai para o login quando o token expira.
- **Antes do push:** pré-voo, passo 81. `le_auth_users` = true; a outra coluna diz quantas contas param de entrar.
- **Depois:** pós-voo, passo 81.
- **Prova no ar:** entre com uma conta de teste, bloqueie essa conta em `/platform/users` por outra janela e abra outra tela
  na primeira: **esperado** o login. Reative e entre de novo: **esperado** entrar.
- **Limite:** sozinha, não corta a conexão do Realtime aberta ANTES do bloqueio (até 600 s, etapa 0.6). Quem corta é
  a 003320 (item 1.98), quando o bloqueio é feito em `/platform/users`; bloqueio direto no painel do Auth não corta.
- **Se toda chamada logada passar a responder erro:** rode o rollback. Nenhum dado muda.
- **Voltar atrás:** `docs/deploy/rollback/20261124003381-desfaz-sessao-de-conta-bloqueada.sql` REABRE a falha. O app não
  precisa voltar.

### 1.63 Suspender, ocultar e revogar valem de verdade (migração 003333, R64)

Falha alta fechada: suspender gravava a situação do plano, que a Stripe regravava na cobrança seguinte; ocultar da vitrine
usava a mesma coluna da dona, que voltava ao salvar Configurações; revogar uma concessão deixava o plano concedido; e a
equipe lia motivo, valor e autor da concessão. Agora a suspensão e a ocultação têm coluna própria, só do servidor, e
revogar devolve o estabelecimento ao que ele paga de fato.

- **Ordem:** banco primeiro, app em seguida. Com o app antigo, suspender, ocultar e a tela de Cobrança seguem como antes ou
  dão erro; nada do atendimento muda.
- **Muda também:** plano concedido vale até o prazo dele, mesmo com a cobrança cancelada ou vencida; bloqueio da plataforma
  vale mesmo com a cobrança em dia; e a rotina de cobrança encerra a concessão vencida, voltando ao plano pago.
- **Antes do push:** o passo 43 do `pre-voo-migracoes.sql` lista, com o motivo, quem pode ter sido suspenso à mão e quem muda
  de acesso por causa de uma concessão. Decida cada um; não bloqueia.
- **Depois da migração:** o passo 14 do `pos-voo-migracoes.sql` responde "ok". Suspenda de novo, com motivo, quem o passo
  43 mostrou e deve continuar suspenso.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003333-desfaz-suspensao-e-concessao-da-plataforma.sql` REABRE as falhas e
  recusa enquanto houver estabelecimento suspenso ou oculto. Volte o app antes.

### 1.105 O limite de profissionais vale em todo caminho (migração 003335, R64)

Falha alta fechada: o banco só conferia o limite do plano ao cadastrar. Cadastrar, desativar, cadastrar outro e reativar
todos passava do limite; cadastro em lote e pedidos simultâneos também. Agora um gatilho confere toda ativação, com uma
trava por estabelecimento, e a tela explica o limite e leva aos planos.

- **Ordem:** banco primeiro, app em seguida. Com o app antigo, a recusa aparece como "Não foi possível salvar o
  profissional"; com o app novo sem a migração, a tela Licenças e Planos da plataforma dá erro.
- **Ninguém é desativado:** quem está acima do limite continua com todos e edita nome, foto e horários; só não ativa mais.
- **Antes do push:** o passo 105 do `pre-voo-migracoes.sql` lista quem está acima do limite ou com plano sem limite
  cadastrado. Não bloqueia.
- **Depois da migração:** o passo 105 do `pos-voo-migracoes.sql` responde "ok".
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003335-desfaz-teto-de-profissionais.sql` REABRE a falha. Volte o app antes.

### 1.75 Entrada na equipe só com aceite, e fotos só da gestão (migração 003370)

- **O que muda:** a API não inclui nem troca membro (a dona só remove). Quem é convidado, tendo conta ou não, recebe um
  e-mail e só entra ao aceitar com o mesmo e-mail; o convite vale 7 dias. Ao sair do último estabelecimento (remoção,
  troca de dona ou estabelecimento excluído), a pessoa perde o papel global de equipe, que travava a exclusão da conta. Fotos, logotipo e capa: só dona, administração e
  gerência gravam.
- **Depende de:** envio de e-mail funcionando (sem ele, ninguém novo entra na equipe) e confirmação automática de
  e-mail desligada no Auth: o aceite exige o endereço confirmado.
- **Muda dado:** apaga de `user_roles` os papéis de equipe que nenhum vínculo sustenta. Antes, veja quantos são:

  ```sql
  select r.role, count(*) from public.user_roles r
   where r.role::text in ('owner', 'admin', 'manager', 'reception')
     and not exists (select 1 from public.shop_members m where m.user_id = r.user_id and m.role::text = r.role::text)
     and not (r.role::text = 'owner' and exists (select 1 from public.shops s where s.owner_id = r.user_id))
   group by r.role;
  ```

- **Ordem:** banco e app na mesma janela. O app antigo com o banco novo ainda inclui direto pelo servidor quem já tem
  conta; o app novo com o banco antigo não convida ninguém (falta a rotina) e avisa que não deu certo.
- **Depois da migração:** o passo 75 do `pos-voo-migracoes.sql` responde "ok". Convide um e-mail de teste, aceite e
  confira que a pessoa só aparece na equipe depois do aceite.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003370-desfaz-equipe-so-com-aceite.sql`.
  **Reabre as brechas** e apaga os convites pendentes. Os papéis retirados não voltam: quem estiver na equipe recebe o
  seu de novo quando o vínculo for regravado, e o papel sozinho não abre nada.

### 1.82 A conta do profissional só é ligada ou solta pelo servidor (migração 003145)

Fecha o limite aceito da 003120 (item 1.35). O gatilho `zz_professionals_conta_so_pelo_servidor` (o último BEFORE de linha da tabela, em todo UPDATE) recusa, com
42501 e a mensagem "O vínculo da conta com o profissional é feito pelo convite: use Convidar ou Revogar acesso.",
mudar `professionals.user_id` quando quem grava é o cliente (`current_user` `authenticated` ou `anon`): INSERT com
conta, UPDATE que troca a conta e UPDATE que leva para outra loja uma ficha com conta (revogue o acesso, mude a
ficha e convide de novo). UPDATE que repete a mesma conta passa. A exceção é a da 003120: o dono primário
pode inserir uma ficha ligada à própria conta (`public.is_shop_primary_owner`), que é o "eu atendo" do onboarding
(`public.brizu_assistente_equipe`, SECURITY INVOKER). Passam também o servidor (`service_role`: convite e
revogação), as funções SECURITY DEFINER (os gatilhos de desligar a conta) e a FK `ON DELETE SET NULL`. A decisão é
pelo `current_user`, que o cliente do PostgREST não controla. A migração também tira de `authenticated` o EXECUTE de
`public.save_professional_with_services`, que gravava a conta sem passar pelo convite e não tem chamador. A política
"Pro: owner write" fica: dono e administrador seguem gravando nome, foto, ativo e comissão.

- **Ordem:** a migração pode ir antes ou depois do app: nenhuma tela grava `user_id` (o formulário de profissionais
  não manda o campo). Depois, regere a ACL do corte (Etapa 4): `save_professional_with_services` perde
  `authenticated`.
- **Fora de ordem:** a 003145 tem número menor que várias migrações que entraram antes no repositório (da 003146 em diante). Num banco que já tenha uma delas, o pré-voo, passo 0b, mostra a 003145 como BLOQUEADOR (faltando
  abaixo da maior aplicada): aplicar com `supabase db push --include-all`, como diz o 1.2. A 003145 não depende
  dessas migrações nem elas dela.
- **Critério de aceite:** com a dona logada, `update public.professionals set user_id = null where id = <ficha com
conta>` pela API devolve 42501 com a mensagem do convite; convidar e revogar pelo painel seguem funcionando; o
  onboarding com "eu atendo" cria a ficha da dona ligada à conta.
- **Voltar atrás:** `docs/deploy/rollback/20261124003145-desfaz-conta-do-profissional-so-pelo-servidor.sql` (o app
  não depende do gatilho). O roteiro de ACL do corte e o pré-voo (`docs/deploy/pre-voo-migracoes.sql`, que espera a 003145) têm de ser os da versão anterior.
- **Limite:** função SECURITY DEFINER nova que grave `user_id` passa sem a checagem. A lista fechada das rotinas que
  gravam a conta está em `tests/unit/conta-do-profissional-so-pelo-servidor.test.ts`: uma nova não entra calada.

### 1.103 A reserva da Sofia com pacote devolve a sessão no cancelamento (migração 003147)

A Sofia reservava com pacote, debitava a sessão e zerava o preço, mas não gravava a ligação do atendimento com o
pacote (o evento `pacote`). O gatilho que devolve a sessão no cancelamento acha o pacote só por essa ligação:
cancelada a reserva, a cliente perdia uma sessão paga. A migração faz `sofia_reservar_por_mensagem` gravar a
ligação, como `brizu_agendar_com_pacote` já grava, e repara as reservas antigas não canceladas em que o banco prova
qual pacote foi debitado: gravado na mesma transação da reserva e com o mesmo saldo (`private.brizu_reparo_pacote_da_sofia`, idempotente). Não devolve sessão de ninguém.

- **Antes do push:** rode `docs/deploy/relatorio-pacote-da-sofia.sql` (só leitura) e guarde a saída. As linhas
  `cancelada_sem_volta` são reservas canceladas antes da correção, cuja sessão não voltou: devolver ou não é
  decisão da dona da loja (mexe no saldo da cliente). As `atendimento_apagado` também: a
  sessão não voltou. As `sem_prova_do_pacote` a migração não liga, porque o pacote foi mexido depois da reserva;
  confira à mão.
- **Ordem:** a migração pode ir antes ou depois do app (o app não muda). No log da migração sai uma linha
  `003147: …` com quantas foram ligadas, quantas canceladas sem devolução e quantas sem a prova do pacote.
- **Fora de ordem:** a 003147 tem número menor que várias migrações que entraram antes no repositório (da 003148 em diante). Num banco que já tenha uma delas, o pré-voo, passo 0b, mostra a 003147 como BLOQUEADOR (faltando
  abaixo da maior aplicada): aplicar com `supabase db push --include-all`, como diz o 1.2. A 003147 não depende
  dessas migrações nem elas dela.
- **Com o app parado:** a migração roda na janela (Etapa 2), sem a Sofia no ar. Uma reserva que começasse pela
  função antiga e terminasse depois da migração ficaria sem a ligação e fora do reparo.
- **Depois:** ainda com o app parado, rode como `postgres` `select private.brizu_reparo_pacote_da_sofia();` e confira
  `"ligadas": 0` (a migração já ligou as que dava; o reparo é idempotente). Com mais de zero, guarde a saída: eram
  reservas em curso na hora da migração, e agora estão ligadas. O reparo espera as chamadas em curso (trava a tabela
  dos marcadores). Rode de novo até voltar `"ligadas": 0`, e só então religue o app. Regere a ACL do corte (Etapa 4): entra
  `private.brizu_reparo_pacote_da_sofia`, sem papel da API.
- **Voltar atrás:** `docs/deploy/rollback/20261124003147-desfaz-sofia-pacote-volta-no-cancelamento.sql`. Volta o
  defeito para as reservas novas; as ligações já gravadas ficam (são a ligação verdadeira com o pacote debitado).

### 1.107 Plano vencido encerra o que já existe (migração 003389, R64)

Com o plano vencido, o banco recusava até confirmar, remarcar, receber e registrar falta do que já estava marcado: quem sofria
era o cliente. Agora tudo que já existia pode ser encerrado: chegada, confirmação, falta, conclusão, cobrança, item e
cancelamento de comanda aberta, sessão de pacote pago, desativar profissional. Remarcar vale para até 30 dias à frente ou até
a data que já estava marcada, com o mesmo serviço e cliente. Agendar e abrir comanda avulsa continuam parados; o caixa abre a partir do item 1.135.
Suspenso ou bloqueado pela plataforma não entra nas exceções. A função do item 1.88 passa a aceitar a desativação com o plano vencido;
reativar continua exigindo plano.

- **Ordem:** banco primeiro, app em seguida: o app pergunta a `brizu_pode_encerrar` antes de concluir um atendimento.
- **Depois:** passo 107 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003389-desfaz-plano-vencido-encerra-o-que-existe.sql`.

### 1.197 Estabelecimento suspenso não fecha comanda (migração 003458)

Suspenso ou bloqueado pela plataforma já não concluía, não tirava item nem cancelava comanda, mas ainda fechava. Agora o banco
recusa, e a comanda continua aberta, com os itens. Plano só vencido continua fechando, e o caixa fecha nos dois casos. O que
foi pago online é recalculado na hora de fechar: quando a suspensão acaba, a comanda fecha com o valor certo.

- **Ordem:** tanto faz. O app novo só mostra o motivo antes do clique.
- **Antes:** o passo 197 do pré-voo conta as comandas abertas que ficam paradas. Não bloqueia.
- **Depois:** o passo 107 do `pos-voo-migracoes.sql`, que passa a conferir também o fechamento da comanda.
- **Voltar atrás:** `docs/deploy/rollback/20261124003458-desfaz-suspenso-nao-fecha-comanda.sql`. Nenhum dado muda.

### 1.205 Mais de uma forma de pagamento na mesma comanda (migração 003465)

A comanda fecha com duas formas ou mais, somando exatamente o que falta receber. A gaveta e o relatório contam cada forma, e a
tela mostra o troco. Quem fecha comanda corrige só a forma enquanto o caixa da venda está aberto, com registro para a dona e a
sócia. Devolver mais do que entrou por uma forma pede confirmação. Comanda antiga não muda.

- **Ordem:** depois da 003458, e a migração ANTES do app novo: a comanda fechada lê as formas do banco. A tela aberta desde antes
  continua fechando com uma forma. Se ela devolver por uma forma em que não entrou tanto, o banco recusa até recarregar.
- **Antes:** o passo 205 do pré-voo tem de dizer "APROVADO".
- **Depois:** o passo 205 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (uma rotina nova e duas assinaturas). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003465-desfaz-formas-da-comanda.sql`, ANTES do da 003458.
  Se já houver comanda com mais de uma forma, as partes, a gaveta e o relatório ficam como estão: sem isso, o dinheiro delas
  sumiria da conta do caixa. O arquivo avisa. O registro das correções também fica.

### 1.206 Denunciar este perfil, parte do banco (migração 003466)

Cria a denúncia, a fila da super administração (só com segundo fator), a marca de perfil escondido e o descarte: contato
90 dias depois de encerrada (sem encerramento, 12 meses depois de recebido) e a denúncia 12 meses depois de encerrada.
Sem tela ainda: nada muda para quem usa o sistema.

- **Ordem:** depois da 003352 e da 003382, e ANTES do app que tiver as telas.
- **Depois:** o passo 256 do pós-voo tem de dar "ok".
- **ACL do corte:** regerada (funções novas).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003466-desfaz-denunciar-perfil.sql`. APAGA as
  denúncias e a marca de escondido: o perfil volta à vitrine.

### 1.224 Gorjeta (migração 003483)

No fechamento da comanda dá para registrar a gorjeta que passou pelo caixa, para um ou mais profissionais. Ela não entra em
receita, meta, comissão, pontos nem base da nota, e a taxa da maquininha não é descontada. A dona e a sócia veem quanto devem a
cada pessoa, inclusive a quem saiu da equipe, e marcam entregue. O profissional vê as próprias.

- **Ordem:** depois da 003465, e a migração ANTES do app novo. A tela aberta desde antes continua fechando, sem gorjeta.
- **Antes:** o passo 224 do pré-voo conta os caixas abertos. Não bloqueia.
- **Depois:** o passo 224 do pós-voo tem de dar "ok". O 205 confere a assinatura nova do fechamento.
- **ACL do corte:** muda (seis rotinas novas e uma assinatura). Regere na Etapa 4.
- **Impostos e folha:** sem regra no Brizu. As perguntas estão com o contador, e nenhuma tela afirma nada sobre isso.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003483-desfaz-gorjeta.sql`, ANTES do da 003465. Se já
  houver gorjeta gravada, a tabela e a conta da gaveta ficam, e o arquivo mostra como listar quem falta receber.

### 1.285 O que falta para receber agendamento, para a sócia e a gerente (migração 003546)

No Início, sócia e gerente liam "Não foi possível conferir se a sua empresa já recebe agendamentos online": a leitura era só da
dona. Agora responde à dona, à sócia e à gerente do estabelecimento. A recepção e o profissional não veem esse aviso.

- **Ordem:** a migração ANTES do app novo. Só com o app antigo, sócia e gerente já passam a ler o aviso.
- **Depois:** o passo 285 do pós-voo tem de dar "ok".
- **ACL do corte:** não muda (mesma função, mesmos grants).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003546-desfaz-prontidao-para-a-gestao.sql`.

### 1.236 Pacote com mais de uma forma de pagamento (migração 003494)

A venda do pacote aceita duas formas ou mais, somando exatamente o valor da venda. A receita continua uma só, e a gaveta conta
só a parte em dinheiro, que exige caixa aberto. A gestão corrige só a forma enquanto o caixa da venda está aberto, com registro
para a dona e a sócia. Venda antiga não muda.

- **Ordem:** depois da 003483, e a migração ANTES do app novo. A tela aberta desde antes continua vendendo com uma forma.
- **Antes:** o passo 236 do pré-voo tem de dizer "APROVADO".
- **Depois:** o passo 236 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (duas rotinas novas e uma assinatura). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003494-desfaz-formas-do-pacote.sql`, ANTES do da 003483
  e do da 003157. Se já houver pacote vendido com mais de uma forma, as partes e a conta da gaveta ficam, e o arquivo avisa.

### 1.249 Comissões em "Baixar meus dados" (migração 003511)

O profissional que baixa os próprios dados passa a receber também as comissões, de todos os estabelecimentos em que atende. Nome
de cliente não sai.

- **Ordem:** depois da 003483. O app não muda.
- **Depois:** o passo 249 do pós-voo tem de dar "ok". **ACL do corte:** não muda.
- **Voltar atrás:** `docs/deploy/rollback/20261124003511-desfaz-comissoes-na-exportacao.sql`, ANTES do da 003483. Nenhum dado muda.

### 1.258 Devolver o valor de um pacote (migração 003519)

A dona e a sócia devolvem o valor de um pacote vendido, em Pacotes vendidos, "Pagamento". A tela sugere o que foi pago menos as
sessões usadas ao preço da sessão; outro valor pede motivo. Devolver cancela o pacote. Horário em aberto marcado com ele segura a
devolução. O cliente vê em Meus pacotes quanto voltou.

- **Ordem:** depois da 003494, e a migração ANTES do app novo. A tela aberta desde antes continua funcionando.
- **Depois:** o passo 258 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (duas rotinas novas). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003519-desfaz-devolver-o-pacote.sql`, ANTES do da 003494
  e do da 003465. As devoluções já feitas continuam no livro, e os pacotes delas continuam cancelados.

### 1.260 Dados do profissional que excluiu a conta (migração 003521)

Concluir a exclusão de quem atendia passa a apagar nome, especialidade e foto da ficha, e a tratar os horários futuros. Dentro do
prazo de 15 dias, horário futuro segura a conclusão. Vencido, a plataforma pode concluir: os horários são cancelados com aviso ao
cliente, o que foi pago pelo app volta, e o que não volta sozinho fica como devolução pendente do estabelecimento, em Hoje.

- **DECISÃO PENDENTE, da dona do Brizu com o advogado:** por quanto tempo guardar o nome que a dona e a sócia ainda veem em
  comissões e gorjetas. O valor mora só em `private.brizu_guarda_do_nome` (nasce com 5 anos), e a rotina que apaga nasce DESLIGADA.
  Nenhuma tela promete prazo. Antes de ligar, grave o prazo decidido e só então `ligada = true`.
- **Quem saiu antes desta migração não é alcançado:** a ligação entre a conta e a ficha deixada só existe a partir dela.
- **Cobranças antigas da Woovi:** o Brizu não devolve por ela. ANTES de abrir, rode a consulta abaixo. O resultado tem de ser 0; se
  não for, trate cada uma com o estabelecimento, porque o botão de estornar não funciona para elas:
  `SELECT count(*) FROM public.customer_payments WHERE provider = 'WOOVI' AND status IN ('PAID', 'PARTIALLY_REFUNDED') AND amount_cents > refunded_cents;`
- **Ordem:** depois da 003511. O banco ANTES do app: o app novo chama a conclusão com um parâmetro a mais.
- **E-mail à dona e à sócia:** sai pela rotina `brizu-apagar-fora`, a cada 10 minutos, mesmo com a chave dela desligada. Precisa de
  `EMAIL_FROM` e `RESEND_API_KEY`. Falha responde 503 e tenta de novo depois de 15 minutos.
- **Depois:** o passo 260 do pós-voo tem de dar "ok". **ACL do corte:** quatro funções novas e a assinatura nova da conclusão.
- **Voltar atrás:** o app primeiro, depois `docs/deploy/rollback/20261124003521-desfaz-dados-de-quem-saiu.sql`, ANTES do da 003511.
  O que já foi apagado não volta, e o que foi cancelado segue cancelado.

### 1.273 Quem fez e quem já foi avisado (migrações 003534 e 003536)

O evento do agendamento passa a guardar quem fez a mudança, e cada pessoa recebe cada aviso uma vez. A equipe não é avisada da
reserva do site que ainda espera o pagamento, nem de que ela caiu.

- **Ordem:** depois da 003521 e da 003382; a 003534 antes da 003536, e as duas ANTES do app novo.
- **Trava curta:** a coluna nova em `domain_events` segura quem está agendando por um instante. Se passar de 10 segundos, a
  migração desiste sem mudar nada: rode de novo num horário mais calmo.
- **Depois:** o passo 273 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (três rotinas novas). Regere na Etapa 4.
- **Dado pessoal:** só ids. O registro de quem foi avisado sai em 90 dias, pela rotina da 003382, e com a conta excluída.
- **Voltar atrás**, nesta ordem, para ninguém receber o mesmo aviso duas vezes:
  1. pare a fila: `SELECT cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'barber-outbox-process';` e espere 2 minutos;
  2. volte o app;
  3. rode `docs/deploy/rollback/20261124003536-desfaz-avisos-uma-vez.sql` (recusa se ainda houver aviso saindo) e depois
     `docs/deploy/rollback/20261124003534-desfaz-autor-do-evento.sql`, ANTES dos da 003521 e da 003382;
  4. religue a fila com o mesmo comando e `active := true`.

  O aviso que estava na fila só por causa de uma pessoa é encerrado: ela não o recebe, e os outros não o recebem de novo.
  O que ninguém recebeu (nem tentado, ou falhou para todos) segue na fila.

### 1.216 Passar o turno do caixa (migração 003539)

Quem está com o caixa conta o dinheiro, passa para outra pessoa e o caixa dela abre com esse valor, sem parar as vendas. Quem recebe
conta com o próprio acesso; se der diferente, ficam os dois valores para a gestão. O valor esperado só aparece depois da contagem, e a
recepção vê só os próprios turnos. O número 003476, reservado antes para este item, ficou aposentado: não o use.

- **Ordem:** depois da 003519 e da 003483, e a migração ANTES do app novo. A tela aberta desde antes continua fechando o caixa, sem
  mostrar o esperado antes ("O banco calcula no fechamento").
- **Trava curta:** duas colunas novas no caixa. Se passar de 10 segundos, a migração desiste sem mudar nada: rode de novo.
- **Depois:** o passo 216 do pós-voo tem de dar "ok". Ele acusa também qualquer função que procure o caixa aberto por conta própria,
  sem usar `private.brizu_travar_caixa_aberto`.
- **Limite conhecido:** quem é da recepção consegue ler no banco a abertura do caixa que um colega ainda vai conferir; a tela não a mostra.
- **ACL do corte:** muda (quatro rotinas novas, uma a menos). Regere na Etapa 4.
- **Suporte (migração 003574):** depois da 003453 e da 003539, banco e app juntos, o banco primeiro. O suporte lê os números do caixa e
  dos turnos, sem a explicação, a observação nem o motivo da sangria, e não abre, movimenta, conta, confere, passa nem fecha. A tela aberta
  desde antes mostra "Não foi possível conferir as sessões de caixa" até recarregar. O passo 165 do pós-voo cobra. A ACL do corte não
  muda. Coluna nova em `cash_register_sessions` ou `cash_movements` precisa de `GRANT SELECT` próprio.
- **Voltar atrás a 003574:** primeiro o app, depois `docs/deploy/rollback/20261124003574-desfaz-observacao-do-caixa-fora-do-suporte.sql`, ANTES do da 003539. Encerra as sessões de suporte abertas.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003539-desfaz-passar-o-turno.sql`, ANTES do da 003519 e do da 003483. Os turnos já passados ficam como caixas comuns, e as contagens ficam guardadas. Recusa enquanto estiver aberto um caixa
  que teve diferença na passagem.

### 1.255 Recibo do cliente com preço de cada, formas e gorjeta (migração 003517)

O recibo na conta do cliente passa a mostrar o preço de cada item, uma linha por forma de pagamento e a gorjeta, fora do
total do serviço.

- **Ordem:** depois da 003430, 003465 e 003483, e a migração ANTES do app novo. O app antigo ignora os campos novos.
- **Depois:** o passo 255 do pós-voo tem de dar "ok".
- **ACL do corte:** não muda.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003517-desfaz-recibo-formas-e-gorjeta.sql`, ANTES
  dos desfazeres da 003483 e da 003465.

### 1.290 Retenção das conversas reparte a rodada entre os estabelecimentos (migração 003554)

- **O que muda:** cada rodada apaga um pouco de cada estabelecimento, e o aviso de atendimento humano de conversa em
  contestação fica enquanto ela ficar. A 003408 não existe: esta a substitui.
- **Depois:** o passo 290 do pós-voo tem de dar "ok". Não muda o app nem o ACL do corte.
- **Voltar atrás:** `docs/deploy/rollback/20261124003554-desfaz-retencao-reparte-entre-estabelecimentos.sql`.

### 1.274 Prazo de guarda das filas de eventos (migração 003535)

`domain_events`, `outbox_events` e `dead_letter_events` passam a ter prazo, pela rotina de hora em hora da 003382: o evento
sai 90 dias depois do fim do assunto; o envio morto perde o conteúdo aos 30. O que foi citado numa conciliação de campanha
fica, sem conteúdo. O texto livre da conciliação sai aos 12 meses; ficam quem, quando e a decisão. Ainda não há tela para
conciliar: quem chamar a função não escreve nome nem telefone.

A coluna `domain_events.autor` (003534) não entra nesta limpeza: aponta a conta (fica vazia se ela for apagada), só o
servidor lê, e a linha sai no prazo do evento.

- **Ordem:** depois da 003382. Não depende da 003536. Não muda o app.
- **Depois:** o passo 274 do pós-voo tem de dar "ok".
- **Acompanhar:** `platform_audit_log` com `lgpd.descarte.fila_parada` quer dizer envio pendente há mais de 90 dias.
- **ACL do corte:** não muda (funções privadas, sem grant).
- **Voltar atrás:** `docs/deploy/rollback/20261124003535-desfaz-prazo-das-filas-de-eventos.sql`, antes do da 003382. O que
  já foi apagado não volta.

### 1.297 Concluir sem cobrança, e a marca de dinheiro fora do caixa (migração 003560)

A comanda em que o clube ou o pacote já pagou tudo fecha com "Concluir sem cobrança": total zero, sem receita, e fica registrado quem
cobriu. Antes, só dava para cancelar. A comanda recebida em dinheiro com o caixa fechado passa a mostrar "O dinheiro desta comanda não
entrou na conferência do caixa." (item 1.293).

- **Ordem:** depois da 003486 (clube), da 003483 e da 003539. App e migração na mesma janela, com o app parado. Fora dela, com o app
  novo e sem a migração, o botão não aparece e fechar sem forma é recusado; a tela antiga continua como está.
- **Trava curta:** troca a regra das formas em `comandas`. Se passar de 10 segundos, a migração desiste sem mudar nada: rode de novo.
- **Depois:** o passo 297 do pós-voo tem de dar "ok".
- **Quadro de formas e ticket médio:** a comanda sem cobrança fica fora dos dois.
- **ACL do corte:** muda (uma rotina nova, só de dentro do banco). Regere na Etapa 4.
- **Voltar atrás:** na janela, com o app parado: `docs/deploy/rollback/20261124003560-desfaz-concluir-sem-cobranca.sql`, ANTES do da 003539, do da
  003486, do da 003483 e do da 003465. As comandas já concluídas continuam fechadas com zero, sem dizer quem cobriu; o uso do clube e a sessão do
  pacote seguem registrados.

### 1.292 Lançar com data, forma e caixa; corrigir e cancelar (migrações 003556 e 003562)

Em "Entradas e saídas", a dona e a sócia lançam com o dia e a forma, e dizem se o dinheiro passou pelo caixa. Se passou, a gaveta e o
livro mudam juntos. O que nasceu por essa rotina pode ser corrigido ou cancelado, com motivo, e o antes fica guardado. A sangria pergunta
se pagou uma despesa. A tela passa a mostrar também os meses anteriores.

- **Ordem:** depois da 003539 e da 003162. App e as duas migrações na mesma janela, com o app parado. Fora dela: com o app novo e sem a
  003556, lançar, corrigir e ver outro mês mostram erro; com a 003562 e o app antigo, "Lançar" falha.
- **Quem perde a gravação direta (003562):** a dona e a sócia, que passam a lançar pela rotina, e o super_admin: a plataforma não
  lança no financeiro de ninguém.
- **Tela antiga aberta depois da 003562:** "Lançar" falha até a pessoa recarregar a página. Nada é gravado pela metade.
- **Trava curta:** as duas mudam tabelas do livro e do caixa. Se passar de 10 segundos, desistem sem mudar nada: rode de novo.
- **Depois da 003556:** o passo 292 do pós-voo tem de dar "ok". **Depois da 003562:** esta consulta tem de dar `f`:
  `select has_any_column_privilege('authenticated', 'public.finance_entries', 'INSERT, UPDATE');`
- **ACL do corte:** muda (cinco rotinas da conta logada, três só do banco e uma assinatura nova). Regere na Etapa 4.
- **Voltar atrás:** na janela, com o app parado: o desfazer da 003562, o da 003556 e o app anterior, ANTES do da 003539 e do da 003162. Não desfaça só a
  003562: ela devolve a gravação direta também ao super_admin, como era antes. Os lançamentos
  ficam. Se alguém já corrigiu, cancelou ou lançou pelo caixa, as colunas do histórico e a ligação com a sangria também ficam.

### 1.259 Pacote e clube em "Total por forma de pagamento" (migração 003520)

O quadro e a Sofia passam a somar também os pacotes vendidos e as mensalidades do clube, e mostram o devolvido do período. As três telas
do Financeiro dizem o que cada total deixa de fora. Só leitura: nenhum dinheiro muda.

- **Ordem:** depois da 003494 e da 003486; sem a 003486 a migração para e avisa. App e migração na mesma janela, com o app parado. Fora
  dela, com o app novo e sem a migração, faltam o devolvido e a contagem de pacotes e do clube.
- **Tela antiga aberta:** soma o total novo, mas continua escrevendo só o número de comandas, até recarregar.
- **O total sobe** para quem vende pacote ou clube. Avise a dona: são vendas que já estavam em Entradas e saídas.
- **Depois:** o passo 259 do pós-voo tem de dar "ok". **ACL do corte:** não muda.
- **Voltar atrás:** na janela, com o app parado: `docs/deploy/rollback/20261124003520-desfaz-quadro-com-pacote-e-clube.sql`, DEPOIS do
  da 003560 e ANTES do da 003494 e do da 003486.

### 1.280 Adiantamento do profissional (migração 003547)

A dona ou a sócia adianta um valor ao profissional em Comissões. Ao pagar a comissão, a tela propõe descontar o adiantamento inteiro, até o
total pago; ela pode diminuir, e o resto passa para a próxima. O que não vai sair de comissão se encerra com motivo: a pessoa devolveu,
ou a dona escolhe "Não vou cobrar", e o total não cobrado fica à vista. O adiantamento não é despesa. Em dinheiro, sai do caixa aberto. O profissional vê
os próprios adiantamentos; a gerência, a recepção e os colegas não veem.

- **Para o contador:** o adiantamento não cobrado não entra como despesa em lugar nenhum. Pergunte como lançar.
- **Pendência de fora do código:** o limite de desconto para quem é registrado é pergunta para o contador e o advogado. A tela não afirma
  nada sobre a lei.
- **Ordem:** depois da 003521 e da 003539, e a migração ANTES do app novo. A tela aberta desde antes continua pagando, sem descontar.
- **Depois:** o passo 280 do pós-voo tem de dar "ok", e o 216 também.
- **ACL do corte:** muda (sete rotinas novas). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003547-desfaz-adiantamento.sql`, ANTES do da 003539 e do
  da 003521. Havendo adiantamento gravado, as tabelas e a conta da gaveta ficam: guarde antes a lista do que falta descontar (está no arquivo).

### 1.291 Pagar comissão vira despesa (migração 003555)

Pagar comissão pergunta a forma. Cada pagamento lança uma despesa em "Comissões", pelo valor cheio; em dinheiro, sai do caixa aberto só o
que foi entregue, porque o adiantamento já saiu antes. Comissões mostra o total pago neste mês e no anterior.

- **O que foi pago antes não é lançado.** A tela diz quanto é, para a dona lançar à mão se quiser. O mesmo vale para um pagamento que já
  estivesse correndo no instante da migração; com o app antigo parado, não há nenhum.
- **O resultado do mês cai** no Financeiro e nos Relatórios a partir daqui, porque a comissão passa a contar. Avise a dona antes.
- **Pendência de fora do código:** como o contador quer ver as comissões pagas. Até ele responder, elas saem em linha própria no arquivo e
  não entram nos totais dele.
- **Ordem:** depois da 003547, a migração ANTES do app novo. A tela aberta desde antes não paga mais, porque pagaria sem lançar a
  despesa: ela mostra que nada foi pago e manda recarregar a página.
- **Depois:** os passos 280 e 291 do pós-voo têm de dar "ok", e o 216 também.
- **ACL do corte:** muda (duas rotinas novas, uma fechada, e as duas antigas de pagar só para quem entrou na conta). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003555-desfaz-pagar-comissao-vira-despesa.sql`, ANTES do da 003547. As
  despesas lançadas ficam.

### 1.296 Comissão de serviço devolvido (migração 003559)

Em Comissões, a dona e a sócia ganham "Serviço devolvido" em cada comissão, com motivo. A pendente vai a zero. A paga continua paga, e o valor
vira saldo do profissional, junto dos adiantamentos: ao pagar a próxima, a dona decide quanto descontar.

- **Nada é automático.** Quanto voltou ao cliente a lista já mostra (item 1.272); quem decide é a dona.
- **A despesa não conta duas vezes.** O que for descontado por causa de serviço devolvido sai da despesa daquele pagamento. Comissão paga antes
  da 003555 nunca foi despesa, e nesse caso a despesa do pagamento fica cheia.
- **Limite conhecido:** se o profissional devolver em dinheiro ou Pix a comissão de um serviço devolvido, a despesa antiga não diminui.
- **Ordem:** depois da 003516 e da 003555, a migração ANTES do app novo.
- **Depois:** o passo 296 do pós-voo tem de dar "ok", e o 280 e o 291 também.
- **ACL do corte:** muda (uma rotina nova). Regere na Etapa 4.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003559-desfaz-comissao-de-servico-devolvido.sql`, ANTES do da 003555.
  Se alguma comissão já foi tirada, o arquivo recusa: volte só o app.

### 1.288 Limpeza do motor de salão e estética (migrações 003731 e 003732)

Saem 4 views sempre vazias, 8 funções já fora da API, os gatilhos que rodavam a cada escrita sem efeito para barbearia, as
3 tabelas de guarda deles e a coluna `shop_onboarding_state.business_segments`.

- **Ordem:** por ÚLTIMO, depois de todas as pilhas e antes da homologação; a 003731 antes da 003732. Não muda o app.
- **Antes:** passos 288 e 288b do `pre-voo-migracoes.sql` têm de dizer "APROVADO"; o 288b procura quem ainda usa o que sai.
- **Trava curta:** tirar gatilho segura quem grava estabelecimento, serviço, profissional e horário por um instante. Se
  passar de 10 segundos, a migração desiste sem mudar nada.
- **Depois:** o passo 288 do pós-voo tem de dar "ok". **ACL do corte:** muda (linhas que saem); regere na Etapa 4.
- **Voltar atrás:** `docs/deploy/rollback/20261124003732-desfaz-limpeza-dos-gatilhos.sql` e depois
  `docs/deploy/rollback/20261124003731-desfaz-limpeza-views-e-funcoes.sql`. A coluna volta vazia.

### 1.734 A observação da comanda sai da leitura pela API (migração 003734)

Nada grava nem mostra `comandas.notes`, mas quem tem login a lia. A coluna e o dado ficam.

- **No deploy por este roteiro não há nada a fazer à parte:** a 003734 vai na etapa 3.2 com as outras, porque o app antigo já
  foi parado (etapa 2) e só o novo sobe (etapa 5). **Não separe a migração e não a aplique com o app antigo no ar:** ele pede
  todas as colunas e a tela de comandas passaria a ser recusada.
- **Se precisar voltar o app para a versão anterior** com o banco já migrado: rode ANTES o rollback abaixo.
- **Coluna nova em `comandas`:** a migração que a criar precisa do `GRANT SELECT (coluna)`, ou a tela não a lê.
- **Voltar atrás:** `docs/deploy/rollback/20261124003734-desfaz-observacao-da-comanda-sem-leitura.sql`. Nenhum dado muda.

### 1.109 Teste grátis uma vez por responsável (migração 003340, R64)

Falha alta fechada: todo estabelecimento novo ganhava 7 dias, sem limite por pessoa. Agora a mesma conta ou o mesmo e-mail
confirmado não ganha outro; CNPJ (pela raiz) ou CPF já usado em outro teste encurta o novo para 3 dias; só o telefone igual
não nega nada e vira caso para conferir. Quem já está em teste não perde. Estabelecimento importado só entra na regra quando
alguém o reivindica: importar um CNPJ não gasta o teste de quem é dono dele.

- **Ordem:** banco primeiro, app em seguida: sem a migração, o painel não mostra o aviso do teste e "Baixar meus dados" falha.
- **Antes:** passo 109 do `pre-voo-migracoes.sql`. Na primeira vez ele diz que o segredo nasce com a migração.
- **Depois:** passo 109 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Cópia de segurança:** o segredo `BRIZU_TESTE_GRATIS_SEGREDO` mora no Vault e precisa entrar na cópia do banco, junto com a
  chave que abre o Vault. Perdido ou trocado, o banco não reconhece ninguém e todos ganham teste de novo. Depois de restaurar,
  rode o passo 109 do pós-voo antes de abrir o cadastro. O segredo nunca vai para log, conversa ou planilha.
- **Exceção:** em Cobrança, aba "Teste grátis", a plataforma vê os casos e concede um novo período; fica registrado.
- **Prazo:** os resumos são apagados 24 meses depois do uso, todo dia às 6h41 UTC.
- **Voltar atrás:** volte o app antes; o rollback apaga quem já usou o teste.

### 1.76 Escrita que nenhuma tela usa fechada à API (migração 003371)

- **O que muda:** 35 tabelas internas deixam de ser lidas e gravadas pela API; 18 perdem só a escrita. O servidor
  continua igual. Cupom nasce sem uso. Nenhum dado muda.
- **Ordem:** primeiro o app novo (a Sofia passa a gravar o registro de auditoria pelo servidor), depois o banco. O app
  ANTIGO com o banco novo perde só esse registro.
- **Depois da migração:** o passo 76 do `pos-voo-migracoes.sql` responde "ok".
- **Daqui para a frente:** tabela nova com escrita pela API reprova em `tests/sql/escrita-direta-permitida.sql`; ou a
  linha entra na lista, com o motivo, ou o privilégio sai.
- **Voltar atrás:** `docs/deploy/rollback/20261124003371-desfaz-escrita-sem-uso-fechada.sql`. **Reabre as brechas.** Não
  precisa voltar o app.

### 1.77 Comissão e cancelamento só do próprio profissional (migração 003373)

- **O que muda:** a API não lê mais o percentual de comissão em `professionals`; dona e administração o veem na tela
  Profissionais, e o profissional só o dele, pela Sofia. O profissional cancela só os próprios atendimentos; gestão e
  recepção, qualquer um. Nenhum dado muda.
- **Ordem:** banco e app na mesma janela. O app antigo com o banco novo perde a lista de profissionais na Sofia; o app
  novo com o banco antigo lista sem a comissão.
- **Depois da migração:** o passo 77 do `pos-voo-migracoes.sql` responde "ok".
- **Daqui para a frente:** coluna nova em `professionals` nasce sem leitura pela API; a migração dela dá
  `GRANT SELECT (coluna)` se alguma tela a ler. `SELECT *` em `professionals` pela sessão falha.
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003373-desfaz-comissao-e-cancelamento-do-proprio.sql`. **Reabre as duas brechas.**

### 1.125 Reenviar convite de equipe não perde o anterior (migração 003375, R64)

- **O que muda:** o convite que a pessoa já tem só deixa de valer quando o provedor aceita o e-mail do novo. Se o e-mail
  não sai, a tela avisa e o convite anterior continua na lista. Cancelar ou aceitar encerra também o reenvio em curso.
  Falha do provedor não gasta a vez do endereço no limite diário.
  Estabelecimento suspenso não convida nem recebe ninguém; o convite pendente volta a valer se a suspensão acabar no prazo.
- **Muda dado:** só preenche `enviado_em` nos convites que já existem.
- **Ordem:** primeiro o banco, depois o app. O app antigo com o banco novo convida, mas o reenvio não aposenta o link
  anterior, e a ficha do profissional com dois convites não abre a seção de acesso até o app novo entrar. O app novo com o banco antigo
  não lê os convites pendentes (falta a coluna) e avisa que não carregou.
- **Depois da migração:** o passo 125 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003375-desfaz-reenvio-nao-perde-convite.sql`.

### 1.97 O convite de posse exige e-mail provado, e revogar não reabre loja (migração 003321, R64-A)

`redeem_shop_claim_invite` passa a recusar, sem gastar o convite, conta sem e-mail confirmado (inclusive a que só tem
telefone ou entrou pelo WhatsApp), banida ou excluída, e loja que já tem dona; a entrega encerra os outros convites da loja.
Emitir e revogar passam a duas rotinas do servidor que recusam loja com dona. Não muda tabela nem dado.

- **Ordem:** com o app antigo parado (etapa 2), a migração e depois o app novo. A migração sozinha não fecha a falha: o
  app antigo criava a conta já confirmada, e ela passaria na conferência; e o app novo precisa das rotinas de emitir e
  revogar. Convites já enviados continuam valendo; se uma loja tinha dois ativos, vale o primeiro resgatado.
- **Depende de:** confirmação automática de e-mail desligada (0.6). Com ela ligada, a prova do e-mail não existe.
- **Esperado:** em `/platform/imports`, revogar um convite de teste; abrir um convite sem sessão leva ao login, e o
  endereço do login termina em `/reivindicar/convite/continuar`, sem o código do convite.
- **ACL do corte:** `reconciliar-acl-funcoes.sql` traz as duas rotinas novas (só `service_role`).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003321-desfaz-convite-de-posse-exige-prova.sql`.
  **Reabre a brecha:** use só junto com a volta do app, e por pouco tempo.

### 1.98 A conta banida sai na hora (migração 003320, R64-A)

Nasce `brizu_encerrar_sessoes`, que só o servidor chama: bloquear uma conta apaga as sessões dela e corta a conexão do
Realtime já aberta, que a 003381 deixava recebendo até o token vencer. O token em si é a 003381 que recusa.

- **Ordem:** a migração ANTES do app novo. Sem ela, bloquear uma conta bloqueia, mas avisa que as sessões não caíram.
- **O que sobra:** token já emitido em serviço que não confere sessão (o próprio Auth) vale até vencer.
- **ACL do corte:** muda (uma rotina nova). Regere na Etapa 4.
- **Voltar atrás:** o app ANTES, depois `docs/deploy/rollback/20261124003320-desfaz-conta-banida-sai-na-hora.sql`.

### 1.102 Contadores de limite vencidos saem sozinhos (migração 003322, R64)

`rate_limit_buckets` guarda um contador por chave, muitas com o IP de quem pediu, e só três rotas eram limpas. Cada
contador passa a dizer quando vence, e a rotina `brizu-limpeza-baldes-vencidos` apaga de hora em hora os vencidos, de
qualquer rota. A rotina antiga, só dos horários, sai junto. Contador vencido já recomeçaria do zero no pedido seguinte: apagá-lo não dá cota a ninguém, nem no teto
mensal da IA, que tem a janela mais longa (32 dias).

- **Ordem:** tanto faz: o app não muda.
- **Antes do push:** o passo 102 do `pre-voo-migracoes.sql` mostra quantos há. Não bloqueia.
- **2 horas depois da migração:** o passo 102 do `pos-voo-migracoes.sql` responde "ok". Antes disso ele pode mandar
  conferir a rotina só porque ela ainda não rodou. A trava das rotinas (etapa 6) cobra o
  agendamento. Contador anterior à migração sai 33 dias depois do último uso.
- **Se der diferente:** `select public.brizu_agendar_limpeza_baldes_vencidos();` tem de devolver true.
- **ACL do corte:** muda (duas rotinas novas, só `service_role`). Regere na Etapa 4.
- **Voltar atrás:** `docs/deploy/rollback/20261124003322-desfaz-limpeza-dos-baldes-vencidos.sql`. Volta a limpeza só dos
  contadores de horários; os das outras rotas voltam a ficar sem prazo.

---

### 1.132 Papel só em conta com e-mail verdadeiro, e código do WhatsApp fora do painel (migração 003377, CRÍTICO)

Quem herdava o número de uma dona ou de alguém da equipe pedia o código do WhatsApp e entrava no estabelecimento. Agora:

- o login por código recusa conta com qualquer papel, depois do código certo e antes de mexer na conta. A pessoa lê que entra com
  e-mail e senha;
- dona, equipe, ficha de profissional com conta e papel de plataforma só nascem em conta com e-mail verdadeiro e confirmado, por
  qualquer caminho, inclusive o do servidor. O convite do Auth ainda não aberto continua valendo;
- o SMS do Auth só sai para trocar de telefone. O Auth mandaria código de login a qualquer número confirmado, e seria a mesma falha.

- **Antes da migração:** o passo 132 do `pre-voo-migracoes.sql` conta quem tem papel sem e-mail e **reprova** se houver alguém.
- **Ordem:** a migração antes do app. O app novo sem ela recusa todo login por WhatsApp. O app antigo com ela recusa quem administra
  com uma mensagem genérica.
- **Depois da migração:** o passo 132 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** uma função pública nova, só do `service_role`; `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** `docs/deploy/rollback/20261124003377-desfaz-papel-so-com-email-verdadeiro.sql` **reabre a falha**. Só com o login
  por WhatsApp desligado (`OTP_WA_INSTANCE` vazia); o arquivo recusa sem `brizu.login_whatsapp_desligado=sim`. Logo
  depois, rode de novo só a função `private.brizu_cadastro_desarmar_conta` da migração, que não depende do resto. Antes de
  reaplicar a migração, rode de novo o passo 132 do pré-voo: nesse intervalo o papel pode ter nascido em conta só de telefone.

### 1.134 Número parado não abre a conta, e a conta do WhatsApp ganha e-mail e senha (migração 003378)

- Conta sem uso há **mais de 90 dias** é guardada quando alguém entra com o código do número dela: quem entrou começa numa conta nova.
  Uso é entrar, manter a sessão ou marcar pela própria conta. Horário marcado por fora com o número não conta.
- Nada se apaga: a ficha, os pontos e os pacotes seguem no estabelecimento, sem conta ligada.
- No perfil, quem entra só pelo WhatsApp põe e-mail e senha na mesma conta. O código do WhatsApp continua abrindo essa conta enquanto o
  número estiver em uso.
- A ficha parada também não se liga mais sozinha à conta: eram 12 meses, agora são 90 dias, ou o estabelecimento confirma o número.

- **Ordem:** depois da 003279 e da 003377, e antes do app novo. O app novo sem ela recusa todo login por WhatsApp. O app antigo com ela
  continua abrindo a conta parada: suba o app logo em seguida.
- **Precisa de:** envio de e-mail funcionando. Sem ele, o cartão do perfil diz que não conseguiu enviar.
- **Depois da migração:** o passo 134 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** três funções públicas novas, só do `service_role`; `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Pessoa pede a conta antiga de volta:** pela tela `/platform/resgates` (item 1.185). Numa emergência, no SQL:
  `select private.brizu_devolver_conta_guardada('<conta>', '<motivo e como provou>');`. Volta só a ficha que continua sem dono, e o
  pedido fica em `platform_audit_log`. O número não volta: ela entra por e-mail. Se a conta só tinha o número
  (`wa_guardada_…@dz23.local`), troque antes o e-mail dela no painel do Auth pelo que ela provou ser seu; ela escolhe a senha em
  "Esqueci a senha".
- **Prazo:** o telefone guardado sai em 12 meses (item 1.172), ou antes, se uma das fichas for anonimizada.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003378-desfaz-conta-parada-e-email-na-conta.sql`. **Reabre a
  falha**: só com o login por WhatsApp desligado, como no item 1.132.

### 1.154 Segundo fator exigido no banco, para qualquer conta (migração 003414)

Quem liga o segundo fator, pelo aplicativo ou pelo código por e-mail, só usa a conta depois dele. A sessão que não passou é recusada na
API, nos arquivos, no tempo real e no servidor do app, e não só na tela. A chave de acesso vale pelos dois fatores, porque o aparelho
confirma a pessoa; no painel da plataforma o aplicativo continua obrigatório. A última porta da conta não pode ser removida.

- **Ordem:** 003414 e 003415 no mesmo envio, as duas ANTES do app, e o app logo depois. No intervalo, quem já usa o aplicativo e entra
  só com a senha é recusado, e a tela antiga não sabe pedir o código. O servidor precisa de `OTP_HMAC_SECRET`.
- **O que muda na virada:** quem não tem segundo fator não nota nada. Sessão que entrou só com a senha numa conta com aplicativo passa a
  pedir o código. Cadastro do aplicativo pela metade não conta.
- **Depois da migração:** o passo 154 do `pos-voo-migracoes.sql` responde `ok`.
- **Conferir no celular da dona, uma vez:** criar a chave em Perfil, sair, entrar por ela; no computador, "Entrar com chave de acesso" e
  ler o código QR com o celular.
- **Limites:** chave física sem PIN é recusada. Conferir o código do aplicativo encerra, no Auth, as sessões abertas em outros aparelhos
  sem esse código, inclusive as de chave.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003415-desfaz-codigos-de-recuperacao.sql` e
  `docs/deploy/rollback/20261124003414-desfaz-segundo-fator-no-login.sql`, nesta ordem. O código por e-mail deixa de existir e quem o
  usava volta a entrar só com a senha.

### 1.155 Códigos de recuperação e confirmação das ações sensíveis (migração 003415)

Dez códigos de uso único, mostrados uma vez, para quem perder o aparelho. Substituem o segundo fator de quem já entrou; sozinhos não
abrem a conta. Usar um não desliga nada: a tela pergunta "Perdeu o aparelho?". Cada uso avisa por e-mail. Trocar o provedor do WhatsApp,
guardar a credencial da Meta, conectar o WhatsApp, cadastrar a conta de recebimento e convidar alguém pedem entrada de até 15 minutos.

- **Ordem:** junto com a 003414. A confirmação usa a regra da 003433: sem ela, essas ações são recusadas.
- **Depois da migração:** o passo 155 do `pos-voo-migracoes.sql` responde `ok`.
- **`OTP_HMAC_SECRET` não pode mais ser trocado sem aviso:** a troca invalida todos os códigos de recuperação já guardados.
- **Quem já usa o aplicativo** não tem códigos: gere os seus em Perfil, "Segundo fator". Sem eles, perder o aparelho leva ao resgate de
  conta (003445).

### 1.172 Prazo do telefone guardado (migração 003432)

Põe na lista única do descarte o que a 003378 guarda: o telefone de quem perdeu o número (12 meses) e o pedido de e-mail (1 hora depois de
vencer). É uma migração à parte porque a lista nasce na 003382.

- **Ordem:** depois da 003378 e da 003382. Não depende do app.
- **Depois da migração:** o passo 172 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** `docs/deploy/rollback/20261124003432-desfaz-prazo-da-conta-guardada.sql`, antes da reversão da 003378.

### 1.147 A dona exporta os clientes, com registro (migração 003324)

A dona e a sócia baixam a lista de clientes em CSV. A função `brizu_exportar_clientes` confere quem pede, grava o registro em
`audit_logs` e devolve a lista na mesma transação: sem registro, sem arquivo. A observação da equipe e a ficha anonimizada não saem.
O teto é de 5 arquivos por hora, por pessoa e estabelecimento.

- **Ordem:** antes do app novo (a tela chama as duas funções). A migração com o app antigo não muda nada.
- **Depois da migração:** o passo 147 do `pos-voo-migracoes.sql` responde `ok: exportar clientes só pela função com registro`.
- **ACL do corte:** duas funções novas; `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Limite conhecido:** a equipe continua lendo as fichas na tela e pela API. O registro cobre este arquivo, não quem copia a lista.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003324-desfaz-exportar-clientes.sql`. Os registros ficam.

### 1.173 Exportar clientes pede login recente e avisa a dona (migração 003433)

A exportação só sai para quem entrou na conta nos últimos 15 minutos, conferido no banco. A dona recebe um e-mail com
quem, quando e quantos, sem dado de cliente, também quando a lista saiu pela conta dela. O aviso entra na fila na mesma transação da
lista. Estabelecimento suspenso ou com o plano vencido continua exportando.

- **Ordem:** a migração ANTES do app (a rotina dos avisos chama as funções novas). Entre as duas, a tela antiga mostra uma falha comum a
  quem entrou há mais de 15 minutos; sair e entrar de novo resolve.
- **Quem envia:** a rotina de um minuto que já existe (`/api/cron/outbox-process`), com o `EMAIL_FROM` e a chave do Resend do servidor.
- **Depois da migração:** o passo 173 do `pos-voo-migracoes.sql` responde `ok`.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Limite conhecido:** dona sem e-mail verdadeiro na conta não recebe; a exportação aparece na janela "Exportar" de qualquer forma.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003433-desfaz-exportar-com-login-recente.sql`.

### 1.174 E-mail quando alguém entra por aparelho novo (migração 003434)

Toda entrada na conta põe um aviso na fila da 003433. O app apresenta o segredo guardado naquele navegador; se a conta já o conhecia, o
aviso é cancelado. Senão, ele sai em até 5 minutos: dia, hora, tipo de aparelho e como trocar a senha. Sem endereço de IP.

- **Ordem:** a migração ANTES do app, e o app logo depois: sem o app novo, toda entrada gera aviso.
- **Depois da migração:** o passo 174 do `pos-voo-migracoes.sql` responde `ok`.
- **No primeiro mês:** cada pessoa recebe um aviso na primeira entrada depois da virada, porque nenhum aparelho é conhecido ainda.
- **Quem não recebe:** a conta de WhatsApp sem e-mail (em Perfil dá para pôr um), a conta na primeira hora e a sexta entrada do dia. O
  quinto aviso diz que os próximos não virão.
- **Limpar os dados do navegador ou usar janela anônima** conta como aparelho novo.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003434-desfaz-aviso-de-entrada-nova.sql`.

### 1.185 Resgate de conta por quem perdeu o e-mail (migração 003445)

Dona, sócia ou equipe pede em `/auth/recuperar-conta`. A super administração confere e aprova em `/platform/resgates`. A espera é de 7 dias,
ou 14 quando não há como avisar ninguém ou quando falta a confirmação de outra pessoa da super administração (só pedida se houver outra). No fim, o link para criar a senha vai só ao e-mail novo. Durante a espera e por 72 horas depois, o
estabelecimento não troca a conta de recebimento, não exporta clientes e não muda de dona nem de sócia. A mesma tela devolve conta guardada (003378):
com e-mail, na hora; só com o número, a pessoa faz o pedido com o telefone antigo e recebe o link em 7 dias,
ou na hora em que outra pessoa da super administração confirmar.

- **Ordem:** depois das migrações 003378, 003414, 003415, 003433 e 003434; antes ou junto das 003447 e 003453. A migração ANTES do app.
- **Depois da migração:** o passo 185 do `pos-voo-migracoes.sql` responde `ok`. Se `guardas` vier menor que 8, o papel que aplicou a migração
  não pôde criar os gatilhos em `auth.users` e `auth.identities`, e a conta em resgate fica sem trava: não siga.
- **Se o passo 185 bloquear por `guardas`:** quem executa é a pessoa do deploy, com o papel dono de `auth.users`. Antes de tudo, o passo 185 do
  `pre-voo-migracoes.sql` já diz se o papel tem a permissão. Descubra o dono com
  `select tableowner from pg_tables where schemaname = 'auth' and tablename = 'users';`. Conectada com esse papel, rode o trecho da migração
  003445 que cria os gatilhos (procure por `aa_brizu_guarda_credencial` e `aa_brizu_guarda_identidade`) e repita o passo 185. Sem acesso a
  esse papel, não publique o app: abra chamado no provedor do banco.
- **Antes de aprovar o primeiro pedido:** a dona do Brizu decide com o advogado a lista do que conferir e grava no fim da tela. Ela nasce
  vazia, e com menos de três itens o banco recusa toda aprovação. SUGESTÃO, ainda sem o aval da dona nem do advogado:
  1. Liguei para o telefone que já estava no cadastro do estabelecimento, e não só para o do pedido.
  2. Falei com a pessoa por vídeo, e o rosto e o nome combinam com o perfil e com as redes do estabelecimento.
  3. A pessoa disse, sem ajuda, o mês em que abriu a conta e o plano que usa.
  4. A pessoa disse o nome de duas pessoas da equipe e de dois serviços do estabelecimento.
  5. Falei com a sócia ou com alguém da equipe, por um contato que já estava no cadastro.
     Nunca peça: foto ou número de documento, senha, código recebido por mensagem, nem dados do cartão.
- **O que precisa estar ligado:** `OTP_HMAC_SECRET`, a chave do Resend com o `EMAIL_FROM`, e a rotina de um minuto
  (`/api/cron/outbox-process`). Os avisos por WhatsApp e por aparelho usam `OTP_WA_INSTANCE` e as chaves de push; sem eles, a tela mostra
  "Falhou" e os outros canais seguem.
- **Trocar o `OTP_HMAC_SECRET` com resgate aberto** invalida os links "não fui eu" e o de criar a senha: mande outro pela tela.
- **Teste:** com uma conta de teste, faça o pedido, aprove, abra o aviso e cancele. Ninguém deve conseguir trocar a senha durante a espera.
- **Prazo dos dados:** o pedido encerrado sai em 6 meses, pela lista única do descarte. A dona do Brizu confirma esse prazo com o advogado.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Limite conhecido:** quem toma o e-mail antigo também pode cancelar o pedido. A plataforma recebe um aviso e pode aprovar outro, com nova
  espera.
- **Voltar atrás:** cancele pela tela o que estiver em espera, volte o app e rode
  `docs/deploy/rollback/20261124003445-desfaz-resgate-de-conta.sql`. Se as 003447 ou 003453 já entraram, desfaça essas antes.

### 1.187 Quem herda o número não leva a conta (migrações 003447 e 003570)

O código do WhatsApp só abre sozinho a conta com e-mail em aparelho que ela já usou nos últimos 90 dias. Em aparelho novo, pede também o
código do e-mail. "Este e-mail não é meu" tira o número da conta antiga e começa uma vazia. Conta só de WhatsApp só põe o primeiro e-mail
ou é excluída por aparelho confirmado (item 1.239); a 003570 tira do banco a espera de 7 dias que havia antes. O número que saiu de uma
conta não recebe lembrete, comprovante nem cobrança até o estabelecimento confirmar ou trocar o telefone na ficha.

- **Ordem:** depois das migrações 003378, 003434 e 003445; antes ou junto da 003453. A migração ANTES do app: o app novo não entra pelo
  WhatsApp sem ela.
- **Ordem da 003570:** depois da 003565, junto com o app, na mesma janela. Quem estiver com o app antigo aberto deixa de ver a faixa "conta sem
  número" até recarregar a página. Não aparece erro na tela, e o resto do app segue igual.
- **Depois da migração:** o passo 187 do `pos-voo-migracoes.sql` responde `ok`.
- **O que precisa estar ligado:** a chave do Resend com o `EMAIL_FROM`. Sem e-mail, quem tem conta com e-mail e está em aparelho novo não
  entra pelo WhatsApp; entra com e-mail e senha.
- **No primeiro dia:** só conta como conhecido o aparelho que entrou depois da 003434. Os outros pedem o código do e-mail uma vez.
- **Teste:** com uma conta de teste que tem e-mail, entre pelo WhatsApp numa aba anônima: o Brizu pede o código do e-mail.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Limite conhecido:** quem herda o número de uma conta só de WhatsApp ainda a vê antes dos 90 dias sem uso da 003378. Não consegue pôr
  e-mail nem excluir.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003570-desfaz-tirar-a-espera-do-email.sql` e, para desfazer a barreira
  inteira, `docs/deploy/rollback/20261124003447-desfaz-segunda-barreira-do-numero.sql`. Se a 003453 já entrou, desfaça essa antes.

### 1.189 Aceite dos termos com versão (migração 003449)

Cria as versões dos termos, com o texto inteiro, e a prova de quem aceitou cada uma. A versão 1 é o texto que já está em `/termos`. Só a dona
aceita pelo estabelecimento. Esta parte é só banco: nenhuma tela muda, ninguém é cobrado e nada é bloqueado.

- **Ordem:** depois das migrações 003414 e 003445. E depois da 003396, se ela já estiver na pasta: a 003396 cria a
  função que esta completa, e falha se vier em seguida.
- **Depois da migração:** o passo 189 do `pos-voo-migracoes.sql` responde `ok`.
- **Publicar outra versão:** só com o texto aprovado pela dona e pelo advogado, pela tela do item 1.218.
- **Decisão pendente:** por quanto tempo guardar o aceite depois que a conta é excluída. Até lá, ele fica, só com o identificador da conta.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** guarde antes uma cópia dos aceites (os comandos estão no arquivo) e use
  `docs/deploy/rollback/20261124003449-desfaz-aceite-dos-termos.sql`.

### 1.218 Telas dos termos (migração 003477)

Na primeira tela depois de entrar, quem ainda não aceitou vê o pedido, com a caixa desmarcada e o link do texto. A dona aceita por ela e pelo
estabelecimento de uma vez. Nada é bloqueado para quem não aceita. A página `/termos` passa a ler o texto do banco, e a super administração
publica versão nova em `/platform/termos`.

- **Ordem:** depois da 003449. A migração ANTES do app: sem ela, `/termos` não tem de onde ler o texto.
- **Depois da migração:** o passo 218 do `pos-voo-migracoes.sql` responde `ok`.
- **Depois do app:** abra `/termos` sem estar logada e confira "Versão 1, em vigor desde 21/06/2026".
- **No dia da virada:** toda conta que já existe vê o pedido na primeira entrada. É o esperado: ninguém tem aceite gravado.
- **Versão 2:** só a dona publica, com o texto aprovado pelo advogado. Depois de publicada, não dá para apagar nem corrigir.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003477-desfaz-telas-dos-termos.sql`. Os aceites gravados ficam.

### 1.190 Prazo para aceitar os termos (migração 003533)

Trinta dias sem o aceite da dona, numa versão com a cláusula da contestação de cartão, param só a venda online do estabelecimento. O cliente
continua marcando e paga no local. Estorno, contestação, cobrança de falta, comanda, exportação e exclusão da conta não mudam. Com a versão 1,
que não tem a cláusula, ninguém tem prazo e nada para.

- **Número aposentado:** a migração 20261124003450 estava reservada para este item e NÃO deve ser criada. A 003477, de número maior, recria
  `brizu_meus_termos` e apagaria o prazo sem nenhum aviso.
- **Ordem:** depois das 003449, 003477 e 003433. A migração ANTES do app: sem ela, o servidor não abre cobrança nova (responde "tente de novo").
- **Antes de lançar:** o passo 0d do `pre-voo-migracoes.sql` acusa BLOQUEADOR até a dona aprovar, com o advogado, o texto da versão 1 e a
  cláusula da contestação.
- **Depois da migração:** o passo 190 do `pos-voo-migracoes.sql` responde `ok`.
- **Quem conta os 30 dias:** da versão entrar em vigor, do estabelecimento novo ou da dona nova, o que vier por último. Outra versão com a
  cláusula, antes do aceite, não recomeça o prazo.
- **E-mails:** um 7 dias antes e um no dia, só para quem vende online. Saem pela mesma rotina dos avisos de conta (`outbox-process`).
- **Se uma dona reclamar que a venda parou:** ela entra, aceita os termos na faixa do alto da tela, e a venda volta na hora. A plataforma vê
  quem falta em `/platform/termos`. Ninguém aceita no lugar dela.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003533-desfaz-prazo-dos-termos.sql`. Os aceites ficam.

### 1.220 Aparelho a confirmar (migração 003479)

Quem herda o número de uma conta só de WhatsApp entra nela, marca horário e não vê nada do que existia antes. A pessoa certa, no aparelho dela,
não percebe mudança.

- **Ordem:** depois das 003336, 003434 e 003447, na mesma janela do app.
- **Depois da migração:** o passo 220 do `pos-voo-migracoes.sql` responde `ok`.
- **No dia da virada:** quem já está com a sessão aberta continua vendo tudo. Quem saiu da conta e entra de novo só pelo WhatsApp passa a ser
  aparelho a confirmar.
- **Voltar atrás:** `docs/deploy/rollback/20261124003479-desfaz-aparelho-a-confirmar.sql`, antes do rollback da 003447. Ele devolve a quem herdou um
  número a visão da conta inteira.

### 1.238 Leituras do aparelho a confirmar (migração 003496)

Fecha o que a 003479 deixava aberto em aparelho a confirmar: nome e foto da conta, estabelecimentos, comprovantes, recibos, consentimentos, avaliações e
conversas com a Sofia. "Baixar meus dados" entrega só o que foi criado depois da entrada.

- **Ordem:** na mesma janela da 003479 e da 003497. A migração ANTES do app.
- **Depois da migração:** o passo 238 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003496-desfaz-leituras-do-aparelho-a-confirmar.sql`.

### 1.239 Confirmar o aparelho (migração 003497)

Dá saída a quem está num aparelho a confirmar: "Fui eu" no aparelho antigo, ou o código que a pessoa mostra e a gerência digita na ficha. O mesmo
código passa a ficha de quem perdeu o chip para a conta nova. Até lá, o aparelho não exclui a conta nem troca o telefone dela.

- **Ordem:** na mesma janela da 003479 e da 003496. As três migrações ANTES do app.
- **Depois da migração:** o passo 239 do `pos-voo-migracoes.sql` responde `ok`.
- **Limite aceito:** quem está com o número conversa com a Sofia e com o link do lembrete como a pessoa de antes: ouve o horário marcado e pode
  cancelar ou remarcar. A agenda mostra que veio do WhatsApp ou do link. Horário com sinal pago pela internet é recusado nos dois caminhos.
- **Suporte:** quem diz que não vê os horários antigos mostra o código do Perfil no estabelecimento. A equipe do Brizu não abre a conta por mensagem.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003497-desfaz-confirmar-o-aparelho.sql`.

### 1.251 O endereço segue o número (migração 003513)

A conta só de WhatsApp guarda o número num endereço interno, e a troca de telefone deixava o antigo lá. Quem recebesse esse número entrava na
conta, e o telefone dela voltava para o antigo. Agora o endereço muda junto com o telefone.

- **Ordem:** depois da 003497, e ANTES do app: a troca de telefone chama a função nova. Migrações e app sobem na MESMA janela, sem parar no
  meio: até o app novo subir, conta só de WhatsApp não consegue trocar o telefone.
- **Antes da migração:** a consulta 251 do `pre-voo-migracoes.sql` conta as contas a consertar, sem mostrar números.
- **Depois da migração:** o passo 251 do `pos-voo-migracoes.sql` responde `ok`.
- **O que a pessoa nota:** entra pelo WhatsApp com o número novo. Os aparelhos que ela não confirmou saem da conta na troca.
- **Limites:** conta em que alguém já entrou com o número antigo ANTES da migração não aparece na contagem, porque a entrada devolvia o telefone.
  Ela volta pelo suporte. E se o número novo já é de outra conta de WhatsApp, a troca não acontece, com a mesma frase de sempre. Se a outra
  conta é da própria pessoa, ela entra nela e a exclui, ou põe e-mail nesta.
- **Entre as migrações e o app novo:** no app de antes, entrar, marcar e o resto não dependem desta migração. Muda só trocar o telefone:
  conta com e-mail continua trocando; conta só de WhatsApp é recusada até o app novo subir, porque a 003497 exige uma liberação que o app de
  antes não pede, e a pessoa lê "Não conseguimos enviar o SMS agora"; número que já é de outra conta de WhatsApp também é recusado, e ao
  confirmar o código ela lê "Não conseguimos confirmar agora". Nos três casos a conta fica como estava ou com o número novo, nunca no meio.
- **Suporte, duas pessoas querem trocar os números entre si:** as duas trocas são recusadas, porque cada número ainda é da outra conta. Uma
  delas troca primeiro para um terceiro número que seja dela. Aí a outra troca para o número que ficou livre, e a primeira, para o da outra. Sem
  terceiro número, uma põe e-mail na conta pelo Perfil, para não ficar sem entrada, e as duas falam com a equipe do Brizu.
- **Suporte, "Não foi possível usar este número":** a frase é a mesma para número de outra conta e número inválido. Peça para conferir o
  número antes de procurar outra causa. "Muitas tentativas; tente de novo mais tarde." é o limite de uma hora: 10 perguntas na mesma conta
  ou 200 na mesma internet.
- **Conferir no servidor:** o app precisa receber o endereço de internet de cada pessoa (`TRUSTED_IP_HEADER` ou `x-forwarded-for`, escrito pelo
  proxy). Sem isso, só o limite por conta vale, e o log mostra uma vez "o proxy não informa o endereço de internet".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003513-desfaz-endereco-segue-o-numero.sql`, antes do da 003497.

### 1.278 Segundo fator só de quem provou a conta (migração 003538)

O Auth deixava qualquer sessão cadastrar um autenticador. Quem herdasse o número de uma conta só de WhatsApp ligava o dele, e a pessoa
ficava trancada para fora. Agora o banco recusa o fator, a chave de acesso e o código por e-mail em conta sem e-mail verdadeiro
confirmado, e em conta cujo e-mail foi posto por um aparelho que ninguém confirmou.

- **Ordem:** depois da 003513, e ANTES do app: as telas da entrada e do perfil chamam as funções novas. Na mesma janela.
- **Antes da migração:** a consulta 278 do `pre-voo-migracoes.sql` conta as contas que serão destrancadas.
- **Depois da migração:** o passo 278 do `pos-voo-migracoes.sql` responde `ok`.
- **O que a migração tira:** segundo fator em conta sem e-mail verdadeiro, e em conta cujo e-mail veio de aparelho a confirmar (menos o
  conferido num aparelho confirmado). A sessão da pessoa fica aberta; as que ninguém confirmou caem.
- **E-mail posto num aparelho confirmado:** as sessões que ninguém confirmou caem na hora. Sem isso, elas trocariam a senha nova.
- **Suporte, cliente que perdeu o aplicativo e os códigos:** na entrada, "Perdi o aplicativo e os códigos". Confirma o e-mail, espera 7
  dias e confirma de novo. O pedido vai por e-mail e aparece no alto de toda tela de quem está dentro, que pode cancelar. Quem trabalha
  num estabelecimento usa a recuperação de conta (1.185), com conferência. Cliente que também perdeu o e-mail não tem saída pela tela.
- **Aparelho a confirmar não põe mais e-mail na conta.** Antes, sem sinal da pessoa por 90 dias, ele esperava 7 e punha. Quem perdeu o
  aparelho antigo confirma cada cadastro no estabelecimento, e a conta fica sem e-mail: suporte.
- **Durante a espera de 7 dias** a conta não troca de e-mail, senha nem telefone, e não é excluída. Pedido, cancelamento e conclusão
  avisam por e-mail, no aparelho e por WhatsApp. A auditoria da plataforma mostra quem cancelou sem provar o e-mail
  (`conta.saida_do_fator_cancelada`, `provou_email` falso): vale conferir com a pessoa.
- **Resgate de conta:** não há mais limite por conta informada. A tela junta os pedidos da mesma conta e marca "Muitos pedidos".
- **Exclusão pedida ao estabelecimento:** aparelho a confirmar não pede. Se o aparelho que pediu perdeu a confirmação, a gestão recebe
  "Nada foi apagado" e confere com o cliente.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003538-desfaz-fator-so-de-quem-provou.sql`, depois do da
  003552 e antes do da 003513.

### 1.289 A saída sem o aplicativo não se cancela para sempre (migração 003552)

Quem tinha ligado um aplicativo na conta alheia há mais de 30 dias cancelava, sem código, todo pedido da pessoa. Agora só o primeiro
cancelamento dispensa o código do e-mail.

- **Ordem:** depois da 003538. O app funciona antes e depois.
- **Depois da migração:** o passo 289 do `pos-voo-migracoes.sql` responde `ok`.
- **Suporte, quem diz que não consegue cancelar:** o código chega ao e-mail da conta. Quem não lê esse e-mail não deve cancelar.
- **ACL do corte:** não muda.
- **Voltar atrás:** `docs/deploy/rollback/20261124003552-desfaz-cancelar-saida-prova-email.sql`, antes do da 003538.

### 1.286 Começar uma conta nova num número que já tinha conta (migração 003565)

Quem recebia um número que já tinha conta só de WhatsApp entrava nela e não tinha saída: não confirmava o aparelho e não começava outra.
Agora, no Perfil, um código novo do WhatsApp tira o número da conta antiga e abre uma vazia.

- **Ordem:** depois da 003552. Primeiro a migração, depois o app: a tela chama a função nova.
- **Depois da migração:** o passo 286 do `pos-voo-migracoes.sql` responde `ok`.
- **O que vai junto:** o que a pessoa fez naquele aparelho, com o pagamento, se nenhum outro usou a conta desde então. Com outro em uso, nada vai:
  o horário não guarda o aparelho, e a tela avisa antes.
- **A conta antiga:** fica inteira, nos aparelhos em que está aberta, com o aviso para pôr e-mail e senha. Sem aparelho aberto, ninguém entra
  nela: nada é apagado, e o prazo de guarda depende do advogado.
- **No estabelecimento:** a ficha antiga e a nova aparecem em "Possíveis duplicadas" ("Telefone trocado que já era de outra ficha"). São pessoas
  diferentes. A gestão corrige o telefone da antiga; até lá, nenhuma mensagem automática vai a esse número ali.
- **Se naquele número houver também a ficha de outra pessoa:** o horário entra numa ficha a conferir (item 1.150), e a gestão decide.
- **Número bloqueado (item 1.176):** começar outra conta não tira o bloqueio, porque a própria pessoa bloqueada faria isso. Quem recebeu o número
  fala com o estabelecimento, e corrigir o telefone da ficha antiga o libera.
- **Suporte, "este número já trocou de conta duas vezes":** o limite é de duas trocas em 30 dias por número.
- **ACL do corte:** muda. O arquivo `scripts/cutover/reconciliar-acl-funcoes.sql` já saiu regerado.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003565-desfaz-comecar-conta-nova.sql`, antes do da 003552. O arquivo se recusa
  quando alguém já começou uma conta nova por aqui: aí basta voltar o app, porque sem a tela ninguém chama a função.

### 1.91 Comprovante só para quem pagou, devolução em andamento e todos os pagamentos (migração 003272, provisória)

A 003270 deixava a conta ligada à ficha ler o comprovante; com número reciclado, telefone trocado pela equipe ou
convidado usando a ficha de outra pessoa, alguém lia um pagamento que não fez. Agora, na conta, só quem fez o
agendamento logada (`appointments.agendado_por`) lê; um gatilho preenche esse campo quando a pessoa logada cria na
própria ficha. Estorno pendente sai como "Devolução em andamento"; todos os pagamentos aparecem.

- **Ordem:** a migração JUNTO do app novo (o formato da resposta mudou).
- **Antes do push:** nada a conferir. Atendimentos antigos sem `agendado_por` não mostram comprovante na conta
  (pede-se ao estabelecimento).
- **Voltar atrás:** `docs/deploy/rollback/20261124003272-desfaz-comprovante-so-de-quem-pagou.sql` (volte o app antes).

### 1.99 Comprovante emitido pela equipe (vai na migração 003272)

Na Agenda e em Comandas, "Comprovante" abre o mesmo documento do cliente, para imprimir ou compartilhar.
Quem vê é decidido no banco (`brizu_comprovante_pela_equipe`): dona, sócia (papel owner), gerência e recepção do
estabelecimento; profissional não. Só pagamento pela internet; dinheiro e maquininha não geram comprovante.

- **Ordem:** a migração JUNTO do app novo.
- **Antes do push:** nada a conferir.
- **Voltar atrás:** a mesma reversão da 1.91 (volte o app antes).

### 1.94 Comprovante por e-mail (migração 003273, provisória)

Pagamento confirmado e estorno confirmado enviam o comprovante a quem pagou (conta que agendou logada; senão o
e-mail digitado no pagamento). Só vale para o que acontecer depois da migração: nada antigo é disparado. Envia
pela rotina `cobranca-cliente-varredura` (a cada minuto).

- **Ordem:** a 003273 antes da 003275 e junto do app novo.
- **Antes do push:** `EMAIL_FROM` e `RESEND_API_KEY` configurados (sem eles a fila espera até 3 dias e desiste).
- **Voltar atrás:** `docs/deploy/rollback/20261124003273-desfaz-comprovante-por-email.sql` (volte o app antes; se a
  003275 estiver aplicada, desfaça-a primeiro).

### 1.96 Telefone do estabelecimento fora das listas públicas (migração 003352, R64)

Com a chave pública, que está em qualquer página, dava para copiar de uma vez o telefone de todos os estabelecimentos por
`barber_catalog_profiles_scoped` e `marketplace_shops`. As duas visões passam a trazer `phone` sempre nulo. O número sai um
por vez, só para estabelecimento reivindicado e visível, pela função `brizu_telefone_da_vitrine`, que só o servidor chama,
com limite de 120 pedidos por IP a cada 5 minutos. A página do estabelecimento, o agendamento e o "Avisar que vou atrasar"
do cliente seguem mostrando o telefone.

- **Ordem:** o app antes ou junto. Só um dos dois no ar não derruba nada: o telefone some das páginas até o outro subir.
- **Depois da migração:** o passo 96 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (função nova); o `reconciliar-acl-funcoes.sql` deste commit já a traz.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003352-desfaz-telefone-fora-das-listas.sql`, que
  REABRE a lista de telefones.

### 1.114 O arquivo enviado é o do pedido gravado (migração 003353, R64)

O consumidor da fila já conferia o texto e a legenda com a mensagem gravada. Agora confere também o nome e o tipo do
arquivo, com `whatsapp_media_pedidos`: evento trocado não sai. O Atendimento diz que a mensagem não saiu e pede para
conferir e enviar de novo; o motivo técnico fica na fila. O mesmo acontece se a conta de quem enviou for excluída antes da entrega.
Resposta só com espaços ou tabulação também termina na primeira tentativa. Áudio vai sem nome nem tipo, e não muda.

- **Antes:** o passo 114 do `pre-voo-migracoes.sql` não deve trazer linhas.
- **Ordem:** a migração ANTES do app. Com o app novo sem ela, imagem, vídeo e documento do Atendimento não saem.
- **Depois da migração:** o passo 114 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** não muda (nenhuma função nova).
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003353-desfaz-servidor-confere-arquivo-da-midia.sql`. Nenhum dado se perde.

### 1.115 Contestação de pagamento registrada e avisada (migração 003310)

O cliente pode contestar no banco um pagamento online. Até aqui o Brizu não tratava esse aviso da Stripe. Agora o
pagamento fica "contestado", "Estornar" e "Ficar com o valor" travam até o banco decidir, e a dona e a sócia veem em
"Hoje" o valor, o prazo das provas e o resultado. O Financeiro não muda: o repasse continua com o estabelecimento
até ser revertido (003396). Pelo mesmo motivo, a comanda passa a descontar o pagamento contestado.

- **Na Stripe, ANTES de cobrar cliente real:** ligue no webhook da PLATAFORMA os cinco eventos `charge.dispute.*`
  (`docs/deploy/cobranca-cliente-final.md`, seção 3). Sem eles, só a busca da varredura acha a contestação, em até 1 hora.
- **Não ligue** o Workflow pronto da Stripe que reverte o repasse sozinho: ele tiraria o dinheiro do estabelecimento sem o
  Brizu saber.
- **Quem responde ao banco é a plataforma**, pelo painel da Stripe. O alerta interno sai em `payment_provider_events`
  (`stripe_cliente_alerta`, motivos `contestacao_consulta`, `contestacao_aberta` e `contestacao_perdida`).
- **Antes:** o passo 115 do pré-voo deve dar zero. Exige a 003156.
- **Ordem:** a migração ANTES do app novo. O app antigo segue funcionando com ela.
- **ACL do corte:** já regerada; entram `brizu_registrar_contestacao`, `brizu_contestacoes_a_conferir` e
  `brizu_contestacoes_da_loja`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003310-desfaz-contestacao-registrada.sql`. O
  registro das contestações se perde (na Stripe continua), e os pagamentos contestados voltam a aparecer como pagos.

### 1.153 Estorno feito no painel da Stripe entra no Financeiro (migração 003311)

O estorno feito fora do app virava só alerta: o pagamento seguia como pago. Agora ele é registrado com dois valores: o
que o cliente recebeu e quanto do repasse saiu do estabelecimento. No painel, a Stripe não reverte o repasse se ninguém
marcar; nesse caso o Brizu cobre, e o Financeiro do estabelecimento não muda. Uma devolução que sai e depois FALHA
deixa o valor com a plataforma: o Financeiro mostra "Repasse a refazer", "Estornar" e "Cancelar e devolver" esperam, e
sai o alerta interno `estorno_falhou_repasse_a_refazer` (ou `estorno_do_painel_falhou`). Pagamento que chega depois da
falta vira valor retido pela varredura.

- **Antes:** o passo 153 do pré-voo deve dar zero nos dois. Exige a 003310.
- **Ordem:** a migração ANTES do app novo. **Sobe junto com a 003396**, que manda o valor de volta ao estabelecimento.
- **Provar na conta de TESTE da Stripe, antes de cobrar cliente real.** O que segue foi lido na documentação e ainda é
  HIPÓTESE:
  - estorno pelo painel sem marcar a reversão do repasse: `transfer_reversal` vem vazio, e o Financeiro não muda;
  - estorno pelo painel com a reversão marcada, inteira e parcial: sai do Financeiro só o valor revertido;
  - devolução que falha depois de sair, no cartão e no Pix: o valor volta ao saldo da PLATAFORMA, e o repasse revertido
    não volta sozinho. Use os cartões de teste de estorno que falha da Stripe;
  - a mesma falha avisada duas vezes: uma linha no Financeiro e um alerta.
- **Não reverta um repasse à mão na Stripe sem fazer estorno**, nem depois de o estorno confirmar. A reversão sozinha não
  é lida pelo app. Se a de um estorno já confirmado mudar, sai só o alerta `estorno_do_painel_refund_transfer_mismatch`.
- **ACL do corte:** já regerada; entram `brizu_registrar_estorno_do_painel` e `brizu_reter_pagamento_tardio`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003311-desfaz-estorno-no-painel.sql`. O que foi
  registrado fica. Anote os ids que ele avisar: são os repasses a refazer à mão. Não devolva pelo painel até reaplicar.

### 1.126 Contestação perdida sai do repasse, e o repasse volta quando é do estabelecimento (migração 003396)

Decisão da dona (26/12): o prejuízo da contestação perdida é do estabelecimento, só em venda feita depois de ele aceitar os
termos com a cláusula. Perdida, a varredura tira o repasse uma vez, devolve a taxa do Brizu e lança a despesa "Contestação
perdida". Se o banco mudar a decisão, o valor volta uma vez. A mesma rotina manda de volta o repasse de uma devolução que
saiu e falhou. A conversa do WhatsApp do cliente fica guardada enquanto a contestação está aberta. A plataforma acompanha
tudo em **Contestações** (`/platform/contestacoes`).

**Nasce com as duas chaves DESLIGADAS.** Desligadas, o prejuízo continua com o Brizu e nenhum repasse se move.

- **Antes:** o passo 126 do pré-voo. Exige a 003311 e a 003367.
- **Ordem:** a migração ANTES do app novo, na mesma subida da 003310 e da 003311.
- **Provar na conta de TESTE da Stripe, antes de ligar qualquer chave.** O que segue foi lido na documentação e ainda é
  HIPÓTESE:
  - contestação perdida: a reversão do repasse com `refund_application_fee` tira o líquido e devolve a taxa na proporção;
  - reversão sem saldo na conta do estabelecimento: recusa ou deixa a conta negativa? A tela trata os dois casos;
  - perdida que vira ganha: o valor volta à plataforma, e o novo repasse chega ao estabelecimento uma vez;
  - devolução que saiu e falhou: o valor fica com a plataforma, e o novo repasse chega ao estabelecimento uma vez;
  - estorno pelo painel com a reversão marcada e SEM devolver a taxa, que depois falha: o estabelecimento tinha perdido o valor
    cheio, e é o cheio que o novo repasse devolve;
  - depois de um repasse refeito, "Estornar" de novo no mesmo pagamento: a Stripe pode recusar, porque o repasse novo não
    pertence à cobrança original. Se recusar, a devolução é feita pela plataforma e o caso volta para o responsável.
- **BLOQUEIA as duas chaves: conta do estabelecimento desligada da Stripe.** Na conta de TESTE, desligue a conta conectada
  depois de uma venda e perca a contestação dela; repita com um repasse a refazer. Anote onde o valor ficou, o que a Stripe
  respondeu e o que a tela Contestações mostrou. Hoje isso só foi lido na documentação. Sem essa prova feita e anotada aqui,
  NÃO ligue nenhuma das duas chaves abaixo.
- **Ligar a regra da contestação** só com os termos aprovados pela dona e o aceite no ar. Troque N pela versão que traz a
  cláusula. Vale para contestação perdida daí em diante, em venda que já tinha aquela versão aceita:

  ```sql
  update private.brizu_regra_da_contestacao set ligada = true, versao_dos_termos = N, ligada_em = now();
  ```

- **Ligar o repasse da devolução que falhou**, depois da prova na conta de teste. Os repasses a refazer que já existem entram
  na fila na hora:

  ```sql
  update private.brizu_regra_da_contestacao set refazer_ligado = true;
  ```

- **Não ligue** o Workflow pronto da Stripe que reverte o repasse sozinho, nem `debit_negative_balances`: o valor sairia duas
  vezes, ou da conta bancária do estabelecimento sem ele saber.
- **Alertas internos** (`payment_provider_events`, `stripe_cliente_alerta`): `contestacao_prazo_proximo`, quando faltam 3 dias e
  nenhuma prova foi enviada, e os do repasse que a Stripe recusou. O que pede uma pessoa vem marcado na tela.
- **ACL do corte:** regerada; entram as funções `brizu_repasse*`, `brizu_saldo*`, `brizu_gravar_saldo`,
  `brizu_anotar_contestacao`, `brizu_segurar_conversas_contestadas` e `brizu_plataforma_contestacoes`.
- **Desligar sem desfazer:** `ligada = false, refazer_ligado = false`. O que está na fila espera, sem se perder.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003396-desfaz-contestacao-perdida.sql`, antes do da 003311. Os movimentos já feitos ficam gravados de propósito: sem eles, reaplicar poderia mover o mesmo valor outra vez.
  Desfeita, a comanda volta a contar o valor que saiu; o arquivo avisa os pagamentos.

### 1.106 Ficha herdada: quem liga só pelo telefone não recebe o que é anterior (migração 003276)

No "Baixar meus dados", conta ligada à ficha só pelo telefone recebe apenas o que é posterior à ligação (e o que
ela mesma pagou), mais um aviso por estabelecimento. Dona, sócia ou gerência confirma na ficha do cliente,
depois de conferir pessoalmente ou por documento; a confirmação é registrada na auditoria e pode ser desfeita.
Fichas já ligadas só por telefone começam restritas. As telas de agendamento, pacote e pontos vêm na 003278.
Para voltar: `docs/deploy/rollback/20261124003276-desfaz-ficha-herdada.sql`.

### 1.116 Dado pessoal vencido sai sozinho (migração 003382, R64)

A rotina `brizu-descarte-do-que-venceu` apaga de hora em hora: códigos de entrada e desafios de passkey 1 hora depois de
vencer, aparelhos inativos, registros de erro com 90 dias e o telefone antigo guardado para desfazer a 002880, com 30
dias. Sair da conta apaga o aparelho. Excluir a conta ou anonimizar a ficha troca o nome da avaliação por "Cliente".

- **Ordem:** a migração ANTES do app novo (a tela "Apagar da newsletter" chama a função dela).
- **Antes do push:** o passo 116 do pré-voo conta o que vai sair. Não bloqueia, mas não volta: confira a contagem.
- **Depois:** o passo 116b do pós-voo na hora; o 116, só 2 horas depois. A trava das rotinas (etapa 6) cobra o
  agendamento.
- **Se der diferente:** `select private.brizu_agendar_descarte_do_que_venceu();` tem de devolver true, e
  `select private.brizu_descartar_vencidos();` mostra o que saiu e o que falhou.
- **ACL do corte:** muda (uma rotina pública nova, só `service_role`). Regere na Etapa 4.
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003382-desfaz-descarte-do-que-venceu.sql`. O que
  foi apagado não volta. ATENÇÃO: 30 dias depois do deploy, desfazer a 002880 não devolve mais o telefone antigo.
- **Newsletter:** o e-mail fica até a pessoa sair, sem prazo automático (decisão da dona, 26/12/2026). O Brizu ainda não
  envia newsletter; hoje se sai pedindo, e a plataforma apaga em Pedidos LGPD.

### 1.117 "Baixar meus dados" com faltas, comandas, cupons e mais cinco seções (migração 003383)

O arquivo passa a trazer faltas, comandas com os itens, cupons, prêmios resgatados, indicações, interesses pela
vitrine, campanhas recebidas e comprovantes por e-mail. Vale o corte da 003276: quem ligou a conta só pelo telefone
recebe apenas o que é posterior à ligação. Anotação da equipe, a outra pessoa de uma indicação e dados técnicos não
saem, e o arquivo diz isso com o motivo e a quem pedir.

- **Ordem:** depois da 003276, que cria o corte. Não depende do app novo.
- **Conferir:** passo 117 do pós-voo.
- **Voltar atrás:** `docs/deploy/rollback/20261124003383-desfaz-exportacao-oito-fontes.sql`. Reabre a falha: o
  arquivo volta a sair sem essas seções e sem avisar. Nenhum dado é apagado.

### 1.118 A tabela de pedidos de demonstração sai (migração 003384, R64)

`demo_requests` guardava nome, telefone e e-mail, e nada no app a lê ou grava.

- **Ordem:** depois da 003371, que fecha o acesso pela API. Tanto faz antes ou depois do app novo.
- **Antes do push:** o passo 118 do pré-voo tem de dizer "APROVADO". Se disser "REPROVADO", há pedido de alguém na
  tabela: PARE, mostre à dona pelo painel do Supabase e só siga quando ela disser o que fazer com as linhas. A migração
  também para, sem apagar nada.
- **Depois:** o passo 118 do pós-voo tem de dar "ok".
- **ACL do corte:** não muda (nenhuma função).
- **Voltar atrás:** `docs/deploy/rollback/20261124003384-recria-pedidos-de-demonstracao.sql` recria a tabela vazia, sem
  acesso pela API. Rode antes do rollback da 003371, que devolve as políticas dela.

### 1.127 Avisos e cópias sem dado do cliente (migração 003361, parte 1, R64-C)

O aviso "pediu atendente" guardava telefone, nome e o texto da mensagem, sem prazo. Agora guarda só a referência à conversa. A
migração também LIMPA o que já estava gravado em avisos, registros do WhatsApp (`whatsapp_message_logs`) e fila da Sofia, e a
fila encerrada deixa de guardar o texto da confirmação. A rotina de limpeza da plataforma passa a apagar
`whatsapp_message_logs` com mais de 30 dias (não tinha prazo).

- **Antes do push:** nada a conferir. **O texto apagado não volta.** A limpeza reescreve registros e fila numa transação só:
  rodar com o app parado (como as demais migrações da janela).
- **Depois da migração:** o passo 127 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003361-desfaz-avisos-sem-dado-pessoal.sql` volta o gatilho antigo e REABRE a
  cópia do dado no aviso; não recupera o que foi apagado.

### 1.128 Conversas do WhatsApp por 12 meses, contados de cada mensagem (migração 003367, R64-C)

A rotina diária de limpeza passa a apagar cada mensagem 12 meses depois de enviada ou recebida, o arquivo dela e o aviso antigo;
a conversa sem mensagem fica só com o telefone. `whatsapp_conversations.segurar_ate` segura uma conversa até a data indicada (quem preenche é a 003310).

- **Ordem:** a migração antes do app (o app chama a função nova).
- **Antes (obrigatório):** passo 128 do `pre-voo-migracoes.sql` e guarde o resultado: mensagens, conversas e arquivos que a
  primeira rodada alcança, por estabelecimento. Confira o backup da 0.5 (recente e restaurável) ANTES de aplicar.
- **Atenção:** na primeira rodada some TODO o histórico com mais de 12 meses, inclusive o que veio do corte. Não volta.
- **Se a limpeza avisar "arquivo sem rastro"** (aviso da plataforma e log): a mensagem saiu e o arquivo não foi identificado;
  o aviso traz a contagem e até 20 ids de mensagem.
- **Depois da migração:** o passo 128 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003367-desfaz-doze-meses-por-mensagem.sql` para o apagamento; o que saiu não volta.

### 1.129 WhatsApp de contato nas telas do cliente (migração 003376, R62)

O link do horário e "Próximos agendamentos" passam a abrir a conversa no WhatsApp de contato do estabelecimento e, sem
ele, no telefone. "Próximos agendamentos" mostra também o endereço de estabelecimento fora da vitrine, só para quem tem
horário marcado e não encerrado.

- **Ordem:** antes do app novo, que chama `brizu_contato_das_minhas_lojas`. O app antigo segue funcionando com ela.
- **Depois:** o passo 129 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (uma função nova, para `authenticated` e `service_role`).
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003376-desfaz-whatsapp-do-estabelecimento.sql`.
  Nada de dado muda.

### 1.130 Anonimizar alcança o que fica fora da ficha (migração 003368, R64-C)

A anonimização passa a trocar o nome nas avaliações por "Cliente", tirar e-mail e conteúdo dos avisos de avaliação, soltar o
"agendado por" do próprio titular, apagar os motivos das faltas dele e a ligação da ficha com a conta.

- **Ordem:** qualquer (mesma assinatura da função).
- **Depois da migração:** o passo 130 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003368-desfaz-anonimizar-fora-da-ficha.sql`; o que foi anonimizado não volta.

### 1.139 Ficha do estabelecimento para o suporte (migração 003401, R64)

Em Empresas, o menu da linha ganha "Abrir a ficha": plano e cobrança, mensalidades, limite, última atividade, envios que falharam e pedidos
sobre dados pessoais abertos, numa tela só. Não mostra clientes, conversas, saúde nem valores de venda. Só quem é da plataforma, com segundo
fator. A abertura pede motivo, é registrada antes da leitura e vale 30 minutos. Quem é responsável pelo estabelecimento vê a data e o motivo
em "Acessos do suporte" e em "Baixar meus dados".

- **Ordem:** antes do app novo, que chama as funções. Sobe no mesmo lote da 003453.
- **Depois da migração:** o passo 139 do `pos-voo-migracoes.sql` responde `ok`.
- **Teste:** abra a ficha de um estabelecimento de teste e confira, na conta de quem é responsável, a data e o motivo.
- **Limites:** as mensalidades vêm da leitura que a tela de cobrança já faz, sem depender da abertura. O WhatsApp mostra a situação gravada, com
  a data, sem perguntar ao provedor. Erros do sistema e pedidos de ajuda ainda não aparecem aqui.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003401-desfaz-ficha-do-suporte.sql`. O registro das aberturas continua na
  auditoria.

### 1.142 Cliente só ganha ficha pelo servidor (migração 003404, R64)

Sai a política que deixava uma conta logada criar a própria ficha direto pela API. O caminho já estava barrado por um gatilho e
uma trava da 002250; sem a política, continua fechado mesmo que uma mudança futura mexa neles. Nada muda para cliente, equipe
ou Sofia.

- **Ordem:** qualquer (o app não usa a política).
- **Depois da migração:** o passo 142 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003404-desfaz-ficha-so-pelo-servidor.sql`.

### 1.133 Cópias da mensagem e "apagar para todos" (migração 003369, R64-C)

O telefone e o texto saem das filas de envio quando o envio conclui (falha definitiva: 7 dias), e a mensagem apagada
para todos no WhatsApp perde o texto e o arquivo também aqui.

- **Antes:** rode o passo 133 do `pre-voo-migracoes.sql` e guarde a contagem. O que sair não volta.
- **Ordem:** migração antes do código.
- **Depois do código:** em cada estabelecimento com WhatsApp já conectado, a dona abre a tela do WhatsApp e toca em
  "Status": o webhook é regravado com o aviso de mensagem apagada. Sem isso, o "apagar para todos" não chega.
- **Depois da migração:** o passo 133 do `pos-voo-migracoes.sql` responde `ok`.
- **Aviso antes da mensagem:** se o apagamento chega antes de a mensagem ser gravada (áudio ainda sendo transcrito,
  entrega repetida), o lugar dela fica guardado como apagada e o texto não entra depois.
- **Motor:** não defina `WEBHOOK_RETRY_*` na Evolution. O padrão dela (10 tentativas, uns 20 minutos, e 503 repete) é o
  que apaga a mensagem cujo aviso chegou antes dela sem o número.
- **Limite:** o que foi entregue à IA antes do apagamento não tem como ser recolhido.

#### Restaurar um backup sem trazer de volta o que foi apagado

Não se apaga linha dentro de backup: ele expira sozinho. Prazo do Supabase (conferido em 26/12/2026 na documentação;
confira o plano contratado): backups diários ficam 7 dias no Pro, 14 no Team, até 30 no Enterprise; a restauração para um
ponto no tempo guarda 7, 14 ou 28 dias, conforme o contratado. Arquivos apagados do Storage não voltam com o backup.

A lista cobre: conta excluída (com as chaves de acesso, sessões e perfil), ficha anonimizada (com a conversa
dela), mensagem apagada para todos e o prazo de 12 meses. **Ela não fica guardada em lugar nenhum sozinha:** o
banco volta no tempo, então salve a saída num arquivo fora do banco antes de restaurar. A tela de exclusão não
promete prazo para os backups; a cópia excluída sai deles quando expiram, no prazo acima. Os identificadores
da lista ainda apontam para pessoas: guarde o arquivo com acesso só de quem restaura. Conta apagada direto no
painel do Supabase não entra na lista: exclua sempre pelo app ou por `/platform/exclusoes`.

**Se uma conta for apagada direto no painel do Supabase** (só em emergência), registre no mesmo dia, no editor
SQL, com o identificador da conta (aparece no painel antes de apagar; sem nome nem e-mail):

```sql
insert into public.account_deletion_requests (user_id, tipo, status, completed_at)
values ('<identificador da conta>', 'imediata', 'concluida', now());
```

Se precisar restaurar, **nesta ordem**:

1. Tire o app do ar (ninguém usa, nenhuma rotina roda) e anote a hora do ponto de volta.
2. No banco **atual**, antes de restaurar, guarde a saída (só identificadores):
   `select private.brizu_exportar_apagamentos('<hora do ponto de volta>');`
3. Restaure.
4. No banco restaurado, com o app ainda fora do ar:
   `select private.brizu_reaplicar_apagamentos('<saída do passo 2>'::jsonb);`
5. **O sistema não abre ao público com falha pendente.** Só volte o app se `falhas` vier vazio (`[]`). Quem
   resolve é o administrador da plataforma; depois repita o passo 4. Na conta, o motivo diz o que a cópia
   antiga ainda tinha: `loja` (transfira ou encerre o estabelecimento), `assinatura` (cancele no Stripe e
   confira o status no banco), `concessao` (retire a concessão de plano feita por essa conta). O pedido fica
   na tela `/platform/exclusoes`. Na ficha, o motivo é o erro do banco; `pedido_de_outra_ficha` quer dizer que o
   número do pedido, na cópia, é de outra ficha: nada foi apagado, e a ficha da lista se apaga pela tela do cliente.
6. **Confira a soma**, separada. Contas: `contas` + `puladas.contas.ja_apagada` +
   `puladas.contas.nao_existe_neste_backup` + as falhas com `user_id` = itens de `contas` na lista. Fichas: `fichas` +
   `puladas.fichas.*` + as falhas com `client_id` = itens de `fichas`. "Não existe neste backup" é o
   que foi criado depois do ponto de volta.

**Sem o banco atual** (perda total) não há como saber o que foi apagado depois do ponto de volta: avise a dona, porque a
obrigação com o titular continua. O prazo de 12 meses se reaplica sozinho.

### 1.178 Fotos sem localização nem aparelho (migração 003438)

Foto pequena era guardada como saiu do celular, com o lugar onde foi tirada dentro do arquivo. Na galeria, no logotipo e na
capa, qualquer pessoa podia ler: para quem atende em casa, era o endereço. Agora o servidor corta esses dados de toda
foto antes de guardar, e a migração impede o envio direto ao Storage, que passaria por fora.

- **Ordem:** app novo e migração sobem juntos, na janela com o app parado. Se só a migração entrar, o app antigo não
  consegue mais enviar foto e a frase dele engana: Galeria e Configurações dizem "Você não tem permissão para fazer isso
  nesta loja."; o assistente diz "Envie uma foto JPEG, PNG ou WebP de até 10 MB.".
- **Abas antigas:** quem estiver com o painel aberto desde antes vê essas mesmas frases até recarregar a página.
- **Depois da migração:** o passo 178 do `pos-voo-migracoes.sql` responde `ok`.
- **Fotos que já existem, uma vez só, depois da migração:** com `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` no ambiente e um
  backup recente do Storage, rode `node scripts/cutover/limpar-fotos-antigas.mjs` (só mostra) e, conferida a lista, de novo com
  `--aplicar`. As linhas `SEM USO` são fotos que nenhum estabelecimento usa mais: ele limpa, mas não apaga.
  Cada linha `NÃO LIMPA` (AVIF, arquivo danificado) pede enviar a foto de novo ou apagar. Rode outra vez: tem de dizer
  `0 com metadados`. Cópias em cache somem quando o prazo delas vence.
- **Vídeo e áudio MP4 do WhatsApp:** o servidor também tira a localização e a trilha de GPS, sem recodificar.
- **Limites conhecidos no WhatsApp:** PDF sai como está e pode revelar o autor e o programa que o criou. Vídeo WebM e áudio
  OGG, MP3 e WebM também (um comentário que a pessoa escreva à mão
  dentro de um OGG passaria; a nota de voz do celular não leva localização: limite aceito). MOV só é aceito quando o aparelho o entrega como MP4, e aí é limpo.
  MP4 em pedaços (gravador de tela, transmissão) é recusado, com pedido de outro arquivo. Num arquivo adulterado de
  propósito, a localização pode ficar escondida em partes do vídeo onde celular nenhum a grava.
- **Link de foto acabou:** foto do profissional, capa do blog e galeria só entram por envio de arquivo. O link de outro site
  já gravado não é apagado, mas ninguém o vê: aparece o mesmo que aparece para quem não tem foto. O navegador já não
  carregava essas imagens. O app antigo não mostra a foto de profissional enviada pelo app novo.
- **Voltar atrás:** `docs/deploy/rollback/20261124003438-desfaz-fotos-so-pelo-servidor.sql`. As fotos limpas continuam limpas.

### 1.182 "Preços diferentes" sem aviso falso (migração 003442)

Serviço "a combinar" ou "a partir de" posto direto na comanda aparecia para a dona como preço mudado no balcão, e o preço próprio
do profissional também. Agora a lista mostra só o que saiu do anunciado: preço fixo diferente e "a partir de" abaixo do mínimo.
Serviço "a combinar" nunca entra, porque não há valor para comparar.

- **Ordem:** qualquer, o app não muda. Depende da 003200 e da 003372.
- **Depois da migração:** o passo 182 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003442-desfaz-preco-sem-valor-fixo-nao-e-diferenca.sql`.

### 1.183 Trocar o profissional pergunta o valor (migração 003443)

Quando o novo profissional cobra ou demora diferente, a agenda mostra os dois valores e pergunta "Manter" ou "Usar". O preço
combinado só muda com a escolha, que fica no histórico. A tela avisa se o cliente já pagou mais que o novo valor; nada é devolvido.
Se outra pessoa mudou o atendimento enquanto a tela estava aberta, a troca é recusada: repetir um pedido não desfaz o dela.
Na lista "Horários para resolver" (003563) não há escolha: quem cobra ou demora diferente é recusado, com o caminho da agenda.

- **Ordem:** depois da 003389 e antes da 003527 e da 003549, com o app parado: ela troca trechos de `brizu_mover_atendimento` e de
  `brizu_preco_a_confirmar`, e para se não achar um deles.
- **Depois da migração:** o passo 183 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** primeiro o app, depois o da 003549, e então `docs/deploy/rollback/20261124003443-desfaz-valor-na-troca-de-profissional.sql`.

### 1.162 Trocar só o serviço do atendimento (migração 003549)

O cliente chega para Corte e pede Barba: a equipe troca o serviço no mesmo atendimento, com o mesmo profissional e o mesmo começo. Se
o valor ou a duração muda, ela escolhe entre manter e usar. A comanda aberta fica com um item só, e o clube é conferido de novo. Nada é
cobrado nem devolvido: se o cliente já pagou mais do que o valor que fica, a troca é recusada. Também é recusada se
outra pessoa mudou o serviço enquanto a tela estava aberta. Quem não troca: profissional e cliente.

- **Ordem:** depois da 003443 e da 003486; a migração e o app na mesma janela, com o app parado. Fora dela, com o app novo e sem a
  migração, o botão aparece e responde que não foi possível trocar.
- **Trava curta:** soma um evento à regra do histórico. Se passar de 5 segundos, a migração desiste sem mudar nada: rode de novo.
- **Depois da migração:** o passo 702 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (uma rotina nova).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003549-desfaz-trocar-servico.sql`. As trocas feitas ficam.

### 1.70 Devolução no livro, valor retido e "Cancelar e devolver" numa transação (migração 003156)

Devolver um pagamento online não mudava o Financeiro, e o sinal que ficava na falta ou no cancelamento não aparecia.
Agora a devolução confirmada é uma despesa no dia em que saiu, ligada à receita por `devolve_receita_id`; o valor
retido vira receita do dia, sem comissão nem pontos; a cobrança da falta desconta o que já ficou. A dona e a sócia
devolvem, e as duas passam a ler `customer_payments` e `customer_payment_refunds`. Devolução que falha aparece em
"Hoje" para a gestão até a dona ou a sócia devolver de novo ou ficar com o valor.

Cancelar ou marcar falta com a comanda aberta tira dela o serviço do atendimento: sem mais nada, a comanda é cancelada;
com produto ou outro serviço, segue aberta como venda avulsa. A migração já faz isso com as que estiverem abertas.

- **Estorno feito direto no painel da Stripe:** entra no livro com a 003311 (item 1.153). Não devolva por lá até ela
  entrar. O que foi pago no balcão se devolve pela comanda (item 1.72).
- **Antes do push:** rode o passo 70 do pré-voo. Ele lista devoluções e sinais retidos antigos, que a migração não
  corrige. Exige a 003149.
- **Ordem:** a migração ANTES do app novo: a tela chama `brizu_cancelar_e_devolver` e `brizu_sinal_do_atendimento`. O
  app antigo segue funcionando: cancela, lança o retido e compensa quando a devolução confirma.
- **Depois:** regere a ACL do corte (Etapa 4): entram `brizu_cancelar_e_devolver`,
  `brizu_devolucoes_que_falharam`, `brizu_ficar_com_o_valor` e `brizu_sinal_do_atendimento`.
- **Voltar atrás:** espere as devoluções abertas concluírem (a varredura antiga fecha a reserva sem resposta em vez de
  pedir de novo), volte o app e rode `docs/deploy/rollback/20261124003156-desfaz-devolucao-e-valor-retido.sql`. Os
  lançamentos ficam: a devolução vira despesa comum da categoria "Devoluções" e o retido segue como receita. A comanda
  que já virou venda avulsa continua avulsa.

---

### 1.71 Caixa sem lançamento forjado e item de comanda conferido (migração 003372)

A equipe gravava no caixa direto pela API, com autor, data e situação livres, e o item da comanda aceitava preço
negativo e total que não fechava. Agora o caixa abre e movimenta só pelas funções, o item tem a conta conferida pelo
banco, e a gestão vê o preço mudado no balcão e o item avulso, com quem incluiu (Comandas, "Fora do cadastro"). O nome
do item do cadastro é o do cadastro. No Financeiro, o lançamento feito pela API não escolhe a sessão do caixa nem a hora
do registro; o dia continua livre.

- **Antes do push:** rode o passo 71 do pré-voo. Tem de dar 0. Item incoerente em comanda aberta: remova pela tela e
  inclua de novo. Em comanda fechada: pare e fale com o responsável pelo projeto; não corrija à mão, porque o valor já
  está no financeiro.
- **Ordem:** a migração e o app novo na MESMA janela. O app antigo abre e movimenta o caixa por INSERT direto: depois
  da migração, ele recusa com "sem permissão". Quem ficou com a tela aberta precisa atualizar a página.
- **Depois:** regere a ACL do corte (Etapa 4): entram `brizu_abrir_caixa`, `brizu_movimentar_caixa` e
  `brizu_precos_diferentes`.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003372-desfaz-caixa-e-item-conferidos.sql`. O
  registro de preço do cadastro e de quem incluiu é apagado: exporte antes, se precisar dele.

### 1.72 Devolver ao cliente no balcão, e desfazer (migração 003161)

O que o cliente pagou no balcão não tinha como ser devolvido pelo Brizu. Agora a dona e a sócia devolvem pela comanda
fechada ("Devolver ao cliente"): sai uma despesa de hoje, ligada à venda, e o dia da venda não muda. Em dinheiro, só com
o caixa aberto, e o esperado da gaveta cai. Desfazer: em dinheiro, enquanto o mesmo caixa estiver aberto; nas outras
formas, no mesmo dia. Quem fez, quem desfez e o motivo ficam na comanda. A Sofia informa o devolvido ao lado do
faturamento.

- **Antes do push:** rode o passo 72 do pré-voo. O esperado é 0. Exige a 003156.
- **Ordem:** a migração ANTES do app novo: a comanda fechada e a Sofia chamam as funções novas. O app antigo segue
  funcionando com a migração aplicada.
- **Depois:** regere a ACL do corte (Etapa 4): entram `brizu_devolver_no_balcao`, `brizu_desfazer_devolucao`,
  `brizu_devolucoes_da_comanda` e `brizu_sofia_devolvido`.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003161-desfaz-devolver-no-balcao.sql`. As devoluções
  já lançadas ficam no Financeiro, porque o dinheiro saiu, e o rastro delas também. Havendo alguma, a venda devolvida
  continua protegida: não sai do livro nem muda de valor.

### 1.79 Excluir serviço ou produto já vendido (migração 003374)

A dona não conseguia excluir um serviço ou produto que já tinha entrado numa comanda fechada ou cancelada: aparecia um
erro. Agora a exclusão passa, e a venda fica como foi: nome, preço, total e financeiro não mudam. Serviço que tem
agendamento continua protegido, como hoje.

- **Antes do push:** nada a conferir.
- **Ordem:** qualquer uma. O app não muda.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003374-desfaz-excluir-cadastro-usado-em-comanda.sql`. Volta o erro ao
  excluir; nenhum dado muda.

### 1.93 A cobrança de quem deixou de ser a dona termina (migração 003327, R64)

- **O que muda:** trocar a dona grava, na mesma transação, uma pendência por assinatura que ainda cobra a anterior e
  pela sessão de checkout aberta. O app encerra na Stripe logo depois: período pago deixa de renovar; com fatura em
  aberto, cancela e anula a fatura. O que falhar é repetido pela rotina `brizu-encerrar-cobrancas`, a cada 10 minutos.
  E o espelho da assinatura registra o que a Stripe diz também enquanto há concessão da plataforma ou Pix em dia.
- **Antes:** rode o passo 93 do `pre-voo-migracoes.sql`. Ele só lista as trocas antigas, que a migração não mexe.
- **Ordem:** migração antes do app. O app antigo funciona com ela, mas não encerra: não troque a dona de ninguém entre
  as duas etapas (a pendência fica guardada e o app novo a encerra).
- **Rotina:** `select public.brizu_agendar_encerramento_de_cobrancas();` tem de devolver true.
- **Depois:** `select * from public.brizu_cobrancas_a_encerrar_presas();` tem de vir vazio. O mesmo aviso aparece em
  /platform/billing.
- **Volta:** `docs/deploy/rollback/20261124003327-desfaz-cobranca-da-dona-anterior.sql`, com o app antigo no ar.

### 1.120 Quem sai da equipe para de receber no Google (migração 003390, R64)

A conexão do Google é da ficha do profissional, e nada a desligava na saída: quem saiu continuava recebendo o nome, o telefone e
as observações de cada cliente novo. Agora a conexão sai da ficha na mesma transação em que a pessoa perde o acesso, a ficha é
desativada ou é apagada. A ficha da dona desativada não perde a conexão.

São duas partes, e só a primeira vale na hora:

1. **O corte**, no banco: nada novo vai para o Google de quem saiu.
2. **A limpeza**, na rotina `brizu-encerrar-google` (a cada 10 min): tira os dados de cliente dos eventos que já estavam lá e
   devolve o acesso ao Google. Nasce **desligada**, porque escreve na agenda da pessoa e não tem volta.

- **Antes:** o passo 120 do `pre-voo-migracoes.sql` lista as fichas sem acesso com Google conectado. A migração não mexe nelas:
  a dona decide em Profissionais.
- **Ordem:** a migração ANTES do app (as telas chamam as funções novas).
- **Depois da migração:** o passo 120 do `pos-voo-migracoes.sql` responde "ok".
- **Ligar a limpeza:** só depois da migração que apaga os contatos (item 1.121). Antes dela, a rotina ligada se recusa a rodar
  (503, `falta_quem_apaga_os_contatos`) e o passo 120 reprova. Com ela e o app no ar, use uma conta Google de teste: conecte, marque um horário futuro e um passado, revogue
  o acesso e rode
  `update private.brizu_apagar_em_terceiros set ligada = true, mudou_em = now() where rotina = 'google_saida_da_equipe';`.
  Em até 10 minutos o futuro some, o passado vira "Atendimento", sem nome nem telefone, e o Brizu sai da lista de acessos da conta
  Google. Se não for assim, volte para `false`: nada se perde, a fila espera.
- **Acompanhar:** `select * from public.brizu_situacao_encerramento_google();`. `presas` acima de zero faz a rotina responder 503.
  `sem_acesso` conta quem retirou o acesso do Brizu antes da limpeza: os eventos antigos ficaram na agenda dela, e só ela apaga.
- **Contatos:** se a conta retirada era a da dona anterior, os contatos salvos continuam nela, e a chave fica guardada, cifrada,
  até a rotina que os apaga (item 1.121).
- **ACL do corte:** muda (nove funções novas); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003390-desfaz-saida-da-equipe-corta-google.sql`, que PARA se ainda houver conexão na fila.

### 1.121 Apagar também na Stripe e no Google (migração 003391, R64-G)

Apagar os dados de um cliente limpava só o Brizu: o cadastro com o cartão seguia na Stripe, o contato no Google da dona e o
nome nos eventos da agenda. Agora a referência vai para uma fila na mesma transação, e a rotina `brizu-apagar-fora` (a cada
10 min) apaga lá fora. Vale também para o cadastro de quem excluiu a conta e para o que foi
criado na Stripe e não chegou a ser gravado na ficha (esse espera 25 h). A linha só sai da fila quando a Stripe ou o Google
confirma. A primeira tentativa é uma hora depois.

- **Antes:** o passo 121 do `pre-voo-migracoes.sql` diz se há ficha anonimizada antes desta versão. O esperado é 0.
- **Ordem:** a 003390, depois esta, depois o app. O app sem a migração não apaga nada; a migração sem o app só enche a fila.
- **Depois da migração:** o passo 121 do `pos-voo-migracoes.sql` responde "ok", com as rotinas ligadas: "nenhuma".
- **Agendar:** `select public.brizu_agendar_apagar_fora();` tem de devolver true.
- **Ligar a da Stripe:** apagar um cadastro não tem volta. Teste antes no ambiente de teste da Stripe: cadastre um cartão numa
  ficha de prova, anonimize a ficha e rode
  `update private.brizu_apagar_em_terceiros set ligada = true, mudou_em = now() where rotina = 'cliente_na_stripe';`.
  Para não esperar uma hora: `update private.brizu_fora_a_apagar set proxima_em = now();`. O cadastro tem de aparecer como
  apagado na Stripe. **Confira também que um pagamento desse cadastro ainda aceita estorno.** Isso não foi testado.
- **Ligar a do Google:** o mesmo, com uma conta Google de teste e `rotina = 'cliente_no_google'`. O contato some (fica na lixeira
  dos Contatos do Google até ela esvaziar) e o evento perde o nome e o telefone.
- **Contatos de quem saiu da equipe:** esta migração libera a rotina do item 1.120, que passa a apagar também os contatos.
- **Espera, e não apaga:** cadastro com assinatura que ainda vale, cobrança em andamento, estorno ou contestação em aberto, ou
  usado por outra ficha ou conta. A rotina confere de novo todo dia.
- **Acompanhar:** em `/platform/pedidos-lgpd`, ou `select * from public.brizu_situacao_apagar_fora();`. `com_falha` acima de zero
  faz a rotina responder 503, e a tela lista os casos (`select * from public.brizu_falhas_apagar_fora();`):
  `cadastro_nao_confere` e `resource_missing` pedem conferência à mão na Stripe (outra conta, outro ambiente, ou cadastro de outra pessoa).
- **ACL do corte:** muda (oito funções novas em `public`); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003391-desfaz-apagar-na-stripe-e-no-google.sql`, que PARA
  se ainda houver algo na fila.

### 1.100 "Devoluções" separada no Financeiro e em Relatórios (migração 003162, R63)

Refaz `brizu_financeiro_do_mes` e `brizu_relatorio_da_loja` com um campo a mais, `devolucoes_centavos`: a parte das
despesas que é devolução ao cliente. O total de despesas da resposta não muda. Não muda tabela, índice, GRANT nem dado.

Ordem: depois da 003156. O app antigo segue certo com ela, e o app novo segue certo sem ela.

- **Antes do push:** passo 100 do `pre-voo-migracoes.sql` (só informa). A ACL do corte não muda.
- **O que a dona vai notar:** com devolução no período, "Devoluções" aparece abaixo de Receitas, e Despesas diminui o
  mesmo valor. O resultado é o mesmo. Sem devolução, nada muda.
- **Se der diferente:** a migração é uma transação só; um erro não deixa nada pela metade.
- **Voltar atrás:** `docs/deploy/rollback/20261124003162-desfaz-devolucoes-separadas.sql`, antes ou depois do app. Se for
  desfazer também a 003156, rode este primeiro.

### 1.275 Plano vencido não começa nada novo (migração 003395, R64)

Com o plano vencido ainda passavam a resposta livre e a mídia no WhatsApp, o cadastro da equipe, o convite, o expediente,
a configuração, a promoção e a troca de provedor. Agora param. Apagar e desligar continuam, e a mensagem do cliente continua
chegando. O convite já enviado não se perde: volta a valer com o plano em dia, se ainda não venceu.

Quem tem mais profissionais ativos do que o plano permite vê um aviso com data: 30 dias a partir da primeira vez que a dona o
vê. Ninguém é desativado sozinho. A plataforma vê o prazo em Licenças e Planos.

- **Ordem:** banco primeiro, app em seguida: o painel chama `brizu_aviso_de_excesso`.
- **Depois:** passo 115 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003395-desfaz-plano-vencido-nao-comeca-nada.sql`.

### 1.148 Plano vencido: o que faltava fechar, e o que é honrar o combinado (migração 003409, R64)

A 003395 deixou de fora o consumo do serviço, o prêmio de fidelidade, a mensagem escrita pela equipe e a foto do estabelecimento.
Agora o banco recusa também aí. Movimento manual de estoque, conexão do WhatsApp e do Google e cobrança de falta
no cartão são conferidos pelo app antes de começar.

Com o plano só vencido, continua passando: concluir o atendimento marcado, com a baixa do consumo; responder por texto no WhatsApp
ao cliente que tem horário marcado (arquivo e resposta automática, não); entregar o prêmio já conquistado; apagar e desativar.
Suspenso ou bloqueado pela plataforma fecha isso também.

- **Ordem:** depois da 003395, que cria `private.brizu_exige_plano`. Com o app: qualquer.
- **Depois:** passo 148 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003409-desfaz-plano-na-gravacao.sql`. A função da 003395 fica.

### 1.135 Plano vencido devolve o dinheiro do cliente (migração 003397, R64)

Com o plano vencido, a dona não conseguia devolver no balcão, e a devolução em dinheiro ainda exigia um caixa que ela não
podia abrir. Agora devolve, desfaz, abre e movimenta o caixa. Suspenso ou bloqueado pela plataforma continua sem isso, e
deixa de poder "Ficar com o valor" de uma devolução que falhou; cancelar e devolver o que foi pago online segue liberado.

- **Ordem:** depois da 003389, da 003156, da 003161 e da 003372. O app pode vir antes ou depois.
- **Depois:** passo 135 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003397-desfaz-plano-vencido-devolve-ao-cliente.sql`.

### 1.92 Ficha do cliente por papel e registro do atendimento (migração 003176, bancos A e B da ficha por ramo)

Cria as portas da ficha de saúde (dado sensível, LGPD art. 11) e do registro técnico do atendimento, com a regra de
papel dentro do banco. Duas colunas novas em `aesthetic_anamnesis` (`origem`, `versao_formulario`; os alertas são
calculados na leitura, não gravados), duas colunas em `procedure_records` (`corrige_id`, `motivo_correcao`), duas
tabelas (`ficha_acessos`, o registro de quem leu ou gravou, que também serve à ficha básica; `ficha_config_loja`, a
decisão da dona sobre a recepção), gatilhos (a linha é da loja do cliente; `procedure_records` vira imutável),
sete RPCs (`brizu_ficha_ler`, `brizu_ficha_gravar`, `brizu_ficha_sinais`, `brizu_ficha_config_ler`,
`brizu_ficha_config_gravar`, `brizu_registro_gravar`, `brizu_registro_ler`) e o REVOKE do grant direto de
`aesthetic_anamnesis`, `procedure_records` e `recommended_returns`. O índice de um registro por atendimento passa a
valer só para o registro ORIGINAL (as correções são linhas novas). Nenhuma tela chama as RPCs ainda; não muda
comportamento do app.

A leitura da ficha (50 versões) e a do registro (100 registros) são paginadas: a resposta diz `versoes_tem_mais`
/ `tem_mais` e devolve o cursor (`versoes_proximo` / `proximo`), que volta em `_versoes_apos_id` / `_apos_id`;
nada de registro clínico antigo some calado. O "hoje" do retorno recomendado é o dia da loja (`shops.timezone`).
A linha de `ficha_acessos` na decisão LGPD entra por `private.brizu_lgpd_decisao_ajusta`, que lê a função vigente,
acrescenta só a linha, falha fechado (âncora ausente ou repetida) e confere que a lista nova é a antiga mais uma
linha e que dono, `search_path`, SECURITY e permissões saem iguais. As migrações 003276, 003350 e 003368 recriam a
lista inteira sem ela; por isso a **003400** (item 1.138) a repõe.

**Horário marcado para outra pessoa (003165):** o registro do atendimento é recusado
(`REGISTRO_DE_OUTRA_PESSOA`) e esse horário não abre ao profissional a ficha de quem marcou.

- **Antes do push (informativo, não bloqueia):** `select count(*) from public.aesthetic_anamnesis;` e
  `select count(*) from public.procedure_records;`. Esperado 0 nas duas (nenhuma tela as usava). Se houver linhas de
  antes do formulário por blocos (`answers` sem a chave `blocos`), a recepção as vê como "tem alerta" e a gestão as
  abre como "ficha antiga", com o conteúdo cru; nada some. Depois, regere a ACL do corte (Etapa 4): as sete rotinas
  públicas entram em `scripts/cutover/reconciliar-acl-funcoes.sql`.
- **Se der diferente:** transação única, `lock_timeout` de 10 s; um erro não deixa nada pela metade. Os gatilhos
  valem só para INSERT novo; fichas antigas de outra loja (se existirem) ficam como estão. Um registro de atendimento
  que já exista com dois originais do mesmo atendimento impede o índice novo (não esperado: o índice antigo já exigia
  um só). O registro de acesso (`ficha_acessos`) é "manter" na LGPD e depende de a ficha do cliente nunca ser
  apagada de fato (a anonimização mantém a linha), como as demais tabelas "reter".
- **Rollback com dado gravado:** o arquivo para com `ROLLBACK_PERDERIA_DADOS`, sem mudar nada, se houver correção de
  registro, acesso em `ficha_acessos`, ficha com origem ou versão própria ou decisão gravada sobre a recepção. Para desfazer mesmo
  assim: backup do banco primeiro e, na mesma sessão do psql, `-c "SET brizu.rollback_apagar_ficha = 'sim'"` antes do
  `-f` do rollback.
- **Risco aceito (orquestrador, 25/12):** o banco relê o papel depois de travar o cliente, o vínculo e o
  profissional. Se o atendimento for cancelado, ou a dona ou o super admin mudarem, entre essa releitura e a
  gravação (milissegundos), a linha que já estava autorizada no início ainda é gravada, com autor e hora.
- **Voltar atrás:** `docs/deploy/rollback/20261124003176-desfaz-ficha-do-cliente.sql` apaga as RPCs, as duas
  tabelas (perde o registro de acesso e a configuração), as colunas novas e as CORREÇÕES de registro (os registros
  originais ficam), e devolve ao `authenticated` só o grant direto que ele tinha antes. Depois, regere a ACL do corte
  ou volte o commit.

### 1.138 A linha de `ficha_acessos` volta à decisão LGPD (migração 003400)

Recria `private.lgpd_decisao_por_tabela` com a lista da 003368 mais `ficha_acessos` ("manter"). Aplicar junto da 003176. Não muda tela nem permissão.

- **Conferir:** passo 138 do pós-voo (`docs/deploy/pos-voo-migracoes.sql`) devolve `ok`.
- **Se der diferente:** a migração para sozinha, sem mudar nada, se a lista vigente tiver linha que a 003368 não
  traz (outra migração a recriou no meio): a função precisa ser refeita a partir da vigente.
- **Voltar atrás:** `docs/deploy/rollback/20261124003400-desfaz-ficha-acessos-na-decisao-lgpd.sql`, antes do
  rollback da 003176.

### 1.184 Ficha de saúde: o profissional lê até 90 dias depois do último atendimento (migração 003444)

Antes, um atendimento de anos atrás mantinha a leitura da ficha. Agora vale até 90 dias depois do último atendimento
do profissional com a pessoa (cancelado e falta não contam) ou com horário nos próximos 7 dias. Dona, administradora
e gerente não mudam. Aplicar depois da 003176; não muda tela nem permissão.

- **Conferir:** passo 184 do pós-voo (`docs/deploy/pos-voo-migracoes.sql`) devolve `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003444-desfaz-ficha-prazo-do-profissional.sql`, antes do
  rollback da 003176.

### 1.200 A anotação do horário sai da API, parte A (migração 003460, R64)

A anotação interna do horário (motivo do cancelamento, sessão paga por pacote, texto da equipe) podia ser lida pela API
pelo cliente dono do horário e pelo profissional. Agora só o servidor lê. As outras colunas não mudam, nem o tempo real.

- **Ordem: primeiro o aplicativo, depois a migração.** O aplicativo anterior pede essa coluna na agenda do profissional.
  Se a migração entrar antes, essa tela mostra erro para todos os profissionais até o aplicativo novo subir.
- **Quem estava com o aplicativo aberto** desde antes da publicação vê, na agenda do profissional, "Não foi possível
  carregar a sua agenda. Confira a conexão." O botão "Tentar de novo" não resolve: é preciso recarregar a página (ou
  fechar e abrir o aplicativo). Nenhum horário se perde. Avise os profissionais, e prefira uma hora sem atendimento.
- **Depois da migração:** o passo 200 do `pos-voo-migracoes.sql` responde `ok`.
- **Coluna nova em `appointments`:** precisa de `GRANT SELECT (coluna) ... TO authenticated` na migração que a cria. Sem
  isso, a tela que a pede mostra erro, e o passo 200 bloqueia.
- **Parte B** (item logo abaixo): a observação da fila de espera.
- **Voltar atrás:** `docs/deploy/rollback/20261124003460-desfaz-anotacao-do-horario-so-no-servidor.sql`; o cliente volta a
  ler a anotação pela API.

### 1.200 A observação da fila sai da API, parte B (migração 003514, R64)

A sessão do suporte (item 1.165) lia pela API a observação da fila de espera, que pode trazer dado de saúde. Agora a tabela não
entrega essa coluna: a equipe lê pela visão `fila_de_espera`, e para o suporte ela vem vazia. A mesma migração leva a trava
do suporte ao que nasceu depois da 003453: o reconhecimento do aparelho (003479) e as três visões `client_booked_*` (003496).

- **BLOQUEADOR da publicação:** só vai para a produção junto da 003453 e da 003572 (item 1.165).
- **Ordem no banco:** depois da 003453, da 003479, da 003496 e de tudo que recriar essas funções e visões. Sem ela, o passo 165
  bloqueia e ninguém consegue abrir suporte (`suporte_sem_trava`): entre a 003453 e a 003514 nada fica aberto.
- **Banco e aplicativo juntos, o banco primeiro:** o aplicativo novo lê a visão, e o antigo pede a coluna que sai. Entre um e
  outro, a fila de espera e a lista ao lado da agenda mostram erro com "Tentar de novo". Nada se perde.
- **Quem estava com o aplicativo aberto** precisa recarregar a página para a fila voltar.
- **Coluna nova em `barber_waiting_list`:** `GRANT SELECT (coluna) ... TO authenticated` na migração que a cria, e a coluna na visão e no
  texto que o passo 200 confere (`tests/unit/pos-voo-migracoes.test.ts` cobra).
- **Versão do Postgres:** o texto do passo 200 foi tirado no 17. Se a produção for outra e escrever a visão de outro jeito, ele responde
  `CONFERIR À MÃO` e diz o que comparar, em vez de bloquear.
- **Migração nova que recriar uma dessas funções ou visões** repete o trecho com `private.brizu_em_suporte()`; o passo 165 cobra.
- **Depois da migração:** os passos 165 e 200 do `pos-voo-migracoes.sql` respondem `ok`.
- **Voltar atrás:** volte o aplicativo antes; `docs/deploy/rollback/20261124003514-desfaz-observacao-da-fila-so-da-equipe.sql`.
  Ela encerra os suportes abertos e deixa a entrada fechada. Para tirar o suporte de vez, volte em seguida a 003453.
  Se a 003572 já estiver no banco, volte-a antes destas duas.

### 1.223 O profissional só conclui no dia do atendimento ou depois (migração 003482)

Antes, concluir hoje o horário da semana que vem lançava a comissão na hora, pronta para pagar. Agora o banco recusa, pelo dia
do estabelecimento. Dona, sócia, administração, gerência e recepção podem adiantar, depois de um aviso. O histórico passa a
dizer quem concluiu, e a dona vê isso também na conferência da comissão, com "Sem chegada registrada" quando for o caso.

- **Ordem:** o aplicativo ANTES da migração. Com o aplicativo anterior, a recusa aparece ao profissional como erro sem
  explicação.
- **Conferir:** passo 223 do pós-voo (`docs/deploy/pos-voo-migracoes.sql`) devolve `ok`.
- **Quem não tem registro de quem concluiu** continua "Concluído pelo sistema" no histórico.
- **Não resolve:** no próprio dia, o profissional ainda conclui quem não veio.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003482-desfaz-concluir-no-dia.sql`.

### 1.136 A função dos serviços prontos sai (migração 003398, R62)

`ensure_shop_defaults` criava "Corte" e "Barba" a R$ 0,00 e um "Profissional da casa", em qualquer ramo. Nada a chama.

- **Ordem:** tanto faz antes ou depois do app novo.
- **Antes do push:** nada a conferir. Se alguma função ou rotina do banco ainda a chamar, a migração para e diz qual.
- **Depois:** o passo 136 do pós-voo tem de dar "ok".
- **ACL do corte:** `reconciliar-acl-funcoes.sql` já vem sem ela.
- **Voltar atrás:** `docs/deploy/rollback/20261124003398-recria-servicos-padrao.sql` recria a função, só para o servidor.

### 1.108 Uma régua só para o expediente (migração 003256)

A regra "cabe no expediente" estava copiada em três funções do banco, e a da reserva pública não olhava o expediente da
véspera: num estabelecimento aberto das 18h às 2h, a grade oferecia 00:30 e a reserva recusava. Agora só
`private.brizu_janelas_do_dia` decide, e a reserva, a equipe, a Sofia e a remarcação perguntam a ela.

- **Ordem:** tanto faz: o app não muda. Depende da 003200, e a 003389, que recria a remarcação do cliente, já pergunta à régua.
- **Antes do push:** o passo 108 do `pre-voo-migracoes.sql` lista quem passa da meia-noite. Não bloqueia.
- **Depois da migração:** o passo 108 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** não muda (a função nova é de `private`).
- **Voltar atrás:** `docs/deploy/rollback/20261124003256-desfaz-uma-regua-do-expediente.sql`, sempre depois de
  desfazer a 003389, que também mexe na remarcação. A recusa da madrugada volta.

### 1.119 Sessão de pacote gera comissão (migrações 003179 e 003183)

Defeito fechado: o atendimento de pacote tem preço 0, e a comissão só nascia com preço. Quem atendia pacote recebia zero.
Agora cada sessão concluída conta o valor pago dividido pelas sessões, com a taxa do serviço ou, sem ela, a do
profissional. A dona e a sócia desligam em Comissões.

- **Ligado por padrão:** a partir da migração, o estabelecimento passa a dever comissão nas sessões concluídas. Avise antes.
- **Nada retroativo:** o que já foi concluído fica como está. Horário já marcado e concluído depois gera.
- **Antes do push:** o passo 119 do `pre-voo-migracoes.sql` conta, por estabelecimento, pacotes sem valor registrado e
  horários sem taxa. Nenhum dos dois gera comissão. Não bloqueia.
- **"Usar sessão" (003183):** a baixa sem agendamento pergunta quem atendeu e o serviço. "Ninguém da equipe" usa a sessão
  sem comissão. Com alguém escolhido, a sessão guarda quem atendeu mesmo sem comissão (taxa zero ou regra desligada), e
  essa pessoa passa a ser desativada, não excluída. `consume_package_session` sai do navegador; a reserva da Sofia continua
  usando essa rotina por dentro.
- **Ordem:** depois das migrações 003146, 003147 e 003157; banco e app na mesma janela. Com o app novo sem as migrações, a
  chave mostra erro de leitura. Com o app antigo depois delas, "Usar sessão" dá erro e nenhuma sessão é gasta.
- **Depois da migração:** o passo 119 do `pos-voo-migracoes.sql` responde "ok". Conclua um horário de pacote de teste e
  confira em Comissões a linha "Sessão 1 de N".
- **ACL do corte:** entram `brizu_definir_comissao_em_pacote` e `brizu_usar_sessao_do_pacote`; `consume_package_session` perde
  `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003183-desfaz-usar-sessao-com-quem-atendeu.sql` e
  `docs/deploy/rollback/20261124003179-desfaz-comissao-por-sessao-de-pacote.sql`, nessa ordem. As
  comissões criadas ficam; somem a origem, quem atendeu cada sessão, a marca de atendimento desfeito e a escolha
  de ligada ou desligada.
  Guarde ANTES a origem, para conferir depois o que já foi pago:
  `\copy (select id, appointment_id, client_package_id, sessao_do_pacote, base_centavos, percentual, desfeita_em from public.commissions where client_package_id is not null) to 'comissoes-de-pacote.csv' csv header`
  e quem atendeu cada sessão:
  `\copy (select client_package_id, numero, appointment_id, professional_id from private.sessoes_atendidas_do_pacote) to 'sessoes-de-pacote.csv' csv header`

### 1.214 O profissional questiona a comissão, e a dona corrige (migração 003474, primeira parte)

- **Muda no dia:** em Minhas comissões aparece "Não concordo". Em Comissões, a dona e a sócia ganham a aba Questionadas e o botão
  Corrigir em toda comissão. Nada muda sozinho em valor nenhum.
- **Comissão paga não é reescrita:** a correção cria uma comissão nova, a pagar, só com a diferença.
- **Ordem:** depois da 003179 e ANTES do app: as telas novas esperam os campos novos da lista. O app antigo funciona com ela.
- **Antes do push:** nada a conferir.
- **Depois da migração:** o passo 214 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram `brizu_questionar_comissao`, `brizu_retirar_questionamento`, `brizu_manter_comissao` e
  `brizu_corrigir_comissao`, só para `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003474-desfaz-questionar-comissao.sql`. Os valores
  corrigidos ficam; as perguntas e as respostas se perdem. Guarde antes:
  `\copy private.brizu_questionamentos_de_comissao to 'questionamentos-3474.csv' csv header` e
  `\copy (select id, diferenca_de from public.commissions where diferenca_de is not null) to 'diferencas-3474.csv' csv header`.
  Depois, regere a ACL do corte.
  Havendo linhas, o arquivo só roda com `SET brizu.historico_guardado = 'sim';` antes, na mesma sessão.
- **Falta desta frente:** o profissional baixar os próprios dados. Espera a 003433 (login recente) entrar na pilha.

### 1.215 A recepção vende pacote pelo preço do catálogo (migração 003475)

- **Muda no dia:** a recepção passa a abrir Pacotes vendidos, vender pelo preço do catálogo e usar sessão. Vem ligado para
  todos. A dona e a sócia desligam na própria tela. Avise os estabelecimentos que já usam o app.
- **Continua só com a gestão:** preço diferente, pacote sem preço (cortesia) e cancelar.
- **Ordem:** a migração ANTES do app: a tela nova lê `brizu_venda_de_pacotes`. O app antigo funciona com ela.
- **Antes do push:** nada a conferir.
- **Depois da migração:** o passo 215 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram `brizu_venda_de_pacotes` e `brizu_definir_recepcao_vende_pacote`, só para `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003475-desfaz-recepcao-vende-pacote.sql`. A escolha de
  quem desligou se perde. Guarde antes: `\copy (select id from public.shops where not recepcao_vende_pacote) to 'sem-venda-3475.csv' csv header`.
  Depois, regere a ACL do corte.

### 1.181 Metas do mês por profissional (migração 003441)

A dona e a sócia definem, por mês, uma meta de valor atendido e uma de atendimentos concluídos para cada profissional, e
veem o andamento. O profissional vê só a própria. Nenhuma meta muda comissão nem gera pagamento.

- **Ordem:** depois da 003179 e da 003183 (o valor da sessão de pacote vem delas), e antes do app. O app antigo funciona
  com ela. O app novo sem ela mostra erro ao ler as metas, e nada mais.
- **Antes do push:** nada a conferir. A migração só cria: nenhuma tabela existente muda.
- **Depois da migração:** o passo 181 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram `brizu_metas_da_equipe`, `brizu_minha_meta`, `brizu_definir_meta` e `brizu_repetir_metas`, só para
  `authenticated`.
- **Se der diferente:** uma transação só, com `lock_timeout` de 10 s: um erro não deixa nada pela metade.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003441-desfaz-metas-por-profissional.sql`. As metas
  e o registro de quem mudou são apagados; o arquivo traz o comando para guardá-los antes.

### 1.191 Nenhum estabelecimento nasce com ramo chutado (migração 003451)

Quem criava um estabelecimento sem dizer o ramo fazia barbearia: a plataforma, o resgate do pré-cadastro e as duas
importações. Agora o ramo é obrigatório em todos os caminhos, e a busca não diz mais "barbearia" de quem ninguém reivindicou.

- **Ordem:** migração e app na mesma janela, com o app antigo parado. O app antigo com ela não cria pela plataforma nem
  entrega convite (recebe `ramo_required`; nenhum convite é gasto), e a importação dele falha linha a linha. O app novo sem
  ela não resgata convite e mostra o ramo sem o aviso de confirmação.
- **Quem está com uma tela aberta na versão antiga:** o cadastro próprio (/comecar) já mandava o ramo e a rotina tem a mesma
  assinatura: termina normalmente. O convite de um importado (/reivindicar) e a criação pela plataforma mostram "Esta página
  mudou. Atualize a página para escolher o ramo e continuar.". O convite do pré-cadastro (/ativar), na página antiga, só
  conhece os códigos dela e mostra "Este convite não está disponível agora. Tente de novo ou fale com a equipe do Brizu.":
  peça para atualizar a página. Em todos, nada é gravado e o convite continua valendo.
- **Antes do push:** o passo 191 do `pre-voo-migracoes.sql` lista quem está só como barbearia sem ter escolhido. Guarde a
  lista. Nada é mudado: cada dona recebe no Início o aviso "Confirme o ramo do seu estabelecimento".
- **Depois da migração:** o passo 191 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** `redeem_pre_registration_claim` e `redeem_shop_claim_invite` mudam de assinatura, só para `service_role`;
  saem `create_shop_with_owner` e `redeem_pre_registration_claim_scoped`, que ninguém chamava.
- **Se der diferente:** a migração falha, sem deixar nada pela metade, se a visão da busca mudou desde a escrita dela
  ("a visão barber_catalog_profiles mudou"), se algo no banco ainda chama uma rotina que sai, ou depois de 10 s de espera.
- **Criação pela plataforma começada antes e não terminada:** a intenção gravada não tem ramo. Comece de novo pela tela.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003451-desfaz-ramo-sem-chute.sql`. Volta o padrão
  "barbearia"; os ramos que as donas escolheram ficam.

### 1.177 Lista de apagamentos fora do banco (migração 003437, R64-C)

De hora em hora o app grava num arquivo do servidor o que foi apagado nos últimos 35 dias (conta, ficha,
mensagem): só identificador, tipo e data. Serve para refazer os apagamentos depois de restaurar um backup,
mesmo com o banco perdido. O que se apagar entre a última gravação e o incidente (até 1 hora) não está nela.

- **Antes do app (no Coolify):** crie um volume (Persistent Storage) montado em `/dados/apagamentos`, gravável
  pelo usuário `node` (uid 1000), e a variável `BRIZU_PASTA_DOS_APAGAMENTOS=/dados/apagamentos`. **Inclua essa
  pasta na cópia de segurança do servidor**; o disco do contêiner se perde a cada publicação.
- **Ordem:** depois da 003369.
- **Prova (não se dá por feito sem ela):** depois de publicar, espere o minuto 7 e liste a pasta no terminal do
  contêiner; **reinicie o app** e liste de novo: o arquivo tem de continuar lá. Sem volume ou com falha, o sino
  da plataforma avisa "A lista de apagamentos não está sendo guardada".
- **Na restauração:** com o app fora do ar e antes de reabrir, copie a pasta para a máquina de quem restaura e
  rode, trocando a pasta e a hora:
  `node scripts/db/unir-lista-de-apagamentos.mjs ./lista-copiada 2026-12-26T11:00:00Z`. A hora é a do
  **incidente**, com fuso, e nunca a do backup que vai ser restaurado: o que se apagou entre os dois é
  justamente o que a lista traz de volta. Ele une todos os arquivos
  anteriores ao incidente e avisa os ilegíveis. A saída é o que se passa a
  `private.brizu_reaplicar_apagamentos` (item 1.133, passo 4), no lugar da exportação do passo 2 se o banco se
  perdeu.

### 1.137 Avisos de fim do teste grátis (migração 003399, R64)

A responsável recebe um e-mail 3 dias antes, um na véspera e um no dia em que o teste termina, entre 8h e 20h no relógio do
estabelecimento. Saem na rotina de cobrança, que já existe: não há agendamento novo a criar.

- **Ordem:** banco primeiro, app em seguida. Com o app novo e sem a migração, a rotina de cobrança responde 503.
- **Depois:** passo 137 do `pos-voo-migracoes.sql` tem de terminar em `ok`. Na etapa 6.5, leia `lembretesDoTeste`: `falhas`
  tem de ser 0. Quem já está nos últimos 3 dias do teste recebe o aviso na primeira rodada.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003399-desfaz-lembretes-do-fim-do-teste.sql`.

### 1.149 Vitrine e reserva seguem a regra do plano (migração 003410, R64)

Quem estava em atraso dentro do período pago, ou com plano concedido pela plataforma, sumia da busca e recusava reserva
mesmo com o plano valendo: doze funções e nove visões exigiam `plan_status = 'active'`. Agora todas perguntam à regra do
plano. Não muda o que a dona decidiu: na carência e depois dela, a página fica no ar e o agendamento online fica pausado.

- **Ordem:** depois da 003150, da 003333 e da 003352. O app pode vir antes ou depois.
- **Se parar com "o trecho esperado não está uma vez em":** a definição em vigor não é a do repositório. Nada foi mudado;
  confira quem a alterou antes de seguir.
- **Depois:** passos 149 e 149b do `pos-voo-migracoes.sql` têm de terminar em `ok`. A migração invalida a prontidão gravada.
  Com o app ainda parado, rode `select public.brizu_reavaliar_prontidao(2000);` até devolver 0. Sem isso a busca faz a conta de
  cada estabelecimento até a rotina de 15 minutos regravar: com 10 mil, 18 s em vez de 1,5 s.
- **Voltar atrás:** `docs/deploy/rollback/20261124003410-desfaz-vitrine-segue-a-regra-do-plano.sql`.

### 1.186 Documento informado depois do teste e contestação perdida (migração 003446, R64)

O CNPJ ou CPF só contava como teste usado se fosse informado com o teste correndo. Agora conta em qualquer momento: em outro
estabelecimento, o mesmo documento deixa o teste em 3 dias. E a assinatura nova com o documento ou o cartão de uma contestação
perdida avisa a plataforma, uma vez por assinatura, por e-mail e em Cobrança. Ninguém é bloqueado.

- **Ordem:** depois da 003340; banco primeiro, app em seguida. Com o app novo e sem a migração, a conferência diária conta uma
  falha por rodada e o resto dela segue.
- **Depois:** passo 186 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Prazo do aviso:** sai na conferência diária, não na hora da assinatura.
- **O que não pega:** quem paga por Pix só é reconhecido pelo documento. Sem documento informado e com outro cartão, não há
  ligação. Contestação aberta há mais de 400 dias não é relida na Stripe. O documento é o informado
  quando a conferência lê ou, para quem apagou ou passou adiante o estabelecimento, o daquele momento: trocado antes disso, vale o
  novo.
- **Se a conferência acusar "não combina com o que está registrado":** a mesma contestação voltou com outra assinatura, data ou
  cartão. Nada foi gravado na rodada; confira a contestação no painel da Stripe.
- **Dados:** só o resumo, com o segredo da 003340, apagado 24 meses depois do registro da perda. O registro sai na
  conferência do dia seguinte; na primeira rodada, entram de uma vez as perdas dos últimos 400 dias. De quem apaga ou passa
  adiante o estabelecimento ficam o código da assinatura e o resumo do documento, por 400 dias. Os dois ficam mesmo que a pessoa
  apague a conta: sem isso, bastaria apagar e voltar. A política de privacidade precisa dizer isso: é da responsável pela
  plataforma e do advogado.
- **HIPÓTESE:** a assinatura criada pela página de pagamento traz o cartão em `default_payment_method`. Confira na conta de
  teste; se vier vazio, só o documento liga.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003446-desfaz-documento-e-contestacao-no-teste.sql`.

### 1.210 Devolver mensalidade já paga (migração 003470)

A plataforma devolve uma mensalidade paga na Stripe, inteira ou em parte, em Plataforma > Cobrança, aba "Devolver mensalidade".
Pede a super administração com segundo fator, entrada nos últimos 15 minutos, motivo e o valor escrito de novo. A pessoa escolhe
se o plano acaba agora, no fim do período ou continua, e o plano só muda depois que a Stripe confirma.

- **Ordem:** banco primeiro, app em seguida. Com o app novo e sem a migração, qualquer pagamento devolvido faz o aviso da Stripe
  falhar e ser reenviado; nada se perde.
- **Depois:** passo 210 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Avisos da Stripe:** o endereço cadastrado precisa receber `refund.created`, `refund.updated`, `refund.failed` e
  `charge.refunded`. Sem eles, a rotina de 10 minutos descobre a confirmação, mas não a falha que vier depois dela.
- **O que esperar:** o dinheiro sai da conta da plataforma, e a tarifa original não volta. Sem saldo na Stripe, a devolução no
  cartão espera, e a de outros meios falha. Com contestação no banco do cartão não dá para devolver.
- **Devolução feita direto no painel da Stripe:** continua como antes. Tudo devolvido encerra o plano do período de agora; uma
  parte não muda nada. Parte pela tela e o resto pelo painel, até completar o total, também encerra.
- **Woovi:** pelo painel da Woovi, em até 90 dias do Pix. Tudo devolvido encerra o plano; uma parte só aparece no histórico.
- **Risco que resta:** sem resposta da Stripe, o pedido fica preso por 10 minutos. Depois disso, se a Stripe responde que não tem
  a devolução, ele vira "não foi feita" e aceita um pedido novo. Se ela só mostrar a primeira devolução depois do segundo pedido,
  o dinheiro sai duas vezes. Se a consulta falha, nada é solto. Antes de repetir um pedido "não chegou à Stripe", confira o
  pagamento no painel dela.
- **HIPÓTESE, para a conta de teste:** a cobrança com devolução ainda em processamento já aparece como devolvida, e o meio "pix"
  vem com esse nome em `payment_method_details.type`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003470-desfaz-devolucao-de-mensalidade.sql`. Ele se recusa a
  rodar com devolução em andamento.

#### Mudar o preço de um plano sem mexer em quem já paga

1. No catálogo de produtos da Stripe, abra o produto do plano e ADICIONE um preço novo, com a mesma moeda e o mesmo período. Não
   mexa no antigo.
2. Copie o identificador do preço novo (começa com `price_`) e mande ao desenvolvimento, com o valor e a data em que passa a valer.
3. O desenvolvimento troca o identificador e o valor em `src/data/stripe-catalog.ts`, passa o antigo para `LEGACY_PRICE_IDS` (sem
   isso o sistema deixa de reconhecer quem já paga) e publica.
4. Confira a página de planos e abra um pagamento sem concluir: o valor tem de ser o novo. O sistema recusa valor diferente do
   catálogo.
5. Só então ARQUIVE o preço antigo na Stripe. Quem já assina continua nele.
6. Não use "atualizar preço" dentro da assinatura de ninguém. Quem trocar de plano depois entra no preço novo.

### 1.250 Busca por texto da vitrine (migração 003512)

A busca guarda o texto de cada perfil do catálogo e monta só os que vão na página. Com a prontidão invalidada de uma vez, a
vitrine e a busca seguem o valor gravado até a rotina passar, em vez de fazer a conta de cada estabelecimento.

- **Ordem:** depois da 003150, da 003410 e da 003451. O app pode vir antes ou depois.
- **A migração preenche o texto** dos que já existem, dentro do prazo de 180 s por comando.
- **Depois:** com o app ainda parado, rode `select public.brizu_reavaliar_prontidao(2000);` até devolver 0. Passos 149b e 250 do
  `pos-voo-migracoes.sql` têm de terminar em `ok`.
- **Limite:** depois de uma mudança nos direitos dos planos, a vitrine pode mostrar por um tempo o botão de reservar de quem
  perdeu o direito. A reserva recusa na hora. Suspenso ou oculto some na hora.
- **Voltar atrás:** `docs/deploy/rollback/20261124003512-desfaz-busca-por-texto-gravado.sql`.

### 1.227 Clube de assinatura do cliente (migração 003486)

O plano do clube existia, mas ninguém conseguia entrar em um. Agora o estabelecimento escolhe os serviços e a quantidade de cada
plano, inclui o cliente e marca "Recebi". O benefício é descontado no atendimento. Nada é cobrado on-line.

- **Ordem:** migração primeiro, app depois. O app antigo com ela segue igual. O app novo sem ela mostra erro em Clubes e em
  Pacotes do cliente.
- **Antes do push:** o passo 227 do `pre-voo-migracoes.sql` conta planos e assinaturas antigas. Nada delas é mudado: plano com
  benefício em outro formato pede a escolha dos serviços de novo.
- **Depois da migração:** o passo 227 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** seis rotinas novas, só para quem está logado.
- **Depende da 003465, da 003479 e da 003483:** sem uma delas, a migração para com "aplique antes a" e o número da que falta.
- **Se der diferente:** a migração para com "trecho não encontrado uma única vez" se a comanda, as metas, a lista de comissões, a
  ficha do cliente ou a exportação mudaram desde a escrita dela. Nada fica pela metade.
- **O que dizer a quem usa:** entrar é pagar o primeiro período. Sem pagar, o benefício vale 7 dias e pausa; com 30 dias o clube
  acaba. O que sobra não passa para o período seguinte. A comissão segue a chave "Comissão em
  sessão de pacote": o valor do período é dividido na proporção do preço de cada serviço; o uso que sobra não gera comissão.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003486-desfaz-clube-com-beneficios.sql`. Ele para se
  algum cliente tem período pago pela frente: encerre e devolva pela tela antes.

### 1.156 O profissional bloqueia a própria agenda (migração 003416)

- **O que muda:** em "Minha agenda", o profissional fecha um período da própria agenda, com motivo e sem aprovação, vendo
  antes quem já está marcado. Nada é cancelado. A gestão recebe push (sem o motivo) e um item no sino por 3 dias, vê o
  motivo em "Bloqueios" e pode remover. Ele só remove o que lançou.
- **Ordem:** migração primeiro, app depois. O app antigo segue funcionando com o banco novo; o app novo com o banco antigo
  não carrega a lista de bloqueios.
- **Depois da migração:** o passo 156 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003416-desfaz-profissional-bloqueia-a-propria-agenda.sql`; regere a ACL do corte. Os
  bloqueios já lançados ficam, e só a gestão os remove.

### 1.157 A lista de espera continua depois do primeiro aviso (migração 003417)

- **O que muda:** quem recebe o aviso de uma vaga e não reserva continua na lista até o fim da janela, e recebe a próxima.
  A mensagem leva o link da agenda e diz que a vaga é de quem reservar primeiro. Vaga já ocupada, bloqueada ou passada não é
  oferecida. A mesma pessoa recebe no máximo um aviso por hora. O cadastro pergunta serviço e profissional.
- **Dado que muda:** quem estava preso em "Oferecida" volta a "Aguardando" e pode ser avisado de novo.
- **Ordem:** migração primeiro, app depois. O app antigo segue funcionando com o banco novo.
- **Depois da migração:** o passo 157 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003417-desfaz-fila-de-espera-continua.sql`; regere
  a ACL do corte. Quem já foi avisado volta para "Oferecida".

### 1.122 Pedido para apagar os dados de quem não tem conta (migração 003392, R64-G)

Só quem entrava no app conseguia pedir. Agora a gestão registra pela ficha do cliente, e a pessoa pede em `/lgpd` com um código no
celular. Os dois caem em Pedidos LGPD, com prazo de 15 dias.

- **Ordem:** a migração antes do app. O login por WhatsApp do app novo lê a coluna `wa_otp_codes.finalidade` e não funciona sem ela.
  O app antigo segue funcionando com a migração, e o código pedido antes dela continua valendo.
- **Depois da migração:** o passo 122 do `pos-voo-migracoes.sql` responde "ok".
- **Depois do app:** entre uma vez pelo código do WhatsApp. Depois, em `/lgpd`, peça com o seu número num estabelecimento de prova que
  tenha a sua ficha, e veja o pedido em Pedidos LGPD. "Apagar os dados" só libera depois de dizer como conferiu a pessoa.
- **Depende de:** `OTP_WA_INSTANCE` (o número do Brizu no WhatsApp), `OTP_HMAC_SECRET` e o "não sou robô", os mesmos do login. Sem um
  deles, a página diz que não foi possível enviar o código.
- **Estabelecimento suspenso, fora da vitrine ou com o plano vencido:** continua recebendo e respondendo.
- **ACL do corte:** muda (três funções novas); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003392-desfaz-pedido-sem-conta.sql`, que PARA se já houver
  pedido feito no balcão ou pela página.

### 1.208 Custo de IA por estabelecimento (migração 003468)

- **O que muda:** `ai_usage_logs` ganha as medidas de cache, áudio e voz, e a plataforma uma soma por mês. Nada do que
  existe é reescrito: os meses anteriores ficam sem áudio e voz.
- **Ordem:** migração antes do app. O app novo sem ela não grava consumo nenhum (as colunas não existem), sem derrubar a
  Sofia. O app antigo com ela continua gravando como antes.
- **Depois da migração:** o passo 208 do `pos-voo-migracoes.sql` responde "ok".
- **Limpeza:** a rotina diária passa a apagar o registro de consumo com mais de 13 meses.
- **Áudio e voz:** a transcrição grava os segundos que o provedor informa e a voz grava os caracteres do texto. Não há preço
  por minuto nem por caractere na lista: o custo estimado e o aviso diário não os somam, e a tela marca o mês como "pelo
  menos", com o nome do modelo.
  Quando houver as tabelas dos provedores, o preço entra em `src/data/precos-de-ia.ts` (por modelo) e a conta em
  `src/lib/plataforma/custo-de-ia.ts` (hoje, linha com segundos ou caracteres vira "sem preço").
- **Limite aceito na análise do contato:** quando o teto do dia recusa e a devolução da marca falha no banco, a conversa
  espera 2 minutos para aceitar novo pedido (fica no log, "não devolveu a marca da análise recusada").
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003468-desfaz-custo-de-ia.sql`. Perde as medidas
  novas; os tokens de texto ficam.

### 1.219 Pedido de correção (migração 003567)

Além de apagar, a pessoa sem conta pode pedir para corrigir um dado, na página ou no balcão. A gestão corrige pelo próprio pedido, só nos
campos marcados, e ele fica respondido. Vale também com o plano vencido, sem liberar a edição da ficha.

- **Ordem:** depois da 003392, da 003480, da 003507 e da 003538, e antes do app. O app antigo continua funcionando.
- **Depois da migração:** o passo 219 do `pos-voo-migracoes.sql` responde "ok".
- **Telefone:** só muda para quem foi visto pessoalmente ou mostrou documento. Em ficha com conta, telefone e e-mail só mudam pela pessoa.
- **ACL do corte:** muda (duas funções novas, duas com parâmetros novos); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003567-desfaz-correcao-pelo-pedido.sql`. Ele PARA se já há
  pedido de correção e diz o que fazer.

### 1.219 A plataforma corrige quando falta gestão (migração 003740)

Sem ninguém da gestão com acesso, a plataforma aplica o que a própria pessoa pediu: nome, telefone (número novo provado por código),
e-mail (só retirar) e aniversário (se não cruzar os 18 anos). Ela vê só o valor de hoje e o pedido daquele campo. O resto fica aberto.

- **Ordem:** depois da 003567 e antes do app. O app antigo continua funcionando.
- **Depois da migração:** o passo 740 do `pos-voo-migracoes.sql` responde "ok".
- **Aviso à pessoa:** sai pela instância `OTP_WA_INSTANCE`, na rotina `brizu-lgpd-arquivos`, das 9h às 21h no relógio do
  estabelecimento. Sem a instância ou com falha, a tela da plataforma mostra "Não foi possível avisar".
- **ACL do corte:** muda (seis funções novas); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003740-desfaz-plataforma-corrige-pelo-pedido.sql`.

### 1.208 Custo de WhatsApp na margem (migração 003741)

A tela de custos passa a somar o WhatsApp ao gasto de IA, e o aviso de 30% e 100% da mensalidade usa a soma.

- **Ordem:** depois da 003468 e antes do app. O app antigo continua funcionando.
- **Depois da migração:** rode o `indices-pos-deploy.sql` (índice 5, sem parar as mensagens). Depois, os passos 2 e 741 do
  `pos-voo-migracoes.sql` respondem "ok".
- **Depois do app:** cadastre a tarifa por mensagem em Custos de IA e WhatsApp. Sem ela a tela diz "não configurado". Não há
  valor de fábrica: use o da fatura do seu provedor (0 se o envio não custa).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003741-desfaz-custo-do-whatsapp.sql`.

### 1.221 Avisos de prazo dos Pedidos LGPD (migração 003507)

O pedido só aparecia para quem abrisse a tela. Agora a dona, as sócias e a administração recebem e-mail e aviso no aparelho quando ele
chega, faltando 5 dias, quando vence e depois a cada 7 dias. A gerência recebe só o da chegada.

- **Ordem:** depois da 003392 e antes do app.
- **Depois da migração:** o passo 221 do `pos-voo-migracoes.sql` responde "ok".
- **Sem agendamento novo:** os avisos saem na rotina `brizu-lgpd-arquivos` (a cada 10 minutos), das 9h às 21h no
  relógio de cada estabelecimento: o que ele confirmou ou, sem resposta, o do município.
- **Depende de:** `RESEND_API_KEY` e `EMAIL_FROM` para o e-mail, e das chaves VAPID para o aviso no aparelho. Sem nenhum dos dois, a
  plataforma mostra "Nenhum aviso foi entregue" no pedido vencido.
- **Depois do app:** faça um pedido num estabelecimento de prova e espere até 10 minutos pelo e-mail.
- **Pedidos já abertos:** cada um recebe o aviso do momento em que está, uma vez.
- **ACL do corte:** muda (duas funções novas); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003507-desfaz-avisos-do-pedido-lgpd.sql`.

### 1.252 A plataforma responde quando falta gestão (migração 003480)

Se toda conta da gestão (dona, sócia, administração e gerência) está bloqueada além do prazo ou excluída, a plataforma pode apagar os
dados ou recusar o pedido em Pedidos LGPD das lojas. Com uma pessoa da gestão com acesso, o banco recusa.

- **Ordem:** antes do app. Tanto faz antes ou depois da 003507.
- **Depois da migração:** o passo 252 do `pos-voo-migracoes.sql` responde "ok".
- **Gestão que mudou ou foi bloqueada depois do pedido:** a tela exige justificativa por escrito, que o estabelecimento lê. Abrir e
  responder ficam na auditoria. Pedido anterior à migração sempre pede: não se sabe quando a gestão mudou antes dela.
- **ACL do corte:** muda (duas funções novas); o `reconciliar-acl-funcoes.sql` deste commit já as traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003480-desfaz-plataforma-atende-pedido-lgpd.sql`.
  Ele PARA se a plataforma já respondeu algum pedido. As datas em que a gestão mudou se perdem; ao refazer, valem as da nova
  migração.

### 1.253 A equipe não muda sem registro (migração 003515)

Entrar, sair e mudar de papel na equipe, e trocar a dona, gravam a auditoria na mesma transação. Se o registro falha, a mudança não
acontece, e a pessoa lê que nada mudou e que pode tentar de novo.

- **Ordem:** antes do app. O app novo troca a dona pela rotina desta migração.
- **Depois da migração:** o passo 253 do `pos-voo-migracoes.sql` responde "ok".
- **Antes de abrir ao público**, o resultado esperado é zero. Se der outro número, PARE e avise: "Recriar owner" gravava o e-mail do
  novo dono, e auditoria não se reescreve sem decisão.

  ```sql
  select count(*) from public.platform_audit_log where action = 'recovery.recreate_owner' and metadata ? 'email';
  ```

- **ACL do corte:** muda (uma função nova); o `reconciliar-acl-funcoes.sql` deste commit já a traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003515-desfaz-auditoria-da-equipe.sql`. Os registros ficam.

### 1.262 O histórico da equipe em Acessos (migração 003523)

A dona e as sócias veem quem entrou, saiu ou mudou de papel, quando e por quem. A administração não vê.

- **Ordem:** depois da 003515, que grava os registros, e antes do app.
- **Depois da migração:** o passo 262 do `pos-voo-migracoes.sql` responde "ok".
- **Depois do app:** entre como dona em Acessos. O cartão "Histórico da equipe" diz desde que dia as mudanças são registradas.
- **ACL do corte:** muda (uma função nova); o `reconciliar-acl-funcoes.sql` deste commit já a traz.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003523-desfaz-historico-da-equipe.sql`. Nenhum registro se perde.

### 1.254 Atendimento concluído sem comissão (migração 003516)

- **Muda no dia:** em Minhas comissões, o profissional vê os próprios atendimentos dos últimos 90 dias sem comissão, com o
  motivo, e pode pedir. Em Comissões, a dona e a sócia veem quantos são, por motivo, e respondem os pedidos. Nada é criado sozinho.
- **Serviço novo:** o campo de comissão começa vazio, e vazio usa o percentual do profissional. Serviço já cadastrado não muda;
  o que está em 0% continua sem gerar comissão até alguém mudar.
- **Ordem:** depois da 003474 e ANTES do app: as telas novas chamam as cinco rotinas daqui.
- **Depois da migração:** o passo 254 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram cinco rotinas, só para `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003516-desfaz-atendimento-sem-comissao.sql`, ANTES do da 003474. As comissões criadas ficam. Guarde antes: `\copy private.brizu_pedidos_de_comissao to 'pedidos-3516.csv' csv header`.
  Havendo linhas, o arquivo só roda com `SET brizu.historico_guardado = 'sim';` antes, na mesma sessão. Depois, regere a ACL do
  corte.

### 1.272 Comissão de atendimento desfeito (migração 003532)

- **Muda no dia:** em Comissões, a dona e a sócia veem quanto já foi devolvido ao cliente no atendimento de cada comissão, na
  lista e antes de "Pagar tudo". Nenhum valor muda sozinho. O profissional não vê esse aviso.
- **Por baixo:** atendimento que deixa de estar concluído cancela a comissão pendente, com o motivo; a paga fica marcada. Concluído
  de novo, volta a mesma linha. Hoje nenhuma tela desfaz conclusão.
- **Ordem:** depois da 003516. O app antigo continua funcionando com ela.
- **Antes:** conte as pendentes de atendimento que não está concluído. O esperado é zero; a migração não mexe nelas:
  `select count(*) from public.commissions c join public.appointments a on a.id = c.appointment_id where c.status = 'pending' and a.status <> 'completed';`
- **Depois da migração:** o passo 272 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** não muda: as três rotinas novas são internas.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003532-desfaz-comissao-de-atendimento-desfeito.sql`, ANTES
  do da 003516. Some o motivo escrito nas canceladas.

### 1.279 Desfazer conclusão (migração 003540)

- **Muda no dia:** num atendimento concluído, a dona, a sócia, a administração e a gerência podem desfazer, com motivo, no dia da
  conclusão ou até 3 horas depois. Voltam a receita, os pontos, o material e a comissão. O cliente não é avisado.
- **Recusa** quando o dinheiro já andou: comanda fechada, devolução ao cliente, comissão paga ou pontos já usados. A tela diz o
  que fazer no lugar.
- **Ordem:** depois da 003532 e ANTES do app: o botão chama as duas rotinas daqui.
- **Depois da migração:** o passo 279 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram duas rotinas, só para `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003540-desfaz-desfazer-conclusao.sql`, ANTES do da 003532. O que já foi desfeito continua desfeito. Depois, regere a ACL do corte.

### 1.295 Quem fez o serviço da comanda (migração 003558)

- **Muda no dia:** o serviço que a equipe inclui na comanda pode dizer quem fez. Ao fechar, a comissão dele nasce pendente, uma por
  serviço, pelo preço cobrado e sem o desconto da conta. O serviço do agendamento segue como era. Produto não entra.
- **Sem dizer quem fez:** a comanda fecha assim mesmo, com aviso. A dona e a sócia dizem depois, em Comissões, por 90 dias.
- **Comandas já fechadas:** nada nasce sozinho. As dos últimos 90 dias aparecem em Comissões para a dona dizer quem fez, se quiser.
- **Metas:** não mudam. O serviço incluído na comanda não conta, e as telas de metas dizem isso.
- **Ordem:** depois da 003485 e da 003532 e ANTES do app. Vale antes ou depois da 003525. Com a 003559, esta vem primeiro.
- **Depois da migração:** o passo 295 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** entram três rotinas, só para `authenticated`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003558-desfaz-quem-fez-o-servico-da-comanda.sql`, ANTES do da 003532. As comissões criadas ficam, sem dizer de onde vieram; as duas consultas do cabeçalho guardam a origem. Havendo serviço
  marcado, o arquivo só roda com `SET brizu.historico_guardado = 'sim';` antes, na mesma sessão. Depois, regere a ACL do corte.

### 1.158 O cliente entra na lista de espera (migração 003590)

- **O que muda:** no dia sem horário, a página de agendamento oferece o aviso de vaga. Só quem entrou na conta e confirmou o
  telefone por SMS entra na lista; os outros leem o que falta fazer. A pessoa vê os pedidos e sai em Minha conta. A equipe
  vê, na lista, quem foi pedido pelo cliente.
- **Limites:** 3 pedidos em aberto por pessoa em cada estabelecimento, para os 14 dias que a página oferece. Ficam em
  `private.brizu_limites_da_fila`.
- **Sem WhatsApp ligado:** a página não promete aviso e manda falar com o estabelecimento.
- **Ordem:** depois da 003417 (item 1.157). Migração primeiro, app depois. O app antigo segue funcionando com o banco novo.
- **Depois da migração:** o passo 158 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003590-desfaz-cliente-entra-na-fila.sql`, antes do
  da 003417; regere a ACL do corte. Ninguém sai da lista: some só a marca de quem pediu.

### 1.168 Configurar o emissor de nota fiscal (migração 003600, R66)

A tela Nota fiscal guarda a chave do emissor de cada estabelecimento, cifrada, e o texto e o código de cada serviço. Dona, sócia
e administração cadastram, testam e trocam; só dona e sócia removem. Nenhuma nota é emitida nesta fatia, e a chave precisa
estar no ambiente de testes do emissor.

- **Ordem:** migração antes do app: sem ela, a tela Nota fiscal mostra erro ao abrir. O resto do app não muda.
- **`MOTOR_FISCAL_URL`:** só a plataforma define. Sem ela, a tela diz que a configuração ainda não está disponível e não aceita chave:
  é o estado certo até o motor estar no ar, com cópia de segurança. Exige `https`.
- **Confirmação extra:** cadastrar, testar, trocar e remover a chave, e cancelar nota, pedem entrada de até 15 minutos. Quem confere
  é o banco (003415), pela sessão de quem pede (`src/lib/fiscal/confirmacao-extra.server.ts`); o suporte nunca passa. Por isso a
  `MOTOR_FISCAL_URL` é agora o que abre a tela: só a defina com a 003415, a 003433 e a 003453 no banco.
- **Cofre:** usa a mesma chave mestra das outras credenciais (`QUEST_TOKEN_ENCRYPTION_KEY`, no Vault). Trocá-la sem recifrar
  invalida as chaves cadastradas: a tela passa a pedir que a chave seja cadastrada de novo. Vale também para as que estão nas notas
  em aberto (`private.brizu_notas.chave_cifrada`, item 1.299): sem recifrar, só a chave cadastrada e testada de novo, da mesma
  conta, as atende.
- **Depois da migração:** o passo 168 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): entram seis
  funções, só para `service_role`.
- **Não abrir a emissão de verdade** antes da 003453 (o suporte que entra como a dona), do contador e da homologação.
- **BLOQUEIA a emissão de verdade: `&`, `<` e `>` no nome do serviço.** Quem monta o XML é o motor, e o Brizu manda o texto como
  está. No ambiente de testes do emissor, cadastre um serviço chamado `Corte & barba <teste>`, feche uma comanda com ele, peça a
  nota e baixe o XML. Só passa se a nota sair autorizada, o XML abrir sem erro e a descrição, lida por um leitor de XML, for
  exatamente `Corte & barba <teste>`. Nota recusada, XML quebrado ou texto diferente: **não ligue** e corrija o motor antes.
  Com o motor `f011ee71` e o dublê da SEFIN o texto já sai certo (`contrato-do-motor.test.ts`, 01/01/2027); falta esta prova no
  ambiente de testes de verdade.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003600-desfaz-emissor-de-nota-da-loja.sql`. As chaves
  cadastradas se perdem.

### 1.169 A nota fiscal da comanda (migração 003601, R66)

A equipe de atendimento pede a nota de uma comanda fechada. A rotina `brizu-notas-fiscais`, a cada minuto, envia ao emissor do
estabelecimento, confere o que ficou sem resposta e guarda o XML e o PDF. Nesta fatia toda nota é de teste, sem valor fiscal, e a
tela diz isso. Quem não cadastrou emissor não vê nada novo na comanda.

- **Ordem:** a 003600, depois a 003601, depois o app. Entre a migração e o app, a rotina chama um endereço que ainda não existe
  e recebe 404: é inofensivo, não há nota na fila.
- **Depois da migração:** o passo 169 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): entram doze
  funções, só para `service_role`.
- **Rotina:** se `CRON_SECRET` ou o endereço do app mudarem, `select public.brizu_agendar_notas_fiscais();` tem de devolver true.
- **Monitorar:** `/api/public/hooks/notas-fiscais` responde 503 quando há falha ou nota em conferência há mais de 24 horas. Nessa
  situação a dona recebe um e-mail por nota; se ele não sair, a rotina repete a cada hora. Nunca apague a linha nem peça outra nota: a primeira pode ter saído. Confira
  no emissor.
- **Quantas por minuto:** cinco por chamada da rotina, que roda uma vez por minuto para a plataforma inteira: perto de 300 por
  hora. Duas chamadas ao mesmo tempo levam cinco cada, sem repetir nota. O número está só em `NOTAS_POR_VEZ`, em
  `src/lib/fiscal/rotina-das-notas.server.ts`. Passou disso, a nota espera na fila e a comanda diz "Nota na fila"; nenhuma se
  perde. Olhe num sábado à tarde:
  `select count(*), now() - min(proxima_em) as espera from private.brizu_notas where estado = 'na_fila' and proxima_em <= now();`
  Com espera acima de 15 minutos, passe para 10, e depois para 20, que é o teto do banco. Antes de cada aumento, confira o limite
  de pedidos do emissor. Acima de 20 é preciso migração.
- **Trocar de CNPJ ou remover a chave com nota em aberto:** resolvido pela 003607 (item 1.299). As duas sobem juntas.
- **Aviso do emissor:** ao passar no teste, a chave cadastra sozinha o endereço `/api/public/nota-avisada/<referência>`. Se o
  estabelecimento já usa o aviso com outro sistema, o Brizu não mexe, e a nota é conferida só pela rotina.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003601-desfaz-nota-da-comanda.sql`. Leia o cabeçalho: as notas
  guardadas se perdem no Brizu e continuam no emissor.

### 1.196 O banco confere o CNPJ do estabelecimento (migração 003602, R66)

Quem gerencia o estabelecimento podia gravar um CNPJ inválido direto pela API, e ele sairia no comprovante e na nota. O banco
passa a recusar, com a mesma regra da tela, inclusive o CNPJ novo, com letras. Vazio continua permitido.

- **Antes:** rode o passo 196 do `pre-voo-migracoes.sql`. Ele conta os CNPJs inválidos que já existem. A migração não mexe neles, e
  eles não travam nenhuma outra edição: só são conferidos quando alguém os troca. Se houver algum, avise a dona.
- **Ordem:** migração antes do app. Na importação de planilha, o app novo cria o estabelecimento sem o CNPJ inválido e anota isso
  no histórico; o app antigo, só até ser trocado, perde a linha inteira.
- **Depois da migração:** o passo 196 do `pos-voo-migracoes.sql` responde `ok`. Nada muda na lista de permissões do corte.
- **Restaurar cópia:** a cópia inteira põe os gatilhos depois dos dados, e nada muda. Restaurar só os dados por cima do banco pronto
  pede `pg_restore --data-only --disable-triggers`, ou um CNPJ antigo inválido interrompe a carga de `shops`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003602-desfaz-cnpj-valido-no-banco.sql`. Nenhum dado se perde.

### 1.201 A entrega da nota fiscal (migração 003603, R66)

A equipe de atendimento baixa o XML e o PDF na comanda. A cliente vê e baixa, em Histórico, só as notas de verdade da própria
conta. Enquanto toda nota for de teste, ela não vê nada sobre nota. O arquivo da equipe leva "teste-sem-valor-fiscal" no nome.

- **Ordem:** a 003601, as que somam prazos ao descarte (003432, 003433, 003434 e 003445) e a 003453 (sessão de suporte)
  antes; depois a 003603; depois o app. Sem a 003453 a migração para com
  "Falta private.brizu_em_suporte()", e nada muda.
- **Entre a migração e o app:** o app antigo continua guardando os arquivos; só o número da nota fica vazio.
- **Depois da migração:** o passo 201 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): entram duas
  funções só para `authenticated`, e `brizu_nota_guardar` muda de assinatura.
- **Quem baixou:** cada download fica em `private.brizu_nota_downloads` por 12 meses e sai pela rotina
  `brizu-descarte-do-que-venceu`. O limite é de 60 por pessoa por hora.
- **Configuração do emissor:** quem entra por link ou código passa a poder configurar. O que se recusa agora é a sessão aberta
  pelo suporte, pela 003453.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003603-desfaz-entrega-da-nota.sql`. O registro de quem baixou
  e o número da nota se perdem; os arquivos ficam. Para desfazer também a 003601, desfaça esta primeiro.

### 1.222 Cancelar a nota fiscal e o profissional parceiro (migrações 003604 e 003605, R66)

A dona e a sócia pedem o cancelamento de uma nota emitida, com motivo e explicação. A nota só aparece cancelada quando o emissor
confirma, e o XML e o PDF continuam guardados. Depois disso a comanda aceita outra nota. Devolver dinheiro não cancela a nota nem
depende dela: a comanda só avisa que a nota continua valendo.

- **Ordem:** a 003603 antes; depois a 003604; depois o app. O app antigo funciona com o banco novo.
- **Sem `MOTOR_FISCAL_URL`,** a tela manda cancelar direto no emissor, e o servidor recusa o pedido. Com ela, cancelar pede entrada
  de até 15 minutos (003415).
- **Depois da migração:** o passo 222 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): entram cinco
  funções só para `service_role`.
- **Sem resposta do emissor:** a rotina `brizu-notas-fiscais` pergunta por 24 horas e para. A tela manda conferir no emissor, a dona
  recebe um e-mail, e a rotina responde 503 por um dia, com `cancelamentosSemDefinicao` no corpo. Para ver os casos:
  `select shop_id, nota_id, motivo, tentativas, mudou_em from private.brizu_nota_cancelamentos where estado = 'sem_definicao';`
- **O que fica guardado:** quem pediu, quando, por quê e a resposta, junto da nota e pelo mesmo tempo. A explicação foi para o
  emissor e não é apagada com a ficha do cliente; a tela pede para não escrever nome, e CPF, CNPJ e telefone são recusados.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003604-desfaz-cancelar-nota.sql`. O registro dos cancelamentos
  se perde. O arquivo para, sem mudar nada, se alguma comanda já fez outra nota depois da cancelada.

A 003605 traz "Preciso emitir nota?" e a pergunta do profissional parceiro, em Nota fiscal. Quem trabalha com parceiro não emite
pela comanda, porque a nota precisa separar a parte de cada um.

- **Ordem:** a 003604, depois a 003605, depois o app. Entre a migração e o app, quem tem mais de um profissional ativo e pede nota
  lê "Não encontramos esta comanda"; nada é gravado. A nota que já estava na fila espera a resposta.
- **Janela conhecida:** da reserva da nota até o envio. Se o "sim" chegar nesse instante, a nota ainda não enviada sai. A tela Nota
  fiscal diz qual foi e leva à comanda, onde a dona ou a sócia cancela. Conferir de novo antes do envio não fecharia a janela.
- **Depois da migração:** o passo 222b responde `ok`. Regere a ACL do corte: entram duas funções só para `service_role`.
- **Emissão de verdade:** o gatilho `brizu_producao_exige_resposta` recusa ligar para quem não respondeu que não tem parceiro. Não
  o desligue para contornar uma recusa: peça a resposta.
- **Voltar atrás:** desfaça antes da 003604: `docs/deploy/rollback/20261124003605-desfaz-preciso-emitir-nota.sql`. As respostas se
  perdem. O arquivo para se houver emissão de verdade ligada. Depois, gere a ACL do corte
  de novo a partir do banco: a lista do repositório cita as duas funções, que deixaram de existir, e daria erro.

### 1.298 Notas do mês (migração 003606, R66)

A dona, a sócia e a administração veem num lugar só as comandas fechadas do mês e em que pé está a nota de cada uma. Marcam "Já
resolvi fora do Brizu" quando a nota saiu direto no emissor ou o contador dispensou, com quem, quando e desfazer. O dia combinado
com o contador é o que o estabelecimento informa. O arquivo do contador passa a dizer o número e a situação da nota, sem mudar
valor, linha nem total. Nada aqui emite nota, e a comanda com devolução continua sem emitir pelo app.

- **Ordem:** a 003598 (que já depende da 003433, da 003465 e da 003494) e a 003605 antes; depois a 003606; depois o app. A migração
  para com mensagem se faltar uma das duas. O arquivo do contador só mostra as colunas novas com o app que as conhece; o app de
  antes ignora o que vem a mais.
- **Quem for mexer em `brizu_exportar_para_o_contador` depois** (a frente do vale-presente): troque só o trecho, e não recrie a
  função, ou a nota some do arquivo.
- **Com o envio de notas fechado:** a tela diz isso e serve para conferir o mês. Não é defeito.
- **Depois da migração:** o passo 298 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): entram quatro
  funções, só para `service_role`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003606-desfaz-notas-do-mes.sql`, antes de
  desfazer a 003605 ou a 003598. O arquivo para, sem mudar nada, se houver comanda marcada como resolvida fora: sem a marca, ela emitiria em dobro. O dia
  do contador e o registro das marcas desfeitas se perdem. Depois, gere a ACL do corte de novo a partir do banco.

### 1.299 A nota guarda a chave com que saiu (migração 003607, R66)

Trocar de CNPJ, ou remover a chave, com nota em aberto deixava essa nota sem conferência, prendia a comanda e perdia o XML e o PDF
que faltavam. Agora a chave fica na nota, cifrada, desde o envio, e é com ela que a rotina confere, baixa e cancela.

- **Ordem:** a 003604 e a 003605 antes (a migração para com mensagem se faltarem); depois a 003607; depois o app. O app de antes
  funciona com o banco novo.
- **Por quanto tempo a chave fica:** até não haver resposta, arquivo ou cancelamento pendente. A rotina de cada minuto a apaga,
  mesmo com o motor desligado. Quem remove a chave é avisado disso na tela.
- **Chave nova da mesma conta no emissor:** ao passar no teste, substitui a das notas em aberto daquela conta, e a antiga pode ser
  cancelada. Chave de outra conta nunca alcança nota já enviada, nem com o mesmo CNPJ: no motor a referência só é única dentro da
  conta (`uq_invoices_tenant_idempotency_key`), e repetir o pedido em outra faria uma segunda nota. A conta é o `id` de `/v1/me`.
  Chave testada antes desta migração não tem conta gravada: teste de novo antes de trocá-la.
- **Cancelar uma nota já completa depois de trocar de conta ou remover a chave:** o Brizu já não tem a chave dela, e o app responde
  que falta configurar. Cancele direto no emissor, ou cadastre e teste uma chave da conta que emitiu. É o preço de não guardar chave
  sem uso.
- **O que continua sem saída pelo app:** a chave da nota foi cancelada no emissor, e não há outra da mesma conta cadastrada. Ninguém
  sabe se a nota saiu, então a comanda não aceita outra, e a dona recebe o e-mail de nota sem resposta. Cadastrar e testar uma chave
  daquela conta resolve. Para ver as notas em aberto que a chave de hoje
  não atende, e as que ficaram sem chave (paradas desde antes desta migração, com a chave já trocada):
  `select n.shop_id, n.id, n.estado, n.motivo, n.chave_cifrada is null as sem_chave from private.brizu_notas n where private.brizu_nota_em_aberto(n.id) and (n.chave_cifrada is null or not exists (select 1 from private.brizu_emissor_da_loja e where e.shop_id = n.shop_id and e.chave_cifrada = n.chave_cifrada));`
  É consulta de acompanhamento: linha com `sem_chave` falso não é erro, a rotina segue com a chave da nota. Com `sem_chave`
  verdadeiro, a rotina não a atende: confira a nota direto no emissor. A nota em `falta_configurar` que o emissor nunca viu não aparece, de
  propósito: ela não saiu, e o próximo pedido da comanda a substitui (`tests/sql/nota-da-comanda.sql`, caso do CNPJ que mudou, e
  `tests/sql/chave-na-nota.sql`, nota 8). O parecer do Codex de 30/12/2026 que pedia para incluí-la na consulta antiga era falso-positivo.
- **Depois da migração:** o passo 299 do `pos-voo-migracoes.sql` responde `ok`. Regere a ACL do corte (Etapa 4): `brizu_emissor_testado` muda
  de assinatura, só para `service_role`.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003607-desfaz-chave-na-nota.sql`, antes de desfazer a 003606, a
  003605, a 003604 ou a 003601. O arquivo para, sem mudar nada, se houver nota em aberto que a chave de hoje não atende.
  Regere a ACL do corte depois: a assinatura de `brizu_emissor_testado` volta.

## Etapa 2 — Abrir a janela

### 2.1 Parar o app antigo

- **Fazer:** avisar as lojas e **parar** a aplicação de produção no Coolify,
  todas as instâncias.
- **Comando:** nenhum. É feito no painel do Coolify (Stop).
- **Esperado:** o site deixa de responder.
- **Se der diferente:** se alguma instância seguir no ar, não comece as
  migrações.
- **Voltar atrás:** **Start** no Coolify, com a mesma versão. Enquanto
  nenhuma migração tiver rodado, isso desfaz a janela por completo.

### 2.2 Repetir as conferências do R2

- **Fazer:** com o app parado, rodar de novo o passo 1 e o passo 1b de
  `docs/deploy/pre-voo-migracoes.sql`.
- **Esperado:**
  - **Passo 1:** o mesmo resultado já conferido na etapa 1.2.
  - **Passo 1b:** `ultimo_pix_criado` anterior à parada.
- **Se der diferente:** um Pix novo nasceu antes da parada. Confira-o na
  Woovi antes de seguir.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 2.3 Índices da fila antes do push (20261124002670, CONCURRENTLY)

- **Fazer:** antes do `supabase db push`, com o app parado, criar os cinco
  índices da fila de eventos sem bloquear escrita. O arquivo não tem
  transação (CONCURRENTLY não roda dentro de `BEGIN`). Depois, a migração
  20261124002670 só recria a função, porque os índices já existem
  (`IF NOT EXISTS`).
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/pre-voo-indices-20261124002670-concurrently.sql`
- **Esperado:** cinco `CREATE INDEX`, sem erro. Conferir antes e depois:
  `select c.relname, i.indisvalid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname like 'idx_outbox_fila%';`
  com cinco linhas e `indisvalid = t` em todas.
- **Se der diferente:** um índice inválido de uma tentativa anterior (com o
  mesmo nome) faz o `IF NOT EXISTS` pular, e a migração deixaria o índice
  inválido. Nesse caso: `DROP INDEX CONCURRENTLY` do inválido e rodar este
  passo de novo. Erro no meio: não seguir para a etapa 3.
- **Voltar atrás:** `DROP INDEX CONCURRENTLY IF EXISTS` dos cinco nomes
  (`idx_outbox_fila_msg_imediato`, `idx_outbox_fila_outros_imediato`,
  `idx_outbox_fila_msg_retentativa`, `idx_outbox_fila_outros_retentativa`,
  `idx_outbox_fila_recuperacao_campanha`). Se a migração 20261124002670 já
  tiver rodado, o rollback dela (`docs/deploy/rollback/20261124002670-volta-para-2660.sql`)
  já remove os índices.

### 2.4 Índices da fila da Sofia antes do push (20261124002960, CONCURRENTLY)

- **Fazer:** antes do `supabase db push`, com o app parado, criar os três
  índices de `sofia_dispatch_outbox` e o de `integration_logs` (saúde da
  Sofia) sem bloquear escrita. O arquivo não tem
  transação. Depois, a migração 20261124002960 não constrói nada (`IF NOT
EXISTS`).
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/pre-voo-indices-20261124002960-concurrently.sql`
- **Esperado:** quatro `CREATE INDEX`, sem erro; o bloco do fim do arquivo
  falha se algum índice ficou faltando ou inválido (e a migração também).
  Conferir depois:
  `select c.relname, i.indisvalid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname in ('sofia_dispatch_outbox_expirada_por_idade_idx', 'sofia_dispatch_outbox_em_processamento_idx', 'sofia_dispatch_outbox_payload_a_zerar_idx', 'integration_logs_sofia_sem_registro_idx');`
  com quatro linhas e `indisvalid = t` em todas.
- **Se der diferente:** índice inválido de uma tentativa anterior: `DROP INDEX
CONCURRENTLY` dele e rodar este passo de novo. Erro no meio: não seguir para
  a etapa 3.
- **Voltar atrás:** `docs/deploy/rollback/20261124002960-desfaz-indices-concurrently.sql`
  (sem transação, `DROP INDEX CONCURRENTLY`). Os índices não atrapalham o app
  anterior; tirá-los é opcional.

### 2.5 Índice das revisões da Sofia antes do push (20261124002970, CONCURRENTLY)

- **Fazer:** antes do `supabase db push`, com o app parado, criar o índice de
  `integration_logs` que a saúde da Sofia usa para contar as respostas a
  conferir, sem bloquear escrita. O arquivo não tem transação. Depois, a
  migração 20261124002970 não constrói nada (`IF NOT EXISTS`).
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/pre-voo-indices-20261124002970-concurrently.sql`
- **Esperado:** um `CREATE INDEX`, sem erro; o bloco do fim do arquivo falha
  se o índice ficou faltando ou inválido (e a migração também). Conferir
  depois:
  `select c.relname, i.indisvalid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = 'integration_logs_sofia_a_revisar_idx';`
  com uma linha e `indisvalid = t`.
- **Se der diferente:** índice inválido de uma tentativa anterior: `DROP INDEX
CONCURRENTLY` dele e rodar este passo de novo. Erro no meio: não seguir para
  a etapa 3.
- **Voltar atrás:** `docs/deploy/rollback/20261124002970-desfaz-indices-concurrently.sql`
  (sem transação, `DROP INDEX CONCURRENTLY`). O índice não atrapalha o app
  anterior; tirá-lo é opcional.

---

## Etapa 3 — Migrações

### 3.1 Conferir o que vai ser aplicado

- **Fazer:** ligar a CLI do Supabase ao projeto de produção e listar as
  migrações pendentes sem aplicar nada.
- **Comando:**
  - `supabase link --project-ref <ref-do-projeto>`
  - `supabase db push --dry-run`
- **Esperado:** a mesma lista de `faltando` do passo 0 do pré-voo, na ordem
  dos arquivos de `supabase/migrations/`.
- **Se der diferente:** **BLOQUEADOR**. Descubra a diferença antes de
  aplicar.
- **Voltar atrás:** não se aplica, porque nada foi aplicado.

### 3.2 Aplicar as migrações

- **Fazer:** aplicar todas as pendentes, na ordem dos arquivos. Confira antes que o app antigo continua parado (etapa 2):
  a 003734 quebra a tela de comandas dele (1.734).
- **Comando:** `supabase db push`
- **Esperado:** todas aplicadas, sem erro. Os avisos abaixo são esperados e
  não param o push:
  - a 001480 lista as lojas fora do fuso (R9);
  - a 001490 lista expedientes divergentes, para conferir com a loja.

  Se a etapa 1.5 deu mais que 0, também é esperado que o push **pare na
  001600**, com as migrações anteriores já aplicadas: siga a etapa 3.3 e
  depois rode o push de novo.

- **Se der diferente** (o push para na migração que falhou e as anteriores
  ficam aplicadas):
  - **001400 falhou por Pix duplicado:** um Pix nasceu no meio. Volte à
    etapa 1.2 e rode o push de novo.
  - **001450, 001480, 001490, 001850 ou 001910 falharam por `lock_timeout` ou
    `statement_timeout`:** uma transação segurava a tabela. Confira
    `pg_stat_activity` (passo 8 das pré-checagens) e rode o push de novo.
    Essas migrações são idempotentes e nada foi gravado.
  - **001450 parou por "vestígio do formato antigo":** **BLOQUEADOR**. Precisa
    de revisão humana, como diz o comentário da migração.
  - **001850 parou por vínculo ou política estranha:** volte aos passos 4 e
    5 do pré-voo.
  - **001600 parou na trava de aprovação:** ver 3.3.
  - **002110 falhou por definição do índice:** existe um índice com o mesmo
    nome e outra definição. Confira-o antes de seguir.
  - **002020 falhou com `40P01` (deadlock):** colidiu com uma rotina do
    `pg_cron` ou com a exclusão de uma conta ao mesmo tempo. A migração é
    idempotente: confira `pg_stat_activity` e rode o push de novo. Não é
    BLOQUEADOR, a menos que se repita.
  - **Qualquer outro erro:** **BLOQUEADOR**. Pare, guarde a mensagem e não
    suba o app.
- **Voltar atrás:** as migrações só andam para a frente.
  - **Para continuar:** corrija a causa e rode o push de novo.
  - **Para desistir:** restaure o backup no ponto anotado na etapa 0.5, e só
    então religue a versão antiga (2.1).
  - **Para desfazer uma versão só**, sem restaurar o backup: o rollback dela
    em `docs/deploy/rollback/` (os arquivos que o ensaio da 0.4b listou, na
    ordem de `ordem-dos-rollbacks.txt`), da versão mais nova para a mais
    antiga, depois de desfazer o código que depende dela. O rollback volta o
    esquema, não o dado; as versões de `sem-rollback-por-desenho.txt` só
    voltam pelo backup. Nunca religue o app antigo sobre o
    banco já migrado: as exigências da 001740, da fidelidade e da 002080
    proíbem.

### 3.3 Só se o push parou na 001600: limpeza aprovada da Woovi

- **Fazer:** com o push parado na 001600 (as migrações anteriores já
  aplicadas, a ordem dos arquivos preservada), aplicar a 001600 à mão com a
  aprovação da dona na mesma sessão. A migração apaga de vez as colunas
  `woovi_*`, e é **irreversível**.
- **Comando:**
  1. Aplicar numa sessão própria que **para no primeiro erro**. O `SET` e o
     arquivo rodam na mesma sessão, na ordem:
     No terminal **bash** (Git Bash, Linux ou macOS):
     ```
     psql -X -v ON_ERROR_STOP=1 -c "SET brizu.aprovacao_limpeza_woovi = 'aprovado-pela-dona'" -f supabase/migrations/20261124001600_brizu_limpa_woovi_conta_loja.sql; echo "saida: $?"
     ```
     No **PowerShell**, porque lá o `$?` não é o número da saída:
     ```
     psql -X -v ON_ERROR_STOP=1 -c "SET brizu.aprovacao_limpeza_woovi = 'aprovado-pela-dona'" -f supabase/migrations/20261124001600_brizu_limpa_woovi_conta_loja.sql; "saida: $LASTEXITCODE"
     ```
     O psql para no primeiro erro e sai com 1 ou mais; sem erro, sai com 0.
  2. **Só com `saida: 0`**, conferir o resultado (só leitura):
     ```
     select count(*) as colunas_woovi_restantes from information_schema.columns where table_schema = 'public' and table_name = 'tenant_payment_accounts' and column_name like 'woovi%';
     select to_regclass('private.arquivo_woovi_conta_loja') is not null as arquivo_criado;
     ```
  3. **Só com `colunas_woovi_restantes = 0` e `arquivo_criado = true`**,
     registrar a versão:
     `supabase migration repair --status applied 20261124001600`
  4. Voltar à etapa 3.2 e rodar `supabase db push` de novo, para as migrações
     seguintes.
- **Esperado:** `saida: 0`, as duas conferências certas, o `repair`
  registrando a versão e o push seguinte começando na migração depois da 001600.
- **Se der diferente:**
  - **`saida` diferente de 0, ou conferência errada:** **BLOQUEADOR**.
    **Não** rode o `repair`. O arquivo roda numa transação só, então um erro
    não aplica nada. Guarde a mensagem e chame o responsável técnico.
  - **Esqueceu o `repair`:** o push seguinte tenta a 001600 de novo, para na
    trava e não apaga nada. Uma segunda execução aprovada também não faz nada,
    porque as colunas já não existem. Basta rodar o `repair` e seguir.
- **Voltar atrás:** só pelo backup (etapa 0.5). Os metadados ficam em
  `private.arquivo_woovi_conta_loja`; a chave Pix cifrada não é guardada.

### 3.4 Conferir o lote de fidelidade

- **Fazer:** confirmar que as cinco versões de 001800 a 001840 estão
  registradas.
- **Comando:**
  `select version from supabase_migrations.schema_migrations where version between '20261124001800' and '20261124001840' order by 1;`
- **Esperado:** cinco linhas: 001800, 001810, 001820, 001830 e 001840.
- **Se der diferente:** **BLOQUEADOR**. O lote vai junto. Não suba o app nem
  libere o resgate.
- **Voltar atrás:** igual a 3.2.

---

## Etapa 4 — ACL do corte (logo depois das migrações)

- **Fazer:** igualar quem pode executar cada função ao que as migrações
  definem. É obrigatório **antes** do servidor novo, porque o roteiro já cita
  a assinatura nova da 002080.
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f scripts/cutover/reconciliar-acl-funcoes.sql`
- **Esperado:** termina sem erro, numa transação só.
- **Se der diferente:**
  - O roteiro falha **sem mudar nada** se faltar o papel `anon`,
    `authenticated` ou `service_role`, ou se uma função citada não existir.
  - Função inexistente quer dizer que uma migração não foi aplicada: volte à
    etapa 3.
  - Qualquer erro é **BLOQUEADOR**. Não suba o servidor novo.
- **Voltar atrás:** não precisa. Rodado depois das migrações, o roteiro só
  repete o que elas já definiram. Se falhar, nada muda.

### 4.1 Esquema do PostgREST e ensaio dos payloads da agenda (2320 e 2370)

As migrações 20261124002320 e 20261124002370 trocaram as assinaturas de
`book_appointment_admin(_authorized)`, `brizu_agendar_com_pacote` e
`brizu_mover_atendimento`, e o app novo manda `_confirmar_google` e
`_confirmar_expediente` sempre (mesmo `false`). O PostgREST resolve cada
chamada pelo cache de esquema dele: com o cache antigo, a chamada do app novo
volta 404 (`PGRST202`, função não encontrada) e nada se agenda nem se move.

- **Fazer, nesta ordem, antes da etapa 5:**
  1. Recarregar o cache de esquema do PostgREST:
     `psql -X -v ON_ERROR_STOP=1 -c "NOTIFY pgrst, 'reload schema'"`
  2. Ensaiar os payloads contra a base migrada (só resolve as funções com
     `EXPLAIN`; nada é executado nem gravado, por isso roda em produção):
     `psql -X -v ON_ERROR_STOP=1 -f supabase/verificacoes/ensaio-payloads-agenda.sql`
  3. Conferir que o PostgREST já enxerga a assinatura nova, com a chave
     pública (a mesma do app no navegador; sem login). O código HTTP sozinho
     não basta: uma chave errada também dá 401. Mostre o código **e o corpo**:
     `curl -s -w '\n%{http_code}\n' -X POST "$SUPABASE_URL/rest/v1/rpc/brizu_mover_atendimento" -H "apikey: $CHAVE_PUBLICA" -H "Content-Type: application/json" -d '{"_appointment_id":"00000000-0000-0000-0000-000000000000","_professional_id":"00000000-0000-0000-0000-000000000000","_starts_at":"2030-01-01T00:00:00Z","_confirmar_google":false,"_confirmar_expediente":false}'`
- **Esperado:**
  - o passo 2 devolve a linha `ensaio dos payloads da agenda: ok` (e o aviso
    `10 chamadas resolvidas`);
  - o passo 3 devolve o corpo com `"code":"42501"` e
    `permission denied for function brizu_mover_atendimento`, e o código
    **401**: o PostgREST achou a função com a assinatura nova, e só o anon não
    a executa. Nada é movido: a chamada nem chega a rodar.
- **Se der diferente:**
  - **Passo 2 lista chamadas que não resolvem:** a migração correspondente não
    foi aplicada (volte à etapa 3) ou foi aplicada outra versão. **BLOQUEADOR**:
    não suba o servidor novo.
  - **Passo 3 com 404 e `"code":"PGRST202"`:** o cache ainda é o antigo.
    Repita o passo 1, espere alguns segundos e confira de novo; se continuar,
    reinicie o serviço da API (PostgREST) no Supabase. **BLOQUEADOR** até virar
    401 com `42501`.
  - **Passo 3 com 401 SEM `42501`** (ex.: corpo `Unauthorized` ou erro de
    chave/JWT): a chamada foi recusada antes de chegar à função; o teste não
    provou nada. Confira `$SUPABASE_URL` e a chave pública e repita.
    **BLOQUEADOR** até o corpo trazer `42501`.
  - **Passo 3 com resposta 2xx** (200 ou 204): a chave pública conseguiu
    executar a função, ou seja, a ACL não tirou o `EXECUTE` de `anon`.
    **BLOQUEADOR de segurança**: pare o deploy e revise a ACL da função
    (`scripts/cutover/reconciliar-acl-funcoes.sql`) antes de qualquer outro
    passo.
- **Voltar atrás:** não se aplica: recarregar o cache e o ensaio não mudam
  dados.

---

## Etapa 5 — Servidor novo (logo depois da ACL e do 4.1)

**Antes de subir:** o passo 95 do `pre-voo-migracoes.sql` em APROVADO (item 1.95). Sem isso, mensagem em dobro.

- **Fazer:** fazer o deploy da versão nova no Coolify e iniciá-la, só depois
  do 4.1 sem bloqueador. Uma instância só durante a troca: sem rolling update e
  sem duas réplicas.
- **Comando:** nenhum. É feito no painel do Coolify (Deploy).
- **Esperado:** o build termina e o site volta a responder.
- **Se der diferente:**
  - **Build falhou:** o site fica fora do ar. Corrija e faça o deploy de
    novo. **Não** religue a versão antiga sobre o banco migrado (3.2).
  - **App sobe mas recusa pedidos:** confira as variáveis da etapa 0.1 nos
    logs do Coolify.
- **Voltar atrás:** a versão anterior do app só pode voltar junto com o
  banco restaurado (3.2). Com o banco migrado, corrija para a frente.
- **Não religar agora:** a rota `POST /api/push/register-token` continua
  respondendo 503 de propósito (R16). Ela só volta na segunda fatia do push
  nativo.

### 5.1 Sofia: as opções (flags) no lançamento

Decisão do orquestrador (2026-12-17; a dona pode mudar): **nenhuma opção da
Sofia fica ligada no lançamento.** A Sofia responde com o núcleo que roda sem
opção (intenção, jornada, estado da conversa, hidratação, qualidade). As
opções que gravam perfil ou relação de cliente são inferência sobre pessoa e
precisam de base legal e de decisão da dona antes de ligar. O painel de
qualidade trata "desligada por decisão" como estado bom e avisa se QUALQUER
opção aparecer ligada (item "Opções no lançamento"; a nota de saúde cai).

- **Fazer:** conferir no Coolify que nenhuma destas variáveis está `true`
  (ausente vale desligada). Em **homologação**, `SOFIA_TRACE_MODE` pode ficar
  `true`; em produção não, até revisar o que o rastro guarda.
- **Esperado:** painel da Sofia com o item "Opções no lançamento" em verde e
  nota de saúde 100. Em homologação com o diagnóstico ligado o item avisa de
  propósito: o app não distingue homologação de produção.
- **Se aparecer ligada:** a coluna "Se ligada" diz o que fazer.

| Opção                                           | O que liga                                                                                       | Lançamento | Se ligada         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------- | ----------------- |
| `SOFIA_BRIEFING_ENABLED`                        | Monta um resumo estável da loja (dados básicos, profissionais, serviços) e o registra no rastro. | desligada  | **evitar**        |
| `SOFIA_BRIEFING_INJECT_PROMPT`                  | Entrega esse resumo ao modelo de IA como contexto da conversa.                                   | desligada  | **evitar**        |
| `SOFIA_BRIEFING_SHADOW_PROMPT`                  | Monta o prompt com o resumo só para comparar, sem enviar ao modelo.                              | desligada  | **evitar**        |
| `SOFIA_DECISION_HINTS_ENABLED`                  | Gera dicas de decisão (só observação, nunca executa nada).                                       | desligada  | **evitar**        |
| `SOFIA_PROMPT_GUIDANCE_ENABLED`                 | Gera um bloco de orientação auxiliar a partir das dicas de decisão.                              | desligada  | **evitar**        |
| `SOFIA_TURN_CACHE`                              | Guarda por pouco tempo dados estáveis da loja entre as mensagens da mesma conversa.              | desligada  | **evitar**        |
| `SOFIA_TRACE_MODE`                              | Emite eventos de diagnóstico da conversa. Ligar só em homologação.                               | desligada  | só em homologação |
| `SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED`    | Calcula e GRAVA um perfil do cliente a partir das conversas.                                     | desligada  | **evitar**        |
| `SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED`        | GRAVA a saúde da relação com cada cliente.                                                       | desligada  | **evitar**        |
| `SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED`   | GRAVA dicas de relacionamento por cliente.                                                       | desligada  | **evitar**        |
| `SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED` | GRAVA ações recomendadas de relacionamento por cliente.                                          | desligada  | **evitar**        |
| `SOFIA_RETURN_PREDICTION_PERSISTENCE_ENABLED`   | GRAVA a previsão de retorno de cada cliente.                                                     | desligada  | **evitar**        |
| `SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED`    | GRAVA retratos periódicos da carteira de clientes para o painel.                                 | desligada  | **evitar**        |
| `SOFIA_RELATIONSHIP_ENGINE_ENABLED`             | Calcula a saúde da relação e uma dica por cliente durante a conversa.                            | desligada  | **evitar**        |
| `SOFIA_OPPORTUNITY_ENGINE_ENABLED`              | Detecta oportunidades comerciais por cliente.                                                    | desligada  | **evitar**        |
| `SOFIA_SALES_HINTS_ENABLED`                     | Mostra ao modelo uma dica de oportunidade comercial.                                             | desligada  | **evitar**        |
| `SOFIA_CENTRAL_ADAPTER_ENABLED`                 | Ponte para a Sofia central do DZ23 Beleza (não usada no Brizu).                                  | desligada  | **evitar**        |

---

## Etapa 6 — Depois do deploy

### 6.1 Índices fora das migrações

- **Fazer:** criar os índices que não podem ser criados dentro de uma
  transação.
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/indices-pos-deploy.sql`
  - Sem `-1`.
  - Só pelo psql: o SQL Editor roda tudo numa transação e o comando falha.
- **Esperado:** sem erro.
- **Se der diferente:** se falhar no meio, rode
  `DROP INDEX CONCURRENTLY IF EXISTS <nome>;` para o índice citado no erro e
  rode o arquivo de novo.
- **Voltar atrás:** `DROP INDEX CONCURRENTLY IF EXISTS <nome>;`.

### 6.2 Pós-voo das migrações

- **Fazer:** conferir a permissão do `is_super_admin` e se os índices estão
  válidos.
- **Comando:** `psql -X -v ON_ERROR_STOP=1 -f docs/deploy/pos-voo-migracoes.sql`,
  e de novo o passo 0b de `docs/deploy/pre-voo-migracoes.sql` (agora com as
  migrações aplicadas).
- **Esperado:** sem erro. Todo `certo = true`. O passo 0b vazio (nenhum par
  pela metade).
- **Se der diferente:** qualquer `certo = false` ou índice inválido é
  **BLOQUEADOR**. A coluna `motivo` diz o porquê e como refazer.
- **Voltar atrás:** não se aplica, porque só lê o banco.

### 6.3 Rotinas agendadas (trava obrigatória)

- **Fazer:** agendar o que faltar e rodar a trava. **O deploy só está
  liberado com a trava passando.** O servidor novo já está no ar nesta
  altura, porque as rotinas chamam as rotas dele. "Liberado" quer dizer: só
  então avisar as lojas que a manutenção acabou e liberar o resgate de
  fidelidade (6.9). Se a trava falhar e não houver correção na hora, mantenha
  o aviso de manutenção às lojas.
- **Comando:**
  1. Como `postgres`, cada uma tem de devolver `true` (todas são
     idempotentes):
     - `select public.brizu_agendar_faxina_fotos();`
     - `select public.brizu_agendar_limpeza_fotos_perfil();`
     - `select public.brizu_agendar_encerramento_de_cobrancas();`
     - `select public.brizu_agendar_lgpd_arquivos();`
     - `select public.brizu_agendar_reconciliar_evolution();`
     - `select public.brizu_agendar_renovacao_google();`
     - `select public.brizu_agendar_encerramento_google();`
     - `select public.brizu_agendar_rotina_cobranca();`
     - `select public.brizu_agendar_conferencia_faltas();`
     - `select public.brizu_agendar_varredura_cobranca_cliente();`
     - `select public.brizu_agendar_expiracao_pedidos_de_midia();` (a migração
       20261124002410 já agenda; chamar de novo não muda nada)
     - `select public.brizu_agendar_limpeza_sofia();` (a migração
       20261124002960 já agenda; chamar de novo não muda nada)
     - as rotinas do app que a migração 20261124002850 já agenda (chamar de
       novo não muda nada): `select public.brizu_agendar_lembretes();`,
       `select public.brizu_agendar_pedidos_de_avaliacao();`,
       `select public.brizu_agendar_rotinas_da_sofia();`,
       `select public.brizu_agendar_fila_da_sofia();`,
       `select public.brizu_agendar_blog();` e
       `select public.brizu_agendar_limpeza_plataforma();`
  2. A trava:
     `psql -X -v ON_ERROR_STOP=1 -f supabase/verificacoes/deploy-rotinas-agendadas.sql`
  3. Para ver rotina por rotina: passo 10 de
     `scripts/deploy/pre-checagens.sql`.
- **Esperado:**
  - A trava mostra `NOTICE: Rotinas agendadas OK`.
  - O passo 10 mostra `ok` em todas as rotinas. Ele confere, por MD5 do comando,
    cada rotina: única, ativa, no horário certo e com o comando exato.
- **Se der diferente:** `DEPLOY BLOQUEADO: falta ...`.
  - **Segredo inválido ou faltando:** corrija no Vault (0.2) e chame de novo
    o agendador da rotina.
  - **Renovação do Google desagendada:** depois de corrigir o segredo, rode
    `select public.brizu_reparar_rotina_renovacao_google();`. O retorno é
    `agendada`, `desagendada:<motivo>` ou `sem_rotina:<motivo>`
    (`docs/deploy/coolify-variaveis.md`).
  - **`barber-outbox-process` ou uma das rotinas de Contatos do Google
    faltando ou diferente:** essas são agendadas pelas próprias migrações, não
    por uma função. Não improvise: pare e chame o responsável técnico.
  - **"conexoes Google com Contatos sem token criptografado":** peça a
    reconexão do Google a esses profissionais.
  - **Agendador fora deste banco:** a trava só enxerga o `cron.job` deste
    banco. No dz23barber, os lembretes e o blog rodavam por timers systemd do
    servidor antigo. Antes de liberar, confirme com o responsável técnico que
    nenhum agendador externo (timer ou crontab do servidor antigo, workflow,
    outro projeto) ainda chama `/api/public/hooks/` de lembretes, avaliações,
    Sofia, blog ou faxina. Se chamar junto com a rotina nova, a cliente recebe
    mensagem em dobro.
  - **"nenhuma outra rotina chamando as rotas do app":** sobrou uma rotina
    antiga que chama a rota de lembretes, avaliações, Sofia, blog ou faxina, e
    ela rodaria junto com a nova (mensagem em dobro). A mensagem traz o nome
    e o `jobid` de cada sobra. Confira o comando com
    `select jobid, jobname, schedule, command from cron.job where jobid = <jobid>;`
    e, com o responsável técnico, desagende com `select cron.unschedule(<jobid>);`.
- **Voltar atrás:** `select cron.unschedule('<nome>');` desagenda uma rotina.
  Só faça isso a pedido do responsável técnico, porque a trava volta a
  bloquear.

Depois de **qualquer** troca de `CRON_SECRET` ou `BARBER_HOOK_BASE_URL`, rode
esta trava de novo (R12).

### 6.4 Teste de fumaça das rotinas

- **Fazer:** confirmar que o `CRON_SECRET` do Vault é igual ao do app. O
  banco não enxerga a variável do app: só a chamada à rota prova.
- **Comando:** depois da próxima execução das rotinas, consultar as respostas
  dos últimos 15 minutos. No Brizu, o pg_net só é usado pelas rotinas
  agendadas, que chamam as rotas `/api/public/hooks/*`:
  `select status_code, timed_out, created from net._http_response where created > now() - interval '15 minutes' order by created desc;`
  Rotinas que ajudam a conferir rápido:
  - `brizu-conferencia-faltas`, a cada 10 min;
  - `brizu-evolution-compensacoes`, a cada 5 min;
  - `brizu-renovar-canais-google`, no minuto 15 de cada hora;
  - a varredura da cobrança do cliente, a cada minuto.

  A consulta acima não diz qual rota respondeu (`net._http_response` não
  guarda a URL, e `public.saude_dos_hooks_de_cron()` só soma as respostas).
  Para ligar a chamada à resposta de uma rotina, use o método do 6.5: dispare
  o comando gravado dela, anote o número que volta e leia a resposta por ele.
  Faça isso com a fila da Sofia e com a faxina da plataforma, que podem rodar
  de novo sem efeito a mais (a fila só entrega o que está pendente, e a faxina
  só apaga o que já passou do prazo):

  ```
  select command from cron.job where jobname = 'brizu-fila-da-sofia' and active limit 1 \gexec
  select command from cron.job where jobname = 'brizu-limpeza-plataforma' and active limit 1 \gexec
  ```

  Depois de 1 minuto, para cada número:
  `select status_code, timed_out, content from net._http_response where id = <número>;`
  O blog e a faxina passaram a usar o mesmo `CRON_SECRET` das outras rotinas
  (antes, `BLOG_CRON_SECRET` e `PLATFORM_CLEANUP_SECRET`, que saíram do app).
  Entre a migração (etapa 3) e o servidor novo (etapa 5), o app está parado
  (2.1): as rotinas que dispararem nessa janela falham na conexão e não fazem
  nada, sem chamada em dobro (uma instância só, etapa 5). Nada se perde: os
  lembretes e os pedidos de avaliação saem na execução seguinte (15 min e 1 h),
  a fila da Sofia guarda a mensagem até o minuto seguinte, e a faxina e o blog
  rodam de novo no dia seguinte. Uma resposta antiga nessa janela, sem status
  ou com erro de conexão, não é falha; o teste acima, feito depois do servidor
  novo, é o que vale.

- **Esperado:** `200`.
- **Se der diferente:**
  - **`401`:** o segredo do Vault difere do app. Iguale os dois (0.1 e 0.2) e
    rode a trava 6.3 de novo.
  - **`503`:** o app está sem `CRON_SECRET`.
  - **`timed_out = true`:** o app não respondeu a tempo. Confira se ele está
    no ar e consulte de novo na próxima execução.
- **Voltar atrás:** não se aplica.

### 6.5 Reconciliação do Pix e a Woovi

- **Fazer:** rodar a rotina de cobrança uma vez, fora do horário, em vez de
  esperar as 09:00. A rota `/api/public/hooks/billing-reconcile` faz três
  coisas:
  - invalida na Woovi os QR antigos (`docs/deploy/coolify-variaveis.md`,
    seção 4);
  - pergunta à Woovi o estado real dos Pix pendentes, inclusive os pagos
    durante a janela, cujo aviso pode ter se perdido. Atenção: cada execução
    confere **no máximo 200**, dentro de 80 s, na ordem do horário da última
    conferência (`updated_at`, o mais antigo primeiro). Quem foi conferido vai
    para o fim da fila. Com mais pendências ou com a Woovi lenta, é preciso
    repetir (item 4 abaixo);
  - registra os atrasos e manda os lembretes. Cada lembrete sai uma vez só por
    loja, tipo e vencimento, então rodar de novo não repete.

  Se a etapa 1.2 achou um Pix cancelado que foi pago, é aqui que o pagamento
  é registrado e o duplicado vai para a fila de estorno.

- **Comando** (como `postgres`): o próprio comando gravado da rotina. O texto
  dele não contém segredo: a URL e o `CRON_SECRET` são lidos do Vault na hora
  da chamada, então nada sensível aparece no terminal nem no texto da
  consulta.
  1. Logo antes, rodar o passo 10 de `scripts/deploy/pre-checagens.sql`:
     `brizu-rotina-cobranca` tem de estar `ok`, ou seja, única, ativa e com o
     comando exato conferido por MD5. Anote a hora (`select now();`): é o
     início da reconciliação.
  2. Disparar a chamada uma vez e anotar o número que volta:
     ```
     select command from cron.job where jobname = 'brizu-rotina-cobranca' and active limit 1 \gexec
     ```
  3. Depois de 1 a 2 minutos, ler a resposta com o número anotado. O conteúdo
     é o resumo da rotina, sem segredo:
     ```
     select status_code, timed_out, content from net._http_response where id = <número>;
     ```
  4. Conferir se sobrou Pix pendente sem conferência desde o início anotado.
     Toda pendência conferida sem mudança tem o horário atualizado, e toda
     pendência resolvida deixa de estar pendente:
     ```
     select count(*) as pendentes_nao_conferidos from public.pix_charges where status = 'pending' and updated_at < '<hora anotada no item 1>';
     ```
     Se der mais que 0, repita os itens 2 a 4 até dar 0.
  5. Conferir o que ainda espera invalidação:
     ```
     select id, shop_id from public.pix_charges where invalidar_na_woovi;
     ```
- **Esperado:**
  - `status_code = 200` e `"success":true` em **cada** disparo. O
    `success:true` só sai com `pix.failed = 0`, e isso importa: uma pendência
    cuja conferência falhou também recebe horário novo, então a contagem do
    item 4 sozinha não basta;
  - `pendentes_nao_conferidos = 0`;
  - a lista do item 5 **vazia** antes de fechar a etapa. O `success:true` da
    rota **não** cobre a invalidação: uma falha ao invalidar um QR na Woovi só
    vai para o log, e a rota responde sucesso mesmo assim. Enquanto houver
    linha no item 5, um QR antigo pode continuar pagável.
- **Se der diferente:**
  - **Passo 10 sem `ok` para a rotina:** **não** dispare. Volte à etapa 6.3.
  - **Sem linha no item 3:** a chamada ainda não voltou. Espere e consulte de
    novo.
  - **`timed_out = true`:** a rotina passou do tempo do pg_net. Siga para o
    item 4: o que ela não conferiu continua contado ali, e um novo disparo
    continua de onde parou.
  - **`pendentes_nao_conferidos` não cai entre dois disparos seguidos:** um
    Pix está falhando na conferência (por exemplo, sem `correlation_id`).
    **BLOQUEADOR** desta etapa: chame o responsável técnico com a lista
    (`select id, shop_id, correlation_id from public.pix_charges where status = 'pending' and updated_at < '<hora>';`).
  - **`401`:** `CRON_SECRET` do Vault diferente do app (6.4).
  - **`503` com `pix.failed` maior que 0:** **BLOQUEADOR** desta etapa, mesmo
    que a contagem do item 4 dê 0. Alguma pendência não foi conferida de
    verdade. Veja o log do app e chame o responsável técnico.
  - **`503` por outro motivo:** a resposta diz qual parte falhou (`pixUnavailable`, `pix.failed`,
    `dunningUnavailable` ou `lembretesIndisponiveis`). Veja o log do app no
    Coolify e rode de novo quando a causa estiver resolvida.
  - **Linhas no item 5:** dispare de novo (itens 1 a 3). Cada disparo tenta
    invalidar de novo.
    - **Se a linha persistir:** a dona confere aquele QR no painel da Woovi.
    - **Se o QR não puder mais ser pago:** faça a liberação manual da linha,
      que está em `coolify-variaveis.md`.
    - **Se ainda puder ser pago:** é **BLOQUEADOR** desta etapa. Veja no log
      do app a falha da invalidação (credencial ou rede da Woovi) e chame o
      responsável técnico.
    - **Não remova `WOOVI_APP_ID`** enquanto houver linha.
- **Voltar atrás:** não se aplica. A rotina só aplica o estado que a Woovi
  informa, o mesmo que o webhook aplicaria.

### 6.5b Pagamentos pela Stripe durante e logo depois da janela (R7)

- **Fazer:** nas 24 h seguintes ao deploy, a dona confere no painel da Stripe
  os pagamentos de assinatura concluídos desde o início da janela,
  principalmente os de sessões abertas antes dela, que vieram do código
  antigo. Para cada um, confirmar que a loja ficou com o plano ativo.
- **Comando:** no painel da Stripe, Pagamentos e Assinaturas, filtrando pela
  data do deploy. No banco, para cada loja:
  `select id, plan, plan_status, plan_expires_at from public.shops where id = '<id da loja>';`
- **Esperado:** cada pagamento confirmado na Stripe tem a loja com
  `plan_status = 'active'` e o vencimento novo.
- **Se der diferente:** o aviso da Stripe pode ter falhado.
  - No painel da Stripe (Desenvolvedores, Webhooks), reenvie o evento da
    assinatura dessa loja.
  - Se continuar sem ativar, registre e chame o responsável técnico. Não ative
    o plano à mão sem conferir o pagamento.
- **Voltar atrás:** não se aplica.

### 6.6 Pix pagos, de novo depois da 001530

- **Fazer:** rodar o passo 1d de `docs/deploy/pre-voo-migracoes.sql`. A
  lista que vale é a de agora: depois da 001530 ninguém mais forja um Pix
  pago. Conferir **cada** linha na Woovi pelo `correlation_id`.
- **Esperado:** toda linha existe na Woovi, com o valor certo.
- **Se der diferente:** cobrança que não existe na Woovi, ou com valor que
  não bate, é fraude. O plano que ela liberou tem de ser revisto à mão. Isso
  é **BLOQUEADOR** desta etapa: a dona decide o que fazer com a loja, e o
  responsável técnico revoga o plano e registra no `PLANO-BRIZU.md` o Pix, a
  loja e a decisão. Para
  um Pix **verdadeiro**, conferido na Woovi, o comando que o tira da
  quarentena é de **escrita** e está em `docs/deploy/pre-voo.md` (passo 1d).
  Rode-o uma linha por vez, com o id conferido.
- **Voltar atrás:** o próprio `update` tem guarda: só mexe em Pix ainda em
  `conferir_manual`.

### 6.7 R9 — Conciliar os fusos

- **Fazer:** para cada loja da etapa 1.3, confirmar o fuso real com a loja.
  - Está certo: não há o que fazer. Desde a 003548 cada estabelecimento tem o seu fuso.
  - Está errado: a dona ou uma sócia troca em Configurações, pela prévia
    (item 1.110). O `update` direto em `shops.timezone` é recusado de
    propósito: ele mudaria a hora de tudo o que já está marcado.
  - **Não reaplicar a 001480:** ela traria de volta a trava de um fuso só.
- **Esperado:** cada loja da etapa 1.3 com o fuso que ela confirmou.
- **Se der diferente:** a troca diz o motivo e quando tentar de novo.
- **Voltar atrás:** trocar de novo, para o fuso de antes: os horários voltam aos mesmos instantes.

### 6.8 Cobrança online do cliente final

- **Fazer:** seguir `docs/deploy/cobranca-cliente-final.md`, seções 3 e 4.
  - A dona ativa o Pix no painel da Stripe.
  - Assina os eventos no webhook da **plataforma**
    (`/webhook/stripe?env=live`), e `account.updated` no webhook do Connect.
  - Confere a varredura a cada minuto:
    `select jobname, schedule from cron.job where jobname = 'brizu-varredura-cobranca-cliente';`
- **Esperado:** uma linha com `* * * * *`.
- **Se der diferente:** ver a seção 4 do mesmo documento.
- **Voltar atrás:** desligar o Pix no painel da Stripe.

### 6.8.1 Estorno e contestação da assinatura do plano

- **Fazer:**
  1. No webhook da **plataforma** na Stripe (`/webhook/stripe?env=live`), além dos
     eventos de estorno da etapa 6.8, marcar `charge.dispute.created`,
     `charge.dispute.updated`, `charge.dispute.closed`,
     `charge.dispute.funds_withdrawn` e `charge.dispute.funds_reinstated`.
  2. No painel da Woovi, marcar também os eventos de devolução
     (`OPENPIX:TRANSACTION_REFUND_RECEIVED`, `OPENPIX:REFUND_CREATED` e, se existirem
     na conta, os `PIX_TRANSACTION_REFUND_*`), no mesmo endereço e com a mesma
     autorização do pagamento.
- **Esperado:** a resposta da rotina de cobrança (etapa 6.5) traz `assinaturas` e
  `estornosPix` com `falhas` e `pendentes` em 0.
- **Regra:** contestação perdida de um período anterior não cancela a assinatura, nem com a
  renovação ainda em processamento; se o débito falhar, vale a cobrança em atraso. O valor
  fica em Plataforma > Cobrança, e a equipe recebe um e-mail.
- **Contestação revertida:** se o banco reverter uma perda depois de a assinatura ter sido
  cancelada, a conferência diária avisa a plataforma uma vez, e o caso aparece em
  Plataforma > Cobrança. A Stripe não reabre a assinatura: conceder o plano dali até o fim
  do período pago; para renovar, a responsável assina de novo.
- **Pix que não confere:** o aviso da Woovi só dispara a consulta. Se a resposta vier com
  código ou valor diferente do nosso, nada muda, e o caso aparece em Plataforma > Cobrança
  como "Pix que não confere com a Woovi". O estabelecimento volta a poder pagar quando a
  validade do Pix passa. Conferir a cobrança no painel da Woovi: se foi paga, devolver ou
  conceder o plano à mão. **HIPÓTESE:** a consulta traz `value` em centavos e o nosso
  `correlationID`. Se todo Pix verdadeiro aparecer nessa lista, a hipótese está errada.
- **HIPÓTESE, ainda não provada com aviso real:** pela documentação, o aviso de
  devolução da Woovi traz a cobrança ainda como `COMPLETED`, a lista de devoluções
  vem de `GET /api/v1/charge/{correlationID}/refund` com `status` e `value`, e o valor
  é em centavos. Para conferir, quando houver conta de teste da Woovi:
  1. o Brizu não cria mais Pix de plano na Woovi: num banco de teste, criar a cobrança na
     conta de teste, gravar a linha dela em `pix_charges` (mesmo código e valor) e pagar;
  2. devolver **metade** no painel da Woovi: o plano tem de continuar;
  3. devolver o resto: em até um dia, o plano acaba e a cobrança fica `refunded`:
     `select status, ativacao_resultado from public.pix_charges where correlation_id = '<código>';`
     tem de dar `refunded` e `estornado`;
  4. se não der, rodar a etapa 6.5 e ler `estornosPix` na resposta. Com `falhas`
     maior que 0, a consulta não é como a documentação diz: não siga com o Pix.
- **Se der diferente:** sem os eventos, o corte só acontece na conferência diária, às
  09:00 e às 10:00.
- **Voltar atrás:** desmarcar os eventos. A conferência diária continua valendo.

### 6.9 Conferências manuais e liberação

- **Fazer:**
  - entrar no painel como dona: login, agenda, um agendamento público pela
    vitrine;
  - abrir o console do navegador e conferir se aparece o aviso de
    `worker-src` (R8);
  - com o lote de fidelidade conferido (3.4), liberar o resgate de
    fidelidade e avisar as lojas.
- **Esperado:** tudo funciona e não aparece erro novo no console.
- **Se der diferente:** registrar e corrigir para a frente. O banco não volta
  sem o backup (3.2).
- **Voltar atrás:** não se aplica.

### 6.9b Cadastro: contas para reconciliar (migrações 002130 e 002150)

- **Fazer:** rodar `docs/deploy/cadastro-pendencias.sql` (só leitura, como
  postgres) logo depois do deploy e de novo uma semana depois.
- **Esperado:** a consulta 2 sem linhas "senha mudou depois da falha do
  desarme" e sem "desarme falhou" parada há mais de um dia. "conta com senha"
  e "sem prova gravada" de telefone diminuem sozinhas: a próxima entrada por
  código de cada conta libera a ligação.
- **Se der diferente:** seguir o que o cabeçalho do relatório diz para cada
  marca. "senha mudou depois da falha do desarme": confirmar com a pessoa e
  pedir que entre por código; nunca apagar a senha à mão. "desarme falhou"
  parada: conferir o passo 6 do pré-voo (privilégios do postgres no schema
  `auth`).
- **Voltar atrás:** não se aplica (só leitura).

### 6.9c Financeiro: saneamento das comandas fechadas (R25 item 2 e R27)

- **Fazer:** para cada comanda das listas da etapa 1.9, conferir com a dona da
  loja a data real do fechamento e o valor recebido (extrato, maquininha, Pix)
  e corrigir a linha com `UPDATE` pontual por `id`, em transação, com o
  motivo registrado no `PLANO-BRIZU.md`. Nunca corrigir em massa nem inventar
  data: sem confirmação da dona, a comanda fica como está e a loja continua
  vendo "Indisponível".
- **Esperado:** depois do saneamento, as duas consultas da etapa 1.9 sem
  linhas.
- **Depois:** com as duas listas vazias em produção, criar a migração do
  CHECK `status <> 'closed' OR closed_at IS NOT NULL` em duas etapas
  (`ADD CONSTRAINT ... NOT VALID` e depois `VALIDATE CONSTRAINT`, que não
  trava a escrita do caixa). Ela fica fora desta janela (risco R25, item 2).
- **Voltar atrás:** cada `UPDATE` pontual guarda o valor antigo no registro do
  `PLANO-BRIZU.md`; para desfazer, regravar o valor antigo pelo mesmo `id`.

### 6.9d Compressão: o app e o Traefik não podem comprimir duas vezes

- **Por quê:** desde o G6 item 9, o próprio app comprime o HTML do SSR e o JSON
  (`src/lib/infra/compressao-http.ts`, brotli ou gzip com `Vary: Accept-Encoding`).
  Os arquivos de `/assets` também saem pré-comprimidos (`.br`/`.gz` do
  Nitro). Se o Traefik do Coolify tiver o middleware `compress` ligado, ele
  pula as respostas que já trazem `Content-Encoding`. Mesmo assim, é preciso
  conferir, porque um proxy que descomprime e comprime de novo gasta CPU e pode
  segurar o streaming do SSR.
- **Comando:** num computador fora do servidor:
  `curl -s -o /dev/null -D - -H "Accept-Encoding: br, gzip" https://<domínio>/planos`
  e o mesmo para um arquivo de `/assets/`.
- **Esperado:** um único `content-encoding` (`br` ou `gzip`) e `vary`
  com `Accept-Encoding`. No painel do Coolify, as labels do Traefik desta
  aplicação sem um segundo `compress` que reprocesse a resposta. A página abre
  normalmente.
- **Se der diferente:**
  - dois `content-encoding` ou página em branco: tirar o middleware
    `compress` das labels desta aplicação no Coolify e fazer o deploy de novo;
  - resposta sem compressão: conferir se o proxy remove o `Accept-Encoding`
    do pedido antes de repassar ao app.
- **Voltar atrás:** não se aplica (só conferência).

### 6.9d2 Indexação: o domínio principal sem noindex

- **Por quê:** fora de `brizu.com.br`, o servidor responde o HTML com
  `X-Robots-Tag: noindex, nofollow` (`withNonCanonicalNoindex` em
  `src/server.ts`). Todo host público do pedido (o `Host` e o
  `X-Forwarded-Host`) tem de ser `brizu.com.br`; um host interno (o contêiner,
  IP privado) cede a palavra ao `X-Forwarded-Host`. Se o Traefik entregar ao app
  um host interno sem repassar o original, o site INTEIRO sai do Google.
- **Comando:** de fora, num computador que não seja o servidor (o smoke do
  artefato não substitui este passo: ele não passa pelo Traefik). Um GET de
  verdade por página (não `-I`: HEAD pode seguir outro caminho), guardando o
  cabeçalho e o HTML do MESMO pedido, e o robots.txt:
  `(d=$(mktemp -d); f=; for u in / /planos; do echo "== $u"; c=$(curl -sS --connect-timeout 10 --max-time 30 -D "$d/cab" -o "$d/html" -w '%{http_code}' "https://brizu.com.br$u") || c=000; echo "status $c"; if [ "$c" != 200 ]; then echo "FALHA no GET"; f=1; continue; fi; if grep -i '^x-robots-tag' "$d/cab"; then f=1; fi; tr '\r\n\t' '   ' < "$d/html" | grep -aioE "<meta[[:space:]][^>]*name[[:space:]]*=[[:space:]]*[\"']?(robots|googlebot)[\"'[:space:]>/][^>]*>" > "$d/meta" || :; cat "$d/meta"; if grep -qi noindex "$d/meta" || grep -qiw none "$d/meta"; then f=1; fi; if grep -q '&' "$d/meta"; then echo "ENTIDADE NA META ROBOTS"; f=1; fi; if tr '\r\n\t' '   ' < "$d/html" | grep -aqiE "<meta[[:space:]][^>]*name[[:space:]]*=[[:space:]]*(\"[^\"]*&|'[^']*&|[^\"'[:space:]>]*&)"; then echo "ENTIDADE NO NAME DE UMA META"; f=1; fi; [ -s "$d/meta" ] || echo "(sem meta robots)"; done; echo "== robots.txt"; c=$(curl -sS --connect-timeout 10 --max-time 30 -o "$d/robots" -w '%{http_code}' https://brizu.com.br/robots.txt) || c=000; echo "status $c"; if [ "$c" = 200 ]; then cat "$d/robots"; if awk '{l=tolower($0); sub(/#.*/,"",l); gsub(/[ \t\r]/,"",l)} l==""{next} l~/^user-agent:/{if(!ua)ap=0; ua=1; a=substr(l,12); if(a=="*"||a=="googlebot")ap=1; next} l~/^(allow|disallow):/{ua=0} ap&&l~/^disallow:/{p=substr(l,10); sub(/[*$].*/,"",p); if(p!=""&&(index("/planos",p)==1||p~/%/)){print "REGRA QUE BLOQUEIA: " $0; b=1}} END{exit !b}' "$d/robots"; then f=1; fi; else echo "FALHA no GET"; f=1; fi; rm -rf "$d"; if [ -n "$f" ]; then echo "BLOQUEADOR"; exit 1; fi)`
- **Esperado:** nas duas páginas, a primeira linha com `200`, nenhuma linha
  `x-robots-tag` e nenhuma meta `robots` ou `googlebot` com `noindex` ou `none` (qualquer
  caixa e qualquer aspa); o robots.txt com `200` e nenhuma linha
  `REGRA QUE BLOQUEIA`. O comando termina com `BLOQUEADOR` e saída 1 se uma
  página não der 200, se vier `x-robots-tag`, se uma meta robots ou googlebot
  tiver `noindex` ou `none`, se o robots.txt não der 200 (sem redirecionamento) ou tiver,
  para `User-agent: *` ou `Googlebot`, um `Disallow` que pegue `/` ou
  `/planos`; cada GET tem até 30 s, e o tempo esgotado conta como falha. A
  meta robots ou googlebot com `&` (entidade HTML, como `no&#105;ndex`) também
  bloqueia, porque o `grep` não decodifica entidades; o mesmo vale para
  qualquer meta com entidade no `name` (como `name="ro&#98;ots"`), que um
  `name` legítimo nunca precisa. A
  checagem do robots.txt é conservadora: pula linhas vazias e de comentário
  (como o Google, os `User-agent` seguidos formam um grupo até a primeira
  regra), ignora `Allow`, corta o caminho no
  primeiro `*` ou `$` e bloqueia qualquer `Disallow` com `%` (escape percentual), então
  pode bloquear a mais, nunca a menos.
- **Escopo:** o comando prova os bloqueios explícitos de indexação
  (cabeçalho, meta robots/googlebot e robots.txt). A canonical de `/` e de
  `/planos` não é conferida aqui: quem a prova é o e2e
  `tests/e2e/seo-head.spec.ts`, que roda no CI antes do deploy.
- **Se der diferente:** **BLOQUEADOR**: não liberar.
  - `x-robots-tag` presente: o comando mostra o valor. Com `noindex` ou `none`,
    o domínio sai do Google; com outra diretiva (`noarchive`, `nosnippet`), o
    domínio fica no índice, mas o principal não deve ter nenhuma, então também
    bloqueia. Achar a origem antes de mexer em algo: no servidor, pedir ao app direto, sem o Traefik,
    `curl -s -o /dev/null -D - -H "X-Forwarded-Host: brizu.com.br" http://<contêiner>:3000/planos`.
    Sem o cabeçalho ali, o app está certo e o host original não chega a ele:
    configurar o Traefik para repassar o `Host` (o padrão `passHostHeader`) ou
    o `X-Forwarded-Host`. Com o cabeçalho ali, a origem é outra (uma rota ou
    camada que o põe): corrigir essa origem. Nos dois casos, deploy de novo e
    repetir o passo.
  - status diferente de 200 (redirecionamento, erro): conferir o domínio e o
    redirect do www antes de seguir.
  - `REGRA QUE BLOQUEIA` no robots.txt: é `public/robots.txt` (ou quem o
    serve no lugar dele); tirar a regra e fazer o deploy de novo.
  - meta robots com `noindex` no HTML: é o `head()` da rota (`seoMeta` em
    `src/lib/conteudo/seo.ts`); corrigir a rota e fazer o deploy de novo.
- **Voltar atrás:** não se aplica (só conferência).

### 6.9e Monitor de disponibilidade externo (M09)

- **Antes (decisão da dona, pendente):** o serviço de monitoramento e quem
  recebe os alertas. Qualquer serviço que faça GET por HTTPS e avise por
  e-mail ou WhatsApp serve. Sem essa decisão, esta etapa não tem como ser
  feita: o deploy não para por isso, mas fecha registrado como **sem monitor
  externo** (6.10), e o site fica sem aviso de queda até a etapa ser feita.
- **Fazer:** cadastrar o site no monitor escolhido, que roda fora do servidor
  do Brizu, para saber da queda antes das lojas.
- **Comando:** no serviço escolhido, criar duas checagens a cada 1 a 5
  minutos, com alerta para a dona e o responsável técnico:
  - `GET https://<domínio do Brizu>/api/public/health`, esperando `200`;
  - `GET https://<domínio do Brizu>/`, esperando `200`.
- **Esperado:** as duas verdes, e um alerta de teste (pausar e retomar uma
  checagem, ou o botão de teste do serviço) chega a quem deve receber.
- **Se der diferente:**
  - **`/api/public/health` fora do ar com a página inicial no ar:** o app
    subiu sem conseguir falar com o banco; confira as variáveis (0.1) e o
    Supabase.
  - **o alerta de teste não chega:** corrija o contato no serviço antes de
    fechar o deploy.
  - **ainda sem serviço escolhido:** registre no fechamento (6.10) que o site
    está sem monitor externo.
- **O que o monitor não vê:** `/api/public/health` confere o app e o banco
  (Supabase), não o Storage. Uma subida de foto quebrada não derruba as duas
  checagens. Por isso, na liberação (6.9), suba uma foto pelo painel e confira
  que ela aparece; uma sentinela contínua do Storage (subir, ler e apagar um
  arquivo pequeno) fica para o monitoramento definitivo (M09).
- **Voltar atrás:** não se aplica.

### 6.9f Telefone da ficha e da conta: conferências depois (F23)

- **Fazer, como postgres, logo depois do deploy:**
  1. `SELECT private.brizu_r43_desligar_fichas();` (D2): a segunda rodada do
     R43 pega as fichas que o app antigo ligou entre o pré-voo e a parada. A
     função pode rodar de novo sem efeito duplicado (grava cada ficha uma vez
     em `private.brizu_r43_fichas_desligadas`).
  2. `docs/deploy/f23-conferencias.sql` (só leitura), com
     `psql -v ON_ERROR_STOP=1 -f` ou no SQL Editor. A saída da D2a tem ids
     (dado pessoal pseudonimizado): mesmo cuidado de 1.19.
- **Esperado:**
  - a função devolve `desligadas` 0 ou poucas; `ficam` igual à D2a;
  - D2a: os ids dos vínculos que ficaram, para a dona conferir cada um (a
    ficha é mesmo da pessoa da conta?);
  - D2c: pelo menos uma linha com `usename = supabase_auth_admin`;
  - D3: tudo `false`/`0`;
  - D4: `gatilho_a01` igual a `O` ou `A` e `fichas_novas_invalidas = 0`
    (ajustar o intervalo da consulta para "desde o deploy");
  - D5: `restantes = 0` (nenhuma função com aqueles nomes, em assinatura
    nenhuma);
  - D6: `existe`, `indice_valido` e `definicao_certa` iguais a `true` e
    `grupos_duplicados = 0`.
- **Se der diferente:**
  - **D2c sem linha:** fazer um login por SMS de teste e rodar de novo; se
    continuar sem linha, a prova funcional de 1.19 decide antes de liberar
    (6.9).
  - **D5 com `restantes` acima de 0:** uma versão da função com outra
    assinatura ficou (mudança à mão); conferir quem a usa (D5 de 1.19) e
    tirá-la com migração nova.
  - **D3 com algum `true`:** reaplicar a ACL do corte (4) e rodar de novo.
  - **D4 com fichas novas inválidas:** algum caminho grava fichas com o
    gatilho desligado (carga em modo réplica); achar o caminho pelo
    `created_at`/`updated_at` e corrigir para a frente. Gatilho desligado (`D`): religar
    com o comando abaixo. `A` também serve (dispara até em modo réplica);
    não rebaixar para `O`. `gatilho_a01` vazio: o gatilho não existe (a 2390
    não foi aplicada inteira ou alguém o tirou); parar e conferir as
    migrações.

    ```sql
    ALTER TABLE public.clients ENABLE TRIGGER a01_brizu_ficha_fone_canonico;
    ```

  - **D6 com duplicadas ou índice inválido:** parar as gravações de fichas e
    seguir o passo 8 do pré-voo (conciliação) antes de recriar o índice.

- **Voltar atrás:** a função do R43 não religa (o rollback da 2440 também não);
  o resto é só leitura.

### 6.9g Bloqueio de IP saiu do app: apagar a chave `blocked_ips` (limpeza, sem migração)

- **Por quê:** a tela "Bloquear IP" da Segurança da plataforma gravava a lista em
  `platform_settings` (chave `blocked_ips`) e nada a lia: não bloqueava ninguém. A
  tela e a função saíram do app. Bloqueio de IP é trabalho da borda (CDN ou proxy):
  configurar lá, se for preciso.
- **Fazer (só leitura):** `select key, value from public.platform_settings where key = 'blocked_ips';`
- **Esperado:** nenhuma linha (o Brizu ainda não está em produção).
- **Se houver linha:** é lixo de uma tela que não protegia. Apagar, uma vez:
  `delete from public.platform_settings where key = 'blocked_ips';` (tabela genérica; nada
  lia a chave, então nenhum comportamento muda). Não é migração.

### 6.10 Fechar

- **Fazer:** registrar no `PLANO-BRIZU.md` a data do deploy, o resultado da
  trava 6.3 e o que ficou pendente. Atualizar os riscos R2, R7 e R9.
- **Se a 6.9e não foi feita:** registre também "sem monitor externo: o site
  fica sem aviso de queda até a etapa 6.9e (M09)".
- **Fazer também:** registrar até onde produção aplicou as migrações, em
  `docs/deploy/migracoes-em-producao.txt` (sem segredo), num commit no ramo
  principal. No primeiro deploy, crie o arquivo; nos seguintes, atualize a
  linha. O conteúdo é uma única linha (comentários com `#` são permitidos):
  `ultima <versão de 14 dígitos da última migração aplicada>`.
- **Por quê:** a partir desse arquivo, o job `reversao-das-migracoes` da CI
  **reprova** quem mudar ou apagar uma migração com versão até a `ultima`
  (produção não reaplica migração já aplicada: a mudança tem de vir numa
  migração nova). Sem o arquivo, a mudança só gera aviso. O arquivo só anda
  para a frente: apagado, recuado, fora do formato ou apontando para uma
  versão que não existe em `supabase/migrations/` também reprova. Depois de
  cada deploy, os ramos abertos têm de ser atualizados sobre o principal: um
  ramo com o arquivo atrás do principal (ou sem ele) reprova.
- **Esperado:** o plano mostra o deploy como feito, com evidência, e o
  arquivo traz a última versão aplicada.

---

## Operação: recuperações manuais

Rotinas que ninguém roda sozinho. Só o responsável técnico, como `postgres`,
depois de ler o passo inteiro.

### Mensagem de agendamento presa (`delivery_uncertain`)

- **Quando:** uma confirmação, lembrete (24 h ou 2 h) ou pedido de avaliação
  de um agendamento ficou preso: o envio pode ter saído, mas o provedor não
  confirmou. O app não reenvia sozinho, para não mandar duas vezes.
- **Fazer:** decidir, com prova independente (o histórico do WhatsApp da loja
  ou o painel do provedor), se a mensagem saiu ou não, e registrar a decisão.
  O script não chama o provedor.
- **Antes (trava):** a mensagem tem de estar parada, não em envio: um envio em
  curso não trava a linha, e liberá-lo com `confirmed_not_dispatched` mandaria
  a mensagem duas vezes. O script recusa `processing` com menos de 30 minutos
  (`appointment_delivery_recovery_claim_recent`); confira antes o estado e a
  idade da chave, para decidir com a prova certa:
  `select response_body->>'state' as estado, created_at from public.idempotency_keys where scope = 'barber_appointment_delivery_v1' and key = 'barber-appointment-delivery:v1:<shop_id>:<appointment_id>:<tipo>';`
- **Comando:** na raiz do checkout do Brizu (o `\i` abaixo procura o arquivo
  a partir da pasta em que o `psql` foi aberto), numa sessão `psql`, com os
  valores do caso:

  ```sql
  set dz23.delivery_shop = '<shop_id>';
  set dz23.delivery_appointment = '<appointment_id>';
  set dz23.delivery_kind = 'confirmation'; -- ou review, reminder_24h, reminder_2h
  set dz23.delivery_channel = ''; -- vazio = WhatsApp; 'push' ou 'email' (só lembrete de 24 h ou 2 h)
  set dz23.delivery_resolution = 'confirmed_sent'; -- ou confirmed_not_dispatched
  set dz23.delivery_proof = '<referência curta da prova, sem dado pessoal>';
  \i docs/deploy/appointment_delivery_recovery.sql
  ```

  - `confirmed_sent`: marca a mensagem como enviada; nada sai de novo.
  - `confirmed_not_dispatched`: libera o envio para a próxima execução da
    rotina que manda esse tipo de mensagem (`brizu-lembretes`, a cada 15 min,
    ou `brizu-pedidos-de-avaliacao`, de hora em hora). Guarda um recibo da decisão em `idempotency_keys`
    (escopo `barber_appointment_delivery_recovery_v1`).

- **Esperado:** `DO` sem erro.
- **Se der diferente:**
  - **`appointment_delivery_recovery_parameters_invalid`:** falta um valor ou
    a prova tem caractere fora de `A-Z a-z 0-9 . _ : / -` (até 160).
  - **`invalid input syntax for type uuid`:** `delivery_shop` ou
    `delivery_appointment` não é um UUID; confira o valor copiado.
  - **`appointment_delivery_recovery_appointment_not_found`:** o agendamento
    não existe nessa loja; confira os dois IDs (nada foi gravado).
  - **`appointment_delivery_recovery_claim_recent`:** a mensagem está em
    `processing` há menos de 30 minutos, talvez ainda em envio; espere e
    confira de novo (nada foi gravado).
  - **`appointment_delivery_recovery_claim_not_pending`:** não há mensagem
    presa para esse agendamento e tipo; nada a fazer.
  - **`appointment_delivery_recovery_cannot_release_acknowledged`:** o
    provedor já confirmou ou o agendamento já tem a marca de enviado; não
    libere, use `confirmed_sent`.
- **Voltar atrás:** não se aplica: a decisão fica registrada de propósito.
- **Prova do script:** `node scripts/test-appointment-delivery-postgres.mjs`
  (Postgres descartável em contêiner, sem nuvem e sem provedor).

### Limpeza diária da plataforma (`platform-cleanup`)

- **Situação:** a migração 20261124002850 agenda a rotina
  `brizu-limpeza-plataforma` (`0 3 * * *`, meia-noite em Brasília, porque o
  pg_cron usa UTC), com o `BARBER_HOOK_BASE_URL` e o `CRON_SECRET` do Vault
  (0.2), como as outras rotinas. A migração também desagenda a rotina antiga
  `platform-cleanup-daily` e qualquer outra que chame a mesma rota. O segredo
  próprio `PLATFORM_CLEANUP_SECRET` e o script `platform_cleanup_job.sql` não
  existem mais.
- **Também avisa:** no fim, a mesma rotina avisa a super administração, em Plataforma > Notificações, de quem chegou a 30% ou
  a 100% do que paga em gasto com IA (item 1.208): um aviso por estabelecimento, mês e nível.
- **Prova de que rodou:** dispare o comando gravado e leia a resposta pelo
  número (6.4). A faxina pode rodar de novo sem efeito a mais. `200` traz as
  contagens por tipo; `503` é uma etapa que falhou (o log do app mostra
  `[platform-cleanup] ... failed`) ou o app sem `CRON_SECRET`; `401` é o
  segredo do Vault diferente do app.

---

## Resumo dos bloqueadores

| Etapa | Bloqueia se                                                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.4   | portão da ACL do corte diferente, ou CI vermelha                                                                                                                       |
| 0.4b  | ensaio da volta das migrações pendentes com saída diferente de 0                                                                                                       |
| 0.5   | sem backup ou restauração para um ponto no tempo                                                                                                                       |
| 0.6   | confirmação automática do Auth, SAML ligado ou `saml_enabled` ausente (`conferir-auth.mjs` com saída 1)                                                                |
| 0.9   | conversa de prova da Sofia com os modelos novos não feita ou com falha (bloqueia ligar a Sofia)                                                                        |
| 1.1   | `inesperada` no pré-voo, linhas nos passos 4 e 5, ou `tem = false` no passo 6                                                                                          |
| 1.2   | Pix pendente duplicado ainda não conferido na Woovi                                                                                                                    |
| 1.8   | sem `pg_cron` ou sem `pg_net`                                                                                                                                          |
| 1.19  | ficha de teste não ligada pelo cadastro por SMS em staging (B3), `anon` com escrita em `clients` (D3), ou chamada às 4 funções que saem (D5)                           |
| 2.1   | alguma instância do app antigo ainda no ar                                                                                                                             |
| 3.1   | lista do `--dry-run` diferente do pré-voo                                                                                                                              |
| 3.2   | migração falhou por motivo que não é trava, ou a 001450 parou por vestígio do formato antigo                                                                           |
| 3.4   | lote 001800 a 001840 incompleto                                                                                                                                        |
| 4     | ACL do corte com erro                                                                                                                                                  |
| 6.2   | `certo = false` ou índice inválido                                                                                                                                     |
| 3.3   | 001600 aplicada à mão com saída diferente de 0, ou conferência errada (não rodar o `repair`)                                                                           |
| 6.3   | `DEPLOY BLOQUEADO` na trava das rotinas                                                                                                                                |
| 6.5   | Pix pendente que não sai da conferência depois de disparos seguidos, `pix.failed` maior que 0, ou QR marcado para invalidar que ainda pode ser pago na Woovi           |
| 6.6   | Pix pago que não existe na Woovi ou com valor diferente (fraude)                                                                                                       |
| 6.9f  | D2c sem linha e sem a prova funcional, D3 com `true`, D4 com ficha nova inválida ou gatilho desligado, D5 com `restantes` > 0, ou D6 com duplicadas ou índice inválido |

### 1.113 Horário de quem herdou o número (migração 003278)

Horário marcado há mais de 90 dias numa ficha sem conta, ou mais de 90 dias antes de uma ligação só pelo telefone,
pode ser de quem usava o número antes: o lembrete sai sem nome e sem link (o link já enviado deixa de abrir), o "1"
não confirma, a Sofia não mostra nem mexe, e a resposta vai para a equipe com o aviso "Conferir identidade".
Quem marca com mais de 90 dias de antecedência sem conta perde o botão, não o lembrete.

- **Ordem:** a migração ANTES do app (o app novo chama duas funções novas; sem elas o lembrete sai sem nome e a Sofia
  não lista horários).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003278-desfaz-horario-de-quem-herdou.sql`.

### 1.131 Ficha a conferir: número parado (migrações 003279 e 003407)

Ficha sem movimento pelo número por mais de 90 dias, ou com o telefone trocado, fica "a conferir", tenha ou não conta
no site (o que a própria conta marca pelo site não conta; no site e no app nada muda): pelo WhatsApp a Sofia não diz o nome, não mostra pontos, pacotes, histórico nem "o de sempre", e não
consome sessão de pacote; a fila de espera e "clientes que sumiram" saem sem o nome. A pessoa agenda normalmente.
A equipe confirma em Clientes, na ficha, em "Conferir identidade".

- **Efeito no dia do deploy:** toda ficha antiga já parada entra em "a conferir" de uma vez, e reativar quem sumiu
  passa a sair sem o nome.
- **Ordem:** a migração ANTES do app (sem as funções novas o app trata toda ficha como a conferir).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003407-desfaz-anonimizacao-leva-o-numero.sql` e
  `docs/deploy/rollback/20261124003279-desfaz-ficha-a-conferir.sql`, nesta ordem.
  A tabela com as confirmações é apagada; os pacotes que não foram descontados continuam como estão.

### 1.145 Anonimização leva o registro do número (migração 003407)

Acrescenta `private.brizu_ficha_numero` à lista do que se apaga na anonimização, sem recriar a lista: falha se o
trecho esperado não estiver lá ou se alguma linha sumir. Aplicar depois da 003279. Voltar atrás: o rollback dela
(passo acima), antes do da 003279.

### 1.276 Telas de quem herdou o número (migração 003336)

Conta ligada só pelo telefone e sem confirmação do estabelecimento não lê o que é anterior à ligação: cadastro (nome,
e-mail, nascimento), pontos, pacotes, assinatura e histórico. Horário em aberto marcado até 90 dias antes aparece e pode
ser remarcado. O app mostra "Há registros anteriores que ainda não aparecem", sem dizer quantos; a confirmação é a da
ficha do cliente (1.106).

- **Ordem:** a migração ANTES do app (o app novo lê as fichas por `brizu_minhas_fichas`; sem ela as telas do cliente
  avisam falha).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003336-desfaz-telas-de-quem-herdou.sql`, que
  REABRE o cadastro e o histórico à conta ligada só pelo telefone.
- **Falta antes de ir ao principal:** a 3378 (ou barreira própria). Na conta nascida do WhatsApp, quem recebe o
  número entra na mesma conta e lê tudo o que o dono antigo marcou.

### 1.167 Cupom não fiscal (migração 003427)

O recibo da comanda vira cupom em A4 e em bobina de 80 e 58 mm, com razão social e CNPJ quando cadastrados e
"Não é nota fiscal." Só a equipe do balcão lê o emitente, e só de comanda fechada.

- **Ordem:** a migração ANTES do app (sem ela o recibo da equipe não é gerado). A 003430 depende desta.
- **Voltar atrás:** primeiro o app e a 003430, depois `docs/deploy/rollback/20261124003427-desfaz-emitente-do-cupom.sql`.
- **Não provado:** impressora térmica física, largura útil das bobinas e impressão dentro do aplicativo. Passo a passo para conferir: `docs/deploy/teste-de-impressao-do-cupom.md`.

### 1.170 Recibo na conta do cliente (migração 003430)

- Inclui a sessão de pacote: linha de R$ 0,00 no recibo e o comprovante da sessão, sem valores, para quem não tem o recibo
  (balcão na Agenda; cliente no Histórico, pela mesma leitura do histórico). Prova:
  `tests/sql/comprovante-de-sessao.sql`.
- **Ordem:** a 003179 antes (a migração recusa sem ela). Regerar `reconciliar-acl-funcoes.sql` no encaixe.

No histórico, quem fez o agendamento com a própria conta abre o recibo da comanda fechada: itens, somas, forma, quem
atendeu, o que já foi devolvido e o CNPJ quando cadastrado. Ficha ligada pelo telefone não dá acesso. Plano vencido
não esconde.

- **Falta antes de ir ao principal:** a 3378 (ou barreira própria), junto com a 003336. Conta nascida do WhatsApp
  é a mesma para quem recebe o número, e hoje essa pessoa lê recibos e histórico do dono antigo.
- **Pendente com a 3310:** pagamento contestado no cartão aparece no recibo como pago; o recibo tem de dizer
  "em contestação".

- **Ordem:** a migração ANTES do app (sem ela o botão não aparece).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003430-desfaz-recibo-do-cliente.sql`.

### 1.202 Conta com segundo fator: mudar credencial pede a liberação de quem o conferiu (migração 003572)

O Auth só cobra o segundo fator que conhece, o aplicativo autenticador. Numa conta com o código por e-mail do Brizu, quem tinha só a senha
chamava o Auth direto e trocava senha, e-mail ou telefone, ou cadastrava o próprio aplicativo. E o primeiro e-mail, a troca de telefone e o
fim do resgate abriam a conta inteira por alguns minutos: outra sessão aberta podia passar na frente. Agora a liberação é da sessão que
conferiu o segundo fator há até 15 minutos, para uma mudança e um valor só. O primeiro e-mail e o resgate levam um segredo do servidor.

- **Ordem:** 003414, 003415, 003432, 003433, 003434, 003445, 003447, 003453, 003497, 003514 e 003572, nessa ordem e JUNTAS: nenhuma vai ao
  ar sem a 003572. **BLOQUEADOR:** a migração e o app sobem na mesma janela. Entre um e outro, trocar o telefone, pôr o primeiro e-mail e
  terminar um resgate são recusados. Quem estava com o app aberto recarrega a página.
- **"Secure email change" LIGADO** (no painel, Authentication, provedor Email). **BLOQUEADOR** antes de abrir ao público: sem ele, quem tem uma sessão aberta numa conta sem segundo fator troca o e-mail só com a caixa nova.
- **Aviso à pessoa:** quem avisa é o Auth. Além dos cinco do item 0.6a, ligue "Identity linked"
  (`mailer_notifications_identity_linked_enabled`) e cole o modelo de `modelos-de-email-do-auth.md`. **BLOQUEADOR** antes de abrir ao público.
- **Depois da migração:** o passo 202 do `pos-voo-migracoes.sql` responde `ok`. Sem permissão para criar gatilho nas tabelas do
  Auth, a migração para sozinha e nada muda: o passo 202 do `pre-voo-migracoes.sql` diz isso antes. Não contorne.
- **SMS com código, em produção:** rode de novo a conferência da etapa 0.6 (`scripts/deploy/conferir-auth.mjs`): ela para se
  `phone_autoconfirm` não for `false`. Com `GOTRUE_SMS_AUTOCONFIRM` ligado, o Auth troca o telefone sem mandar código: o número não é
  provado, e quem conferiu o fator põe na conta o telefone de outra pessoa. **BLOQUEADOR**. Só o `ensaio-descartavel.sh` o liga.
- **Teste:** numa conta de teste com o código por e-mail, entre só com a senha, sem o código, e chame `PUT /auth/v1/user` com uma senha
  nova: tem de falhar, também logo depois de conferir o código em outro aparelho. Troque a senha pela tela, com o código: tem de passar.
- **A cada versão nova do Auth:** repita `scripts/db/prova-segundo-fator-no-auth.sh`. Se ele passar a gravar a senha e os dados da pessoa em
  duas transações, toda troca de senha dessas contas é recusada: ninguém invade, mas ninguém troca.
- **BLOQUEADORES da espera de 30 segundos** (ponto abaixo, e a do item 1.207): o tempo máximo de um pedido no Auth
  (`GOTRUE_API_MAX_REQUEST_DURATION`, 10 s de fábrica na 2.197) tem de ser menor que ela, e "Allow manual linking" tem de estar DESLIGADO no
  painel. Confira os dois antes de publicar e a cada versão nova do Auth.
- **Nos 30 segundos depois do primeiro e-mail ou do resgate**, a senha, o telefone, o login externo e o aplicativo da conta não mudam. Sem
  isso, um pedido do invasor que já estava em andamento no Auth entrava logo depois e deixava a senha dele. A tela diz "Aguarde meio minuto
  e tente de novo.". Se o tempo máximo do Auth subir, aumente a espera em `private.brizu_acabou_de_concluir` antes.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **O envio do SMS também pergunta ao banco:** o Auth chama o hook antes de gravar o pedido. Sem liberação, o hook recusa: nada é enviado e
  nada conta nos limites do Brizu. Cada liberação manda um SMS só; reenviar pede outra. Cadastro e conta sem segundo fator não mudam. Com o
  banco fora do ar, nenhum SMS sai e a tela pede para tentar de novo. Prova, com o Auth pedindo código de verdade:
  `ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-sms-da-troca-no-auth.sh sh scripts/db/ensaio-descartavel.sh`.
- **Painel do Supabase:** nessas contas ele deixa de trocar senha, e-mail e telefone e de tirar o aplicativo: o Auth responde erro. Quem perdeu
  o acesso é atendido pelo resgate de conta (`/platform/resgates`, item 1.185). Não desligue os gatilhos para contornar.
- **Limites:** conta com segundo fator não troca de e-mail nem desliga um login ligado, e ainda não há tela para isso. O login do Google ou da Apple só é ligado com o mesmo e-mail da conta. Quem escolhe um login de outro e-mail entra em
  outra conta (o Auth a cria, se não existir): o app sai dela na hora e avisa, mas a conta criada fica. A troca recusada no fim pode já ter mandado o
  e-mail "sua senha mudou": o Auth o envia antes de concluir. O Auth responde à recusa com um erro genérico (500), por isso a tela pede a
  liberação antes. Conta só com chave de acesso não tem segundo fator, e a senha dela ainda a abre sozinha: a tela diz isso.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003572-desfaz-credencial-pede-segundo-fator.sql`, depois da volta da 003575.

### 1.304 Chave de acesso de conta com segundo fator (migração 003575)

A chave de acesso entra sozinha, para sempre, e já conta como os dois fatores. Cadastrar uma pedia login recente e o código do e-mail, mas não
o segundo fator. Agora a conta que tem segundo fator só cadastra ou remove chave na sessão que o conferiu há até 15 minutos, e quem confere é o
banco. Conta sem segundo fator não muda.

- **Ordem:** depois da 003572, na mesma janela que o app. Entre um e outro, criar e remover chave dão "tente de novo"; entrar com chave
  continua funcionando.
- **Depois da migração:** o passo 304 do `pos-voo-migracoes.sql` responde `ok`, e o passo 3 também.
- **Teste:** numa conta com o código por e-mail, entre com o código e crie uma chave: passa sem pedir de novo. Mais de 15 minutos depois, a tela
  pede para entrar de novo antes de criar ou remover.
- **Ninguém fica preso:** a chave não vira o segundo fator. Quem só usa o código por e-mail continua entrando com ele, com ou sem chave.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003575-desfaz-chave-de-acesso-pede-segundo-fator.sql`. Nenhuma chave muda.

### 1.306 Os textos livres saem da leitura do suporte (migração 003578)

Na sessão de suporte, o banco deixa de entregar 11 tabelas com texto escrito pela equipe ou pelo cliente (lançamentos,
estoque, pontos, resgates, fornecedores, equipamentos, grupos, pesquisa de satisfação, avisos de avaliação e bloqueios da agenda) e as
três colunas de texto das faltas. Os bloqueios chegam por função, só com período, profissional, repetição e feriado oficial.

- **BLOQUEADOR da publicação:** a 003453 só vai para a produção junto da 003578.
- **Ordem no banco:** depois da 003453 e da 003574. App e migração na mesma janela, com o app parado. Fora dela, enquanto só um dos dois
  mudou, a agenda aberta pelo suporte mostra o dia sem bloqueios ou um erro no lugar deles. A equipe não é afetada.
- **Depois de aplicar:** o passo 165 do pós-voo cobra. Quem não é suporte não perde leitura nenhuma pela API do app.
- **Daqui em diante:** coluna nova em `barber_no_show_events` precisa de `GRANT SELECT` próprio. Tabela ou coluna de texto nova que o
  suporte leia precisa de decisão em `tests/sql/suporte-texto-livre-tem-decisao.sql`.
- **Voltar atrás:** na janela, com o app parado: `docs/deploy/rollback/20261124003578-desfaz-textos-fora-do-suporte.sql`, ANTES do da
  003574, e o app anterior.
  Encerra as sessões de suporte abertas.

### 1.307 A troca de e-mail só pelo servidor (migração 003579)

Nenhuma tela pede a troca de e-mail ao Auth, mas quem tinha uma sessão aberta a pedia direto, e o Auth mandava a mensagem ao endereço que
ela escolhesse, antes de o banco poder recusar. Isso gasta o limite de e-mails do projeto (0.6b), e ninguém mais recebe o "esqueci a senha".
Agora toda conta tem em `email_change_sent_at` uma data fixa em janeiro de 2100: o Auth pede para esperar e nada sai. O código
da troca nunca é guardado.

**O que sobra:** quem pede o e-mail e uma senha nova no mesmo pedido ainda faz a mensagem sair (medido no Auth 2.197: duas por pedido, uma ao
endereço escolhido e uma ao atual), e em conta sem segundo fator pode repetir. Se o pedido falha depois do envio, o banco desfaz tudo e não
tem como contar. O link dessa mensagem não troca nada. O freio é o do próprio Auth para `/user`
(`rate_limit_otp`, no padrão): 30 pedidos a cada 5 minutos por endereço de rede, com folga de 30, ou cerca de 390 na primeira hora. Com duas
mensagens por pedido, dois endereços gastam os 1.000 e-mails por hora do 0.6b. **BLOQUEADOR antes de abrir ao público:** o gancho do item
1.317, que fecha o envio.

- **Ordem:** depois da 003577, no mesmo lote. Não depende do app.
- **Antes:** o passo 307 do `pre-voo-migracoes.sql` diz `APROVADO` e quantas contas têm um pedido de troca aberto: ele acaba.
- **Trava:** regrava uma coluna de todas as contas (medido: 0,9 s com 10 mil). Enquanto isso, entrar na conta espera. Se ela parar por tempo
  de espera (`lock timeout`), nada mudou: rode de novo.
- **Depois:** o passo 307 do `pos-voo-migracoes.sql` responde `ok`.
- **Painel do Supabase:** a data em 2100 é proposital. Não a apague nem desligue os dois gatilhos.
- **A cada versão nova do Auth:** repita
  `ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-troca-de-email-no-auth.sh sh scripts/db/ensaio-descartavel.sh`. Se ele deixar
  de olhar a data antes de mandar a mensagem, a porta volta a abrir sem nenhum erro.
- **Voltar atrás:** `docs/deploy/rollback/20261124003579-desfaz-troca-de-email-so-pelo-servidor.sql`, antes do da 003577.
  O pedido direto ao Auth volta a mandar mensagem: só desfaça com o gancho do item 1.317 ligado. Os pedidos que a migração encerrou não voltam;
  quem os fez pede de novo.

### 1.317 Os e-mails do Auth passam pelo app (gancho de e-mail)

Com o gancho ligado, o Auth não manda e-mail: entrega o pedido ao app, que manda pelo Resend com os modelos do repositório. O pedido de troca
de e-mail feito direto ao Auth (1.307) para aqui, também quando vem junto com uma senha nova: nada sai para o endereço pedido, e a plataforma
recebe um aviso com a conta, sem o endereço. A troca de senha em si ainda avisa o e-mail da própria conta, até 20 vezes por dia. Sem migração.
**BLOQUEADOR antes de abrir ao público.**

- **BLOQUEADOR, o plano do Resend:** o teto é de 1.000 e-mails por hora e 5.000 por dia (`EMAIL_DO_AUTH_POR_HORA` e `EMAIL_DO_AUTH_POR_DIA`).
  Ele nunca pode passar do que o plano contratado permite, e a mesma cota serve os lembretes e os comunicados. Em 29/12/2026 a página do
  Resend dizia: gratuito, 100 por dia e 3.000 por mês; Pro, sem limite por dia e a partir de 50.000 por mês. O teto cheio todos os dias daria
  150.000 por mês. Confira o plano na conta e, se for menor, baixe as duas variáveis.
- **Reserva:** cadastro, convite e avisos param em 70% do teto. Os outros 30% ficam para a senha nova e o link de entrada. A plataforma é
  avisada quando a parte comum passa de 80%, quando um teto enche e quando o Resend recusa, no máximo uma vez por hora cada um.
- **Antes:** `RESEND_API_KEY` e `EMAIL_FROM` já no Coolify, e um e-mail do app (um lembrete, por exemplo) chegando. Sem eles, ligar o gancho
  para a senha nova, o link de entrada e o cadastro.
- **Fazer (a dona), com o app novo no ar e os modelos já colados e conferidos (1.207):**
  1. No painel do Supabase: Authentication > Hooks > Send Email > HTTPS, URL `https://<domínio do app>/api/public/hooks/auth-email`. Gere o
     segredo e ainda não ligue.
  2. No Coolify, o mesmo valor (`v1,whsec_...`) em `SUPABASE_SEND_EMAIL_HOOK_SECRET`, e reinicie. Nunca no repositório, no chat ou em log.
  3. Ligue o gancho.
  4. Só então suba o limite de e-mails por hora do Auth (`rate_limit_email_sent`, 0.6b) para 30000: ele é gasto até pelo pedido que o app
     descarta, e com 1.000 dois endereços de rede ainda parariam o e-mail de todos.
- **Conferir:** a prática do 1.207 inteira, com o gancho ligado, mais um cadastro e uma troca de senha (chega o aviso "A senha do Brizu foi
  alterada"). Em Resend > Emails, cada um aparece uma vez só.
- **Se der diferente:** "Não conseguimos enviar o e-mail agora" na tela, com `[auth-email]` no log. `SUPABASE_SEND_EMAIL_HOOK_SECRET ausente`:
  falta a variável. `resend_...` ou `sem_configuracao`: `RESEND_API_KEY`, `EMAIL_FROM` ou a cota. `banco_fora`: o banco não respondeu.
  Resposta 401: o segredo do Coolify não é o do painel.
- **Conta do limite por endereço de rede (`rate_limit_otp`):** fica no padrão, 30 pedidos a cada 5 minutos com folga de 30, ou cerca de 390 na
  primeira hora. Para gastar os 30.000 em uma hora são precisos perto de 40 endereços trocando e-mail e senha sem parar, com duas mensagens
  por pedido.
- **Limites:** quem tiver tantos endereços ainda para os e-mails até a hora virar. Se o Resend não responder em cerca de 3 segundos, ou responder com erro dele, o app
  responde sucesso sem saber se o e-mail saiu, para o link que chegar não estar morto; quem não receber pede outro depois de um minuto. O
  gancho hospedado da Supabase só é provado na conferência acima.
- **A cada versão nova do Auth:** repita `ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_AUTH_COM_GANCHO=1
ENSAIO_PROVA_COM_AUTH=scripts/db/prova-gancho-de-email-no-auth.sh sh scripts/db/ensaio-descartavel.sh`.
- **Voltar atrás, nesta ordem:** desça o limite de e-mails por hora para 1.000 e só depois desligue o gancho no painel. O Auth volta a mandar
  pelo SMTP dele, com os modelos colados. Com o limite em 30.000 e sem o gancho, não há teto para o que sai do nosso domínio.

### 1.308 O código do QR de chegada só para a equipe (migração 003580)

Quem lia o horário pela API lia também o código do QR de chegada, e com ele se marca a chegada ou se cancela sem entrar na conta. A
sessão de suporte, que só lê, conseguia gravar assim. Agora a tabela não entrega o código: a equipe o recebe por
`brizu_codigo_do_checkin`, e o profissional, só o dos horários dele.

- **BLOQUEADOR da publicação:** a 003453 só vai para a produção junto da 003580.
- **Ordem:** aplicativo e migração na mesma janela, com o aplicativo parado. Fora dela: com a migração e o aplicativo anterior, a agenda
  inteira mostra erro, porque ele pede essa coluna; com o aplicativo novo e sem a migração, só o QR mostra erro.
- **Quem estava com o aplicativo aberto** precisa recarregar a página. Nenhum horário se perde.
- **Depois da migração:** o passo 200 do `pos-voo-migracoes.sql` responde `ok`.
- **Voltar atrás:** na janela, com o aplicativo parado: `docs/deploy/rollback/20261124003580-desfaz-codigo-do-checkin-so-da-equipe.sql`,
  ANTES dos rollbacks da 003578 e da 003460, e o aplicativo anterior. Encerra as sessões de suporte abertas.

### 1.207 Quem tem só a senha não tranca a dona fora (migração 003577)

As tentativas do segundo fator eram contadas por conta, e a sessão que só passou pela senha também conta. Quem roubou a senha repetia os
pedidos em laço: a dona não recebia o código, não o conferia nem usava o código de recuperação, e a senha vazada continuava valendo. Agora o
limite conta por sessão e, por IP e por conta, em separado: a comum, a de quem abriu o link do próprio e-mail e a de quem entrou pelo Google
ou pela Apple. Quem decide a origem é o banco, na hora em que o Auth aceita o link; o navegador não informa nada.

A senha também deixava entrar e sair de todos os aparelhos em laço, e a sessão da dona caía antes do código. Agora, em conta com segundo
fator, usar o link do e-mail tira as outras sessões, e só outro link do e-mail abre a conta até ela criar a senha nova ou sair, por no
máximo 30 minutos. E a saída de 7 dias tirava o fator e deixava valendo a senha roubada: agora a senha antiga cai junto.

Abrir o e-mail não basta: o "esqueci a senha" é público, e o antivírus de e-mail de quem o recebe abre os links sozinho. Por isso o link leva à
nossa página (`/auth/senha-nova` ou `/auth/entrar-pelo-link`), e só o toque em Continuar o usa.

- **Ordem:** depois da 003572, no mesmo lote e na mesma janela do app. O app novo não entra sem ela: a entrada pelo WhatsApp, pela chave de
  acesso e pelo suporte registra o link antes de usar. **BLOQUEADOR:** o app antigo fica parado durante a migração. O link que ele gera não
  tem registro: contaria como link do e-mail aberto e tiraria os outros aparelhos da conta.
- **BLOQUEADOR, no painel (Authentication):** com o app novo no ar, e antes de reabrir ao público, cole de novo dois modelos em Email Templates:
  1. "Reset password", assunto `Redefinir a senha do Brizu`, corpo = o arquivo inteiro `supabase/templates/recuperar-senha.html`;
  2. "Magic Link", assunto `Seu acesso ao Brizu`, corpo = o arquivo inteiro `supabase/templates/link-magico.html`.

  Nenhum dos dois pode ter `{{ .ConfirmationURL }}`: com ela, qualquer pessoa derruba os aparelhos de quem tem segundo fator e antivírus no
  e-mail. Colar os modelos antes do app novo leva a uma página que não existe.

- **Endereço do site:** em URL Configuration, "Site URL" é o endereço do Brizu, sem barra no fim: o link do e-mail começa por ele. Quem pediu o
  link em outro endereço (com `www`, por exemplo) entra igual, mas cai no início, e não na página de onde vinha.
- **BLOQUEADOR, a conferência dos modelos:** faça duas vezes. Com o gancho de e-mail (1.317) desligado, ela prova os modelos colados; com ele
  ligado, prova o gancho. O Auth não mostra os modelos a quem olha de fora, e o `conferir-auth.mjs` só lembra. Com uma conta de
  teste que tenha segundo fator, aberta num navegador A, faça uma vez com "Esqueci minha senha" e outra com o link de entrada:
  1. Peça o e-mail num navegador B. O endereço por extenso, depois do domínio do Brizu, tem de ser `/auth/senha-nova#` na senha e
     `/auth/entrar-pelo-link#` na entrada. Se aparecer `/auth/v1/verify`, o modelo é o antigo.
  2. Abra o link no B e **não toque em nada**. Recarregue o A: a conta continua aberta. Num navegador C, entre com a senha de sempre: ela vale.
  3. Só então toque em Continuar no B: ele entra, e o A e o C saem da conta.

  Se qualquer passo falhar, não abra ao público: cole os modelos de novo e refaça a conferência.

- **Limite aceito:** entrar pelo WhatsApp ou pela chave de acesso grava um código novo na conta e mata o link de senha que ainda não foi
  aberto: a pessoa pede outro. Segurar essa entrada enquanto houver um pedido em aberto deixaria qualquer um travar a dona, só pedindo a senha
  dela.
- **Links antigos no dia:** o que já estava na caixa de entrada continua funcionando até vencer (1 hora), do jeito antigo.
- **Antes:** o passo 207 do `pre-voo-migracoes.sql` diz `APROVADO`. Sem permissão de gatilho em `auth.users` ou `auth.sessions` a migração para
  sozinha e nada muda. Não contorne.
- **Depois:** o passo 207 do `pos-voo-migracoes.sql` responde `ok`.
- **Teste:** numa conta de teste com o código por e-mail, erre o código até a tela mandar para o e-mail. Peça "Esqueci minha senha", abra o link,
  toque em Continuar e confira o código: tem de passar. Antes de trocar a senha, entre em outro navegador com a antiga: a tela diz "Há uma recuperação de senha
  em andamento nesta conta. Conclua por lá ou tente de novo em 30 minutos.". Troque a senha: a nova entra na hora nos dois.
- **A cada versão nova do Auth:** repita
  `ENSAIO_AUTH_COM_ENVIO=1 ENSAIO_PROVA_COM_AUTH=scripts/db/prova-saida-da-dona-no-auth.sh sh scripts/db/ensaio-descartavel.sh`. Se ele passar a
  criar a sessão em outra transação, a marca não sai, e a dona volta a dividir o limite com quem tem a senha. A prova também cobra o
  resumo do código do e-mail e o texto da recusa: se mudarem, o código da saída de 7 dias e o da chave de acesso passam a "errado", e a tela
  volta à frase geral.
- **Limites do que o link faz:** entrar pelo link do e-mail em conta com segundo fator tira os outros aparelhos dela. Um antivírus que, além de
  abrir a página, toque nos botões dela ainda usaria o link. Quem tem a caixa de e-mail pode repetir isso. Nesse tempo também
  esperam o Google, o WhatsApp, a chave de acesso e o suporte. Quem sai da conta nos primeiros 30 segundos espera o prazo.
- **Fluxo do link:** o app usa o implícito, na web e no aplicativo. No PKCE a sessão nasce em outra transação e não ganha a marca: não ligue
  `flowType: "pkce"` sem refazer esta parte.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` já está regerado.
- **Limites:** o Auth guarda um link por conta, e cada pedido novo invalida o anterior. Quem tem a senha ainda atrapalha: pede a saída até 3 vezes
  por dia, e "Esqueci minha senha" uma vez por minuto; a dona usa o link mais recente. Conta sem e-mail próprio, sem Google e sem Apple não tem
  essa saída: espera o limite passar. Um login com a senha velha que já estava em andamento pode terminar depois da troca (medido: 0,4 s) e
  abrir uma sessão: a tela pede a saída das outras logo em seguida, mas um login que termine depois dela continua. Com segundo fator, essa
  sessão ainda deve o código; sem ele, entra na conta.
- **Voltar atrás:** volte o app, espere não haver instância nova no ar e rode
  `docs/deploy/rollback/20261124003577-desfaz-sessao-nascida-do-email.sql`, antes do da 003572.

### 1.305 Ninguém gasta a cota de e-mail de outra pessoa (migração 003576)

Quem soubesse o e-mail de alguém gastava os códigos do dia daquela caixa, e a pessoa não conseguia recuperar a conta nem pôr o primeiro
e-mail. Agora todo e-mail com código leva também o botão "Continuar por aqui": ele prova a caixa para quem o abre, vale por 24 horas e serve
uma vez. O pedido de resgate confere que não é um robô antes de tudo, e o aparelho não confirmado é recusado antes de gastar a cota da conta.

- **Limites:** 5 mensagens por dia para cada endereço em cada fluxo. Esgotadas, o botão do último e-mail continua funcionando. Mensagem que
  não saiu não conta, e o botão serve de novo quando o banco ou o Auth falha.
- **Ordem:** depois da 003575. O app anterior continua funcionando com a migração nova; o app novo precisa dela.
- **Depois da migração:** os passos 278 e 305 do `pos-voo-migracoes.sql` respondem `ok`.
- **"Não sou robô":** o resgate usa o mesmo Turnstile da entrada pelo WhatsApp, com a ação `resgate`. Fora do ar, o pedido é recusado com aviso e
  o caminho da página de contato.
- **Segredo:** o link é assinado com `OTP_HMAC_SECRET`, que já existe. Trocar o segredo invalida os links e os códigos abertos.
- **Teste:** peça o resgate para uma caixa sua, abra o e-mail e toque em "Continuar por aqui": o e-mail aparece confirmado e o pedido entra sem código.
  Tocar de novo no mesmo link é recusado.
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` acompanha a assinatura nova.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003576-desfaz-resgate-com-caixa-provada.sql`. Nenhum pedido muda.

### 1.165 Suporte dentro da conta de outra pessoa (migração 003453, R64)

Antes, "entrar como" entregava à tela da plataforma um link da conta: quem o abrisse virava a pessoa, sem prazo e com tudo o
que ela pode. O botão de nova senha entregava outro link com o mesmo efeito. Agora o servidor consome o link, a sessão fica
registrada, vale 30 minutos, só num estabelecimento e só numa aba, e o banco a reconhece em toda chamada. Fica de fora:
dinheiro, exportação, equipe, posse, credenciais, exclusão da conta, ficha de saúde, fotos, arquivos e nota fiscal. Função ou
tabela nova nasce recusada. A pessoa recebe e-mail, vê em `/conta/suporte` e encerra na hora. A nova senha vai só por e-mail.

- **CONDIÇÃO DE LANÇAMENTO:** a entrada do suporte só existe se o passo 165 do pós-voo terminar em `ok`. A documentação do
  Supabase descreve gatilho em `auth.users` (https://supabase.com/docs/guides/auth/managing-user-data), mas isso não foi
  provado no projeto gerenciado, e gatilho em `auth.mfa_factors` e em `auth.identities` não está confirmado nela. Se um dos três não puder existir,
  a entrada fica fechada sozinha (`suporte_sem_trava`): não contorne, e não volte a publicar a entrada por link.
- **Ordem:** banco primeiro; depois o app, com nenhuma instância antiga no ar (a antiga ainda entrega o link). No banco:
  003176, 003383, 003409, 003414, 003415, 003431, 003433, 003434, 003444, 003445, 003447, 003449 e só então 003453; a 003572 e a 003514 sobem no mesmo lote. Ela para sozinha
  se faltar a ficha do cliente (003176 e 003444), a 003414 (segundo fator), a 003433 (login recente) ou se
  a trava das credenciais não for a combinada com o resgate de conta.
- **De quem são as travas da conta** (`aa_brizu_guarda_credencial` em `auth.users` e `aa_brizu_guarda_identidade` em
  `auth.identities`, que impede ligar um login novo do Google ou da Apple; as duas perguntam a
  `private.brizu_recusa_credencial`): da 003445, que as cria. A 003453 confere que são as combinadas e só acrescenta o motivo
  do suporte. A trava de `auth.mfa_factors` (`aa_brizu_guarda_segundo_fator`) é da 003453.
  - Com a 003445 no banco (a ordem acima): a reversão da 003453 tira o motivo do suporte e a trava do segundo fator. As
    outras duas ficam como a 003445 e a 003447 deixaram, e o resgate continua travando.
  - Só a 003445 no banco: as duas travas são dela, e a reversão dela as remove.
  - A 003453 não entra sem a 003445: ela para, sem mudar nada, e diz o que falta.
  - Para voltar a 003445 ou a 003447, reverta antes a 003453.
- **BLOQUEADOR da publicação:** a 003453 e a 003514 não vão para a produção sem a 003572 (item 1.202), que chega ao repositório
  numa entrega separada. Antes de aplicar, `ls supabase/migrations | grep -E '20261124003(453|514|572)'` tem de listar as três. Se
  faltar a 003572, pare: a troca de senha, telefone, login externo e aplicativo de quem tem segundo fator ainda não pede o código.
- **Junto ou depois do resgate de conta** (item 1.185): quem perdeu o e-mail deixa de ter volta pela plataforma até lá.
- **Migração nova que cria tabela** com RLS termina com `SELECT private.brizu_suporte_fechar_tabelas();`. A tabela nasce fechada
  ao suporte; só abre se entrar em `leitura_da_loja` de `private.brizu_suporte_portas`, e nunca se guardar saúde, conversa ou chave.
- **Quem recriar `private.brizu_ficha_papel`** (a 003455 recria) começa por `IF private.brizu_em_suporte() OR _user_id IS NULL ...`.
  Sem isso a ficha só fica fechada pelo gancho, e o passo 165 bloqueia.
- **PARTIAL, aceito:** a sessão do suporte fica no navegador de quem abriu, e o token não é preso ao aparelho. Quem o copiar
  usa a mesma sessão, com as mesmas recusas, até ela acabar (30 minutos no máximo), e a auditoria mostra quem abriu. Encerrar
  vale também para a cópia: a API e o servidor recusam a chamada seguinte. O token
  de renovação vai junto porque o de acesso dura 10 minutos e o cliente do Supabase não aceita sessão sem os dois.
- **PARTIAL, aceito:** no Realtime foi provada a política que ele consulta (encerrada, a sessão não lê nada), não a entrega ao vivo.
- **Limites aceitos:** número de WhatsApp que mudou de dono: com o suporte aberto na conta antiga e parada, a pessoa nova não
  entra pelo código até o acesso acabar (30 minutos no máximo). "Sair dos outros aparelhos" pedido direto ao Auth por quem está no suporte derruba as sessões da pessoa
  (ela entra de novo; não perde a conta). Se o Auth passar a regravar o resumo da senha no login (cifra da senha no banco),
  a pessoa não entra com senha enquanto o suporte estiver aberto, no máximo 30 minutos. Observação livre escrita pelo
  estabelecimento num atendimento continua visível ao suporte.
- **Depois:** passo 165 do `pos-voo-migracoes.sql` em `ok`; abra um suporte numa conta de teste, encerre pela conta e
  confira que a aba do suporte para na hora.
- **Voltar atrás:** volte o app antes; `docs/deploy/rollback/20261124003453-desfaz-sessao-de-suporte.sql`.

### 1.150 A reserva sem login não diz quem é cliente (migração 003411)

Quem marca sem entrar na conta com o número de quem já tem conta não é mais recusado. O horário entra numa ficha à parte,
sem mostrar nada da outra, e a página responde igual para qualquer número. A equipe vê as duas em Clientes, "Possíveis
duplicadas", confirma quem é e passa o horário com "É a mesma pessoa".

- **Mensagens:** quem marca sem entrar na conta recebe no máximo 2 por dia por número e estabelecimento. A confirmação e o
  lembrete da ficha a conferir saem sem nome e sem link, e a resposta vai para a equipe.
- **"1" com dois horários à espera:** não confirma nenhum; a equipe pergunta qual é.
- **Ordem:** a migração ANTES do app. Sem ela, o app novo não envia confirmação nem lembrete, porque não consegue conferir
  o limite.
- **Depois:** o passo 150 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003411-desfaz-reserva-nao-revela-conta.sql`, que
  REABRE a diferença. As fichas a conferir e os horários já passados ficam como estão.

### 1.176 Freios da reserva pública (migração 003436)

Depende da 003411. Fecha o caso de quem enche a agenda sem intenção de ir.

- **Teto por número, sem entrar na conta:** 3 horários à espera por estabelecimento. PIX que venceu segura o mesmo horário
  por 30 minutos para aquele número, e dois vencidos no dia recusam o terceiro. Quem entra na conta não tem teto.
- **Número bloqueado:** dona, sócia, administração e gerência bloqueiam pela ficha, por 6 meses. A pessoa não marca pela
  página, pela conta nem pela Sofia; a mensagem dela chega à equipe sem tocar. A recepção só vê que está bloqueado.
- **Aviso no sino:** 10 reservas sem conta em uma hora, ou o dobro do dia mais cheio do mês, o que for maior. Leva para a
  cobrança de sinal, que é o freio mais forte. Conserta também o aviso do limite mensal da Sofia, que o sino não lia.
- **Limite por hora na página:** quem entrou na conta tem 10 reservas por hora na própria conta, em qualquer rede. Sem conta,
  são 60 por hora por endereço, porque no 4G e no Wi-Fi do estabelecimento muita gente divide o mesmo; o "não sou robô" e o teto
  por número seguram o abuso. Se o log trouxer `endereco_do_cliente_ausente`, o proxy não está mandando o endereço e nenhum
  limite por endereço vale: veja 1.13.
  O login é conferido até 300 vezes por hora por endereço. Se clientes que entraram na conta lerem "Você fez muitas tentativas" na rede
  de uma operadora de celular, aumente esse número em `src/routes/api/public/booking.ts`.
- **Sofia:** 60 respostas e 30 áudios por número no dia, e 70% do mês para quem ainda não teve atendimento concluído. Passou, a
  conversa vai para a equipe. Um estabelecimento novo tem 4.200 respostas no mês até ter os primeiros clientes. Quando as
  respostas dessa parte acabam, o sino da equipe avisa uma vez no mês e leva às conversas que esperam. Se acabam só os áudios
  dela, não há aviso: por texto a Sofia ainda responde. O aviso
  "A Sofia está gastando rápido demais" chega em `/platform/notifications`. Os números ficam em `src/lib/sofia/teto-da-ia.ts`.
- **Rever os números** com um mês de uso: estão em `private.brizu_freios()`, com o que olhar em cada um.
- **Ordem:** a migração ANTES do app. Sem ela, a Sofia não responde, porque não consegue conferir o bloqueio.
- **Depois:** o passo 176 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003436-desfaz-freios-da-reserva.sql`, que APAGA os
  bloqueios e reabre a brecha. Guarde antes uma cópia: `\copy private.brizu_bloqueio_da_ficha to 'bloqueios-3436.csv' csv header`.

### 1.321 Falta repetida e cancelar todos deste telefone (migração 003591)

Depende da 003436. Nada muda para quem não ligar a regra.

- **Falta repetida, desligada de fábrica:** em Proteção, dona e sócia ligam e escolhem de 1 a 5 faltas (sugestão: 2). Contam as
  dos últimos 6 meses naquele estabelecimento; falta desfeita pela equipe não conta. Quem passou só marca sozinho pagando
  on-line. Se o estabelecimento não cobra, a página manda falar com ele, com a mesma frase do bloqueio, e a Sofia passa a
  conversa para a equipe. A equipe marca pela agenda sem limite.
- **Liberar esta pessoa**, na ficha: a conta recomeça naquele momento.
- **Cancelar todos os horários deste telefone**, na ficha: mostra a lista antes; o que tem pagamento on-line fica. Avisar pelo
  WhatsApp é escolha e vai numa mensagem só. Por 24 horas dá para marcar de novo o que ainda tiver a vaga livre.
- **Quem pode:** dona, sócia, administração e gerência. A recepção só vê as faltas. O registro de quem fez fica 12 meses.
- **O que não segura:** vários telefones inventados ao mesmo tempo. Para isso, cobrar sinal de todos.
- **Rever os números** com um mês de uso: 2 faltas, 6 meses e 24 horas estão em `private.brizu_faltas_padrao()`.
  Mudou lá os meses ou as horas, mude também a frase em `marcacao-da-ficha.tsx` e `regra-de-faltas.tsx`.
- **Ordem:** a migração ANTES do app.
- **Depois:** o passo 321 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003591-desfaz-faltas-e-cancelar-do-numero.sql`, que APAGA as
  regras, o registro e o "marcar de novo" das últimas 24 horas. Guarde antes uma cópia das duas primeiras: `\copy private.brizu_regra_de_faltas to 'regras-3467.csv' csv header` e
  `\copy private.brizu_registro_da_ficha to 'registro-3467.csv' csv header`.
  Depois, regere a ACL do corte.

### 1.323 A conta que muda de mãos fica fechada por 30 segundos (migração 003593)

Depende da 003572 e da 003577. A 003572 já fechava os 30 segundos depois do primeiro e-mail e do fim do resgate, lendo a liberação
`'email'` usada. Faltavam dois caminhos que também tiram o segundo fator e zeram a senha na mesma transação, sem gravar liberação `'email'`:
a **saída do segundo fator em 7 dias** (`brizu_concluir_saida_do_segundo_fator`) e o **desarme** da conta, quando o dono verdadeiro do
e-mail ou do número prova a posse (`brizu_cadastro_desarmar_conta`). Nos dois, logo depois, a conta não tinha fator e a senha estava vazia:
um pedido do Auth já em andamento (segurando a linha de `auth.users` na trava) caía logo após e gravava a senha do invasor, justo quando a
pessoa legítima recuperava a conta. **Classificado ALTO.**

- **A marca:** as duas rotinas gravam `private.brizu_conta_mudou_de_maos` (conta, instante do relógio, transação) na mesma transação, depois
  de zerar a senha. `brizu_acabou_de_concluir` passou a olhar também essa marca, então as cinco portas (`exige_liberacao`,
  `exige_liberacao_do_login`, `exige_liberacao_do_fator`, `telefone_pede_liberacao`, `liberar_credencial`) seguem consultando um lugar só. A
  marca é separada da liberação `'email'` de propósito, para não misturar o histórico.
- **Prazo:** 30 segundos, o mesmo da 003572 — três vezes o máximo de um pedido no Auth (`GOTRUE_API_MAX_REQUEST_DURATION`, 10 s de fábrica
  na 2.197). Se esse máximo subir, aumente o prazo em `brizu_acabou_de_concluir` antes.
- **A pessoa legítima não fica presa:** depois da saída, a sessão dela (que a saída preserva) define a senha pela recuperação. Nos 30 s a
  tela recebe a situação `aguarde` de `brizu_liberar_credencial` (já tratada desde a 003572) e tenta de novo passada a janela, sem erro cru.
  No desarme, as sessões caem e a pessoa entra de novo: o prazo não prende sessão nenhuma.
- **Chamadores do desarme** (`brizu_cadastro_desarmar_conta`), todos quando o dono verdadeiro prova a posse; em todos a janela se fecha
  igual, e nenhum prende o dono (ele não troca credencial no meio da prova):
  - `brizu_cadastro_prova_de_envio` (002130): o dono prova o e-mail do cadastro;
  - `brizu_prova_do_telefone_da_conta` (002440) e `brizu_whatsapp_prova_o_telefone` (002870): o dono prova o número;
  - `brizu_pendencias_f23` (002930): correção de cadastro da F23;
  - `brizu_papel_so_com_email_verdadeiro` (003377): o e-mail verdadeiro desarma a conta que tinha papel.
- **LGPD:** a marca é estado efêmero de segurança (não dado pessoal), como `brizu_liberacoes`. Não entra em `lgpd_decisao_por_tabela` (que é
  por `client_id`). Some pela cascata na exclusão da conta e pela limpeza de um dia (`brizu_descartar_vencidos`). É fechada a todos os papéis.
- **Ordem:** a migração ANTES do app. Entre uma e outra, nenhum dado muda de comportamento visível; a trava só recusa troca de credencial
  nos 30 s após a saída ou o desarme.
- **Depois:** o passo 323 do pós-voo tem de dar "ok".
- **ACL do corte:** `scripts/cutover/reconciliar-acl-funcoes.sql` regerado (a função nova `brizu_marcar_troca_de_maos`).
- **Voltar atrás:** primeiro o app (se houver), depois `docs/deploy/rollback/20261124003593-desfaz-conta-mudou-de-maos.sql`. Depois dele, a
  janela de 30 s volta a existir nesses dois casos.

### 1.209 Comunicado da plataforma (migração 003469)

A super administração, com segundo fator, avisa os estabelecimentos em `/platform/comunicados`.

- **Quatro tipos, nesta ordem na tela:** parada, manutenção, mudança no plano ou no contrato, novidade. Só a novidade pode ser
  fechada. A mudança no plano ou no contrato fica até a dona ou a sócia tocar em "Li", e só elas veem. "Li" não é aceite.
- **Hora:** a parada acontece no mesmo instante para todos. Você escreve no horário de Brasília e cada um lê no próprio relógio.
- **Publicado não muda de texto.** Encerre e publique outro. Só o fim muda, porque parada atrasa.
- **E-mail:** uma vez por pessoa, à dona e à sócia com e-mail confirmado. Novidade nunca vai por e-mail.
- **Ritmo do e-mail:** 30 por minuto. Parada vai a cerca de 200 por minuto: 10 mil pessoas levam uns 50 minutos. Antes de
  publicar, a tela diz até que horas todos saem e avisa quando isso passa do começo. O Resend aceita 10 pedidos por segundo na
  conta inteira. O comunicado usa no máximo 5, e o resto fica para lembrete, comprovante, convite e código.
- **Cota do Resend, antes de publicar parada para muitos:** a conta precisa estar no plano pago. O gratuito tem cota por dia, que
  volta às 21h de Brasília, e também por mês. O pago tem só a do mês: confira no painel do Resend se ela aguenta. Fonte:
  resend.com/docs/api-reference/rate-limit, lida em 27/12/2026.
- **Se a cota acabar no meio:** o Resend recusa com 429 (`daily_quota_exceeded` ou `monthly_quota_exceeded`) e a rodada para. A
  cada minuto a rotina tenta só os primeiros da fila, e volta ao ritmo quando a cota voltar. Cada e-mail desiste 23 horas
  depois da primeira tentativa dele, ou 7 dias depois de entrar na fila sem nenhuma tentativa. Quando o comunicado termina ou é
  encerrado, tudo o que falta desiste na hora.
- **Quem não recebeu:** em `/platform/comunicados`, cada comunicado mostra quantos e-mails saíram, quantos estão na fila e quantos
  não foram enviados, sem dizer o motivo. O aviso dentro do painel do estabelecimento aparece mesmo com a cota esgotada.
- **A mesma cota serve a todos:** acabou, param também os lembretes e, se o Supabase usar a mesma conta, os códigos de login.
- **Cliente final:** só vê parada, e só se você marcar.
- **As três horas:** escritas no horário de Brasília e lidas no relógio de cada um. "Avisar a partir de" vem antes ou junto
  de "começa", e "começa" vem antes de "termina". Só a mudança no plano ou no contrato fica sem fim. Parada que já começou:
  deixe "Avisar a partir de" em branco, e o aviso aparece ao publicar.
- **Banco ou servidor fora do ar: o comunicado NÃO aparece e o e-mail não sai.** Ele serve para avisar antes e para falha
  parcial. Com tudo parado, avise pelo WhatsApp e pelas redes da plataforma, de fora do Brizu.
- **Ordem:** a migração ANTES do app.
- **Depois:** o passo 209 do pós-voo tem de dar "ok".
- **Dados pessoais:** quem leu e a lista de envio saem com a conta. A leitura sai 5 anos depois de o comunicado ser encerrado; o
  envio, 180 dias depois. Os dois vão na cópia que a pessoa pede.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003469-desfaz-comunicado-da-plataforma.sql`, que APAGA os
  comunicados, quem leu e a lista de envio; o e-mail que ainda não saiu não sai mais. Guarde antes:
  `\copy private.brizu_comunicados to 'comunicados-3469.csv' csv header`,
  `\copy private.brizu_comunicado_leituras to 'leituras-3469.csv' csv header` e
  `\copy private.brizu_comunicado_envios to 'envios-3469.csv' csv header`. Os dois últimos têm dado pessoal.

### 1.225 Retorno sugerido por serviço (migração 003484)

Cada serviço pode ter "retorno em N dias". O estabelecimento liga, em Automações, o convite por WhatsApp. Nasce desligado.

- **A data** nasce ao concluir o atendimento. Quem atendeu ou a equipe muda ou tira. Mudar o prazo do serviço refaz as datas
  automáticas de quem já foi atendido, e não mexe nas que alguém ajustou.
- **Quem liga:** dona, sócia e administração. A gerência vê o alcance. A tela mostra quantas pessoas recebem nos próximos 30 dias e
  quantas ficam de fora, por motivo.
- **Só recebe quem aceitou divulgação** pelo app ou pelo link. No começo o número pode ser baixo.
- **Uma divulgação por pessoa em 7 dias, somando campanha e retorno.** Vale também para DUAS CAMPANHAS: a segunda pula quem
  recebeu a primeira há menos de 7 dias, com o motivo na lista.
- **Horário:** das 9h às 20h no relógio do estabelecimento. Ao ligar, não sai o que venceu antes. Passou 7 dias, desiste.
- **A mensagem e o endereço não dizem o serviço.**
- **Envio que parou no meio não se repete:** pode ter saído.
- **O registro do atendimento também grava a data de retorno.** Agora é uma data por atendimento: a nova substitui a de antes. Com o
  convite já enviado, o registro avisa e pede para salvar sem a data. Datas repetidas de antes ficam na ficha, sem o atendimento; a reversão devolve o vínculo.
- **Ordem:** a migração ANTES do app.
- **Depois:** o passo 225 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003484-desfaz-retorno-sugerido.sql`, que APAGA o prazo de cada
  serviço, quem ligou e o que já saiu. Guarde antes:
  `\copy (select id, shop_id, return_after_days from public.services where return_after_days is not null) to 'prazos-3484.csv' csv header`,
  `\copy private.brizu_retorno_automatico to 'ligados-3484.csv' csv header` e
  `\copy public.recommended_returns to 'retornos-3484.csv' csv header`. O último tem dado pessoal.

### 1.188 Confirmar o telefone de quem marca sem conta (migração 003448)

Depende da 003411 e da 003436. Cada estabelecimento liga em Configurações. Nasce desligado, e desligado nada muda.

- **Como funciona:** antes de marcar, a pessoa manda uma mensagem pronta ao WhatsApp do estabelecimento. O número de quem mandou é a
  prova. São 10 minutos para mandar e 30 para usar, uma vez só, no navegador que pediu.
- **O que resolve:** reserva com número falso ou de outra pessoa. **O que não resolve:** falta de quem usa o próprio número.
- **Quem liga:** dona, sócia e administração. A gerência vê.
- **Quem entrou na conta e quem marca pela Sofia** não passam por isso.
- **WhatsApp desconectado:** a exigência fica suspensa, o sino avisa enquanto durar e ela volta sozinha. O servidor confere a conexão a
  cada reserva, no máximo uma vez por minuto. Se o provedor não responde, vale o último estado visto.
- **Conexão oficial da Meta:** só vale com o número verificado e o telefone de exibição preenchido.
- **A mensagem fica na conversa**, sem contar como não lida, sem chamar a equipe e sem ir para a Sofia. Se a pessoa escrever outra coisa
  junto do código, o texto também não gera aviso.
- **Limites:** 60 pedidos de código por hora por endereço, a mesma cota das reservas sem conta, e 10 códigos por hora do mesmo número; depois disso são mensagens comuns.
- **Dados pessoais:** o telefone do pedido sai a partir de 1 hora depois de a confirmação não servir mais, na rotina de hora em hora. Código e segredo só em resumo.
- **Conferir com um aparelho antes de oferecer:** ligar num estabelecimento de teste, marcar, mandar a mensagem e ver a reserva sair. O
  número conectado por QR vem do campo `ownerJid` da Evolution 2.3.7, lido no código dela e ainda não testado com aparelho.
- **Rever os prazos** com um mês de uso: estão em `private.brizu_prazos_da_prova()`.
- **Ordem:** a migração ANTES do app.
- **Depois:** o passo 188 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003448-desfaz-confirmar-numero-pelo-whatsapp.sql`, que APAGA quem
  ligou e quais reservas tiveram o número confirmado. Guarde antes: `\copy private.brizu_prova_ligada to 'ligadas-3448.csv' csv header`.

### 1.110 Trocar o fuso do estabelecimento (migração 003548)

A migração 003265, que os documentos do projeto citavam para isto, foi aposentada sem existir: o número é 003548.

- **A regra:** a hora combinada não muda. Quem marcou às 15:00 continua às 15:00, no relógio novo do estabelecimento.
- **Quem troca:** a dona e as sócias, e só pela troca, com prévia. O `update` direto do fuso é recusado para todos, inclusive o servidor.
- **A prévia** diz quantos horários, bloqueios, reservas, pessoas na espera, cupons e novidades acompanham; quem cai em cima de compromisso do
  Google; e quantos "Marcar de novo" se encerram. Se algo mudou depois dela, a troca não acontece e mostra a prévia nova.
- **Recusa, dizendo quando tentar:** atendimento em andamento, horário que passaria a começar no passado, mensagem saindo naquele momento.
- **Ninguém recebe aviso de remarcação.** O evento no Google é atualizado pela fila. A presença já confirmada fica.
- **O lembrete que ficaria para trás** sai na rotina seguinte, dizendo "em breve".
- **Trilha:** `private.brizu_troca_de_fuso` guarda quem, quando, de qual e para qual. Se a conta de quem trocou é excluída, fica sem a pessoa.
- **Reserva no mesmo instante:** espera a troca acabar e pede para tentar de novo. Nos 5 segundos seguintes também.
- **Tempo:** 5 mil horários futuros levaram de 20 a 34 segundos no computador de desenvolvimento, sob carga. A função tem prazo de 90
  segundos. Enquanto dura, as reservas daquele estabelecimento esperam.

O que a troca faz com cada data e hora do banco:

| O que é                                                                                         | Coluna                                                                                                                                              | Na troca                                                    |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Horário aberto e futuro (série, visita com vários serviços e Pix em aberto são horários iguais) | `appointments.starts_at`, `ends_at`                                                                                                                 | mesma hora no relógio novo                                  |
| Horário segurado durante a reserva                                                              | `appointment_holds.starts_at`, `ends_at`                                                                                                            | mesma hora                                                  |
| Folga, feriado, dia fechado, bloqueio                                                           | `barber_schedule_blocks.starts_at`, `ends_at`                                                                                                       | mesma hora; se já começou, só o fim                         |
| Lista de espera aberta                                                                          | `barber_waiting_list.window_start`, `window_end`                                                                                                    | mesma hora                                                  |
| Validade do cupom                                                                               | `coupons.expires_at`                                                                                                                                | mesma hora                                                  |
| Novidade                                                                                        | `shop_news.published_at`, `expires_at`                                                                                                              | mesma hora no que ainda não chegou                          |
| Aviso esperando na fila                                                                         | `outbox_events.payload`                                                                                                                             | mesma hora                                                  |
| Ausência e folga pedida ou aprovada (003581)                                                    | `brizu_ausencias.inicio`, `fim`                                                                                                                     | como o bloqueio dela: se já começou, só o fim               |
| Atraso já avisado (003581)                                                                      | `brizu_atrasos_do_horario.inicio_original`, `inicio_avisado`                                                                                        | mesma hora; os 30 minutos seguem contados dela              |
| Horário que a Sofia marcou por mensagem                                                         | `sofia_reserva_da_mensagem.starts_at`                                                                                                               | mesma hora                                                  |
| Proposta da Sofia e pedido do painel sem resposta                                               | `sofia_propostas_whatsapp`, `sofia_confirmacoes_acao`                                                                                               | cancelados: ela pergunta de novo                            |
| "Marcar de novo" (003467, ainda fora do repositório)                                            | `brizu_cancelados_juntos.cancelado_em`                                                                                                              | quando entrar, tem de encerrar (T12 de `troca-de-fuso.sql`) |
| Compromisso do Google                                                                           | `google_busy_intervals`, `calendar_busy_blocks` e bloqueio `gcal:`                                                                                  | não muda: é um instante de verdade                          |
| Prazo que já está correndo                                                                      | `payment_hold_until`, `appointment_holds.expires_at`, `pix_charges`, prazos de prova, de bloqueio e de pausa da Sofia, `client_packages.expires_at` | não muda                                                    |
| O que já passou                                                                                 | atendimentos encerrados, caixa, comissões, notas, faltas, `domain_events`, `*_at` de registro                                                       | não muda                                                    |
| Expediente do estabelecimento e horário próprio do profissional (003700)                        | `business_hours`, `professional_regular_schedule`                                                                                                   | não muda: é hora do relógio, e vale no fuso novo            |
| Data sem hora                                                                                   | `finance_entries`, `recommended_returns.recommended_for`, `brizu_bloqueios_semanais` (guarda a hora do relógio)                                     | não muda                                                    |
| Texto já escrito                                                                                | `whatsapp_delivery_outbox`, `user_messages`                                                                                                         | não muda: já diz a hora combinada                           |
| Sem tela que grave                                                                              | `campaigns.scheduled_at`, `whatsapp_campaigns.scheduled_at`, `nail_service_records.maintenance_due_at`                                              | não muda; rever se ganharem tela                            |

- **Ordem:** a migração ANTES do app.
- **Depois:** o passo 110 do pós-voo tem de dar "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003548-desfaz-troca-de-fuso.sql`. Ele PARA se algum estabelecimento
  estiver fora de `America/Sao_Paulo`, porque a regra antiga não aceita outro, e APAGA a trilha. Guarde antes:
  `\copy private.brizu_troca_de_fuso to 'trocas-3548.csv' csv header`.

### 1.78 Rotina do bloqueio semanal por repetição, e aviso de quem ficou embaixo (migração 003182)

- **O que muda:** a rotina diária `brizu-bloqueios-semanais` vira procedimento e confirma repetição por repetição: as
  reservas não esperam mais a rotina inteira. Lançar um bloqueio devolve os atendimentos que ficaram embaixo, e a tela
  avisa os que entraram depois da prévia. Nenhum bloqueio existente muda.
- **Ordem:** migração primeiro, app depois. O app antigo segue funcionando com o banco novo; o app novo com o banco antigo
  não lança bloqueio avulso.
- **Rodar a rotina à mão:** `call public.brizu_estender_bloqueios_semanais();`, como `postgres` e fora de transação. Se
  cair no meio, rode de novo: ela completa sem duplicar.
- **Depois da migração:** o passo 78 do `pos-voo-migracoes.sql` responde "ok".
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003182-desfaz-bloqueio-semanal-por-lote.sql`;
  regere a ACL do corte.

### 1.204 O profissional no celular: comissão de hoje, pausa e atender agora (migração 003464)

- **O que muda:** `brizu_comissoes_minhas` ganha `hoje_centavos` e `hoje_quantidade`, e as telas do profissional mostram
  "Comissão de hoje". Três chaves do estabelecimento, que só dona e sócia mudam: pausa no mesmo dia (ligada), folga (desligada) e
  atender sem hora marcada (ligada). O profissional ganha "Pausa de 30 min", "Não atendo até…" e "Atender agora".
  A gestão passa a ver, no sino, no aviso do aparelho e na lista de bloqueios, quantos atendimentos estão marcados
  embaixo dos bloqueios que a equipe lançou.
- **Mudanças de comportamento:** o profissional deixa de marcar horário futuro (o "Encaixar" dele sai; o da equipe fica) e de
  marcar com pacote; a folga, que a 3416 deixava livre, passa a depender da chave e de o período estar vazio.
- **Ordem:** a migração ANTES do app. Sem ela, o app novo não mostra "Comissão de hoje", a pausa rápida nem o "Atender agora",
  e o profissional fica sem encaixar. Depois da 003416.
- **Depois da migração:** os passos 204 e 204b do `pos-voo-migracoes.sql` respondem "ok". Regere a ACL do corte.
- **Voltar atrás:** o app primeiro; depois `docs/deploy/rollback/20261124003464-desfaz-profissional-no-celular.sql`, que
  apaga as três chaves, e regere a ACL.

### 1.266 e 1.267 "Estou atrasado", e o cliente que não paga por isso (migrações 003527 e 003528)

- **O que muda:** o profissional empurra os próprios próximos atendimentos do dia em 10, 15 ou 30 minutos, até 30 no total por
  atendimento. Todos andam ou nenhum anda. Cada cliente recebe um aviso, por WhatsApp, aparelho ou e-mail. O trecho que sobra vira o
  bloqueio "Atraso", que a gestão vê no sino. Dona e sócia desligam pela chave `profissional_atraso`, que nasce ligada.
- **O cliente movido** cancela sem taxa e remarca fora da janela, uma vez. Se a equipe marcar falta, ela nasce sem cobrança.
  Horário pago online continua sem cancelar pelo link: quem devolve é o estabelecimento.
- **Ordem:** depois da 003256, da 003443 e da 003464; as duas juntas e ANTES do app. O app que entrega o canal `atraso` precisa da 003536. Sem ele, o aviso vai para a lista de falhas.
- **Depois da migração:** os passos 204b e 266 do `pos-voo-migracoes.sql` respondem "ok". Regere a ACL do corte.
- **Dado pessoal:** só ids e horas; some com o atendimento.
- **Voltar atrás:** o app primeiro; depois `docs/deploy/rollback/20261124003528-desfaz-atraso-nao-custa-ao-cliente.sql`,
  `docs/deploy/rollback/20261124003527-desfaz-estou-atrasado.sql`, nesta ordem, e regere a ACL. Os avisos de atraso ainda na fila são
  encerrados: a equipe avisa esses clientes.

### 1.268 O cliente recebe a hora nova quando a equipe remarca (migração 003529)

- **O que muda:** a equipe muda a hora, e o cliente recebe um aviso com a hora de antes e a nova, por WhatsApp, aparelho ou e-mail,
  mesmo sem conta. Mudanças seguidas dentro de um minuto viram um aviso só. O aviso do aparelho da equipe continua igual.
- **Ordem:** depois da 003527 e da 003536, e ANTES do app. O app antigo não entrega o canal `hora_nova`: publique logo em seguida.
- **Depois da migração:** o passo 268 do `pos-voo-migracoes.sql` responde "ok". Regere a ACL do corte.
- **Dado pessoal:** a fila leva só o id do atendimento e as duas horas.
- **Voltar atrás:** o app primeiro; depois `docs/deploy/rollback/20261124003529-desfaz-hora-nova-ao-remarcar.sql`, antes do da 003527, e
  regere a ACL. Os avisos ainda na fila são encerrados: a equipe avisa esses clientes.

### 1.309 A troca de fuso leva a ausência e o atraso (migração 003581)

- **O que muda:** ao trocar o fuso, a ausência do profissional fica na mesma hora do relógio, junto do bloqueio dela. O atraso já
  dado continua contado da hora combinada, e o aviso que ainda esperava na fila sai com a hora certa. O aviso que já saiu não sai
  de novo. A prévia da troca passa a contar as ausências.
- **Ordem:** depois da 003548, da 003473 e da 003527. Não muda o app nem a ACL.
- **Depois:** os passos 110 e 309 do `pos-voo-migracoes.sql` têm de dar "ok".
- **Trocas feitas antes dela:** ausência ou atraso que já estivesse aberto numa troca anterior ficou na hora antiga e não é
  corrigido sozinho. Antes de abrir para clientes não há nenhum.
- **Voltar atrás:** `docs/deploy/rollback/20261124003581-desfaz-fuso-leva-ausencia-e-atraso.sql`, antes de desfazer a 003548, a
  003473 ou a 003527.

### 1.310 Cartão do cliente fora da API (migração 003582)

- **O que muda:** ninguém lê mais pela API `stripe_customer_id`, `default_payment_method_id` e `archived_by` de `clients`: nem a
  equipe, nem o suporte, nem o próprio cliente. Só privilégio de leitura; nenhum dado muda. O servidor continua lendo.
- **Ordem:** na mesma janela, PRIMEIRO o app, DEPOIS a migração. O app novo funciona com o banco antigo e com o novo; o app antigo
  com o banco novo perde a lista de faltas em `/admin/protecao`. A migração roda depois de toda outra que soma coluna em `clients`.
- **Depois da migração:** o passo 310 do `pos-voo-migracoes.sql` responde "ok". Não muda a ACL das funções.
- **Daqui para a frente:** coluna nova em `clients` nasce sem leitura pela API; a migração dela dá `GRANT SELECT (coluna)` se alguma
  tela a ler, e `tests/sql/cartao-do-cliente-fora-da-api.sql` cobra a decisão. `SELECT *` em `clients` pela sessão falha.
- **Voltar atrás:** `docs/deploy/rollback/20261124003582-desfaz-cartao-do-cliente-fora-da-api.sql`. Reabre a leitura; o app não
  precisa voltar. Para voltar o app, rode antes este arquivo.

### 1.311 Cancelar pacote sem devolver (migração 003583)

- **O que muda:** com qualquer valor recebido, só a dona e a sócia cancelam. A gerência e a administração cancelam só o pacote sem
  valor, e no pago leem que a dona ou a sócia é quem cancela. O motivo é obrigatório, e fica quem cancelou e quando. Horário em aberto
  marcado com o pacote segura o cancelamento. O cliente vê a data em Meus pacotes, sem o motivo.
- **Ordem:** depois da 003519. Migração e app NA MESMA JANELA: o app antigo cancela direto na tabela, o que a migração fecha, e o app
  novo chama rotinas que só existem depois dela. Entre um e outro, cancelar pacote é recusado, sem gravar nada.
- **Depois:** o passo 311 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (duas rotinas novas). Regere na Etapa 4.
- **Cancelados antes dela:** continuam sem data nem autor, e a tela não inventa.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003583-desfaz-cancelar-pacote-sem-devolver.sql`, ANTES do da 003519. Os cancelados continuam cancelados, e o registro de quem cancelou fica guardado.

### 1.312 A cobrança do plano só da dona (migração 003584)

- **O que muda:** a cobrança do plano por Pix deixa de abrir para a equipe toda: só a dona e a sócia leem, e o suporte segue com plano,
  valor e situação. Os códigos (Pix, provedor e Stripe) de `pix_charges` e `stripe_subscriptions` saem da API para todos. Nenhum dado muda.
- **Ordem:** depois da 003453. O app de antes e o de agora funcionam com o banco antigo e com o novo.
- **Depois da migração:** o passo 312 do `pos-voo-migracoes.sql` responde "ok". Não muda a ACL das funções.
- **Daqui para a frente:** coluna nova nas duas tabelas nasce sem leitura pela API; `tests/sql/cobranca-do-plano-so-da-dona.sql` cobra a
  decisão.
- **Voltar atrás:** `docs/deploy/rollback/20261124003584-desfaz-cobranca-do-plano-so-da-dona.sql`. Reabre a leitura; o app não precisa voltar.

### 1.314 O dado interno do estabelecimento fora da API (migração 003595)

- **O que muda:** a equipe deixa de ler pela API 17 colunas de `shops`: CNPJ, razão social, e-mail, controle da cobrança, suspensão e
  ocultação, origem do cadastro e `whatsapp_instance`. A dona principal segue vendo e gravando o dado fiscal em Configurações, e o aviso
  de suspenso ou oculto segue na tela. Nenhum dado muda.
- **Ordem:** **o app primeiro, a migração depois**, na mesma janela. O app anterior pede seis dessas colunas junto com as outras e
  deixaria de abrir o painel. Roda depois de toda migração que some coluna a `shops`; por isso o número alto.
- **Depois da migração:** o passo 314 do `pos-voo-migracoes.sql` responde "ok". Não muda a ACL das funções.
- **Daqui para a frente:** coluna nova em `shops` nasce sem leitura pela API. `tests/sql/dados-internos-do-estabelecimento.sql` reprova
  a que não tiver decisão escrita e diz o que fazer.
- **Voltar atrás:** `docs/deploy/rollback/20261124003595-desfaz-dados-internos-do-estabelecimento.sql`. Reabre a leitura; o app não
  precisa voltar.

### 1.390 Cada mudança do suporte deixa rastro (migração 003596)

- **O que muda:** com o suporte aberto na conta de alguém, cada linha criada, mudada ou apagada em serviços, expediente, serviços por
  profissional, modelos e respostas automáticas grava `support.change` em `platform_audit_log`: tabela, linha, ação, quem, em quem,
  estabelecimento, instante e o nome dos campos. O texto escrito não vai para o registro. Se o registro falha, a mudança não acontece.
  Ler as mensalidades de um estabelecimento grava `shop.billing_viewed`, uma linha por leitura.
- **Para quem não é suporte:** nada muda, e nada é registrado.
- **Ordem:** depois da 003401 e da 003453. **O banco primeiro, o app depois:** sem a rotina nova, o app não lê as mensalidades.
- **Depois da migração:** os passos 165 e 390 do `pos-voo-migracoes.sql` respondem "ok".
- **ACL do corte:** muda (uma rotina nova, só `service_role`).
- **Daqui para a frente:** tabela nova que o suporte possa gravar precisa do gatilho `zz_brizu_rastro_do_suporte`, e mudar
  `salvar_expediente_cas` pede conferir onde ela grava e trocar o resumo dela na rotina. Sem isso a entrada do suporte não abre, e
  `private.brizu_suporte_sem_rastro()` diz o que falta.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003596-desfaz-rastro-do-suporte.sql`. O suporte volta a mudar sem
  rastro; o que já foi registrado fica.

### 1.619 Teste grátis de 30 dias (migração 003619)

- **O que muda:** o teste grátis passa de 7 para 30 dias em cadastro novo, reivindicação de pré-cadastro e teste concedido pelo
  painel sem data. Sem cartão na entrada, e o fim segue em modo de leitura com os dados intactos. Quem já está em teste mantém o fim
  que tem. Sai também um aviso no meio do período (15 dias antes do fim).
- **Anti-abuso, sem mudança:** mesma conta ou e-mail nasce sem teste; documento repetido cai para 3 dias, e não para 30.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** os passos 137 e 619 do `pos-voo-migracoes.sql` respondem "ok".
- **ACL do corte:** não muda.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003619-desfaz-teste-gratis-30-dias.sql`. Quem já ganhou 30
  dias mantém.

### 1.632 A plataforma confere o pedido de reivindicação (migração 003632)

- **O que muda:** o pedido de "Reivindicar" pede o ramo, e a plataforma passa a vê-lo em Ativações, com telefone do
  estabelecimento, conta e mensagem. Aprovar exige dizer como conferiu: grava a verificação e entrega o estabelecimento à pessoa,
  com o mesmo resgate do convite (serviços, equipe e teste grátis). Recusar não concede nada. As duas decisões ficam na auditoria.
- **Conta:** sem e-mail confirmado não aprova, e ninguém aprova o próprio pedido. Quem pediu não recebe aviso automático: a
  plataforma avisa pelo contato que usou para conferir.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 632 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (duas rotinas novas, só `service_role`).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003632-desfaz-aprovacao-de-reivindicacao.sql`. O que foi
  aprovado continua; o ramo escolhido nos pedidos pendentes se perde.

### 1.315 A sócia lê o dado fiscal (migração 003585)

- **O que muda:** em Configurações a sócia passa a ver o CNPJ e a razão social, sem editar, com o aviso de que só a dona principal
  altera. A dona principal segue editando. O servidor já recusava a gravação da sócia, e continua. Nenhum dado muda.
- **Ordem:** o app primeiro, a migração depois, na mesma janela. Entre os dois, a dona principal vê o dado fiscal sem poder editar.
- **Depois da migração:** o passo 315 do `pos-voo-migracoes.sql` responde "ok". A ACL da função não muda.
- **Voltar atrás:** o app primeiro; depois `docs/deploy/rollback/20261124003585-desfaz-socia-le-o-dado-fiscal.sql`.

### 1.318 Artigo do blog só pelo servidor (migração 003586)

- **O que muda:** a sessão da plataforma deixa de criar e editar artigo direto no banco: o app confere as imagens (capa, de
  compartilhar e do texto) e publica pela função do banco. Apagar continua igual. Nenhum dado muda.
- **Texto de IA:** a geração por IA e a Sofia passam a criar rascunho; quem publica é uma pessoa da plataforma.
- **Agendado:** sai pela rotina `brizu-blog`, uma vez por dia às 11:00 UTC (8h em Brasília).
- **Antes:** o passo 318 do `pre-voo-migracoes.sql` conta os artigos com imagem de outro endereço; eles continuam como estão.
- **Ordem:** migração e app juntos. Com o app antigo e o banco novo, criar e editar pela tela falha.
- **Depois da migração:** o passo 318 do `pos-voo-migracoes.sql` responde "ok". Não muda a ACL das funções.
- **Voltar atrás:** `docs/deploy/rollback/20261124003586-desfaz-blog-so-pelo-servidor.sql`. Reabre a gravação direta.

### Texto das comissões some com a ficha (migração 003589)

- **O que muda:** ao anonimizar a ficha do cliente, somem também o motivo da comissão tirada, a pergunta e o pedido do profissional, as
  respostas, e o motivo de desfazer a conclusão ou a chegada. O mesmo com as perguntas e os pedidos do profissional que exclui a conta.
  Ficam valor, data, situação e quem decidiu, e o que estava aberto continua aberto. A tela diz "texto apagado por privacidade".
- **Quem já tinha saído:** a migração apaga, ao rodar, os textos das fichas já anonimizadas e dos profissionais que já excluíram a
  conta. Esse texto não volta.
- **Ordem:** depois da 003559 e da 003583. Se a 003524 for no mesmo corte, a ordem dos números resolve. O app novo funciona antes e depois.
- **Depois:** o passo 3589 do pós-voo tem de dar "ok". Não muda a ACL do corte: as quatro rotinas novas são internas.
- **Voltar atrás:** `docs/deploy/rollback/20261124003589-desfaz-texto-da-comissao-some.sql`, ANTES do da 003583.

### 1.319 Telefone só com prova (migração 003588)

- **O que muda:** o Auth deixa de aceitar telefone trocado ou confirmado sem código, e a primeira entrada pelo WhatsApp que falha no meio
  não deixa mais o telefone gravado. No aviso de vaga, quem digita o número que já é o da conta lê o que fazer. Nenhum dado muda.
- **Telefone de cliente não se edita pelo painel do Supabase:** o Auth recusa. Quem troca é a pessoa, no Perfil, com o código.
- **Antes do push:** os passos 319 e 319b do `pre-voo-migracoes.sql` dizem "APROVADO". O 319 conta quem já está com telefone sem prova, sem
  mostrar número nem nome: qualquer "REPROVADO" **para o deploy**, e o item 1.319 entra com o desenho guardado no vault
  (`10-decisoes/2026-12-29-brizu-confirmar-o-telefone-que-ja-esta-na-conta.md`).
- **Ordem:** o app e a migração não dependem um do outro.
- **Depois da migração:** o passo 319 do `pos-voo-migracoes.sql` responde "ok". Rode de novo os passos 319 e 319b do pré-voo antes de
  abrir ao público. A ACL das funções não muda.
- **Voltar atrás:** `docs/deploy/rollback/20261124003588-desfaz-telefone-so-com-prova.sql`. O app não precisa voltar.

### 1.180 Arquivo que o cliente manda pelo WhatsApp: busca pelo servidor (sem migração)

- O servidor busca foto, figurinha, vídeo e PDF na hora, como já fazia com o áudio, e não guarda nada. Tira a localização da
  foto e do vídeo e confere o tipo pelo conteúdo. Página, SVG, Word e HEIC não saem do servidor.
- Só dona, sócia, administração, gerência e recepção. Mensagem ou conversa apagada (12 meses ou pedido do titular) não abre mais.
- **Configuração a conferir na Evolution, quando ela existir:** se ela guarda cópia das mensagens e dos arquivos, por quanto tempo
  e como apagar junto. O Brizu apaga só o que está no próprio banco.
- Tetos: foto 10 MB, vídeo e PDF 16 MB; por pessoa, 60 arquivos e 30 áudios por minuto. No servidor todo, 3 arquivos ou áudios por vez (2 por
  pessoa); os outros esperam. Um vídeo de 16 MB passa de 100 MB de memória enquanto é limpo: acompanhar nos primeiros dias.

### 1.303 Foto, vídeo e PDF na conversa do atendimento (sem migração)

- Foto e figurinha aparecem na conversa e ampliam ao toque; vídeo toca ali; PDF só é baixado, nunca abre na página. Vale para o que o
  cliente mandou e para o que o estabelecimento enviou. O enviado pelo painel some no prazo de guarda (14 a 90 dias).
- Visualização única não reabre: a conversa só avisa que chegou. Mensagem sem texto nem tipo conhecido mostra um aviso, não um balão vazio.
- **Testar com WhatsApp e aparelho de verdade** (o formato que a Evolution manda nestes casos é hipótese): PDF com legenda; mensagem
  temporária; foto de visualização única; vídeo redondo; figurinha animada; vídeo gravado em iPhone; baixar o PDF no app Android e no iPhone;
  arquivo de contato que chega com identificador anônimo (`@lid`): a busca usa o id da mensagem e o telefone, não o `@lid`.

### 1.226 Vender produto do estoque na comanda (migração 003485, primeira parte)

Na comanda dá para incluir um produto do cadastro, com quantidade e preço, vendo o estoque ao lado. Ao fechar, ele sai do estoque.
Se o estoque não cobre a venda, a comanda fecha, o estoque para em zero e a gestão vê a diferença em Produtos / Estoque.

- **Ordem:** depois da 003483, e a migração ANTES do app novo.
- **Antes:** o passo 226 do pré-voo conta as comandas abertas que já têm produto do cadastro. Não bloqueia.
- **Depois:** o passo 226 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (duas rotinas novas). Regere na Etapa 4.
- **Nada retroativo:** comanda já fechada não dá baixa. Quem baixava à mão na tela de estoque deve parar de fazer isso para o que
  for vendido na comanda pelo cadastro, senão a saída conta duas vezes. Avise a equipe.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003485-desfaz-vender-produto-com-baixa.sql`, ANTES do da 003483. As saídas já lançadas ficam no histórico do estoque.
  Se houver venda acima do estoque por conferir, a tabela `private.brizu_vendas_sem_estoque` fica no banco, com os dados.
  Sem o app novo, só se lê por SQL: `select * from private.brizu_vendas_sem_estoque where conferida_em is null;`.
  Depois, regere a ACL do corte.

### 1.143 Observação do cliente ao agendar (migração 003405, R62)

Quem agenda pela página pode escrever, se quiser, até 280 caracteres (alergia, preferência). A equipe lê no horário, na
Agenda. Em "baixar meus dados" o texto sai só para a conta que o escreveu; escrito sem conta, sai apenas o aviso de que
existe. É apagado na anonimização. A Sofia não o lê.

- **Tratamento e guarda:** apagar. O texto sai 12 meses depois do horário, pela rotina `brizu-descarte-do-que-venceu`
  (de hora em hora); o horário fica. A tabela não está em `private.lgpd_decisao_por_tabela` porque chega ao cliente só
  pelo horário, e o teste da lista só aceita coluna de ficha, conta ou contato.

- **Ordem:** depois da 003276, da 003368 e da 003382; antes do app novo.
- **Depois:** o passo 143 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (uma função nova, só `service_role`).
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003405-desfaz-observacao-do-cliente.sql`, que
  apaga as observações já escritas.

### 1.261 Aviso de exclusão de conta com nova tentativa (migração 003522)

Quem pede a exclusão da conta, ou tem a conta excluída, recebe o e-mail mesmo se o envio falhar na primeira vez. É também
o aviso de segurança para quem não fez o pedido. Só sai para endereço confirmado da conta. São 6 tentativas em até 23
horas; quando nenhuma dá certo, a tela Exclusões da plataforma mostra, por 30 dias, que o aviso não foi entregue.

- **Tratamento e guarda:** apagar. A fila guarda só o endereço, apagado ao enviar, desistir, cancelar ou concluir o
  pedido. O aviso de "conta excluída" guarda o endereço de quem já saiu por até um dia e meio; passado o limite de 36
  horas, a rotina `brizu-descarte-do-que-venceu` apaga a linha, mesmo com o envio parado. A tabela não está em
  `private.lgpd_decisao_por_tabela` porque não chega à ficha.

- **Ordem:** depois da 002010, da 002850 e da 003382; antes do app novo.
- **Rotina:** `select public.brizu_agendar_avisos_de_exclusao();` tem de devolver true.
- **Depois:** o passo 201 do pós-voo tem de dar "ok".
- **ACL do corte:** muda (quatro funções novas, só `service_role`).
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003522-desfaz-avisos-de-exclusao.sql`. Os
  avisos ainda na fila são descartados, para nenhum endereço ficar guardado fora da regra de descarte: avise à mão,
  pelo e-mail da tela Exclusões, quem tem pedido aberto.

### 1.203 Link do horário com pagamento on-line (migração 003463, R62)

A página do link mostra quanto foi pago on-line e explica por que não dá para cancelar nem mudar o horário por ali.
Pagamento contestado no cartão passa a impedir também o cancelamento pelo link, pelo QR do check-in e pelo WhatsApp.

- **Ordem:** depois da 003389 (e da 003310/003311, se forem no mesmo corte); antes do app novo.
- **Depois:** o passo 203 do pós-voo tem de dar "ok".
- **ACL do corte:** não muda.
- **Voltar atrás:** volte o app ANTES; depois `docs/deploy/rollback/20261124003463-desfaz-valor-pago-no-link.sql`.

### 1.645 Respostas automáticas do WhatsApp respondem (migração 003645)

- **O que muda:** a regra criada em Modelos e respostas automáticas passa a responder à mensagem recebida, no lugar da Sofia, pela fila
  de envio que já existe. Vale na Evolution e na API oficial. A regra compara palavras inteiras, sem acento nem maiúscula, e responde uma
  vez por hora em cada conversa. Fica calada com a equipe atendendo, número bloqueado, plano vencido ou a Sofia esperando um "sim".
- **Avise a dona:** regra ligada hoje, que nunca respondeu, começa a responder. O passo 645 do pré-voo conta quantas são e em quantas lojas.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 645 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (duas rotinas novas, só do servidor). Já regerada neste envio.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003645-desfaz-resposta-automatica-responde.sql`. As regras ficam.
  Depois, regere a ACL do corte.

### 1.231 A dona vê as unidades somadas (migração 003750)

- **O que muda:** em Relatórios, a aba "Minhas unidades" soma atendimentos, receitas e despesas dos estabelecimentos dos quais a pessoa
  é dona (principal ou sócia), sem nome de cliente nem de profissional, e sem somar clientes entre lojas. Dali se cadastra outra unidade,
  que paga o próprio plano. Nenhum dado muda.
- **Desempenho:** medido com 20 lojas de 10 mil atendimentos cada: 3,3 s num ano, 0,7 s num mês (o limite da sessão é 8 s).
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 750 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (uma rotina nova, só `authenticated`).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003750-desfaz-varias-unidades.sql`.

### 1.232 Domínio próprio da loja (migração 003755)

- **O que muda:** em Configurações, aba "Domínio", a dona principal cadastra até 3 domínios e prova a posse com um registro
  TXT `_brizu.<domínio>` (o código vence em 7 dias). Quem abre o domínio recebe um redirecionamento temporário (302) para
  `brizu.com.br/<slug>` (`/agendar` vai para o agendamento; dos parâmetros só passam os `utm_*`). Canônica e sitemap não mudam.
  Todo plano pago tem o recurso; quem fica de fora está em `private.brizu_planos_sem_dominio` (hoje teste e gratuito) e
  muda sem migração.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** `select public.brizu_agendar_dominios();` devolve true e o passo 755 do `pos-voo-migracoes.sql`
  responde "ok". Sem a rotina `brizu-reconferir-dominios` (de hora em hora), todo domínio para de responder em 7 dias.
- **ACL do corte:** muda (3 rotinas para `authenticated`, 5 só para `service_role`).
- **O app precisa:** consultar DNS (TXT) e receber o `Host` original do proxy (padrão `passHostHeader` do Traefik). O
  `X-Forwarded-Host` não é usado para isto.
- **Do dia do servidor (nada configurado agora):** para cada domínio, apontamento (registro A no domínio raiz ou CNAME),
  certificado e roteador no Traefik. A tela só promete o endereço depois disso.
- **Certificado (decidido em 01/01):** Let's Encrypt pelo próprio Traefik, sem custo e sem conta nova. A emissão é
  liberada SÓ para domínio verificado: um roteador com `certresolver` para cada domínio ativo, gerado a partir do banco
  (`public.brizu_dominio_resolver(dominio)` devolve um apelido não vazio). NUNCA um roteador curinga (`HostRegexp`) com
  `certresolver`, nem emissão sob demanda: qualquer pessoa apontaria um nome para o servidor e esgotaria a cota de
  emissão do Let's Encrypt. Domínio que deixou de ser ativo sai da lista de roteadores.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003755-desfaz-dominio-proprio.sql`.
  O desfazer APAGA os domínios cadastrados: exporte `public.brizu_dominios` antes, se já houver lojas usando.
- **No proxy:** rotear para o app só os nomes do Brizu e os domínios cadastrados. O app também se defende: guarda a lista
  dos domínios provados por 1 minuto, então um domínio recém-conferido pode levar até 1 minuto para responder.

### 1.630 Confirmação antes de disparar a campanha (migração 003630)

"Disparar" uma campanha **envia**: o cron do outbox entrega a fila (consentimento conferido de novo, 20 por minuto por
estabelecimento). A tela passa a dizer isso e a pedir confirmação com o número de quem vai receber, contado por
`public.brizu_campanha_publico` (só leitura, só a gestão).

- **Ordem:** a migração ANTES do app (sem a função, a confirmação não deixa enviar).
- **Quem envia:** a rotina `barber-outbox-process` (migração 000100, a cada minuto). Antes de liberar o app, confira que ela
  está ativa e íntegra: `psql -X -v ON_ERROR_STOP=1 -f supabase/verificacoes/deploy-rotinas-agendadas.sql`. Sem ela, a tela
  promete um envio que não acontece.
- **Fila parada:** se o cron esteve desligado, o que ficou na fila sai assim que ele voltar. Conte antes de religar; se o
  resultado não for zero, confira com a dona do estabelecimento:
  `SELECT tenant_id, count(*), min(created_at) FROM public.outbox_events WHERE status = 'PENDING' AND event_type = 'WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED' GROUP BY tenant_id;`
- **ACL do corte:** regerada; entra `brizu_campanha_publico`.
- **Voltar atrás:** o app primeiro (junto com o `reconciliar-acl-funcoes.sql` da versão anterior), depois
  `docs/deploy/rollback/20261124003630-desfaz-publico-da-campanha.sql`.

### 1.277 Cupom não fiscal em PDF, com um só corpo de dados (migração 003609)

O recibo da equipe e o do cliente passam a sair do mesmo corpo de dados, e os dois ganham "Baixar PDF" e "Compartilhar
PDF" em A4, 80 mm e 58 mm. O da equipe leva só o primeiro nome do cliente; a recepção continua só no dia.

- **Ordem:** depois da 003430, 003479, 003496 e 003517, e a migração ANTES do app novo. O app antigo continua funcionando:
  as duas funções que ele usa no recibo ficam.
- **Depois:** os passos 255 e 277 do pós-voo têm de dar "ok".
- **ACL do corte:** entra `brizu_cupom_da_comanda`.
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003609-desfaz-cupom-da-comanda.sql`, ANTES dos
  desfazeres da 003517 e da 003496.

### 1.234 Indicação de um estabelecimento para outro (migração 003760)

- **O que muda:** em Configurações, a dona e a sócia têm um código e um link para indicar outro estabelecimento. A dona nova
  informa o código ao criar o dela, ou em até 7 dias, e pode tirar depois. Quem indicou vê o nome e a data. A plataforma vê
  tudo em Ativações, com as recusas, o motivo e se o indicado assinou.
- **Recompensa:** nasce desligada e sem valor (`private.brizu_indicacao_config`). Ligar ainda não credita nada. A migração que um
  dia creditar muda junto o passo 760 (que acusa recompensa ligada) e o texto da lista em Ativações, e decide o que fazer com
  quem entra na equipe do indicado depois de indicar: hoje a plataforma só vê o mesmo documento, marcado "conferir".
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 760 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (cinco rotinas novas: quatro para quem tem sessão, uma só `service_role`).
- **Voltar atrás:** primeiro o app, depois
  `docs/deploy/rollback/20261124003760-desfaz-indicacao-entre-estabelecimentos.sql`. Perde quem indicou quem, as
  recusas e os códigos. Guarde antes: `\copy private.brizu_codigos_de_indicacao to 'codigos-3760.csv' csv header`, e o mesmo
  com `brizu_indicacoes_entre_estabelecimentos`, `brizu_indicacoes_recusadas` e `brizu_indicacao_config`. Havendo linhas, o
  arquivo só roda com `SET brizu.historico_guardado = 'sim';` antes, na mesma sessão. Depois, regere a ACL do corte.

### 1.660 Rotina parada avisa a plataforma (migração 003660, item 1.193)

- **O que muda:** o banco guarda quando cada rotina agendada terminou bem. De 5 em 5 minutos confere os prazos, põe **um**
  aviso por rotina atrasada no sino da plataforma e fecha o aviso quando ela volta. A super administração recebe um e-mail
  pela rota `vigia-das-rotinas`, de 10 em 10 minutos.
- **Falha parcial:** rotina que termina com itens que falharam aparece como "Terminou com N falhas". Em 3 rodadas seguidas
  assim, o sino ganha um aviso de atenção (sem e-mail), fechado pela primeira rodada sem falha. Recusa da própria pessoa
  (não quer receber, sem consentimento) não conta. Vale para as rotinas que terminam com sucesso apesar de itens perdidos;
  as que já respondem erro quando algo falha (cobrança, notas, faxina) aparecem como atrasadas depois do prazo.
- **Antes:** os segredos `CRON_SECRET` e `BARBER_HOOK_BASE_URL` no Vault. Sem eles, rode depois
  `select public.brizu_agendar_vigia_aviso();` (tem de devolver `true`).
- **Ordem:** a migração ANTES do app novo. Até o app novo subir, as rotinas que chamam o app não registram o fim e passam a
  aparecer como atrasadas depois do prazo de cada uma (10 minutos a 8 dias): suba o app na mesma janela.
- **Depois:** o passo 660 do pós-voo e a trava `deploy-rotinas-agendadas.sql` têm de dar "ok".
- **Limite conhecido:** se o `pg_cron` inteiro parar, ninguém é avisado sozinho; as atrasadas aparecem quando a plataforma
  abre a lista das rotinas, que mostra no alto quando foi a última conferência automática. O servidor inteiro fora do ar
  também não é visto por dentro: na fase de servidor, ligar um monitor de fora (chamada periódica ao `/api/public/health`).
- **O que conta como falha:** a rota responde erro ou `ok: false`, tem um contador só de falha acima de zero, ou pegou
  trabalho e nada saiu. Um item que falha no meio dos que saíram não atrasa a rotina. Exceções: no blog, qualquer marca
  que falhe; e as rotas que já respondiam `ok: false` com falha parcial continuam assim.
- **E-mail da vigia:** endereço recusado de vez pelo provedor não é tentado de novo naquele atraso (fica no log
  `[vigia] e-mail não saiu`), desde que outra pessoa da super administração tenha recebido.
- **Rotina nova:** precisa de linha em `private.brizu_rotinas` e, se chama o app, de `vigiada()` na rota.
- **ACL do corte:** regerada; entram `brizu_rotina_ok`, `brizu_rotinas_situacao`, `brizu_rotinas_reservar_email`,
  `brizu_rotinas_email_enviado`, `brizu_rotinas_devolver_email`, `brizu_agendar_vigia_aviso` e `brizu_notas_sem_arquivo`.
- **Notas sem arquivo:** nota cujo XML ou PDF não veio depois de 5 tentativas aparece como falha parcial das notas.
- **Voltar atrás:** o app primeiro, depois `docs/deploy/rollback/20261124003660-desfaz-vigia-das-rotinas.sql`.

### 1.665 O histórico das rotinas é podado (migração 003665)

- **O que muda:** uma vez por dia (04:47 UTC) o banco apaga de `cron.job_run_details` o que tem mais de 15 dias, em blocos de
  5.000 e no máximo 200 mil linhas por execução. A vigia lê 9 dias. Sem a poda a tabela crescia sem parar.
- **Ordem:** depois da 003660. Só banco: não depende do app.
- **Depois:** o passo 660 do pós-voo e a trava `deploy-rotinas-agendadas.sql` têm de dar "ok".
- **Limite conhecido:** só sai o histórico das rotinas agendadas pelo `postgres`; o de outro usuário o `pg_cron` não deixa.
- **Voltar atrás:** `docs/deploy/rollback/20261124003665-desfaz-poda-do-historico-do-cron.sql`, antes do desfazer da 003660.
  O que já foi apagado não volta.

### 1.700 Horário próprio de cada profissional (migração 003700, R62 B1)

Quem começa às 13h deixa de aparecer às 9h na página, no link e na Sofia, e o banco recusa a reserva por qualquer caminho.
Sem horário próprio, a pessoa segue o do estabelecimento, e nada muda. A tela e o acesso às duas funções vêm na 003704.

- **Ordem:** depois da 003256 e da 003389, e ANTES do app: sem as colunas novas, o motor responde erro no lugar dos horários.
- **Antes:** o passo 700 do `pre-voo-migracoes.sql` lista linhas antigas da tabela. Não bloqueia, e elas não passam a valer.
- **Depois:** regere a ACL do corte (Etapa 4). O passo 700 do `pos-voo-migracoes.sql` tem de terminar em `ok`. Ele acusa pelo
  nome qualquer função que ainda pergunte pelo expediente sem dizer o profissional.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003700-desfaz-horario-do-profissional.sql`. Os horários
  próprios se perdem (o arquivo diz como guardar); nenhum atendimento muda.

### 1.701 Horário especial de uma data (migração 003701, R62 B3)

Véspera, feriado ou plantão: "24/12 das 9h às 14h" vale na página, no link, na Sofia e no banco. Pode abrir um dia fechado
na semana; dia marcado como fechado continua vencendo. Sem nada cadastrado, nada muda.

- **Ordem:** depois da 003700, e ANTES do app: sem a tabela, o motor responde erro no lugar dos horários.
- **Depois:** regere a ACL do corte (Etapa 4). O passo 701 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003701-desfaz-horario-especial.sql`. Os horários
  especiais se perdem (o arquivo diz como guardar); nenhum atendimento muda.

### 1.702 Intervalo mínimo entre sessões do pacote (migração 003702, R62 B5)

O pacote ganha "intervalo mínimo entre sessões (dias)". Ao marcar ou mover, a equipe é avisada e confirma; o cliente que
remarca cedo demais, e a Sofia, recebem a recusa com a primeira data possível. Pacote sem número segue sem regra.

- **Ordem:** depois da 003700, com o app parado. O app antigo continua chamando as funções (o parâmetro novo tem padrão),
  mas não sabe mostrar o aviso: recusaria sem deixar confirmar.
- **Depois:** regere a ACL do corte (Etapa 4): `brizu_agendar_com_pacote` e `brizu_mover_atendimento` mudam de assinatura.
  O passo 702 do `pos-voo-migracoes.sql` tem de terminar em `ok`; ele diz o nome de quem marca ou move sem fazer a conta.
- **Voltar atrás:** `docs/deploy/rollback/20261124003702-desfaz-intervalo-entre-sessoes.sql`, depois de voltar o app. O
  número configurado em cada pacote é apagado.

### 1.703 A busca por data respeita o horário especial (migração 003703, R62 B3)

Quem procura um dia na vitrine passa a ver o estabelecimento que só abre naquela data. Procurar "50%" deixa de casar com
qualquer serviço.

- **Ordem:** depois da 003701. Não exige app novo.
- **Depois:** o passo 703 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** `docs/deploy/rollback/20261124003703-desfaz-busca-horario-especial.sql`, ANTES do desfazer da 003701.
  Nenhum dado muda.

### 1.704 Tela Horário da equipe (migração 003704, R62 B2)

A gestão liga ou desliga "Usa o horário do estabelecimento" e define dias, horas e intervalo de cada profissional. A
recepção só vê, e o profissional vê o dele em Meu perfil. Quem já está marcado fora do novo horário aparece antes de
salvar, e nada é cancelado.

- **Ordem:** depois da 003700, e ANTES do app: sem o acesso, a tela mostra erro ao carregar.
- **Depois:** regere a ACL do corte (Etapa 4). Os passos 700 e 704 do `pos-voo-migracoes.sql` têm de terminar em `ok`; o
  700 só termina em `ok` com a 003704 aplicada.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003704-desfaz-tela-do-horario-da-equipe.sql`, ANTES do
  desfazer da 003700. Os horários salvos continuam valendo.

### 1.270 Perguntas do cadastro e "Comece por aqui" (migração 003770)

- **O que muda:** depois de criar o estabelecimento, três perguntas puláveis. A resposta ordena o bloco "Comece por aqui" do
  início do painel, que só a dona principal vê e pode dispensar.
- **Dado:** três códigos de listas fechadas e o "dispensado", em `shop_onboarding_state.integrations_state->'primeiras_respostas'`.
  Sem texto livre e sem dado pessoal. Sai junto com o estabelecimento. A exportação do titular não leva essa tabela.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 770 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (duas rotinas novas para quem tem sessão).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003770-desfaz-primeiras-respostas.sql`. Apaga só as
  respostas. Depois, regere a ACL do corte.

### V4 O caminho da dona até assinar (migração 003775)

- **O que muda:** a plataforma (Números) mostra dois quadros. Um conta passagens pelo site (parte de negócios, planos, começo do
  cadastro); a origem é só a do mês passado, arredondada. O outro mostra, das empresas criadas no período, quantas já têm
  serviço, agendamento e assinatura.
- **A contagem no site nasce ligada** (`VITE_MEDICAO_DO_SITE=true`, padrão do `Dockerfile`), junto com a frase sobre ela na
  seção 7 da `/politica`, aprovada pela dona em 01/01/2027. Para desligar, `false` no build. Os números das empresas não
  dependem disso. A política não tem aceite com versão (só os Termos de Uso têm): ninguém precisa aceitar de novo.
- **São números indicativos:** a porta é pública, e o limite de 60 por hora por endereço de rede freia abuso, mas não impede
  que alguém infle a contagem. Ela não serve para cobrança nem para meta.
- **Prazo:** 13 meses, para as contagens do site e para as do agendamento (`private.brizu_passos_do_agendamento`), que não
  tinham prazo. Rotina diária `brizu-retencao-contagens`.
- **Ordem:** o banco primeiro, o app depois.
- **Depois da migração:** o passo 775 do `pos-voo-migracoes.sql` responde "ok".
- **ACL do corte:** muda (duas rotinas novas, só `service_role`).
- **Voltar atrás:** primeiro o app, depois `docs/deploy/rollback/20261124003775-desfaz-caminho-ate-assinar.sql`. Perde as
  contagens do site. Guarde antes: `\copy private.brizu_passos_do_site to 'passos-do-site-3775.csv' csv header`. Havendo linhas,
  o arquivo só roda com `SET brizu.historico_guardado = 'sim';` antes, na mesma sessão. Depois, regere a ACL do corte. Volte a
  003775 antes da 003660 (vigia das rotinas).

### 1.705 Remover o horário especial devolve o feriado (migração 003705, R62 B3)

Quem reabriu um feriado com horário especial e depois remove esse horário vê o dia fechar de novo, e a tela avisa antes.
Dia normal volta ao horário da semana. Atendimento marcado não é cancelado: aparece na lista antes de confirmar. Horário
com intervalo que não deixa nenhuma hora para reservar é recusado.

- **Ordem:** depois da 003701, e ANTES do app.
- **Depois:** o passo 705 do `pos-voo-migracoes.sql` tem de terminar em `ok`.
- **Voltar atrás:** volte o app e rode `docs/deploy/rollback/20261124003705-desfaz-remover-especial-fecha-o-feriado.sql`,
  ANTES do desfazer da 003701. Perde-se só a lembrança de qual feriado foi reaberto (o arquivo diz como listar).
