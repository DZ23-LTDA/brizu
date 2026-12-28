import { z } from "zod";

/**
 * Tamanho mínimo de senha NOVA (criar ou trocar). O login não usa: quem já tem senha menor continua entrando.
 * O Auth confere o mesmo número: supabase/config.toml e o roteiro de deploy (0.6a).
 */
export const SENHA_NOVA_MINIMA = 8;
export const SENHA_CURTA = `Use pelo menos ${SENHA_NOVA_MINIMA} caracteres.`;

export const senhaNova = z.string().min(SENHA_NOVA_MINIMA, SENHA_CURTA).max(72);
