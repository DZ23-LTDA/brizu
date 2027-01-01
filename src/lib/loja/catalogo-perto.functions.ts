/**
 * Busca "perto de mim" do catálogo público.
 *
 * A RPC `search_barber_catalog_nearby` é restrita a service_role (calcula
 * distância sobre o catálogo inteiro), então só o servidor a chama, nunca o
 * navegador direto.
 *
 * Privacidade da localização:
 *  - chega só no corpo do POST (nunca na URL, nunca em log);
 *  - é arredondada para 3 casas (~100 m) antes de ir ao banco;
 *  - não é gravada em lugar nenhum.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { diaDaBuscaOuVazio } from "@/lib/loja/tem-horario-pagina";
import type { BarberCatalogProfile } from "@/lib/loja/barber-catalog.server";
import {
  TAMANHO_MAXIMO_DO_CURSOR,
  pedirLoteDoCatalogo,
  type LoteDoCatalogo,
} from "@/lib/loja/lote-do-catalogo";

export const RAIOS_KM = [5, 10, 25, 50] as const;

const entradaSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  raioKm: z
    .number()
    .int()
    .refine((v) => (RAIOS_KM as readonly number[]).includes(v), "raio_invalido")
    .default(10),
  query: z.string().trim().max(120).default(""),
  service: z.string().trim().max(100).default(""),
  availability: z.boolean().optional(),
  // R57 F3: só lojas com expediente e serviço neste dia (AAAA-MM-DD)
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    // fora da janela da busca (hoje até o último dia da etapa de data) vira "sem dia", nunca erro
    .transform((v) => diaDaBuscaOuVazio(v) || undefined)
    .optional(),
  // R58 F0.3: o cursor que veio no lote anterior; ausente = primeiro lote
  cursor: z.string().min(1).max(TAMANHO_MAXIMO_DO_CURSOR).optional(),
  pageSize: z.number().int().min(1).max(48).default(24),
});

type CatalogoPertoProfile = BarberCatalogProfile & { distance_km: number | null };
export type CatalogoPertoResult = LoteDoCatalogo<CatalogoPertoProfile>;

/** ~100 m: suficiente para ordenar por distância sem guardar a posição exata. */
export function arredondarCoordenada(valor: number): number {
  return Math.round(valor * 1000) / 1000;
}

export const buscarCatalogoPerto = createServerFn({ method: "POST" })
  .validator((value: unknown) => entradaSchema.parse(value))
  .handler(async ({ data }): Promise<CatalogoPertoResult> => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    /*
     * Baldes:
     *  - por IP (30/5 min): `getClientIp` usa o header que o NOSSO proxy grava
     *    (TRUSTED_IP_HEADER ou o último salto do XFF), então o cliente não
     *    escolhe o próprio balde;
     *  - IP desconhecido (300/5 min): sem proxy, todos dividem um balde mais
     *    largo em vez de um de 30;
     *  - global (1200/5 min): teto de custo da RPC (service_role) no site todo.
     */
    // Ordem importa: o balde individual vem ANTES, para que quem já estourou o
    // próprio limite não consuma o orçamento global de todo mundo.
    const ip = getClientIp(getRequest());
    const individual =
      ip === "unknown"
        ? await checkRateLimit("catalogo-perto:ip-desconhecido", 300, 300)
        : await checkRateLimit(`catalogo-perto:${ip}`, 30, 300);
    if (!individual.allowed) throw new Error("rate_limit_exceeded");
    const global = await checkRateLimit("catalogo-perto:global", 1200, 300);
    if (!global.allowed) throw new Error("rate_limit_exceeded");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const lote = await pedirLoteDoCatalogo<CatalogoPertoProfile>(
      (comCursor) =>
        supabaseAdmin.rpc(
          "search_barber_catalog_nearby" as never,
          {
            _query: data.query || null,
            _service: data.service || null,
            _availability: data.availability ?? null,
            _page_size: data.pageSize,
            _data: data.data ?? null,
            _latitude: arredondarCoordenada(data.latitude),
            _longitude: arredondarCoordenada(data.longitude),
            _radius_km: data.raioKm,
            ...comCursor,
          } as never,
        ),
      data.cursor,
    );
    if (!lote) throw new Error("catalog_nearby_failed");

    const { assinarImagensDoCatalogo } = await import("@/lib/loja/barber-catalog.server");
    const assinados = await assinarImagensDoCatalogo(lote.items);
    // Coordenadas das empresas não precisam ir ao navegador: só a distância.
    const items = (assinados as CatalogoPertoProfile[]).map((item) => {
      const {
        latitude: _lat,
        longitude: _lng,
        ...resto
      } = item as CatalogoPertoProfile & {
        latitude?: unknown;
        longitude?: unknown;
      };
      return resto as CatalogoPertoProfile;
    });
    return { ...lote, items };
  });
