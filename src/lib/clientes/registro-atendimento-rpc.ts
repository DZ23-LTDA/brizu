/**
 * Chamadas às RPCs do registro do atendimento (`brizu_registro_*`), pela sessão de quem está logado: o banco
 * decide quem grava (dona, administradora, o profissional do atendimento) e quem lê (gestão e profissional com
 * atendimento com o cliente). Falha de rede ou resposta fora da forma vira erro, nunca um registro vazio.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import {
  type EntradaDoRegistro,
  type GravacaoDoRegistro,
  type RegistrosLidos,
  lerRespostaDaGravacaoDoRegistro,
  lerRespostaDosRegistros,
  produtosParaEnviar,
} from "@/lib/clientes/registro-atendimento";

/** Registros do cliente (ou de um atendimento), do mais novo ao mais antigo, com as correções e os retornos. */
export async function lerRegistrosDoAtendimento(
  clientId: string,
  appointmentId?: string,
  /** Para a página seguinte: o `proximo` da leitura anterior. */
  aposId?: string,
): Promise<RegistrosLidos> {
  const { data, error } = await supabase.rpc("brizu_registro_ler", {
    _client_id: clientId,
    ...(appointmentId ? { _appointment_id: appointmentId } : {}),
    ...(aposId ? { _apos_id: aposId } : {}),
  });
  if (error) throw error;
  return lerRespostaDosRegistros(data);
}

/** Grava o registro do atendimento; com `corrige` (id do registro e motivo), grava uma correção. */
export async function gravarRegistroDoAtendimento(
  appointmentId: string,
  entrada: EntradaDoRegistro,
  corrige?: { registroId: string; motivo: string },
): Promise<GravacaoDoRegistro> {
  const { data, error } = await supabase.rpc("brizu_registro_gravar", {
    _appointment_id: appointmentId,
    _feito: entrada.feito.trim(),
    _produtos: produtosParaEnviar(entrada.produtos) as unknown as Json,
    ...(entrada.area?.trim() ? { _area: entrada.area.trim() } : {}),
    ...(entrada.parametros?.trim() ? { _parametros: entrada.parametros.trim() } : {}),
    ...(entrada.observacao?.trim() ? { _observacao: entrada.observacao.trim() } : {}),
    ...(entrada.retornoEm ? { _retorno_em: entrada.retornoEm } : {}),
    ...(entrada.retornoMotivo?.trim() ? { _retorno_motivo: entrada.retornoMotivo.trim() } : {}),
    ...(corrige
      ? { _corrige_id: corrige.registroId, _motivo_correcao: corrige.motivo.trim() }
      : {}),
  });
  if (error) throw error;
  return lerRespostaDaGravacaoDoRegistro(data);
}
