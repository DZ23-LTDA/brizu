/**
 * Forma registrável de um erro para o logger: um `Error` vira `{}` no JSON do logger e a
 * causa (rede, RPC recusada, permissão, contrato quebrado) se perderia. Guarda só tipo,
 * mensagem e código (o do PostgREST/Postgres, ex.: "42501"), nunca dados da consulta.
 */
export type ResumoDoErro = { tipo: string; message: string; code?: string };

export function resumoDoErro(e: unknown): ResumoDoErro {
  if (e && typeof e === "object") {
    const o = e as { name?: unknown; message?: unknown; code?: unknown };
    return {
      tipo: e instanceof Error ? e.name : typeof o.name === "string" ? o.name : "objeto",
      message: typeof o.message === "string" ? o.message : "sem mensagem",
      ...(typeof o.code === "string" ? { code: o.code } : {}),
    };
  }
  return { tipo: typeof e, message: String(e) };
}
