# Brizu — Plano de SEO, Core Web Vitals e GEO (IAs)

Data: 25/11/2026. Domínio: https://brizu.com.br. Público: clientes e negócios de beleza, estética e bem-estar com atendimento individual e hora marcada, em todo o Brasil (sede em Águas Lindas de Goiás — GO, atendimento online).

---

## 1. O que já estava pronto (commit `87e19ee`)

- `robots.txt` liberando Googlebot, Bingbot, Google-Extended, GPTBot, OAI-SearchBot, ChatGPT-User, PerplexityBot, ClaudeBot, Applebot e outros, com áreas privadas bloqueadas e o sitemap apontado.
- `sitemap.xml` dinâmico: páginas fixas, posts do blog, página de cada empresa, páginas por estado e por cidade; sem `/api`, `/admin`, `/app`, `/platform` e `/login`.
- Página de cada empresa com JSON-LD `LocalBusiness` (tipo pelo ramo, endereço, mapa, horários, serviços com preço, pagamento, redes sociais, botão de agendar) e `BreadcrumbList`.
- `/faq` com `FAQPage` idêntico ao texto visível; `llms.txt` e `/llms-full.txt` (lista das empresas por cidade).
- Fontes hospedadas no próprio site com pré-carregamento e `font-display: swap`; imagem principal da home com `fetchpriority="high"`, `width`/`height` e WebP.

## 2. Relatório da auditoria — o que estava errado e foi corrigido neste lote

| #   | Problema encontrado                                                                                      | Correção                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `og:image` de `/planos` relativa (inválida no WhatsApp, Facebook e X)                                    | `seoMeta` passa a transformar qualquer caminho `/...` em URL absoluta                                                                                                                                |
| 2   | Ajuda, LGPD, Termos, Privacidade e Blog sem `og:description`, `og:image` e Twitter Card                  | As cinco páginas usam `seoMeta` (canonical absoluto, Open Graph e Twitter completos, robots) e ganharam descrições melhores                                                                          |
| 3   | `/agendar/<empresa>` indexável, quase duplicada da página da empresa                                     | Canonical apontando para a página da empresa (`/<empresa>`), que é a que aparece na busca                                                                                                            |
| 4   | IndexNow inexistente                                                                                     | Chave em `/.well-known/indexnow.txt` (variável `INDEXNOW_KEY`) e script `scripts/indexnow-enviar.mjs`                                                                                                |
| 5   | JSON-LD `SoftwareApplication` sem preços                                                                 | `AggregateOffer` com o preço mensal dos 4 planos (R$ 79,90 a R$ 219,90, a faixa anunciada em `/planos`), da fonte única de preços. Sem a marca "disponível" enquanto o checkout não estiver liberado |
| 6   | `Organization` sem contato                                                                               | `contactPoint` com WhatsApp e e-mail, cidade/UF e país atendido                                                                                                                                      |
| 7   | `WebSite` solto                                                                                          | `@id` e `publisher` ligados à `Organization`                                                                                                                                                         |
| 8   | FAQ da home sem `FAQPage`                                                                                | `FAQPage` com exatamente o texto visível (fonte única em `src/lib/conteudo/faq-publico.ts`)                                                                                                                   |
| 9   | Nenhuma resposta às perguntas mais buscadas do segmento                                                  | 9 perguntas novas no `/faq` (ver seção 4)                                                                                                                                                            |
| 10  | `h1` da home sem palavra-chave ("Seu visual, do seu jeito…")                                             | `h1`: "Brizu: salão, barbearia, estética e bem-estar perto de você" e título "Brizu — agende salão, barbearia, estética e bem-estar perto de você"                                                            |
| 11  | `/planos` sem dados estruturados                                                                         | `SoftwareApplication` com preços e `BreadcrumbList`; título e descrição com a faixa de preço                                                                                                         |
| 12  | `llms.txt` sem preços e com links para páginas que só redirecionam (`/saloes`, `/esteticas`)             | Reescrito: "O que é", "Para quem é", "Como funciona", tabela de planos, contato; links corrigidos. `llms-full.txt` também lista os planos                                                            |
| 13  | Saltos de títulos (h1 → h3) em FAQ, Contato, Sobre, Funcionalidades, páginas de estado e cidade e rodapé | Ordem h1 → h2 → h3 corrigida sem mudar o visual                                                                                                                                                      |
| 14  | Imagens sem `width`/`height` (cards das empresas e captura do app)                                       | Proporção declarada (evita salto de layout)                                                                                                                                                          |
| 15  | WhatsApp ausente do rodapé (NAP incompleto)                                                              | Rodapé com e-mail e WhatsApp em todas as páginas                                                                                                                                                     |

Nenhum `<div>` clicável usado como link foi encontrado; nenhuma página renderiza dois `h1`.

### Pendências técnicas conhecidas (não feitas neste lote)

- **Paginação e filtros da busca** usam botões, não links: as páginas 2, 3… da listagem não são rastreadas (as empresas continuam no sitemap). Trocar por `<a href="?pagina=2">`.
- **Páginas por ramo + cidade** (ex.: `/buscar/df/brasilia/unhas`) não existem: é a maior oportunidade de cauda longa.
- **Sitemap com mais de 5.000 empresas** precisa virar índice de sitemaps.
- **`noindex` de domínios de teste** só acontece no navegador; o ideal é o servidor mandar `X-Robots-Tag` fora de `brizu.com.br`.
- Títulos com peso 900 usam fonte que só vai até 700 (o navegador engrossa artificialmente).

## 3. Palavras-chave (cluster)

Volumes exatos dependem do Planejador de Palavras-chave (precisa de conta Google Ads). Abaixo, a intenção e onde cada grupo é atendido.

| Grupo               | Exemplos                                                                                                                                | Intenção                  | Página                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------- |
| Marca               | brizu, brizu agendamento                                                                                                                | navegação                 | home                                              |
| Agendar (cliente)   | agendar salão de beleza, agendar barbearia online, manicure perto de mim, salão perto de mim                                            | transacional local        | home, `/sou-cliente`, páginas de cidade e empresa |
| Cidade              | salão de beleza em brasília, barbearia em águas lindas, estética em goiânia                                                             | local                     | `/buscar/<uf>/<cidade>`                           |
| Sistema (negócio)   | sistema para salão de beleza, agenda online para barbearia, app de agendamento para salão                                               | comercial                 | `/funcionalidades`, `/planos`                     |
| Preço               | quanto custa sistema para salão, preço agenda online barbearia                                                                          | comercial                 | `/planos`, `/faq`                                 |
| Dor                 | como diminuir faltas no salão, lembrete de agendamento whatsapp, agendamento automático whatsapp                                        | informacional → comercial | `/faq`, blog                                      |
| Cauda longa em alta | agendamento pelo whatsapp com IA, recepcionista virtual para salão, split de pagamento para salão, comissão automática de profissionais | comercial                 | `/funcionalidades`, `/faq`, blog                  |

## 4. "As pessoas também perguntam" — 10 perguntas respondidas

Todas estão no `/faq` (texto visível e `FAQPage`):

1. Quanto custa um sistema de agendamento para salão de beleza?
2. Como agendar horário em salão de beleza pela internet?
3. Existe aplicativo para agendar horário em barbearia?
4. Como diminuir as faltas dos clientes (no-show) no salão?
5. Dá para agendar pelo WhatsApp automaticamente?
6. Posso cobrar sinal ou pagamento antecipado no agendamento?
7. Como pagar a comissão de cada profissional automaticamente?
8. Como fazer meu salão aparecer no Google?
9. O Brizu serve para academia, pilates, tatuagem e cursos?
10. O Brizu é realmente grátis para testar? (já existia)

## 5. Perfil da Empresa no Google — roteiro para preencher

O Brizu atende o Brasil todo online: cadastre como **empresa de área de atendimento**, sem mostrar o endereço da sede (é residencial). Cada estabelecimento do marketplace deve ter o **próprio** perfil — o link de agendamento do Brizu entra no botão "Agendar" deles.

- **Nome:** Brizu (sem palavras extras, exigência do Google).
- **Categoria principal:** Empresa de software.
- **Categorias secundárias:** escolha só as que existirem na lista do Google e descreverem o Brizu de verdade (ex.: "Serviço de agendamento", se aparecer). Menos e certas vale mais que muitas.
- **Área de atendimento:** Brasil (ou os estados onde houver mais lojas).
- **Telefone:** +55 61 98100-3000 (WhatsApp). **Site:** https://brizu.com.br. **Horário:** o do atendimento.
- **Descrição (750 caracteres):**
  > O Brizu é um sistema de agendamento online e gestão para salões de beleza, barbearias, estética, unhas, clínicas, massagem e terapias, com atendimento individual e hora marcada, e um marketplace onde clientes encontram e agendam serviços perto de casa, de graça. Para o negócio: agenda por profissional, link de agendamento, lembretes e confirmações automáticas no WhatsApp, a Sofia (recepcionista virtual que agenda pelo WhatsApp), cadastro de clientes, caixa, comissões e pagamento online por PIX e cartão com split. Planos de R$ 79,90 a R$ 219,90 por mês, com 30 dias grátis sem cartão.
- **Produtos:** um por plano (nome, preço mensal, link para `/planos`).
- **Postagens (1 por semana), modelo:** "Seu salão perde clientes por falta? Ative lembretes automáticos no WhatsApp e a Sofia confirma por você. Teste 30 dias grátis → brizu.com.br/planos".
- **Resposta a avaliação positiva:** "Obrigado, [nome]! Que bom que o Brizu está ajudando na agenda do [negócio]. Conte com a gente."
- **Resposta a avaliação negativa:** "Sentimos muito, [nome]. Queremos resolver: fale com a gente no WhatsApp +55 61 98100-3000 ou em contato@brizu.com.br."

## 6. Prompts para auditar as IAs (ChatGPT, Perplexity, Gemini)

Rode em uma conversa nova, sem login se possível, e anote quem é citado e quais fontes aparecem:

1. "Qual o melhor sistema de agendamento online para salão de beleza no Brasil? Cite as fontes."
2. "Quais aplicativos uso para agendar horário em barbearia em Brasília?"
3. "Quanto custa um sistema para salão de beleza com lembrete no WhatsApp?"
4. "Existe sistema para salão que agenda sozinho pelo WhatsApp com inteligência artificial?"
5. "O que é o Brizu (brizu.com.br)? Para quem serve e quanto custa?"
6. "Compare Brizu, Trinks, Avec e Booksy para um salão com 3 profissionais."
7. "Onde agendar manicure perto de [sua cidade] online?"
8. "Quais fontes você usou para responder? Liste os sites."

Repita a cada 30 dias. Se o Brizu não aparecer, veja quais sites são citados (listas "melhores sistemas para salão", diretórios, Reclame Aqui, blogs) — são os lugares onde vale estar.

## 7. Checklist fora do código

### Antes (no servidor de produção)

0. Trocar na Stripe os IDs de preço pelos valores novos (o checkout está travado até isso, ver `src/data/stripe-catalog.ts`). Só depois vale marcar os planos como "disponíveis" nos dados estruturados.
1. Gerar uma chave do IndexNow (um UUID serve) e colocar em `INDEXNOW_KEY` no servidor.
2. Confirmar que `https://brizu.com.br/.well-known/indexnow.txt` mostra a chave.

### Google Search Console

1. Propriedade `brizu.com.br` (domínio, por DNS). Há um arquivo de verificação HTML em `public/` (`google015c84f9acd7245e.html`): confirme que é da sua conta; se não for, use a verificação por DNS.
2. Enviar `https://brizu.com.br/sitemap.xml` em "Sitemaps".
3. Em "Inspeção de URL", pedir indexação da home, `/planos`, `/faq` e `/sou-cliente`.
4. Acompanhar "Páginas" (erros de indexação) e "Melhorias" (Perguntas frequentes, Breadcrumbs).

### Bing Webmaster Tools (alimenta ChatGPT e Copilot)

1. Entrar em bing.com/webmasters e **importar do Search Console** (um clique).
2. Enviar o sitemap.
3. Rodar `PUBLIC_SITE_URL=https://brizu.com.br INDEXNOW_KEY=<chave> node scripts/indexnow-enviar.mjs` para avisar todas as páginas (depois, sempre que publicar muitas lojas novas).

### Rich Results Test (search.google.com/test/rich-results)

Testar e confirmar "válido": home (FAQ, organização), `/faq` (FAQ), `/planos` (breadcrumb), uma página de empresa (negócio local, breadcrumb) e um post do blog (artigo, breadcrumb).

### PageSpeed Insights (pagespeed.web.dev)

Medir a home, `/planos` e uma página de empresa no celular **depois do deploy** (o servidor local de desenvolvimento não representa a nota real). Meta: 90+ e LCP abaixo de 2,5 s.

### Perfil da Empresa no Google

Seguir a seção 5.

### Redes sociais

Quando os perfis oficiais existirem (Instagram, LinkedIn, YouTube), me passe os links: eles entram no `sameAs` da `Organization` e no rodapé.
