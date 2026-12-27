// Sofia thread management — list, create, load, delete (DB-backed)
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { conferirEscopoDaThread, podeUsarEscopo } from "@/lib/sofia/sofia-thread-escopo.server";

// Todas as operações aplicam a regra do app (sofia-thread-escopo.server): com loja,
// só quem tem vínculo com ela (os critérios do chat); sem loja, só super_admin. O
// RLS de sofia_threads é mais largo e fica como camada extra, não como regra.
const SEM_ACESSO = "Você não tem acesso a este escopo da Sofia.";

export const listSofiaThreads = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ shopId: z.string().uuid().nullable() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await podeUsarEscopo(context.supabase, { userId: context.userId, shopId: data.shopId })))
      throw new Error(SEM_ACESSO);
    const base = context.supabase
      .from("sofia_threads")
      .select("id, title, persona, shop_id, updated_at, created_at")
      .eq("user_id", context.userId);
    const { data: rows, error } = await (
      data.shopId ? base.eq("shop_id", data.shopId) : base.is("shop_id", null)
    )
      .order("updated_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const createSofiaThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shopId: z.string().uuid().nullable(),
        title: z.string().min(1).max(120).optional(),
        persona: z.string().max(40).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await podeUsarEscopo(context.supabase, { userId: context.userId, shopId: data.shopId })))
      throw new Error(SEM_ACESSO);
    const { data: row, error } = await context.supabase
      .from("sofia_threads")
      .insert({
        user_id: context.userId,
        shop_id: data.shopId,
        title: data.title ?? "Nova conversa",
        persona: data.persona ?? "default",
      })
      .select("id, title, persona, shop_id, updated_at, created_at")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });
export const getSofiaThreadMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ threadId: z.string().uuid(), shopId: z.string().uuid().nullable() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // A conversa tem de ser da pessoa e da loja pedida (com vínculo), ou de
    // plataforma (sem loja, só super_admin): conferido aqui, não confiado à tela.
    const escopo = await conferirEscopoDaThread(context.supabase, {
      threadId: data.threadId,
      userId: context.userId,
      shopId: data.shopId,
    });
    if (!escopo.ok) {
      throw new Error(
        escopo.motivo === "outra_loja"
          ? "Esta conversa é de outro estabelecimento."
          : escopo.motivo === "sem_vinculo"
            ? "Você não tem acesso a este estabelecimento."
            : "Conversa não encontrada.",
      );
    }
    const { data: rows, error } = await context.supabase
      .from("sofia_messages")
      .select("id, role, parts, created_at")
      .eq("thread_id", data.threadId)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      role: r.role as "user" | "assistant" | "system",
      parts: JSON.parse(JSON.stringify(r.parts ?? [])) as Array<{ type: string; text?: string }>,
    }));
  });

export const deleteSofiaThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ threadId: z.string().uuid(), shopId: z.string().uuid().nullable() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const escopo = await conferirEscopoDaThread(context.supabase, {
      threadId: data.threadId,
      userId: context.userId,
      shopId: data.shopId,
    });
    if (!escopo.ok) throw new Error(SEM_ACESSO);
    const { error } = await context.supabase
      .from("sofia_threads")
      .delete()
      .eq("id", data.threadId)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
