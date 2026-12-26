import { createFileRoute } from "@tanstack/react-router";
import { RoleGuardLayout } from "@/components/rbac/role-guard-layout";
import { type AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { guardaDePapel } from "@/lib/conta/route-role-guard";

const ALLOW: AppRoleStr[] = ["professional", "owner", "admin", "manager", "super_admin"];

export const Route = createFileRoute("/_authenticated/professional")({
  ssr: false,
  beforeLoad: () => guardaDePapel({ permitidos: ALLOW, semPermissao: "/app" }),
  component: () => (
    <RoleGuardLayout
      allow={ALLOW}
      title="Brizu Profissional"
      nav={[
        { to: "/professional", label: "Visão geral" },
        { to: "/professional/agenda", label: "Agenda" },
        { to: "/professional/comissoes", label: "Comissões" },
        { to: "/professional/perfil", label: "Perfil" },
      ]}
    />
  ),
});
