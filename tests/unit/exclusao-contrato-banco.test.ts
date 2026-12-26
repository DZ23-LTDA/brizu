/**
 * Contrato das funções de exclusão de conta no banco (migração 20261124001460).
 * O comportamento foi provado no Postgres local com usuários descartáveis;
 * este teste impede que uma edição da migração desfaça as propriedades que
 * tornam a exclusão segura.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261124001460_brizu_exclusao_de_conta.sql"),
  "utf8",
);

/** Corpo da função (entre os delimitadores $function$). */
function corpo(nome: string): string {
  const ini = SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${nome}(`);
  expect(ini, nome).toBeGreaterThanOrEqual(0);
  const abre = SQL.indexOf("$function$", ini);
  const fecha = SQL.indexOf("$function$;", abre + 10);
  expect(fecha, `fim de ${nome}`).toBeGreaterThan(abre);
  return SQL.slice(abre, fecha);
}

describe("funções de exclusão de conta no banco", () => {
  it.each(["excluir_conta_de_cliente", "concluir_pedido_de_exclusao"])(
    "%s trava o PEDIDO antes de auth.users (mesma ordem nas duas: sem deadlock)",
    (nome) => {
      const f = corpo(nome);
      const pedido = f.search(/FROM public\.account_deletion_requests[\s\S]*?FOR UPDATE/);
      const usuario = f.indexOf("FROM auth.users WHERE id");
      expect(pedido).toBeGreaterThanOrEqual(0);
      expect(usuario).toBeGreaterThan(pedido);
      expect(f.slice(usuario, usuario + 80)).toContain("FOR UPDATE");
      // só apaga se o pedido ainda está pendente
      expect(f).toMatch(/IF _status <> 'pendente' THEN\s+RETURN _status;/);
    },
  );

  it("excluir_conta_de_cliente confere TODOS os vínculos antes de apagar", () => {
    const f = corpo("excluir_conta_de_cliente");
    const apagar = f.indexOf("DELETE FROM auth.users");
    for (const t of [
      "public.shops WHERE owner_id",
      "public.shop_members WHERE user_id",
      "public.professionals WHERE user_id",
      "public.stripe_subscriptions WHERE user_id",
      "public.subscription_overrides WHERE granted_by",
      "role::text NOT IN ('customer', 'user')",
    ]) {
      const i = f.indexOf(t);
      expect(i, t).toBeGreaterThan(0);
      expect(i, t).toBeLessThan(apagar);
    }
  });

  it("concluir só libera assinatura em estado FINAL (cancelar no fim do período não basta)", () => {
    const f = corpo("concluir_pedido_de_exclusao");
    expect(f).toContain("AND status NOT IN ('canceled', 'incomplete_expired')");
    expect(f).not.toContain("cancel_at_period_end");
  });

  it("concluir grava a auditoria na mesma transação, depois de apagar", () => {
    const f = corpo("concluir_pedido_de_exclusao");
    const apagar = f.indexOf("DELETE FROM auth.users");
    const auditoria = f.indexOf("INSERT INTO public.platform_audit_log");
    expect(auditoria).toBeGreaterThan(apagar);
    expect(f).toContain("'account_deletion.completed', _ator, _ator_email, _user");
  });

  it("as duas funções: SECURITY DEFINER e só service_role executa", () => {
    for (const nome of ["excluir_conta_de_cliente", "concluir_pedido_de_exclusao"]) {
      const ini = SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${nome}(`);
      expect(SQL.slice(ini, SQL.indexOf("AS $function$", ini))).toContain("SECURITY DEFINER");
      expect(SQL).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${nome}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`,
        ),
      );
      expect(SQL).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${nome}\\([^)]*\\) TO service_role;`),
      );
    }
  });

  it("tabela de pedidos: RLS ligado, sem acesso de anon/authenticated, desistência obrigatória ao cancelar", () => {
    expect(SQL).toContain(
      "ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;",
    );
    expect(SQL).toContain(
      "REVOKE ALL ON public.account_deletion_requests FROM PUBLIC, anon, authenticated;",
    );
    expect(SQL).toContain("CHECK (status <> 'cancelada' OR desistencia IS NOT NULL)");
  });

  it("chaves da equipe para auth.users viram SET NULL só para chave de coluna única", () => {
    expect(SQL).toContain("AND array_length(c.conkey, 1) = 1");
    expect(SQL).toContain("REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID");
    expect(SQL).toMatch(/RAISE EXCEPTION 'exclusao_de_conta: %\.% é NOT NULL/);
  });
});
