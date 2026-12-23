import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  situacaoDosContatos,
  type LinhaDoToken,
  type SituacaoDosContatos,
} from "@/lib/clientes/google-contatos-situacao";

export type RespostaDaSituacaoDosContatos =
  | { ok: true; situacao: SituacaoDosContatos }
  /** `indisponivel`: o servidor não conseguiu ler; NUNCA vale como "não conectado" */
  | { ok: false; error: "forbidden" | "indisponivel" };

/**
 * Situação dos Contatos do Google da loja, para o cartão de Integrações. Só a gestão da loja (dono, admin,
 * gerente) lê. Devolve APENAS a situação derivada: nunca token, nunca o e-mail da conta, nunca o escopo
 * bruto. A leitura do token é do servidor (a tabela é fechada para o navegador).
 */
export const lerSituacaoDosContatos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shop_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<RespostaDaSituacaoDosContatos> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: gestao, error: erroDeAcesso } = await supabaseAdmin.rpc("is_shop_manager", {
      _shop_id: data.shop_id,
      _user_id: context.userId,
    });
    if (erroDeAcesso) return { ok: false, error: "indisponivel" };
    if (gestao !== true) return { ok: false, error: "forbidden" };

    const { data: loja, error: erroDaLoja } = await supabaseAdmin
      .from("shops")
      .select("owner_id")
      .eq("id", data.shop_id)
      .maybeSingle();
    if (erroDaLoja || !loja) return { ok: false, error: "indisponivel" };
    const dono = (loja as { owner_id: string | null }).owner_id;
    if (!dono) return { ok: true, situacao: "sem_profissional" };

    const { data: pros, error: erroDosProfissionais } = await supabaseAdmin
      .from("professionals")
      .select("id")
      .eq("shop_id", data.shop_id)
      .eq("user_id", dono);
    // resposta vazia SEM erro (null) não é "nenhum profissional": é leitura que não veio
    if (erroDosProfissionais || !pros) return { ok: false, error: "indisponivel" };
    const ids = (pros as { id: string }[]).map((p) => p.id);
    if (ids.length === 0) return { ok: true, situacao: "sem_profissional" };

    const { data: tokens, error: erroDosTokens } = await supabaseAdmin
      .from("professional_calendar_tokens")
      .select("state, scope, refresh_token_enc")
      .eq("provider", "google")
      .in("professional_id", ids);
    if (erroDosTokens || !tokens) return { ok: false, error: "indisponivel" };
    const linhas: LinhaDoToken[] = (
      tokens as { state: string | null; scope: string | null; refresh_token_enc: string | null }[]
    ).map((t) => ({ state: t.state, scope: t.scope, temRenovacao: !!t.refresh_token_enc }));
    return { ok: true, situacao: situacaoDosContatos(ids.length, linhas) };
  });
