/**
 * Regras puras dos feriados na agenda (sem rede nem banco; testáveis no cliente e no servidor).
 *
 * Feriado fechado = um bloqueio da LOJA INTEIRA em barber_schedule_blocks
 * (professional_id nulo) cobrindo o dia local da loja. Esse bloqueio já é
 * respeitado pelo motor de disponibilidade (availability.server.ts) e pelas
 * funções SQL de reserva (book_appointment_*, check_slot_conflict, ...). O campo reason
 * guarda a marca "feriado_nacional:AAAA-MM-DD" para achar/desfazer o bloqueio.
 */

const MARCA_FERIADO = "feriado_nacional:";

export function marcaFeriado(data: string): string {
  return `${MARCA_FERIADO}${data}`;
}

export function dataDaMarca(reason: string | null | undefined): string | null {
  return dataDaMarcaDe(MARCA_FERIADO, reason);
}

/** Feriado da cidade ou do estado fechado (migração 20261124002750). */
const MARCA_REGIONAL = "feriado_regional:";
/** Dia fechado à mão pela gestão ("Outro dia fechado"). */
const MARCA_DIA_FECHADO = "dia_fechado:";

export function marcaRegional(data: string): string {
  return `${MARCA_REGIONAL}${data}`;
}

export function marcaDiaFechado(data: string): string {
  return `${MARCA_DIA_FECHADO}${data}`;
}

export function dataDaMarcaRegional(reason: string | null | undefined): string | null {
  return dataDaMarcaDe(MARCA_REGIONAL, reason);
}

export function dataDaMarcaDiaFechado(reason: string | null | undefined): string | null {
  return dataDaMarcaDe(MARCA_DIA_FECHADO, reason);
}

/**
 * Data de qualquer dia em que a LOJA fecha (feriado nacional, feriado regional ou
 * "Outro dia fechado"): as três marcas de bloqueio da loja inteira da migração
 * 20261124002750. Nulo para qualquer outro bloqueio.
 */
export function dataDoDiaFechado(reason: string | null | undefined): string | null {
  return dataDaMarca(reason) ?? dataDaMarcaRegional(reason) ?? dataDaMarcaDiaFechado(reason);
}

function dataDaMarcaDe(prefixo: string, reason: string | null | undefined): string | null {
  if (!reason || !reason.startsWith(prefixo)) return null;
  const data = reason.slice(prefixo.length);
  return /^\d{4}-\d{2}-\d{2}$/.test(data) ? data : null;
}

/** Data de hoje (AAAA-MM-DD) no fuso da loja. */
export function hojeNoFuso(timeZone: string, agora: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(agora);
  const v = (t: string) => partes.find((p) => p.type === t)?.value ?? "";
  return `${v("year")}-${v("month")}-${v("day")}`;
}

export type FeriadoDaLoja = {
  data: string;
  nome: string;
  /** Dia já passou no fuso da loja (não dá mais para mudar). */
  passado: boolean;
  /** Dá para fechar/reabrir: futuro e confirmado também pelo banco. */
  podeFechar: boolean;
  /** A loja fecha neste feriado (há bloqueio do dia inteiro). */
  fechado: boolean;
  /** Agendamentos ativos já marcados neste dia (o fechamento não os cancela). */
  agendamentos: number;
};

export type RespostaFeriados = {
  ano: number;
  /** Anos que dá para escolher (atual e próximo, no fuso da loja). */
  anos: number[];
  /** A pessoa é da gestão da loja (dona, admin, gerente) e pode fechar e reabrir. */
  podeEditar: boolean;
  /** false = BrasilAPI fora do ar e sem cache; a tela avisa e não oferece ações. */
  disponivel: boolean;
  feriados: FeriadoDaLoja[];
};

const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "sex, 25 de dez" — a partir da data civil, sem depender de fuso. */
export function rotuloData(data: string): string {
  const [a, m, d] = data.split("-").map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  return `${DIAS[dia]}, ${d} de ${MESES[m - 1]}`;
}

/** Feriado estadual ou municipal (conjunto aberto feriados-brasil) com a situação da loja. */
export type FeriadoRegionalDaLoja = FeriadoDaLoja & { tipo: "estadual" | "municipal" };

/** Dia fechado à mão pela gestão, com o nome que ela deu. */
export type DiaFechadoDaLoja = {
  data: string;
  nome: string;
  passado: boolean;
  agendamentos: number;
};

export type RespostaFeriadosRegionais = {
  ano: number;
  anos: number[];
  podeEditar: boolean;
  /** Município da loja na lista do IBGE; nulo = a dona ainda não escolheu. */
  municipio: { codigo: number; nome: string; uf: string } | null;
  /** O ano já foi importado da fonte (sem carga, só "Outro dia fechado"). */
  carregado: boolean;
  feriados: FeriadoRegionalDaLoja[];
  /**
   * Feriados regionais fechados que não estão mais na lista da loja (o município
   * mudou ou a fonte corrigiu a data): continuam bloqueando e só dá para reabrir.
   */
  foraDaLista: DiaFechadoDaLoja[];
  diasFechados: DiaFechadoDaLoja[];
};

type RegionalLido = { data: string; nome: string; tipo: string };

/**
 * Um dia, uma linha: estadual e municipal na mesma data fecham o mesmo bloqueio
 * (feriado_regional:AAAA-MM-DD), então os nomes se juntam e vale "estadual".
 */
export function juntarRegionaisPorData(
  linhas: RegionalLido[],
): Array<{ data: string; nome: string; tipo: "estadual" | "municipal" }> {
  const porData = new Map<string, { data: string; nome: string; tipo: "estadual" | "municipal" }>();
  for (const f of linhas) {
    const dia = String(f.data).slice(0, 10);
    const tipo = f.tipo === "estadual" ? "estadual" : "municipal";
    const ja = porData.get(dia);
    if (!ja) porData.set(dia, { data: dia, nome: f.nome, tipo });
    else {
      if (!ja.nome.split(" / ").includes(f.nome)) ja.nome = `${ja.nome} / ${f.nome}`;
      if (tipo === "estadual") ja.tipo = "estadual";
    }
  }
  return [...porData.values()].sort((a, b) => a.data.localeCompare(b.data));
}
