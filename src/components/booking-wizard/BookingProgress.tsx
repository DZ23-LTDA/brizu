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
  const items = ["Serviço", "Profissional", "Data", "Horário", "Resumo", "Confirmação"];
  return (
    <div className="mb-5 space-y-3">
      <div className="flex gap-1 overflow-x-auto pb-1">
        {items.map((item, index) => {
          const active = step === index + 1;
          const done = step > index + 1;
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
      <Card className="grid gap-2 p-3 text-xs text-muted-foreground sm:grid-cols-2">
        <span>
          ✓ Serviço: <strong className="text-foreground">{service?.name ?? "—"}</strong>
        </span>
        <span>
          ✓ Profissional: <strong className="text-foreground">{professional?.name ?? "—"}</strong>
        </span>
        <span>
          ✓ Data:{" "}
          <strong className="text-foreground">{date ? format(date, "dd/MM/yyyy") : "—"}</strong>
        </span>
        <span>
          ✓ Horário: <strong className="text-foreground">{slot?.label ?? "—"}</strong>
        </span>
        <span>
          ✓ Valor:{" "}
          <strong className="text-foreground">{service ? formatMoney(service.price) : "—"}</strong>
        </span>
      </Card>
    </div>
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
