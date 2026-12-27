import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";

/** Os termos moram no banco (20261124003449), com o texto inteiro de cada versão: o que a pessoa lê é o que ela aceita. */
export type VersaoDosTermos = { numero: number; vale_desde: string; resumo: string };
export type TermosLidos = {
  /** da mais nova para a mais antiga; inclui a que já foi publicada e ainda não vale */
  versoes: VersaoDosTermos[];
  emVigor: number;
  /** a que está na tela */
  versao: VersaoDosTermos;
  texto: string;
};

export function versaoEmVigor(versoes: VersaoDosTermos[], agora = Date.now()): number {
  return Math.max(
    0,
    ...versoes.filter((v) => Date.parse(v.vale_desde) <= agora).map((v) => v.numero),
  );
}

/** null = a versão pedida não existe. Falha de leitura é erro: nunca se mostra um texto que pode não ser o que vale. */
export async function lerTermos(pedida?: number): Promise<TermosLidos | null> {
  const supabase = await carregarSupabase();
  const lista = await supabase
    .from("brizu_termos_versoes")
    .select("numero, vale_desde, resumo")
    .order("numero", { ascending: false });
  if (lista.error) throw new Error(lista.error.message);
  const emVigor = versaoEmVigor(lista.data);
  const versao = lista.data.find((v) => v.numero === (pedida ?? emVigor));
  if (!versao) return null;
  const { data, error } = await supabase
    .from("brizu_termos_versoes")
    .select("texto")
    .eq("numero", versao.numero)
    .single();
  if (error) throw new Error(error.message);
  return { versoes: lista.data, emVigor, versao, texto: data.texto };
}

/** "## " abre um título; linha em branco separa parágrafos. Nenhuma outra marcação, e nada vira HTML. */
export function blocosDosTermos(texto: string): { titulo: boolean; texto: string }[] {
  return texto
    .split(/\r?\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) =>
      b.startsWith("## ")
        ? { titulo: true, texto: b.slice(3).trim() }
        : { titulo: false, texto: b },
    );
}
