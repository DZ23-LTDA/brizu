/**
 * Notas do mês (R66, migração 20261124003606): os textos e as contas que a tela usa. Sem segredo e sem rede.
 *
 * Nenhum texto afirma obrigação nem dispensa: quem sabe é o contador. O prazo é o dia que o estabelecimento informou.
 */
import { dataPuraBR, formatCents } from "@/lib/comum/format";
import {
  MOTIVOS_DA_NOTA,
  RECUSAS_DA_NOTA,
  TEXTO_DO_CANCELAMENTO,
  type EstadoDaNota,
  type EstadoDoCancelamento,
  type MotivoDaNota,
  type RecusaDaNota,
  type SituacaoDaNota,
} from "@/lib/fiscal/nota";
import { inicioDoMesSeguinte, somarDias } from "@/lib/shop-clock";

/** Os grupos da tela, na ordem em que aparecem. */
export const GRUPOS = {
  atencao: "Precisa de atenção",
  sem_nota: "Sem nota",
  a_caminho: "A caminho",
  emitida: "Emitidas",
  fora: "Resolvidas fora do Brizu",
  cancelada: "Canceladas",
} as const;
export type Grupo = keyof typeof GRUPOS;
export const ORDEM_DOS_GRUPOS = Object.keys(GRUPOS) as [Grupo, ...Grupo[]];

export const JEITOS_DE_RESOLVER = {
  direto_no_emissor: "A nota saiu direto no emissor",
  contador_dispensou: "O contador disse que não precisa",
} as const;
export type JeitoDeResolver = keyof typeof JEITOS_DE_RESOLVER;

/** Por que a marca "Já resolvi fora do Brizu" não foi feita ou desfeita. */
export const RECUSAS_DA_MARCA = {
  nao_encontrada: "Não encontramos esta comanda ou esta marca. Atualize a tela.",
  comanda_aberta: "Esta comanda foi reaberta. Feche a comanda antes de marcar.",
  nota_no_emissor:
    "O emissor já recebeu uma nota desta comanda. Abra a comanda para ver em que pé ela está.",
  ja_marcada: "Esta comanda já estava marcada. Atualize a tela.",
} as const;
export type RecusaDaMarca = keyof typeof RECUSAS_DA_MARCA;

export type LinhaDoMes = {
  comandaId: string;
  fechadaEm: string;
  valorCentavos: number;
  recusa: RecusaDaNota | null;
  notaId: string | null;
  estado: EstadoDaNota | null;
  motivo: MotivoDaNota | null;
  numero: string | null;
  temXml: boolean;
  temPdf: boolean;
  cancelamento: EstadoDoCancelamento | null;
  dinheiroVoltou: boolean;
  /** o que entrou e o que voltou depois de a comanda fechar; nulo quando o livro não diz */
  dinheiro: { pago: number; voltou: number } | null;
  /** números das notas canceladas antes da atual */
  canceladas: string[];
  soTeste: boolean;
  fora: null | {
    id: string;
    como: JeitoDeResolver;
    numero: string | null;
    em: string;
    por: string | null;
  };
};

export type NotasDoMes = {
  ok: true;
  /** primeiro dia do mês mostrado e o dia de hoje, no relógio do estabelecimento */
  mes: string;
  hoje: string;
  diaDoContador: number | null;
  situacao: SituacaoDaNota | null;
  usaEmissor: boolean;
  /** o app já consegue enviar nota */
  aberto: boolean;
  grupo: Grupo;
  contagens: Record<Grupo | "sem_valor", number>;
  temMais: boolean;
  linhas: LinhaDoMes[];
};

/** "novembro de 2026" */
export const nomeDoMes = (mes: string): string =>
  new Date(`${mes}T12:00:00Z`).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export const mesAnterior = (mes: string): string => `${somarDias(mes, -1).slice(0, 8)}01`;

const comandas = (n: number) => (n === 1 ? "1 comanda pendente" : `${n} comandas pendentes`);

/** O prazo combinado com o contador, no mês seguinte ao das comandas. */
export function textoDoPrazo(
  { mes, hoje }: Pick<NotasDoMes, "mes" | "hoje">,
  dia: number,
  pendentes: number,
): string {
  const limite = `${inicioDoMesSeguinte(mes).slice(0, 8)}${String(dia).padStart(2, "0")}`;
  const data = dataPuraBR(limite);
  if (pendentes === 0) return `Nada pendente neste mês. O contador quer as notas até ${data}.`;
  const dias = Math.round((Date.parse(limite) - Date.parse(hoje)) / 86_400_000);
  const falta = comandas(pendentes);
  if (dias < 0) return `Passou do dia combinado com o contador, ${data}. Há ${falta}.`;
  if (dias === 0) return `O contador quer as notas até hoje. Há ${falta}.`;
  if (dias === 1) return `O contador quer as notas até amanhã. Há ${falta}.`;
  if (dias <= 5) return `Faltam ${dias} dias para o dia combinado, ${data}. Há ${falta}.`;
  return `O contador quer as notas até ${data}. Há ${falta}.`;
}

function textoDaDevolucao(d: LinhaDoMes["dinheiro"]): string {
  if (!d)
    return "Houve devolução ou contestação nesta comanda. Fale com o contador antes de emitir a nota.";
  if (d.voltou >= d.pago)
    return "Todo o dinheiro voltou. Confirme com o contador se é preciso fazer algo.";
  return `Voltaram ${formatCents(d.voltou)} dos ${formatCents(d.pago)}, e ficaram ${formatCents(d.pago - d.voltou)}. O Brizu ainda não emite nota pelo que ficou. Pergunte ao contador se a nota sai por esse valor. Se ela sair fora daqui, marque abaixo.`;
}

/** O que dizer de cada comanda e qual é o próximo passo. Lista vazia: não há nada a fazer nem a explicar. */
export function textosDaLinha(l: LinhaDoMes, podeEnviar: boolean): string[] {
  if (l.fora) {
    const numero = l.fora.numero ? `, nº ${l.fora.numero}` : "";
    return [`${JEITOS_DE_RESOLVER[l.fora.como]}${numero}.`];
  }
  const pedirDeNovo = l.dinheiroVoltou
    ? textoDaDevolucao(l.dinheiro)
    : !podeEnviar
      ? null
      : l.recusa
        ? RECUSAS_DA_NOTA[l.recusa]
        : "Abra a comanda e peça a nota de novo.";
  const textos = ((): Array<string | null> => {
    switch (l.estado) {
      case "emitida":
        return [
          l.dinheiroVoltou
            ? "O dinheiro voltou para o cliente, mas a nota continua valendo. Pergunte ao contador se é preciso cancelar."
            : null,
          l.cancelamento && l.cancelamento !== "cancelada"
            ? TEXTO_DO_CANCELAMENTO[l.cancelamento]
            : null,
        ];
      case "enviando":
        return ["Enviando a nota ao emissor."];
      case "conferindo":
        return ["Conferindo com o emissor. Não peça outra nota: esta pode já ter saído."];
      case "na_fila":
        return [
          l.recusa === null
            ? "Sai sozinha. Em dia cheio pode demorar."
            : l.dinheiroVoltou
              ? textoDaDevolucao(l.dinheiro)
              : RECUSAS_DA_NOTA[l.recusa],
        ];
      case "cancelada":
        return ["A nota foi cancelada.", pedirDeNovo];
      case "recusada":
      case "falta_configurar":
      case "emissor_fora":
        return [l.motivo ? MOTIVOS_DA_NOTA[l.motivo] : "A nota não saiu.", pedirDeNovo];
      case null:
        return [
          l.soTeste ? "Só a nota de teste saiu, e ela não tem valor fiscal." : null,
          l.dinheiroVoltou || !podeEnviar || l.recusa
            ? pedirDeNovo
            : "Abra a comanda e peça a nota.",
        ];
    }
  })();
  if (l.canceladas.length > 0) textos.push(`Cancelada antes: nº ${l.canceladas.join(", nº ")}.`);
  return textos.filter((t) => t !== null);
}

/** Dá para marcar "Já resolvi fora do Brizu"? A nota que o emissor pode ter não deixa. O banco confere de novo. */
export const podeMarcar = (l: LinhaDoMes): boolean =>
  l.fora === null && l.estado !== "enviando" && l.estado !== "conferindo" && l.estado !== "emitida";
