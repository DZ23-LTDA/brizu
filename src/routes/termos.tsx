import { createFileRoute } from "@tanstack/react-router";
import { ControladorDados } from "@/components/public/controlador-dados";
import { PublicLayout } from "@/components/public/public-layout";

const SITE_URL = "https://brizu.com.br";

export const Route = createFileRoute("/termos")({
  head: () => ({
    meta: [
      { title: "Termos de Uso — Brizu" },
      { name: "description", content: "Termos de uso da plataforma Brizu." },
      { property: "og:url", content: `${SITE_URL}/termos` },
    ],
    links: [{ rel: "canonical", href: `${SITE_URL}/termos` }],
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <PublicLayout
      eyebrow="Legal"
      title="Termos de Uso"
      subtitle="Última atualização: 21 de junho de 2026."
    >
      <div className="prose prose-neutral dark:prose-invert max-w-none leading-relaxed [&_a]:underline [&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:mb-2 [&_p]:mb-4 [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6">
        <ControladorDados />
        <h2>1. Aceitação</h2>
        <p>
          Ao criar uma conta no Brizu você concorda com estes Termos de Uso e com a nossa Política
          de Privacidade.
        </p>

        <h2>2. Cadastro e conta</h2>
        <p>
          Você é responsável por manter a confidencialidade das credenciais de acesso e por todas as
          atividades realizadas em sua conta.
        </p>

        <h2>3. Planos e pagamentos</h2>
        <p>
          Oferecemos planos mensais e anuais com renovação automática. O cancelamento pode ser feito
          a qualquer momento direto pelo painel, sem multa.
        </p>

        <h2>4. Uso aceitável</h2>
        <p>
          É proibido utilizar a plataforma para envio de spam, conteúdo ilegal, violação de direitos
          de terceiros ou qualquer atividade que comprometa a segurança do serviço.
        </p>

        <h2>5. Disponibilidade</h2>
        <p>
          Trabalhamos para manter o serviço disponível 24/7, mas podem ocorrer interrupções para
          manutenção programada.
        </p>

        <h2>6. Limitação de responsabilidade</h2>
        <p>
          O Brizu não se responsabiliza por perdas indiretas decorrentes do uso ou indisponibilidade
          temporária do serviço.
        </p>

        <h2>7. Alterações</h2>
        <p>
          Estes termos podem ser atualizados a qualquer momento. A versão vigente estará sempre
          publicada nesta página.
        </p>

        <h2>8. Foro</h2>
        <p>
          Fica eleito o foro da comarca de Águas Lindas de Goiás — GO para dirimir quaisquer
          controvérsias.
        </p>
      </div>
    </PublicLayout>
  );
}
