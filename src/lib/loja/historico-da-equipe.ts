import { z } from "zod";
import { ROLE_LABEL } from "@/hooks/use-contexts";
import { SEM_AUTOR } from "@/lib/plataforma/acoes-da-auditoria";

/** O histórico da equipe como o banco devolve (`brizu_historico_da_equipe`, 20261124003523), e as frases da tela. */
const pessoa = z.discriminatedUnion("quem", [
  z.object({ quem: z.literal("pessoa"), nome: z.string().min(1) }),
  z.object({ quem: z.enum(["sem_nome", "conta_excluida", "brizu"]) }),
]);
type Pessoa = z.infer<typeof pessoa>;

const autor = z.union([pessoa, z.object({ quem: z.enum(["propria", "sem_autor", "exclusao"]) })]);

const comum = {
  id: z.string().uuid(),
  quando: z.string().datetime({ offset: true }),
  pessoa,
  por: autor,
};
const item = z.discriminatedUnion("acao", [
  z.object({ ...comum, acao: z.literal("entrou"), para: z.string() }),
  z.object({ ...comum, acao: z.literal("saiu"), de: z.string() }),
  z.object({ ...comum, acao: z.literal("papel_mudou"), de: z.string(), para: z.string() }),
  z.object({ ...comum, acao: z.literal("posse_passou"), dona_anterior: pessoa }),
]);
export type MudancaNaEquipe = z.infer<typeof item>;

/** A hora vai e volta como texto: o banco guarda microssegundos, e um Date os perderia. */
export const cursorDoHistorico = z.object({
  antes_de: z.string().datetime({ offset: true }),
  antes_do_id: z.string().uuid(),
});
export type CursorDoHistorico = z.infer<typeof cursorDoHistorico>;

export const paginaDoHistorico = z.object({
  /** null: não dá para saber desde quando as mudanças são registradas */
  comecou_em: z.string().datetime({ offset: true }).nullable(),
  itens: z.array(item),
  proximo: cursorDoHistorico.nullable(),
});
export type PaginaDoHistorico = z.infer<typeof paginaDoHistorico>;

const GENERICOS = {
  sem_nome: "pessoa sem nome cadastrado",
  conta_excluida: "pessoa com conta excluída",
};
const papel = (p: string) => ROLE_LABEL[p] ?? p;

function nomear(p: Pessoa, comeco: boolean): string {
  if (p.quem === "pessoa") return p.nome;
  if (p.quem === "brizu") return "Brizu";
  const texto = GENERICOS[p.quem];
  return comeco ? texto[0]!.toUpperCase() + texto.slice(1) : texto;
}

export function fraseDaMudanca(m: MudancaNaEquipe): string {
  const quem = nomear(m.pessoa, true);
  switch (m.acao) {
    case "entrou":
      return `${quem} entrou como ${papel(m.para)}`;
    case "saiu":
      return `${quem} saiu (era ${papel(m.de)})`;
    case "papel_mudou":
      return `${quem} passou de ${papel(m.de)} para ${papel(m.para)}`;
    case "posse_passou":
      return `A posse passou ${m.dona_anterior.quem === "brizu" ? "do" : "de"} ${nomear(m.dona_anterior, false)} para ${nomear(m.pessoa, false)}`;
  }
}

export function quemFez({ por }: MudancaNaEquipe): string {
  switch (por.quem) {
    case "propria":
      return "Pela própria pessoa";
    case "sem_autor":
      return SEM_AUTOR;
    case "exclusao":
      return "A conta foi excluída";
    case "brizu":
      return "Pelo Brizu";
    case "conta_excluida":
      return "Por alguém com a conta excluída";
    case "sem_nome":
      return "Por alguém sem nome cadastrado";
    case "pessoa":
      return `Por ${por.nome}`;
  }
}
