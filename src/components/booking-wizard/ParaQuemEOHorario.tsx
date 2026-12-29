/**
 * R61, fatia 2: no passo dos dados, "Para mim" ou "Para outra pessoa". Para outra
 * pessoa, pede só o primeiro nome ou apelido de quem será atendido; o horário fica
 * na ficha e no telefone de quem agenda, que recebe os avisos. Com o nome
 * preenchido, aparece a declaração do responsável (DECLARACAO_DO_RESPONSAVEL):
 * caixa desmarcada e obrigatória, ou só o aviso, conforme a configuração.
 */
import type { FieldErrors, UseFormRegister } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { APELIDO_MAXIMO } from "@/lib/comum/apelido";
import type { BookingClientInput } from "@/lib/comum/validation";
import {
  ORIENTACAO_DO_ATENDIDO,
  type DeclaracaoDoResponsavel,
} from "@/lib/atendimento/declaracao-do-responsavel";

const OPCOES = [
  { valor: false, rotulo: "Para mim" },
  { valor: true, rotulo: "Para outra pessoa" },
] as const;

export function ParaQuemEOHorario({
  paraOutraPessoa,
  aoEscolher,
  register,
  errors,
  declaracao,
  atendidoPreenchido,
}: {
  /** null: nenhuma escolhida ainda (novo agendamento depois de uma reserva, D1) */
  paraOutraPessoa: boolean | null;
  aoEscolher: (paraOutra: boolean) => void;
  register: UseFormRegister<BookingClientInput>;
  errors: FieldErrors<BookingClientInput>;
  declaracao: DeclaracaoDoResponsavel | null;
  /** O nome de quem será atendido tem conteúdo: só então a declaração aparece. */
  atendidoPreenchido: boolean;
}) {
  const mostraDeclaracao = declaracao !== null && atendidoPreenchido;
  const descricao = [
    "atendido-orientacao",
    mostraDeclaracao ? "atendido-declaracao" : null,
    errors.atendidoNome ? "atendido-erro" : null,
  ]
    .filter(Boolean)
    .join(" ");
  const erroParaQuem = errors.paraOutraPessoa?.message;
  return (
    <fieldset
      className="grid gap-2"
      aria-invalid={erroParaQuem ? true : undefined}
      aria-describedby={erroParaQuem ? "para-quem-erro" : undefined}
    >
      <legend className="mb-1 text-sm font-medium">Para quem é o horário?</legend>
      <div className="grid grid-cols-2 gap-2">
        {OPCOES.map((opcao) => {
          const id = opcao.valor ? "para-outra-pessoa" : "para-mim";
          return (
            <label
              key={id}
              htmlFor={id}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
            >
              <input
                id={id}
                type="radio"
                name="para-quem"
                checked={paraOutraPessoa === opcao.valor}
                onChange={() => aoEscolher(opcao.valor)}
                className="h-4 w-4 accent-primary"
              />
              {opcao.rotulo}
            </label>
          );
        })}
      </div>
      {erroParaQuem && (
        <p id="para-quem-erro" role="alert" className="text-xs text-destructive">
          {erroParaQuem}
        </p>
      )}
      {paraOutraPessoa ? (
        <div className="grid gap-1.5" data-testid="campo-do-atendido">
          <Label htmlFor="atendido-nome">Nome de quem será atendido</Label>
          <Input
            id="atendido-nome"
            {...register("atendidoNome")}
            autoComplete="off"
            autoCapitalize="words"
            maxLength={APELIDO_MAXIMO + 20}
            placeholder="Ex.: Pedro"
            aria-invalid={errors.atendidoNome ? true : undefined}
            aria-describedby={descricao}
          />
          <p id="atendido-orientacao" className="text-xs text-muted-foreground">
            {ORIENTACAO_DO_ATENDIDO}
          </p>
          {errors.atendidoNome && (
            <p id="atendido-erro" className="text-xs text-destructive">
              {errors.atendidoNome.message}
            </p>
          )}
          {mostraDeclaracao ? (
            <div
              id="atendido-declaracao"
              className="rounded-md border border-primary/40 bg-primary/5 text-xs"
            >
              {declaracao.exigeConfirmacao ? (
                <label
                  htmlFor="declaracao-aceita"
                  className="flex min-h-11 cursor-pointer items-start gap-2 p-3"
                >
                  <input
                    id="declaracao-aceita"
                    type="checkbox"
                    {...register("declaracaoAceita")}
                    aria-invalid={errors.declaracaoAceita ? true : undefined}
                    aria-describedby={errors.declaracaoAceita ? "declaracao-erro" : undefined}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  />
                  <span>{declaracao.texto}</span>
                </label>
              ) : (
                <p className="p-3">{declaracao.texto}</p>
              )}
              {errors.declaracaoAceita && (
                <p id="declaracao-erro" className="px-3 pb-3 text-destructive">
                  {errors.declaracaoAceita.message}
                </p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
