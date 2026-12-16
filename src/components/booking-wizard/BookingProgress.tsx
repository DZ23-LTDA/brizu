import { format } from "date-fns";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/format";
import { Service, Professional } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";
import { Step } from "./types";
import { posicoes, type CampoDoResumo } from "./passos";

export function BookingProgress({
  step,
  service,
  professional,
  date,
  slot,
  trocas = {},
  bloqueado = false,
  profissionalPrimeiro = false,
}: {
  /** A loja pede o profissional antes do serviço: chips e resumo seguem a ordem. */
  profissionalPrimeiro?: boolean;
  step: Step;
  service: Service | null;
  professional: Professional | null;
  date: Date | null;
  slot: Slot | null;
  /** Campos com "Trocar"; sem entrada, o campo não tem atalho. */
  trocas?: Partial<Record<CampoDoResumo, () => void>>;
  /** Envio em curso: os atalhos esperam a resposta (TEC-23). */
  bloqueado?: boolean;
}) {
  // data e horário são uma tela só (G6, Parte C c): a etapa interna 4 não aparece
  const posicao = posicoes(profissionalPrimeiro);
  const primeiros: [string, number][] = [
    ["Serviço", posicao.servico],
    ["Profissional", posicao.profissional],
  ];
  const items: [string, number][] = [
    ...primeiros.sort((a, b) => a[1] - b[1]),
    ["Data e horário", 3],
    ["Confirmação", 5],
  ];
  const resumoDoServico = (
    <ItemResumo
      rotulo="Serviço"
      onTrocar={trocas.servico}
      bloqueado={bloqueado}
      valor={service?.name ?? null}
      vazio={step === posicao.servico ? "escolha abaixo" : "ainda não escolhido"}
    />
  );
  const resumoDoProfissional = (
    <ItemResumo
      rotulo="Profissional"
      onTrocar={trocas.profissional}
      bloqueado={bloqueado}
      // "Sem preferência" deixa o profissional em branco de propósito depois da etapa 2
      valor={professional?.name ?? (step > posicao.profissional ? "Qualquer profissional" : null)}
      vazio={step === posicao.profissional ? "escolha abaixo" : "ainda não escolhido"}
    />
  );
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-1 pb-1">
        {items.map(([item, etapa]) => {
          const active =
            step === etapa || (etapa === 3 && step === 4) || (etapa === 5 && step === 6);
          const done = step > etapa && !active;
          return (
            <div
              key={item}
              className={[
                "min-w-fit rounded-md border px-3 py-1.5 text-xs font-medium",
                active || done
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground",
              ].join(" ")}
            >
              {done ? "✓ " : ""}
              {item}
            </div>
          );
        })}
      </div>
      {/* campo vazio aparece sem ✓ e por extenso; o ✓ só quando preenchido (proposta Hallmark, item 6) */}
      {/* fica no topo enquanto a pessoa rola: fora do bloco dos chips, para o
          "sticky" valer pela página da etapa; sem mudar o que já ocupava */}
      <Card className="sticky top-0 z-10 mb-5 grid grid-cols-2 gap-x-3 gap-y-2 p-3 text-xs text-muted-foreground">
        {profissionalPrimeiro ? (
          <>
            {resumoDoProfissional}
            {resumoDoServico}
          </>
        ) : (
          <>
            {resumoDoServico}
            {resumoDoProfissional}
          </>
        )}
        <ItemResumo
          rotulo="Data"
          onTrocar={trocas.data}
          bloqueado={bloqueado}
          valor={date ? format(date, "dd/MM/yyyy") : null}
          vazio={step === 3 ? "escolha abaixo" : "ainda não escolhida"}
        />
        <ItemResumo
          rotulo="Horário"
          onTrocar={trocas.horario}
          bloqueado={bloqueado}
          valor={slot?.label ?? null}
          vazio={step === 3 && date ? "escolha abaixo" : "ainda não escolhido"}
        />
        <ItemResumo
          rotulo="Valor"
          valor={service ? formatMoney(service.price) : null}
          vazio="depende do serviço"
        />
      </Card>
    </>
  );
}

function ItemResumo({
  rotulo,
  valor,
  vazio,
  onTrocar,
  bloqueado,
}: {
  rotulo: string;
  valor: string | null;
  vazio: string;
  onTrocar?: () => void;
  bloqueado?: boolean;
}) {
  return (
    <span>
      {valor ? "✓ " : ""}
      {rotulo}:{" "}
      {valor ? <strong className="text-foreground">{valor}</strong> : <span>{vazio}</span>}
      {valor && onTrocar && (
        <button
          type="button"
          onClick={onTrocar}
          disabled={bloqueado}
          aria-label={`Trocar ${rotulo.toLowerCase()}`}
          // área de toque maior que o texto, sem aumentar o cartão
          className="relative ml-1 underline underline-offset-2 text-primary after:absolute after:-inset-x-2 after:-inset-y-1 disabled:opacity-50"
        >
          Trocar
        </button>
      )}
    </span>
  );
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}
