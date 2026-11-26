import { createFileRoute } from "@tanstack/react-router";
import { RoleGuardLayout } from "@/components/rbac/role-guard-layout";
import { MfaGate } from "@/components/auth/mfa-gate";
import { type AppRoleStr } from "@/lib/rbac.functions";
import { guardaDePapel } from "@/lib/route-role-guard";

const ALLOW: AppRoleStr[] = ["super_admin"];

export const Route = createFileRoute("/_authenticated/platform")({
  ssr: false,
  beforeLoad: () => guardaDePapel({ permitidos: ALLOW, semPermissao: "/admin" }),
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
          { to: "/platform", label: "Dashboard" },
          { to: "/platform/analytics", label: "Analytics" },
          { to: "/platform/barbershops", label: "Empresas" },
          { to: "/platform/create-shop", label: "+ Nova" },
          { to: "/platform/imports", label: "Importações" },
          { to: "/platform/activations", label: "Ativações" },
          { to: "/platform/users", label: "Usuários" },
          { to: "/platform/exclusoes", label: "Exclusões" },
          { to: "/platform/billing", label: "Billing" },
          { to: "/platform/licenses", label: "Licenças" },
          { to: "/platform/recovery", label: "Recovery" },
          { to: "/platform/sofia", label: "Sofia Ops" },
          { to: "/platform/sofia-qualidade", label: "Sofia Qualidade" },
          { to: "/platform/sofia-recomendacoes", label: "Sofia Recomendações" },
          { to: "/platform/whatsapp", label: "WhatsApp" },
          { to: "/platform/customer-success", label: "Customer Success" },
          { to: "/platform/security", label: "Segurança" },
          { to: "/platform/notifications", label: "Notificações" },
          { to: "/platform/health", label: "Health" },
          { to: "/platform/errors", label: "Erros" },
        ]}
      />
    </MfaGate>
  ),
});
