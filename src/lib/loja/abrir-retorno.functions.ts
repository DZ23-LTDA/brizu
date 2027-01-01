/** Convite de retorno (3484): o endereço leva só um código; o serviço aparece depois de abrir a página. */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const abrirRetorno = createServerFn({ method: "POST" })
  .validator((d: unknown) =>
    z
      .object({ slug: z.string().min(1).max(160), codigo: z.string().regex(/^[0-9a-f]{32}$/) })
      .parse(d),
  )
  .handler(async ({ data }): Promise<string | null> => {
    const { abrirRetornoNoServidor } = await import("@/lib/loja/abrir-retorno.server");
    return abrirRetornoNoServidor(data.slug, data.codigo);
  });
