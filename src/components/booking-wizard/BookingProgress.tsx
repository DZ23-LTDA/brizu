import { format } from "date-fns";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/format";
import { Service, Professional } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";
import { Step } from "./types";

export function BookingProgress({
  step,
  service,
  professional,
  date,
  slot,
}: {
  step: Step;
  service: Service | null;
  professional: Professional | null;
  date: Date | null;
  slot: Slot | null;
}) {
  // data e horário são uma tela só (G6, Parte C c): a etapa interna 4 não aparece
  const items: [string, number][] = [
    ["Serviço", 1],
    ["Profissional", 2],
    ["Data e horário", 3],
    ["Confirmação", 5],
  ];
  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap gap-1 pb-1">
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
      <Card className="grid gap-2 p-3 text-xs text-muted-foreground sm:grid-cols-2">
        <ItemResumo
          rotulo="Serviço"
          valor={service?.name ?? null}
          vazio={step === 1 ? "escolha abaixo" : "ainda não escolhido"}
        />
        <ItemResumo
          rotulo="Profissional"
          // "Sem preferência" deixa o profissional em branco de propósito depois da etapa 2
          valor={professional?.name ?? (step > 2 ? "Qualquer profissional" : null)}
          vazio={step === 2 ? "escolha abaixo" : "ainda não escolhido"}
        />
        <ItemResumo
          rotulo="Data"
          valor={date ? format(date, "dd/MM/yyyy") : null}
          vazio={step === 3 ? "escolha abaixo" : "ainda não escolhida"}
        />
        <ItemResumo
          rotulo="Horário"
          valor={slot?.label ?? null}
          vazio={step === 3 && date ? "escolha abaixo" : "ainda não escolhido"}
        />
        <ItemResumo
          rotulo="Valor"
          valor={service ? formatMoney(service.price) : null}
          vazio="depende do serviço"
        />
      </Card>
    </div>
  );
}

function ItemResumo({
  rotulo,
  valor,
  vazio,
}: {
  rotulo: string;
  valor: string | null;
  vazio: string;
}) {
  return (
    <span>
      {valor ? "✓ " : ""}
      {rotulo}:{" "}
      {valor ? <strong className="text-foreground">{valor}</strong> : <span>{vazio}</span>}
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
