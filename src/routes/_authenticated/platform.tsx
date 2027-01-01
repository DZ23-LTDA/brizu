import { createFileRoute } from "@tanstack/react-router";
import { RoleGuardLayout } from "@/components/rbac/role-guard-layout";
import { MfaGate } from "@/components/auth/mfa-gate";
import { type AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { guardaDePapel } from "@/lib/conta/route-role-guard";

const ALLOW: AppRoleStr[] = ["super_admin"];

export const Route = createFileRoute("/_authenticated/platform")({
  ssr: false,
  beforeLoad: ({ location }) =>
    guardaDePapel({ permitidos: ALLOW, semPermissao: "/admin", aqui: location.href }),
  /*
   * MfaGate envolve o layout inteiro: enquanto a sessão não estiver em `aal2`
   * (segundo fator conferido), NENHUMA tela do control plane renderiza — nem o
   * menu, nem as 19 rotas filhas. Requisito 3.2 do Goal: "TOTP obrigatório".
   *
   * Limite: é gate de cliente. A trava dura (RLS com aal2) é migration em
   * produção e está no backlog como REQ-TOTP-05.
   */
  component: () => (
    <MfaGate>
      <RoleGuardLayout
        allow={ALLOW}
        title="Brizu"
        nav={[
          { to: "/platform", label: "Visão geral" },
          { to: "/platform/analytics", label: "Análise" },
          { to: "/platform/barbershops", label: "Estabelecimentos" },
          { to: "/platform/create-shop", label: "+ Novo" },
          { to: "/platform/imports", label: "Importações" },
          { to: "/platform/activations", label: "Ativações" },
          { to: "/platform/users", label: "Usuários" },
          { to: "/platform/exclusoes", label: "Exclusões" },
          { to: "/platform/pedidos-lgpd", label: "Pedidos LGPD" },
          { to: "/platform/denuncias", label: "Denúncias" },
          { to: "/platform/destaques", label: "Destaques" },
          { to: "/platform/billing", label: "Cobrança" },
          { to: "/platform/contestacoes", label: "Contestações" },
          { to: "/platform/licenses", label: "Licenças" },
          { to: "/platform/custos", label: "Custos de IA e WhatsApp" },
          { to: "/platform/recovery", label: "Recuperação de acesso" },
          { to: "/platform/resgates", label: "Resgate de conta" },
          { to: "/platform/termos", label: "Termos de uso" },
          { to: "/platform/sofia", label: "Operação da Sofia" },
          { to: "/platform/sofia-qualidade", label: "Sofia Qualidade" },
          { to: "/platform/sofia-recomendacoes", label: "Sofia Recomendações" },
          { to: "/platform/whatsapp", label: "WhatsApp" },
          { to: "/platform/customer-success", label: "Sucesso do cliente" },
          { to: "/platform/security", label: "Segurança" },
          { to: "/platform/notifications", label: "Notificações" },
          { to: "/platform/comunicados", label: "Comunicados" },
          { to: "/platform/health", label: "Saúde" },
          { to: "/platform/errors", label: "Erros" },
        ]}
      />
    </MfaGate>
  ),
});
