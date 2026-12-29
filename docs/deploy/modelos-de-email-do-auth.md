# E-mails do Supabase Auth (colar no painel de produção)

Os e-mails de confirmação, convite, senha, link de entrada, troca de e-mail e os
avisos de senha, telefone e e-mail alterados, de login ligado e de aplicativo autenticador saem do Supabase Auth, não do app. O Supabase local e o banco do CI leem os
modelos pelo `supabase/config.toml`; **em produção é colagem manual** (pendência
da dona).

Em **Authentication → Email Templates**, para cada linha: escolher o modelo, pôr
o assunto e colar o **arquivo inteiro** como corpo.

| Modelo no painel      | Assunto                                                 | Arquivo                                        |
| --------------------- | ------------------------------------------------------- | ---------------------------------------------- |
| Confirm signup        | Confirme seu e-mail no Brizu                            | `supabase/templates/confirmacao.html`          |
| Invite user           | Você foi convidado para o Brizu                         | `supabase/templates/convite.html`              |
| Reset password        | Redefinir a senha do Brizu                              | `supabase/templates/recuperar-senha.html`      |
| Magic Link            | Seu acesso ao Brizu                                     | `supabase/templates/link-magico.html`          |
| Change email address  | Confirme a troca de e-mail no Brizu                     | `supabase/templates/trocar-email.html`         |
| Password changed      | A senha do Brizu foi alterada                           | `supabase/templates/senha-alterada.html`       |
| Phone number changed  | O telefone da sua conta no Brizu foi alterado           | `supabase/templates/telefone-alterado.html`    |
| Email address changed | O e-mail da sua conta no Brizu foi alterado             | `supabase/templates/email-alterado.html`       |
| Identity linked       | Um novo login foi ligado à sua conta do Brizu           | `supabase/templates/login-ligado.html`         |
| MFA factor enrolled   | Aplicativo autenticador ligado na sua conta do Brizu    | `supabase/templates/aplicativo-ligado.html`    |
| MFA factor unenrolled | Aplicativo autenticador desligado na sua conta do Brizu | `supabase/templates/aplicativo-desligado.html` |

Os seis últimos são avisos: além de colar, é preciso **ligar** cada um (etapa 0.6a do
`roteiro-de-deploy.md`). Não têm link, de propósito: quem recebe abre o Brizu por conta própria.

O **Reset password** e o **Magic Link** levam à nossa página, e só o toque da pessoa usa o link. Têm de ser os do repositório, sem
`{{ .ConfirmationURL }}`, colados com o app novo já no ar (BLOQUEADOR, item 1.207 do `roteiro-de-deploy.md`).

O **Magic Link** é obrigatório para o cadastro da chave de acesso (traz o código):
ver a etapa 0.7 do `roteiro-de-deploy.md`.

**Com o gancho de e-mail ligado** (item 1.317 do `roteiro-de-deploy.md`), quem manda é o app, com estes mesmos modelos, e o painel não é
usado. Eles continuam colados lá como reserva: valem no dia em que o gancho for desligado.

## Como conferir depois de colar

Com o gancho de e-mail desligado: ligado, o e-mail que chega não é o do painel.

Pedir um e-mail de cada tipo para uma conta de teste (cadastro, "esqueci a
senha", "entrar por link") e conferir: assunto em português, o botão abre o
link, e o e-mail de acesso traz o código. Para voltar ao padrão, o painel tem
"Reset to default" (no Magic Link, isso desliga o cadastro da chave de acesso).

## Como mudar um texto

A fonte é `src/lib/email/modelos-do-auth.ts`. Depois de editar:

```bash
GERAR_MODELOS=1 npx vitest run tests/unit/modelos-do-auth.test.ts
```

O teste reprova se os arquivos não baterem com a fonte. Depois do deploy, colar
de novo no painel o modelo que mudou.

## Sem versão em texto puro (decisão de 2026-12-16)

O Auth envia **só HTML**: no código do GoTrue (`supabase/auth`,
`internal/mailer/mailmeclient`), o envio faz apenas `SetBody("text/html", …)`,
sem parte alternativa (conferido na v2.197.0, a do Supabase local, e no ramo
`master`). Por isso não guardamos arquivos `.txt` destes modelos: nada os
usaria. O que garante a leitura sem estilo é o próprio HTML (um título, frases
inteiras, link com rótulo e o endereço por extenso). Se o e-mail do Auth passar a
sair por um "Send Email Hook" nosso, a versão em texto volta a ser possível.
