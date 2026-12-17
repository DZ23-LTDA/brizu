import { z } from "zod";
import { telefoneBrasileiro } from "@/lib/loja/contato-loja";

/**
 * G4 (parte 2): indicação de salão numa cidade com poucas lojas. Regras puras
 * (servidor e tela usam as mesmas): o mínimo necessário, contato opcional e só
 * com consentimento explícito.
 */

export const RETENCAO_INDICACAO_MESES = 12;
export const RETENCAO_CONTATO_MESES = 6;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,150}\.[^\s@]{2,24}$/;

/**
 * Contato de quem indica: e-mail (minúsculo) ou WhatsApp brasileiro (só
 * dígitos com 55). Vazio vira null; qualquer outra coisa é inválida.
 */
export function normalizarContato(
  valor: string | null | undefined,
): { ok: true; contato: string | null } | { ok: false } {
  const bruto = (valor ?? "").trim();
  if (!bruto) return { ok: true, contato: null };
  if (EMAIL.test(bruto) && bruto.length <= 120) return { ok: true, contato: bruto.toLowerCase() };
  const telefone = telefoneBrasileiro(bruto);
  return telefone ? { ok: true, contato: `+${telefone}` } : { ok: false };
}

export const esquemaDaIndicacao = z
  .object({
    nomeDoSalao: z.string().trim().min(2).max(120),
    cidadeSlug: z
      .string()
      .max(80)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    cidadeNome: z.string().trim().min(1).max(80),
    uf: z
      .string()
      .regex(/^[A-Za-z]{2}$/)
      .transform((u) => u.toUpperCase())
      .nullable(),
    contato: z.string().max(160).nullable(),
    consentimento: z.boolean(),
  })
  .strict();

export type EntradaDaIndicacao = z.input<typeof esquemaDaIndicacao>;

export type RespostaDaIndicacao =
  | { ok: true }
  | {
      ok: false;
      motivo: "contato_invalido" | "sem_consentimento" | "limite" | "cidade_atendida" | "falha";
    };
