/**
 * Aviso de parada ao cliente final (3469): só o que a plataforma marcou para ele ver. Leitura pública pelo servidor, com
 * limite por IP e resposta guardada por um minuto. Nunca falha para quem chama: sem resposta, a página segue sem aviso.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AvisoAoCliente } from "@/lib/loja/comunicado-ao-cliente.server";

export const lerAvisoAoCliente = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ slug: z.string().min(1).max(160).nullable() }).parse(d))
  .handler(async ({ data }): Promise<AvisoAoCliente> => {
    const servidor = await import("@/lib/loja/comunicado-ao-cliente.server");
    return servidor.lerAvisoAoCliente(data.slug);
  });
