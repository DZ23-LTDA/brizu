import { z } from "zod";

export const marketplaceSearchSchema = z.object({
  q: z.string().catch("").default(""),
  uf: z.string().catch("").default(""),
  cidade: z.string().catch("").default(""),
});

export const catalogSearchSchema = marketplaceSearchSchema.extend({
  bairro: z.string().catch("").default(""),
  servico: z.string().catch("").default(""),
  disponibilidade: z.enum(["", "sim"]).catch("").default(""),
  pagina: z.coerce.number().int().min(1).catch(1).default(1),
});
