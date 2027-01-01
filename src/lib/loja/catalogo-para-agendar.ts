/**
 * Loja e serviços do agendamento público, lidos no servidor para a etapa 1 já
 * sair no HTML (G6 item 9: sem isto o título só pintava depois de três
 * consultas em fila no navegador).
 *
 * Em loja pequena vêm junto os profissionais de cada serviço, e o primeiro toque
 * muda de etapa sem esperar a rede.
 *
 * São as mesmas leituras públicas da tela (client anon, mesmas projeções). Aqui
 * só existe o caminho feliz: qualquer outra coisa (erro, tempo esgotado, loja
 * fora da vitrine ou ainda não pronta) devolve null, e a tela faz a carga dela,
 * com as recusas e mensagens de sempre. Nada é guardado em cache: preço novo ou
 * serviço desativado aparecem no pedido seguinte.
 */
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import type { Professional, Service, Shop } from "@/integrations/supabase/types-helpers";
import { lerPrecosPublicos, type PrecoPublico } from "@/lib/agenda/precos-publicos";
import { logger } from "@/lib/infra/logger";
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";

type CatalogoParaAgendar = {
  shop: Shop;
  services: Service[];
  /** preço e duração de cada profissional por serviço */
  precos: PrecoPublico[];
  /** Por serviço. Sem a entrada, a tela consulta no toque. */
  profissionais: Record<string, Professional[]>;
};

/** Uma consulta por serviço: acima disto o HTML não adianta nenhum. */
export const MAXIMO_DE_SERVICOS_ADIANTADOS = 8;

/** É só um adiantamento: o HTML não espera o banco mais do que isto. */
const LIMITE_CATALOGO_MS = 3_000;

export async function lerCatalogoParaAgendar(
  slug: string,
  limiteMs: number = LIMITE_CATALOGO_MS,
): Promise<CatalogoParaAgendar | null> {
  const abortar = new AbortController();
  const limite = setTimeout(() => abortar.abort(), limiteMs);
  try {
    // o prazo vale também para o download do cliente: import() não aceita sinal
    const supabase = await Promise.race([
      carregarSupabase(),
      new Promise<never>((_, recusar) =>
        abortar.signal.addEventListener("abort", () => recusar(new Error("limite do catálogo")), {
          once: true,
        }),
      ),
    ]);
    const loja = await supabase
      .from("marketplace_shops" as never)
      .select("*")
      .eq("slug", slug)
      .in("business_type", [...CURRENT_VERTICAL.businessTypes])
      .abortSignal(abortar.signal)
      .maybeSingle();
    if (loja.error) throw loja.error;
    if (!loja.data) return null;
    const shop = loja.data as unknown as Shop;

    const [pronta, servicos, precos] = await Promise.all([
      supabase
        .rpc("dz23_shop_ready_for_booking" as never, { _shop_id: shop.id } as never)
        .abortSignal(abortar.signal),
      supabase
        .from("public_services" as never)
        .select("*")
        .eq("shop_id", shop.id)
        .eq("active", true)
        .order("name")
        .abortSignal(abortar.signal),
      lerPrecosPublicos(supabase, shop.id, abortar.signal),
    ]);
    if (pronta.error) throw pronta.error;
    if (servicos.error) throw servicos.error;
    if ((pronta.data as unknown) !== true) return null;
    const services = (servicos.data ?? []) as unknown as Service[];
    const profissionais: CatalogoParaAgendar["profissionais"] = {};
    if (services.length <= MAXIMO_DE_SERVICOS_ADIANTADOS) {
      await Promise.all(
        services.map(async (s) => {
          // falha ou tempo esgotado aqui não derruba o catálogo
          try {
            const { data, error } = await supabase
              .rpc(
                "list_public_booking_professionals" as never,
                { _shop_id: shop.id, _service_id: s.id } as never,
              )
              .abortSignal(abortar.signal);
            if (!error) profissionais[s.id] = (data ?? []) as unknown as Professional[];
          } catch (e) {
            logger.warn("[agendar] profissionais não adiantados; a tela consulta no toque", e);
          }
        }),
      );
    }
    return { shop, services, precos, profissionais };
  } catch (e) {
    logger.warn("[agendar] catálogo não lido no servidor; a tela carrega no navegador", e);
    return null;
  } finally {
    clearTimeout(limite);
  }
}
