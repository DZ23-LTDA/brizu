/**
 * Notícias da página pública. Sem sessão: a política "public read active news" só entrega as de perfil publicado,
 * e o estabelecimento oculto ou suspenso sai da vitrine.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { lerNoticias } from "@/lib/loja/noticias";

export const getNoticiasDaLoja = createServerFn({ method: "GET" })
  .validator((value: unknown) => z.object({ shopId: z.string().uuid() }).parse(value))
  .handler(async ({ data }) => {
    const { supabase } = await import("@/integrations/supabase/client");
    return lerNoticias(supabase, [data.shopId]);
  });
