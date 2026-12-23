# Homologação

## Capturas das telas

O workflow `.github/workflows/homologacao-capturas.yml` gera as capturas (celular 390 e
desktop 1280, temas claro e escuro) para quem faz a homologação percorrer as telas por
persona, sem montar ambiente:

- **painel da dona:** Início (indicadores e saúde do sistema), Agenda (dia, semana, mês,
  por situação, novo agendamento e o aviso de fora do expediente), Clientes,
  Configurações (Identidade e Horários), Central de Integrações e a Sofia, com as telas
  internas fechadas no lançamento ("Em breve");
- **como o cliente vê, sem conta:** a página pública da loja e o /agendar (serviço,
  profissional, horários e "Seus dados", sem finalizar);
- **D8, duas visões de cada tela** (`tests/e2e/homologacao-experiencia.spec.ts`): Início,
  Agenda (Dia e Semana), Atendimento (lista, conversa aberta e, no celular, a ficha do
  cliente: F11), o cabeçalho (um só atalho de Conversas e a busca: F3), Clientes (a
  primeira página de 50, "Carregar mais" e a busca no servidor: F24) e Financeiro, cada
  uma **vazia** (uma loja sem nada, com a dona dela) e **com dado**; e o /agendar num dia
  em que o profissional não atende e no aviso de horário ocupado (409: F16). No 409 nada
  sai do navegador para gravar: a confirmação é respondida pelo próprio teste, toda outra
  gravação é bloqueada e reprova, e o executor confere no banco que nenhum agendamento
  apareceu.
- **páginas públicas, para a revisão da hierarquia editorial**
  (`tests/e2e/homologacao-publicas.spec.ts`), página inteira e sem sessão: a home,
  /planos, /funcionalidades, o /blog, um artigo com subtítulos, lista e parágrafo longo
  (o post de `tests/e2e/fixtures/blog-publicado.sql`, removido no fim), /sobre,
  /termos, /politica e o cartão da Sofia aberto sobre a home (de 640 px para cima ele abre sozinho;
  em 390, pelo clique). Nas outras páginas a mascote aparece com o cartão fechado. A
  captura mostra a página sem texto trocado: o domínio público da marca que ela escreve
  (`brizu.com.br`, `brizu.com.br/seu-negocio` e, no lembrete de exemplo da home,
  `https://brizu.com.br/app`) passa na conferência por uma exceção estreita, lida da
  constante `MARCA` (só como palavra inteira; http, subdomínio, domínio parecido,
  porta ou outro caminho fora do padrão reprovam, e a recusa diz a forma do trecho). O LCP da home e de /planos, medido em
  cada variação numa aba de contexto novo, vai em `lcp.json` no artefato: o valor é só
  registro (sem limite); uma medição faltando reprova.

- **De onde vêm os dados:** do banco descartável do próprio runner, com as fixtures
  sintéticas `tests/e2e/fixtures/homologacao-capturas.sql` e (depois das capturas dela,
  que não mudam) `tests/e2e/fixtures/homologacao-experiencia.sql`. São só nomes
  "Exemplo", e-mails em domínio `.test` (reservado) e telefones da faixa fictícia
  61 9 0000-XXXX, gerados para o teste, sem foto. Nenhum dado de cliente, de loja real ou
  de produção entra nas capturas. A fixture da D8 é antecedida da própria remoção:
  aplicar as duas duas vezes não quebra.
- **Sem segredo:** o job não recebe nenhum segredo do repositório (a trava
  `tests/unit/homologacao-capturas-sem-segredo.test.ts` garante isso) e só lê o código.
- **Conferência antes de subir:** o executor
  `scripts/e2e/homologacao-capturas-banco-local.sh` grava como texto tudo o que cada tela
  mostra (texto, campos, atributos, SVG, pseudo-conteúdo e endereço das imagens), recusa
  canvas, iframe e vídeo, e `scripts/e2e/conferir-capturas-publicas.mjs` procura em todo
  arquivo da pasta chaves, tokens, o domínio real, endereços internos, as senhas do teste
  e dado pessoal fora da faixa sintética (e-mail fora de `.test`, CPF com ou sem máscara,
  telefone fora de 61 9 0000-XXXX, com ou sem DDD), e recusa PNG com bloco de texto ou
  EXIF, com bytes depois do fim da imagem ou de tipo inesperado. Achou algo, nada sobe.
  Fora da faixa sintética só passa o que está na lista explícita
  `scripts/e2e/exemplos-publicos.json`: os exemplos que o código do app traz escritos
  (como "(11) 99999-9999"), já públicos no repositório e conferidos um a um.
  `tests/unit/exemplos-publicos.test.ts` mantém a lista igual ao que `src/` e `public/`
  trazem: um e-mail, telefone ou CPF novo no código reprova até alguém conferir que não
  é dado real de pessoa e acrescentá-lo.
  A conferência lê o texto da tela, não os pixels da imagem: a garantia de fundo é o
  ambiente (dados sintéticos e nenhum segredo).
- **Nada falta:** o executor compara o que foi gerado com a matriz exata
  `scripts/e2e/capturas-esperadas.json` (cada tela e estado, nas 4 variações) e recusa o
  artefato se faltar ou sobrar uma captura; `tests/unit/capturas-esperadas.test.ts`
  mantém a matriz igual às chamadas dos specs.
- **Quando roda:** só nos ramos `qa/**`. O artefato `capturas-homologacao-<sha>` fica 7
  dias e traz os PNGs, um `index.html` para navegar e um `manifest.json`.
- **Só no CI:** `scripts/e2e/homologacao-capturas-banco-local.sh` recusa, antes de
  qualquer fixture, fora do runner do GitHub Actions (máquina efêmera), o banco local
  compartilhado do PC (`brizu-supabase-db`, pelo nome real do contêiner, mesmo
  apontado por ID) e qualquer banco sem a marca `app.capturas_ci` da execução do CI,
  que o workflow põe no banco descartável logo depois de criá-lo: as fixtures nascem
  e morrem no banco do job. Para ver as capturas, mande o commit para um ramo `qa/**` e baixe o
  artefato. Os dados das fixtures saem do banco no fim, com ou sem erro.
