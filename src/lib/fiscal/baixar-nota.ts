/**
 * No navegador: baixar o arquivo de uma nota e ler as notas da própria conta (R66, migração 20261124003603).
 */
import { supabase } from "@/integrations/supabase/client";
import { salvarArquivo } from "@/lib/comum/salvar-arquivo";

export type TipoDoArquivo = "pdf" | "xml";

const FALHAS: Record<number, string> = {
  401: "Sua sessão expirou. Entre de novo para continuar.",
  404: "Não encontramos esta nota. Atualize a tela.",
  409: "O arquivo da nota ainda não chegou. Tente mais tarde.",
  429: "Muitos downloads em sequência. Aguarde um pouco e repita.",
};
const FALHA = "Não foi possível baixar a nota agora. Tente de novo em instantes.";

/** null = salvou no aparelho; senão, a frase para a tela. */
export async function baixarNota(notaId: string, tipo: TipoDoArquivo): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return FALHAS[401]!;
    const r = await fetch(`/api/notas/${notaId}/arquivo`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ tipo }),
    });
    if (!r.ok) return FALHAS[r.status] ?? FALHA;
    const nome = /filename="([\w.-]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1];
    // sem o tipo de verdade: nenhum navegador tenta abrir o arquivo na página
    salvarArquivo(
      new Blob([await r.arrayBuffer()], { type: "application/octet-stream" }),
      nome ?? `nota.${tipo}`,
    );
    return null;
  } catch {
    return FALHA;
  }
}

export type MinhaNota = {
  id: string;
  agendamento_id: string | null;
  estabelecimento: string;
  numero: string | null;
  /** AAAA-MM-DD */
  dia_do_servico: string;
  estado: "emitida" | "cancelada";
  tem_xml: boolean;
  tem_pdf: boolean;
};

/** As notas da conta logada. null = a leitura falhou; quem não tem direito recebe a lista vazia. */
export async function lerMinhasNotas(): Promise<MinhaNota[] | null> {
  try {
    const { data, error } = await supabase.rpc("brizu_minhas_notas");
    if (error) return null;
    const lido = data as unknown as { ok: boolean; notas: MinhaNota[] };
    return lido.ok ? lido.notas : [];
  } catch {
    return null;
  }
}
