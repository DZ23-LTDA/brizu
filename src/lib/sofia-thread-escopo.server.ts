// Escopo de uma conversa da Sofia: de quem é e de qual loja.
//
// A conversa (sofia_threads) é sempre da pessoa (user_id). Ela é da loja
// (shop_id) em que foi aberta, ou é de plataforma (shop_id nulo — o RLS
// `sofia_threads_own_select` só mostra essas a super_admin). Ler o histórico ou
// continuar a conversa só vale quando:
//   - a conversa existe e é da pessoa logada;
//   - a loja da conversa é EXATAMENTE a loja pedida (conversa de plataforma só
//     sem loja, no contexto de plataforma);
//   - com loja, a pessoa tem vínculo com ela pelos critérios do chat (resolveContext):
//     membro (is_shop_member), profissional ativo ou cliente por auth_user_id.
// Tudo conferido no servidor: o que a tela manda (threadId, shopId) não é confiado.
import type { SupabaseClient } from "@supabase/supabase-js";

export type MotivoRecusaThread = "nao_encontrada" | "outra_loja" | "sem_vinculo";

export type ResultadoEscopoThread = { ok: true } | { ok: false; motivo: MotivoRecusaThread };

// O cliente tipado do projeto é mais estreito que este; o helper só usa
// from/select/eq/limit/maybeSingle/rpc, então aceita qualquer SupabaseClient.
type Cliente = Pick<SupabaseClient, "from" | "rpc">;

/** A conversa é da pessoa e é desta loja (ou de plataforma, quando não há loja)? */
export async function conferirThread(
  supabase: Cliente,
  p: { threadId: string; userId: string; shopId: string | null },
): Promise<ResultadoEscopoThread> {
  const { data, error } = await supabase
    .from("sofia_threads")
    .select("id, user_id, shop_id")
    .eq("id", p.threadId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const t = data as { id: string; user_id: string; shop_id: string | null } | null;
  if (!t || t.user_id !== p.userId) return { ok: false, motivo: "nao_encontrada" };
  if (t.shop_id !== p.shopId) return { ok: false, motivo: "outra_loja" };
  return { ok: true };
}

/** A pessoa tem vínculo com a loja? (os mesmos critérios do chat) */
export async function temVinculoComLoja(
  supabase: Cliente,
  p: { userId: string; shopId: string },
): Promise<boolean> {
  // Mesmos critérios do resolveContext do chat (/api/sofia/chat): membro da loja,
  // profissional ativo dela, ou cliente dela por auth_user_id. O RLS de
  // sofia_threads é mais largo (aceita super_admin e clients.user_id); a regra do
  // app é a mais restrita e é a mesma no histórico e no envio.
  const [membro, profissionais, cliente] = await Promise.all([
    supabase.rpc("is_shop_member", { _shop_id: p.shopId, _user_id: p.userId }),
    supabase.rpc("my_professional_records"),
    supabase
      .from("clients")
      .select("id")
      .eq("shop_id", p.shopId)
      .eq("auth_user_id", p.userId)
      .limit(1)
      .maybeSingle(),
  ]);
  if (membro.error || profissionais.error || cliente.error) {
    throw new Error("Não foi possível conferir o vínculo com a loja.");
  }
  if (membro.data === true || cliente.data) return true;
  const linhas = (profissionais.data ?? []) as Array<{ shop_id: string; active: boolean }>;
  return linhas.some((r) => r.shop_id === p.shopId && r.active);
}
/** Conversa da pessoa, desta loja, e a pessoa tem vínculo com a loja. */
export async function conferirThreadDaLoja(
  supabase: Cliente,
  p: { threadId: string; userId: string; shopId: string },
): Promise<ResultadoEscopoThread> {
  const thread = await conferirThread(supabase, p);
  if (!thread.ok) return thread;
  if (!(await temVinculoComLoja(supabase, p))) return { ok: false, motivo: "sem_vinculo" };
  return { ok: true };
}

/** Conversa de plataforma (sem loja): da pessoa, sem loja, e a pessoa é super_admin. */
export async function conferirThreadDePlataforma(
  supabase: Cliente,
  p: { threadId: string; userId: string },
): Promise<ResultadoEscopoThread> {
  const thread = await conferirThread(supabase, { ...p, shopId: null });
  if (!thread.ok) return thread;
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: p.userId,
    _role: "super_admin",
  });
  if (error) throw new Error("Não foi possível conferir o acesso de plataforma.");
  return data === true ? { ok: true } : { ok: false, motivo: "sem_vinculo" };
}

/** Escolhe a conferência certa: com loja (vínculo) ou de plataforma (super_admin). */
export function conferirEscopoDaThread(
  supabase: Cliente,
  p: { threadId: string; userId: string; shopId: string | null },
): Promise<ResultadoEscopoThread> {
  return p.shopId
    ? conferirThreadDaLoja(supabase, { ...p, shopId: p.shopId })
    : conferirThreadDePlataforma(supabase, p);
}

/** Pode operar conversas neste escopo? Com loja: vínculo. Sem loja: super_admin. */
export async function podeUsarEscopo(
  supabase: Cliente,
  p: { userId: string; shopId: string | null },
): Promise<boolean> {
  if (p.shopId) return temVinculoComLoja(supabase, { userId: p.userId, shopId: p.shopId });
  const { data, error } = await supabase.rpc("has_role", {
    _user_id: p.userId,
    _role: "super_admin",
  });
  if (error) throw new Error("Não foi possível conferir o acesso de plataforma.");
  return data === true;
}
