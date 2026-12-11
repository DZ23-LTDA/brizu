import { z } from "zod";

/**
 * G4 (parte 3): pedido de remoção de estabelecimento NÃO reivindicado do
 * catálogo. Regras puras (servidor e tela usam as mesmas).
 */

export const RETENCAO_CONTATO_REMOCAO_MESES = 6;

export const esquemaDaRemocao = z
  .object({
    slug: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[a-z0-9-]+$/),
    motivo: z.string().max(500).nullable(),
    // o banco aceita até 120 (CHECK catalog_removal_requests_contato_curto)
    contato: z.string().max(120).nullable(),
    consentimento: z.boolean(),
  })
  .strict();

export type EntradaDaRemocao = z.input<typeof esquemaDaRemocao>;

export type RespostaDaRemocao =
  /** removido: saiu da vitrine; registrado: perfil já reivindicado, a equipe analisa */
  | { ok: true; efeito: "removido" | "registrado" }
  | {
      ok: false;
      motivo: "contato_invalido" | "sem_consentimento" | "limite" | "nao_encontrado" | "falha";
    };
