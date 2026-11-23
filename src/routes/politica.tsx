import { createFileRoute } from "@tanstack/react-router";
import { ControladorDados } from "@/components/public/controlador-dados";
import { PublicLayout } from "@/components/public/public-layout";

const SITE_URL = "https://brizu.com.br";

export const Route = createFileRoute("/politica")({
  head: () => ({
    meta: [
      { title: "Política de Privacidade — Brizu" },
      { name: "description", content: "Como o Brizu coleta, usa e protege seus dados." },
      { property: "og:url", content: `${SITE_URL}/politica` },
    ],
    links: [{ rel: "canonical", href: `${SITE_URL}/politica` }],
  }),
  component: PolicyPage,
});

function PolicyPage() {
  return (
    <PublicLayout
      eyebrow="Legal"
      title="Política de Privacidade"
      subtitle="Última atualização: 21 de junho de 2026."
    >
      <div className="prose prose-neutral dark:prose-invert max-w-none">
        <ControladorDados />
        <h2>1. Dados que coletamos</h2>
        <p>
          Coletamos dados de cadastro (nome, e-mail, telefone), dados operacionais (agendamentos,
          serviços, profissionais) e dados de uso para melhorar o produto.
        </p>

        <h2>2. Finalidade</h2>
        <p>
          Utilizamos seus dados para prestar o serviço, enviar comunicações operacionais,
          faturamento e atendimento.
        </p>

        <h2>3. Compartilhamento</h2>
        <p>
          Não vendemos seus dados. Compartilhamos apenas com sub-processadores essenciais
          (hospedagem, pagamentos, mensageria) sob acordos de confidencialidade.
        </p>

        <h2>4. Segurança</h2>
        <p>
          Adotamos criptografia em trânsito e em repouso, RLS no banco, backups diários e controle
          de acesso por perfil.
        </p>

        <h2>5. Direitos do titular</h2>
        <p>
          Conforme a LGPD, você pode solicitar acesso, correção, portabilidade ou exclusão dos seus
          dados a qualquer momento pelo e-mail contato@brizu.com.br.
        </p>

        <h2>6. Retenção</h2>
        <p>
          Mantemos os dados pelo tempo necessário ao cumprimento das finalidades e obrigações
          legais.
        </p>

        <h2>7. Cookies</h2>
        <p>
          Utilizamos cookies essenciais para autenticação e analíticos para melhorar a experiência.
        </p>

        <h2>8. Contato</h2>
        <p>Encarregado pelo Tratamento de Dados (DPO): contato@brizu.com.br.</p>
      </div>
    </PublicLayout>
  );
}
