/** Plataforma (super_admin): o que falta apagar na Stripe e no Google. Contagens e onde olhar, nunca de quem é. */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ambienteStripe } from "@/lib/financeiro/stripe.server";
import { logger } from "@/lib/infra/logger";
import type { SituacaoDeFora } from "@/lib/lgpd/apagar-fora.server";
import { assertSuperAdmin } from "@/lib/plataforma/platform-auth.server";

export type FalhaDeFora = {
  tipo: string;
  estabelecimento: string | null;
  motivo: string | null;
  /** só na Stripe: o cadastro e onde ele abre */
  cadastro: string | null;
  link: string | null;
};

export type FaltaApagarFora = {
  clientes: SituacaoDeFora;
  equipe: { ligada: boolean; pendentes: number; presas: number; sem_acesso: number };
  /** as 50 mais antigas */
  falhas: FalhaDeFora[];
};

/** Sem link quando o ambiente da Stripe está mal configurado: é um dos casos que a tela tem de mostrar. */
function abrirNaStripe(cadastro: string | null, ambiente: string | null): string | null {
  if (!cadastro) return null;
  try {
    const teste = (ambiente ?? ambienteStripe()) === "live" ? "" : "test/";
    return `https://dashboard.stripe.com/${teste}customers/${encodeURIComponent(cadastro)}`;
  } catch {
    return null;
  }
}

export const lerFaltaApagarFora = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FaltaApagarFora> => {
    await assertSuperAdmin(context);
    const [clientes, equipe, falhas] = await Promise.all([
      supabaseAdmin.rpc("brizu_situacao_apagar_fora").maybeSingle(),
      supabaseAdmin.rpc("brizu_situacao_encerramento_google").maybeSingle(),
      supabaseAdmin.rpc("brizu_falhas_apagar_fora"),
    ]);
    const erro = clientes.error ?? equipe.error ?? falhas.error;
    if (erro || !clientes.data || !equipe.data || !falhas.data) {
      logger.error("[apagar-fora] situação não lida", { codigo: erro?.code });
      throw new Error("Não foi possível conferir o que falta apagar na Stripe e no Google.");
    }
    return {
      clientes: clientes.data,
      equipe: equipe.data,
      falhas: falhas.data.map(({ ambiente, ...f }) => ({
        ...f,
        link: abrirNaStripe(f.cadastro, ambiente),
      })),
    };
  });
