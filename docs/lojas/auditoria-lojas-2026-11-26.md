# Auditoria de conformidade — App Store e Google Play (2026-11-26)

Scanner: `app-store-compliance-guard.sh`, pacote de regras v2.5.3 (117 fontes datadas, verificadas até 2026-11-25).
Resultado bruto: 5 críticos, 13 altos, 5 médios (saída 2 = bloqueado). Depois da triagem com evidência,
sobram os itens abaixo. Os falsos positivos estão no fim, com o motivo.

**Veredito: BLOQUEADO.** Não submeter a nenhuma das lojas antes de resolver os itens 1 a 5.

## Achados reais, por gravidade

| # | Gravidade | Loja | Regra | Problema (evidência) | Correção | Onde |
|---|---|---|---|---|---|---|
| 1 | 🔴 Crítico | Ambas | Apple 2.1 / Google funcionalidade | O app carrega `https://brizu.com.br` (`capacitor.config.ts`, `server.url`), que não responde (curl → HTTP 000). O revisor abre o app e vê tela vazia. | Publicar a produção, manter no ar durante a revisão e dar uma conta demo nas notas de revisão. | deploy (dono) |
| 2 | 🔴 Crítico | Ambas | Apple 3.1.1 / Google Payments (Play Billing) | Planos do Brizu (assinatura do dono do negócio) vendidos no app por Stripe/Woovi (`/planos`, `/checkout`, `api/shops/$shopId/billing/*`), sem IAP e sem ocultar no app nativo. | No build nativo, esconder a compra de plano (sem preço, botão ou link de pagamento externo). O dono assina pelo site e o app só gerencia. O agendamento de serviço presencial e o sinal por Pix continuam permitidos: são serviços consumidos fora do app (Apple 3.1.3(e)/3.1.5). Alternativa: IAP/Play Billing, com taxa de 15–30%. | `src/routes/planos.tsx`, `checkout.tsx`, `admin/assinaturas.tsx` + detecção de plataforma |
| 3 | 🔴 Crítico | Apple | Privacy manifest | Falta `PrivacyInfo.xcprivacy`. `@capacitor/preferences` usa UserDefaults (API com motivo obrigatório). | Criar `ios/App/App/PrivacyInfo.xcprivacy` com `NSPrivacyAccessedAPITypes` (UserDefaults, CA92.1) e `NSPrivacyCollectedDataTypes`. | `ios/App/App/` |
| 4 | 🔴 Crítico | Google | Target API | `targetSdkVersion = 35`. App novo precisa mirar API 36 desde 31/08/2026 (prorrogado até 01/11/2026). | Subir `compileSdkVersion`/`targetSdkVersion` para 36 e testar o Capacitor nessa versão. | `android/variables.gradle` |
| 5 | 🟠 Alto (risco de rejeição) | Apple | 4.2 funcionalidade mínima | O app é o site carregado por `server.url`. Plugins nativos reais: push, preferences, network, browser, splash, status bar. Câmera e biometria, citadas no comentário do `capacitor.config.ts`, **não estão instaladas**, e `docs/MOBILE_FINAL.md` não existe. | Entregar valor nativo de verdade (push já existe; agenda offline, biometria ou câmera) e descrever isso nas notas de revisão. | `package.json`, `capacitor.config.ts` |
| 6 | 🟠 Alto | Ambas | Apple 5.1.1(v) / Google exclusão de conta | Não há exclusão de conta dentro do app; `/lgpd` só explica como pedir. | Tela "Excluir minha conta" no app e uma URL pública de exclusão para a ficha do Google. | nova rota + RPC |
| 7 | 🟠 Alto | Apple | Universal Links | `apple-app-site-association` existe, mas o iOS não tem entitlement de Associated Domains; só o esquema `brizu://` (`Info.plist:38`). | Criar `App.entitlements` com `applinks:brizu.com.br`. | `ios/App/App/` |
| 8 | 🟠 Alto | Apple | 5.1.2(i) IA de terceiros | OpenAI no roteador de IA (`ai-router.server.ts:49`), usado pelo copiloto de conversa e pela Sofia, que podem enviar dados pessoais. | Consentimento explícito que nomeie o provedor e os dados enviados, e declaração nos rótulos. | `conversation-copilot`, `sofia*` |
| 9 | 🟠 Alto | Ambas | Rótulos de privacidade / Data Safety | Precisam bater com o que roda de fato: GTM/GA (após consentimento), Supabase, Stripe, Woovi, push, OpenAI, Turnstile. | Preencher no App Store Connect e no Play Console a partir desta lista. | manual (dono) |
| 10 | 🟡 Médio | Google | Qualidade técnica | `minifyEnabled false` no release (exigência a partir de fev/2027). | Ativar R8 (`minifyEnabled true`, `shrinkResources true`) e testar. | `android/app/build.gradle:37` |
| 11 | 🟡 Médio | Ambas | Prazos | Verificação de desenvolvedor Android (01/01/2027); declaração de comerciante UE/Reino Unido no Play (01/02/2027); questionário de idade 2026 da Apple; teste fechado com 12 testadores por 14 dias, se a conta Google for pessoal. | Fazer no console antes de enviar. | manual (dono) |
| 12 | 🟢 Baixo | Web | Armazenamento | O rascunho do agendamento (nome/telefone) fica no `sessionStorage` da aba (`agendar.$shopSlug.tsx:97`). | Aceitável (some ao fechar a aba); limpar ao concluir. | `agendar.$shopSlug.tsx` |

## Falsos positivos descartados (com evidência)

- `APPLE-2.1-STAGING-BACKEND`, `APPLE-PRIVACY-NUTRITION-LABELS`, `WEB-LOCAL-STORAGE`: vêm de `.ci/tests.json`, que são logs no `.gitignore` e não entram no app.
- `APPLE/GOOGLE-…-EXTERNAL-PAYMENT` via `.ci/migr.json`: também é log. O problema real de pagamento é o item 2.
- `WEB-COOKIE-CONSENT` / `WEB-TRACKING-TECHNOLOGIES`: o GTM só carrega depois do "aceito" (`src/lib/consentimento.ts:4`), com aviso e preferências no rodapé.
- `BOTH-PLACEHOLDER`: `blog.server.ts:353` é a lista de padrões que o filtro de qualidade usa para **barrar** texto provisório.
- `…-MISSING-PRIVACY-POLICY`: existem `/privacidade`, `/termos` e `/lgpd`. Falta só pôr a URL nas fichas das lojas.
- `BOTH-SUBSCRIPTION-HARD-CANCEL`: o cancelamento é self-service pelo portal do Stripe **no site** (`admin/assinaturas.tsx:72`), na mesma conta. No app nativo o portal fica fora (ele permite trocar de plano e de cartão, o que conta como compra pela Apple 3.1.1). As assinaturas são vendidas só fora do app, e as lojas não exigem cancelar dentro dele uma assinatura comprada fora. Decisão a confirmar com o dono.
- `GOOGLE-PAYMENTS-DONATION-LINK`: campo `funding` de uma dependência no `package-lock.json`.
- `ANDROID-RUNTIME-PERMISSIONS`: o push confere a permissão antes de pedir (`native-push.ts:44-48`).

## Checagens manuais ainda abertas

Conta demo com produção no ar · rótulos de privacidade iguais ao comportamento real · capturas do app em uso
(não do login) · ficha sem promessa além do que o app faz · questionário de idade 2026 · regra dos 12 testadores
· exclusão de conta testada em aparelho real.
