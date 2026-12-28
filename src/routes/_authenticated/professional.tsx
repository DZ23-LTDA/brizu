import { createFileRoute } from "@tanstack/react-router";
import { ComunicadosDoProfissional } from "@/components/comunicados/comunicados-do-profissional";
import { RoleGuardLayout } from "@/components/rbac/role-guard-layout";
import { type AppRoleStr } from "@/lib/plataforma/rbac.functions";
import { guardaDePapel } from "@/lib/conta/route-role-guard";

const ALLOW: AppRoleStr[] = ["professional", "owner", "admin", "manager", "super_admin"];

export const Route = createFileRoute("/_authenticated/professional")({
  ssr: false,
  beforeLoad: ({ location }) =>
    guardaDePapel({ permitidos: ALLOW, semPermissao: "/app", aqui: location.href }),
  component: () => (
    <RoleGuardLayout
      allow={ALLOW}
      title="Brizu Profissional"
      aviso={<ComunicadosDoProfissional />}
      nav={[
        { to: "/professional", label: "Visão geral" },
        { to: "/professional/agenda", label: "Agenda" },
        { to: "/professional/comissoes", label: "Comissões" },
        { to: "/professional/perfil", label: "Perfil" },
      ]}
    />
  ),
});
