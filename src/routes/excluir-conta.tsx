/**
 * Página pública de exclusão de conta: é a URL que a ficha do Google Play pede
 * ("Account deletion") e explica o caminho dentro do app (Apple 5.1.1(v)).
 * A exclusão em si acontece em /conta/excluir (exige login) —
 * src/lib/plataforma/exclusao-de-conta.functions.ts.
 */
import { MARCA } from "@/lib/infra/marca";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PublicLayout } from "@/components/public/public-layout";
import { seoMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/excluir-conta")({
  head: () =>
    seoMeta({
      title: "Excluir conta — Brizu",
      description:
        "Como excluir sua conta do Brizu e seus dados pessoais: pelo app ou pelo site, o que é apagado e em quanto tempo.",
      path: "/excluir-conta",
    }),
  component: ExcluirContaPublica,
});

function ExcluirContaPublica() {
  return (
    <PublicLayout
      eyebrow="Privacidade"
      title="Excluir sua conta do Brizu"
      subtitle="Você pode excluir sua conta a qualquer momento, pelo app ou pelo site."
    >
      <div className="prose prose-neutral dark:prose-invert max-w-none">
        <h2>Como excluir</h2>
        <ol>
          <li>Entre na sua conta no app ou no site do Brizu.</li>
          <li>
            Abra o seu perfil (ou <em>Configurações</em>, se você é dono de um estabelecimento) e
            toque em <strong>Excluir minha conta</strong>.
          </li>
          <li>
            Digite <strong>EXCLUIR</strong> para confirmar.
          </li>
        </ol>
        <p>
          <Link to="/conta/excluir">Ir para a exclusão da conta</Link> (pede login).
        </p>

        <h2>O que é apagado</h2>
        <p>
          Sua conta, seu perfil, suas preferências, suas assinaturas de notificação e suas chaves de
          acesso. Conta de cliente é apagada na hora.
        </p>

        <h2>O que pode ser mantido</h2>
        <p>
          Os estabelecimentos onde você foi atendido podem manter o registro do atendimento (data,
          serviço e valor), sem o vínculo com a sua conta, para cumprir obrigações fiscais e legais.
        </p>
        <p>
          Ao excluir a conta, pedimos a cada estabelecimento onde você tem cadastro que apague os
          seus dados. Cada um tem 15 dias para atender e pode manter, sem identificar você, o que a
          lei obriga.
        </p>

        <h2>Donos de estabelecimento</h2>
        <p>
          Se a conta é dona de um estabelecimento, a exclusão envolve os dados do negócio e a
          assinatura. O pedido é registrado na hora e concluído em até 15 dias, com aviso pelo
          e-mail da conta.
        </p>

        <h2>Sem acesso à conta?</h2>
        <p>
          Escreva para <a href={`mailto:${MARCA.emailContato}`}>{MARCA.emailContato}</a> a partir do
          e-mail cadastrado. Respondemos em até 15 dias.
        </p>
      </div>
    </PublicLayout>
  );
}
