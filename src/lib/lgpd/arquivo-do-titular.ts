/**
 * Auxiliares do arquivo da exportação LGPD no navegador (sem servidor):
 * nome do arquivo, texto legível, conta vazia e tempo de espera do limite.
 */
import type { Json } from "@/integrations/supabase/types";

/** O arquivo é JSON puro: vem do jsonb do banco e vai serializado ao navegador. */
export type ArquivoDoTitular = { [chave: string]: Json | undefined };

/** brizu-meus-dados-AAAA-MM-DD.json, na data local de quem baixa. */
export function nomeDoArquivo(agora: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `brizu-meus-dados-${agora.getFullYear()}-${p(agora.getMonth() + 1)}-${p(agora.getDate())}.json`;
}

/** JSON indentado, legível num editor de texto comum. */
export function textoDoArquivo(arquivo: ArquivoDoTitular): string {
  return `${JSON.stringify(arquivo, null, 2)}\n`;
}

/** A conta ainda não tem ficha em loja nem agendamento? */
export function contaSemCadastros(arquivo: ArquivoDoTitular): boolean {
  const vazio = (v: unknown) => !Array.isArray(v) || v.length === 0;
  return vazio(arquivo.fichas) && vazio(arquivo.agendamentos);
}

/** "1 minuto", "12 minutos" (arredonda para cima; nunca menos de 1). */
export function minutosDeEspera(segundos: number): string {
  const m = Math.max(1, Math.ceil(segundos / 60));
  return m === 1 ? "1 minuto" : `${m} minutos`;
}

/** "Estabelecimento: aviso" para cada lugar que segurou registros até confirmar quem é. */
export function avisosDoArquivo(arquivo: ArquivoDoTitular): string[] {
  if (!Array.isArray(arquivo.avisos)) return [];
  return arquivo.avisos.flatMap((v) => {
    const o = v && typeof v === "object" && !Array.isArray(v) ? v : null;
    return o && typeof o.loja === "string" && typeof o.aviso === "string"
      ? [`${o.loja}: ${o.aviso}`]
      : [];
  });
}
