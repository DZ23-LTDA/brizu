import { MOTOR_DE_AGENDA } from "@/lib/marketplace/verticals";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/hooks/use-contexts.ts"), "utf8");
const rbacSource = readFileSync(
  resolve(process.cwd(), "src/lib/plataforma/rbac.functions.ts"),
  "utf8",
);
const roleHookSource = readFileSync(resolve(process.cwd(), "src/hooks/use-role.ts"), "utf8");
const currentShopSource = readFileSync(
  resolve(process.cwd(), "src/hooks/use-current-shop.ts"),
  "utf8",
);

describe("fronteira de papéis no seletor de contexto", () => {
  it("não converte membro profissional ou cliente em contexto administrativo", () => {
    expect(source).toContain(
      "if (!memberRole || !ADMIN_ROLES.includes(memberRole as AdminRole)) continue;",
    );
    expect(source).toContain("const role = pickAdminRole(roles, memberRole);");
  });

  it("não oferece contextos de lojas de outro vertical e preserva a conta genérica", () => {
    // o filtro do motor de agenda vem da constante única (MOTOR_DE_AGENDA = "barbearia")
    expect(MOTOR_DE_AGENDA).toBe("barbearia");
    expect(source).toContain('.eq("business_type", MOTOR_DE_AGENDA)');
    expect(source.match(/!shopsMap\.has\(shopId\)/g)).toHaveLength(3);
    expect(source).toContain('label: "Minha conta"');
    expect(source).toContain('path: "/app"');
    // um só caminho: a loja escolhida (o fallback da "primeira loja" saiu no 7d)
    expect(currentShopSource.match(/\.eq\("business_type", MOTOR_DE_AGENDA\)/g)).toHaveLength(1);
    expect(currentShopSource).not.toContain('.order("created_at"');
  });

  it("resolve os papéis de rota pelos mesmos vínculos reais do seletor de contexto", () => {
    expect(rbacSource).toContain('from("shop_members")');
    expect(rbacSource).toContain('rpc("my_professional_records")');
    expect(rbacSource).toContain('roles.add("professional")');
    expect(rbacSource).toContain('roles.add("customer")');
    expect(roleHookSource).toContain("getMyRoles()");
    expect(roleHookSource).not.toContain('.from("user_roles")');
  });
});
