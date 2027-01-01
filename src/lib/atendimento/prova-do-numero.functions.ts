/** Confirmar o número ao marcar sem conta (3448): a espera da página e a opção em Configurações. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SituacaoDaProva } from "@/lib/atendimento/prova-do-numero";

/** Só responde a quem tem o segredo do pedido, que não sai do navegador que pediu. */
export const situacaoDaProva = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z.object({ pedido: z.string().uuid(), segredo: z.string().regex(/^[0-9a-f]{64}$/) }).parse(d),
  )
  .handler(async ({ data }): Promise<SituacaoDaProva> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    // a página pergunta a cada 3 segundos, e várias pessoas dividem a mesma rede no celular
    const ip = getClientIp(getRequest());
    // sem endereço vindo do proxy, um limite só juntaria todo mundo; o segredo do pedido continua sendo exigido
    if (ip !== "unknown") {
      const limite = await checkRateLimit(`situacao-da-prova:${ip}`, 2000, 600);
      if (!limite.allowed) throw new Error("rate_limited");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: situacao, error } = await supabaseAdmin.rpc("brizu_situacao_da_prova", {
      _pedido: data.pedido,
      _segredo: data.segredo,
    });
    if (error) throw new Error("situacao_nao_lida");
    return situacao as SituacaoDaProva;
  });

const formaDaOpcao = z.object({
  ligada_em: z.string().nullable(),
  no_ar: z.boolean(),
  numero: z.string().nullable(),
  caiu_em: z.string().nullable(),
  pode_mudar: z.boolean(),
});
export type ConfirmacaoDoNumero = z.infer<typeof formaDaOpcao>;

/** Lê (ligar ausente) ou muda. O banco decide quem pode; ligada, a conexão é conferida na hora. */
export const confirmacaoDoNumero = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ shopId: z.string().uuid(), ligar: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<ConfirmacaoDoNumero> => {
    const ler = () =>
      context.supabase.rpc("brizu_confirmacao_do_numero", { _shop_id: data.shopId });
    const primeira =
      data.ligar === undefined
        ? await ler()
        : await context.supabase.rpc("brizu_ligar_confirmacao_do_numero", {
            _shop_id: data.shopId,
            _ligar: data.ligar,
          });
    if (primeira.error) throw new Error(primeira.error.message);
    const estado = formaDaOpcao.parse(primeira.data);
    if (!estado.ligada_em) return estado;
    const { conferirConexaoDaProva } = await import("@/lib/atendimento/prova-do-numero.server");
    await conferirConexaoDaProva(data.shopId, true);
    const depois = await ler();
    return depois.error ? estado : formaDaOpcao.parse(depois.data);
  });
