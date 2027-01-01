import { z } from "zod";

/**
 * G4 (parte 3): pedido de remoção de estabelecimento NÃO reivindicado do
 * catálogo. Regras puras (servidor e tela usam as mesmas).
 */

export const RETENCAO_CONTATO_REMOCAO_MESES = 6;

/**
 * Prazo para a equipe responder o pedido que não sai na hora (perfil que o
 * estabelecimento já assumiu): compromisso do Brizu, decisão do orquestrador em
 * 2026-12-15, no mesmo número do prazo de acesso da LGPD (art. 19, II). A lei
 * não fixa prazo para a eliminação; por isso a tela não cita artigo. A tela, a
 * confirmação e a Política usam este valor.
 */
export const PRAZO_RESPOSTA_REMOCAO_DIAS = 15;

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
