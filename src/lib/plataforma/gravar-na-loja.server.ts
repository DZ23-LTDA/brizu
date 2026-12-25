import type { TablesUpdate } from "@/integrations/supabase/types";

/**
 * Altera um estabelecimento em nome da plataforma, com a chave de serviço: pela sessão, a RLS deixa o
 * super_admin mudar zero linhas sem erro nenhum. Só volta se a linha mudou. Quem chama já passou por
 * assertSuperAdmin e grava a auditoria DEPOIS.
 */
export async function gravarNaLoja(shopId: string, patch: TablesUpdate<"shops">): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("shops")
    .update(patch)
    .eq("id", shopId)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Estabelecimento não encontrado. Nada foi alterado.");
}
