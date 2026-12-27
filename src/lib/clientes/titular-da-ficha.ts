/**
 * Ficha herdada (20261124003276): conta ligada só pelo telefone não recebe o que é anterior à ligação até a
 * gerência confirmar quem é.
 */
import { supabase } from "@/integrations/supabase/client";

export type TitularDaFicha = {
  restrita: boolean;
  confirmadaEm: string | null;
  /** aparelhos novos em que a gerência abriu esta ficha (20261124003497) */
  aparelhos: number;
};
export type Confirmacao = { loja: string; confirmadaEm: string };

const objeto = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function lerTitular(bruto: unknown): TitularDaFicha | null {
  const o = objeto(bruto);
  if (!o || typeof o.restrita !== "boolean") return null;
  return {
    restrita: o.restrita,
    confirmadaEm: typeof o.confirmada_em === "string" ? o.confirmada_em : null,
    aparelhos: typeof o.aparelhos === "number" ? o.aparelhos : 0,
  };
}

/** NULL = quem pergunta não pode confirmar (a tela não mostra nada). */
export async function titularDaFicha(fichaId: string) {
  const { data, error } = await supabase.rpc("brizu_titular_da_ficha", { _client: fichaId });
  if (error) throw error;
  return lerTitular(data);
}

export async function marcarTitular(fichaId: string, confirmar: boolean) {
  const { data, error } = await supabase.rpc(
    confirmar ? "brizu_confirmar_titular_da_ficha" : "brizu_desfazer_confirmacao_do_titular",
    { _client: fichaId },
  );
  if (error) throw error;
  return lerTitular(data);
}

/** outra_conta = o código é de quem entrou com outro número: nada mudou, e a tela pergunta antes de passar a ficha. */
export async function confirmarPeloCodigo(fichaId: string, codigo: string, passar: boolean) {
  const { data, error } = await supabase.rpc("brizu_confirmar_pelo_codigo", {
    _client: fichaId,
    _codigo: codigo,
    _passar: passar,
  });
  if (error) throw error;
  return data as
    | "aberta"
    | "outra_conta"
    | "passada"
    | "passada_sem_telefone"
    | "codigo_invalido"
    | "muitas_tentativas";
}

export async function minhasConfirmacoes(): Promise<Confirmacao[]> {
  const { data, error } = await supabase.rpc("brizu_minhas_confirmacoes");
  if (error) throw error;
  return (Array.isArray(data) ? data : []).flatMap((v) => {
    const o = objeto(v);
    return o && typeof o.loja === "string" && typeof o.confirmada_em === "string"
      ? [{ loja: o.loja, confirmadaEm: o.confirmada_em }]
      : [];
  });
}

/** Número parado (3279): a ficha espera a equipe confirmar que o número continua sendo da mesma pessoa. */
export type NumeroDaFicha = {
  aConferir: boolean;
  temPacote: boolean;
  /** o número saiu da conta da pessoa (20261124003447): nenhum aviso automático vai a ele */
  saiu: boolean;
};

export function lerNumero(bruto: unknown): NumeroDaFicha | null {
  const o = objeto(bruto);
  if (!o || typeof o.a_conferir !== "boolean") return null;
  return { aConferir: o.a_conferir, temPacote: o.tem_pacote === true, saiu: o.saiu === true };
}

/** NULL = quem pergunta não pode editar a ficha (a tela não mostra nada). */
export async function numeroDaFicha(fichaId: string) {
  const { data, error } = await supabase.rpc("brizu_numero_da_ficha", { _client: fichaId });
  if (error) throw error;
  return lerNumero(data);
}

export async function confirmarNumeroDaFicha(fichaId: string) {
  const { data, error } = await supabase.rpc("brizu_confirmar_numero_da_ficha", {
    _client: fichaId,
  });
  if (error) throw error;
  return lerNumero(data);
}
