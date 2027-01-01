import { z } from "zod";

import { supabase } from "@/integrations/supabase/client";
import { dataCurta } from "@/lib/clientes/data-curta";
import { ANO_NAO_INFORMADO } from "@/lib/clientes/ficha-do-cliente";
import { gerarCsv } from "@/lib/comum/csv";
import { formatPhone } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { telefoneNacional } from "@/lib/comum/phone";
import { hojeNaLoja } from "@/lib/shop-clock";

/**
 * O arquivo de clientes da dona e da sócia. O banco (migração 20261124003324) confere quem pede, grava o registro e
 * devolve a lista inteira de uma vez: sem registro não há lista, e não há página que falhe no meio.
 */
const Resposta = z
  .object({
    quantidade: z.number().int().nonnegative(),
    clientes: z.array(
      z.object({
        nome: z.string(),
        telefone: z.string(),
        email: z.string().nullable(),
        aniversario: z.string().nullable(),
        cliente_desde: z.string(),
        aceita_ofertas: z.boolean(),
      }),
    ),
  })
  .refine((r) => r.quantidade === r.clientes.length);

export type ClienteDoArquivo = z.infer<typeof Resposta>["clientes"][number];

const ERRO_AO_EXPORTAR = "Não foi possível gerar o arquivo. Nada foi baixado. Tente de novo.";
/** O banco pede login dos últimos 15 minutos (migração 20261124003433). */
export class PrecisaEntrarDeNovo extends Error {}
export const AVISO_LIMITE_DE_EXPORTACOES =
  "Você já gerou 5 arquivos na última hora. Espere um pouco para gerar outro.";

/** Todos os clientes do filtro. Lança a mensagem que vai para a tela. */
export async function lerClientesParaExportar(
  shopId: string,
  soAtivos: boolean,
): Promise<ClienteDoArquivo[]> {
  const { data, error } = await supabase.rpc("brizu_exportar_clientes", {
    _shop_id: shopId,
    _so_ativos: soAtivos,
  });
  if (error?.message.includes("LOGIN_RECENTE_NECESSARIO")) throw new PrecisaEntrarDeNovo();
  if (error?.message.includes("LIMITE_DE_EXPORTACOES")) {
    throw new Error(AVISO_LIMITE_DE_EXPORTACOES);
  }
  if (error) throw new Error(mensagemDeErroParaTela(error, ERRO_AO_EXPORTAR));
  const lida = Resposta.safeParse(data);
  if (!lida.success) throw new Error(ERRO_AO_EXPORTAR);
  return lida.data.clientes;
}

/** dd/mm/aaaa; só dd/mm quando a pessoa não informou o ano. */
function aniversario(iso: string | null): string {
  if (!iso) return "";
  const [ano, mes, dia] = iso.split("-");
  return Number(ano) === ANO_NAO_INFORMADO ? `${dia}/${mes}` : `${dia}/${mes}/${ano}`;
}

/** O telefone fora do padrão sai como está na ficha: formatar cortaria os dígitos. */
function telefone(valor: string): string {
  const nacional = telefoneNacional(valor);
  return nacional ? formatPhone(nacional) : valor;
}

export function csvDeClientes(clientes: readonly ClienteDoArquivo[], fuso: string): string {
  return gerarCsv([
    ["Nome", "Telefone", "E-mail", "Aniversário", "Cliente desde", "Aceita ofertas"],
    ...clientes.map((c) => [
      c.nome,
      telefone(c.telefone),
      c.email,
      aniversario(c.aniversario),
      dataCurta(c.cliente_desde, fuso),
      c.aceita_ofertas ? "Sim" : "Não",
    ]),
  ]);
}

export const nomeDoArquivoDeClientes = (fuso: string, agora: Date = new Date()) =>
  `clientes-${hojeNaLoja(agora, fuso)}.csv`;

export type ExportacaoFeita = {
  id: string;
  quando: string;
  quem: string | null;
  filtro: string;
  quantidade: number;
};

export async function lerExportacoes(shopId: string): Promise<ExportacaoFeita[]> {
  const { data, error } = await supabase.rpc("brizu_exportacoes_de_clientes", { _shop_id: shopId });
  if (error) throw new Error(mensagemDeErroParaTela(error));
  return data;
}
