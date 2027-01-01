/** Datas dos pedidos LGPD na tela: dd/mm/aaaa no fuso de Brasília. */
const FORMATO = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "America/Sao_Paulo",
});

export function dataCurta(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : FORMATO.format(d);
}

const DIA_ISO = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "America/Sao_Paulo",
});

export const PRIMEIRO_ANIVERSARIO = "1900-01-01";
export const ultimoAniversario = () => DIA_ISO.format(new Date());
/** A mesma faixa que o banco aceita: fora dela o pedido seria criado sem o valor. */
export const aniversarioPossivel = (data: string) =>
  data >= PRIMEIRO_ANIVERSARIO && data <= ultimoAniversario();
