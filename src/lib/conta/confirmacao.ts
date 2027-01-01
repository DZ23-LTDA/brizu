/**
 * Confirmação extra das ações sensíveis: quem age precisa ter entrado há até 15 minutos, com a chave de acesso ou com a senha e
 * o segundo fator. É UM lugar só, para servir também ao certificado e às chaves de emissor quando eles existirem.
 *
 * Quem confere é o banco (public.brizu_confirmacao_recente, 20261124003415), na mesma função da exportação de clientes.
 * Em função de servidor: `.middleware([requireConfirmacao])` no lugar de requireSupabaseAuth. Em rota de API: exigirConfirmacao.
 */
import { createMiddleware } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CONFIRMACAO_NECESSARIA } from "@/lib/conta/pedir-confirmacao";

type ClienteComRpc = {
  rpc: (nome: "brizu_confirmacao_recente") => PromiseLike<{ data: unknown; error: unknown }>;
};

/** Sem resposta do banco, a ação também não segue. */
export async function exigirConfirmacao(supabase: ClienteComRpc): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_confirmacao_recente");
  if (error) throw new Error("Não foi possível conferir a sua entrada agora. Tente de novo.");
  if (data !== true) throw new Error(CONFIRMACAO_NECESSARIA);
}

export const requireConfirmacao = createMiddleware({ type: "function" })
  .middleware([requireSupabaseAuth])
  .server(async ({ next, context }) => {
    await exigirConfirmacao(context.supabase);
    return next();
  });
