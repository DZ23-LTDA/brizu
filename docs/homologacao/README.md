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
  profissional, horários e "Seus dados", sem finalizar).

- **De onde vêm os dados:** do banco descartável do próprio runner, com a fixture
  sintética `tests/e2e/fixtures/homologacao-capturas.sql`. São só nomes, e-mails
  (`@exemplo.test`) e telefones fictícios, gerados para o teste. Nenhum dado de cliente,
  de loja real ou de produção entra nas capturas.
- **Sem segredo:** o job não recebe nenhum segredo do repositório (a trava
  `tests/unit/homologacao-capturas-sem-segredo.test.ts` garante isso) e só lê o código.
- **Conferência antes de subir:** o executor
  `scripts/e2e/homologacao-capturas-banco-local.sh` grava como texto tudo o que cada tela
  mostra (texto, campos, atributos, SVG, pseudo-conteúdo e endereço das imagens), recusa
  canvas, iframe e vídeo, e procura chaves, tokens, o domínio real e endereços internos.
  Achou algo, nada sobe. A conferência lê o texto da tela, não os pixels da imagem: a
  garantia de fundo é o ambiente (dados sintéticos e nenhum segredo).
- **Quando roda:** só nos ramos `qa/**`. O artefato `capturas-homologacao-<sha>` fica 7
  dias e traz os PNGs, um `index.html` para navegar e um `manifest.json`.
- **Rodar no PC:** `scripts/e2e/homologacao-capturas-banco-local.sh`, contra o app de e2e
  e o Supabase local (os dois no loopback), com `E2E_CAPTURAS_DIR` numa pasta nova fora
  do repositório. Os dados da fixture saem do banco no fim, com ou sem erro.
