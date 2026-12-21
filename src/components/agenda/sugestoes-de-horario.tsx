import { Button } from "@/components/ui/button";

export type EstadoDasSugestoes =
  | { estado: "lendo" }
  | { estado: "ok"; horarios: string[] }
  | { estado: "vazio" }
  | { estado: "erro" };

/**
 * Horários livres perto do pedido, dentro do diálogo de novo agendamento (A5). Os botões só trocam o
 * horário: quem grava continua sendo o botão Salvar, e o banco confere o horário de novo.
 */
export function SugestoesDeHorario({
  sugestoes,
  onEscolher,
}: {
  sugestoes: EstadoDasSugestoes;
  onEscolher: (horario: string) => void;
}) {
  return (
    <div
      data-testid="sugestoes-de-horario"
      role="group"
      aria-label="Horários livres perto do pedido"
      className="grid gap-2 rounded-md border border-border bg-muted/30 p-3 text-sm"
    >
      <p role="status" aria-live="polite" className="font-medium">
        {sugestoes.estado === "lendo" && "Esse horário está ocupado. Procurando horários livres…"}
        {sugestoes.estado === "ok" && "Esse horário está ocupado. Livres perto dele:"}
        {sugestoes.estado === "vazio" &&
          "Esse horário está ocupado e não há outro horário livre neste dia para este profissional e serviço."}
        {sugestoes.estado === "erro" &&
          "Esse horário está ocupado. Não foi possível buscar horários livres agora; escolha outro horário."}
      </p>
      {sugestoes.estado === "ok" ? (
        <div className="flex flex-wrap gap-2">
          {sugestoes.horarios.map((h) => (
            <Button
              key={h}
              type="button"
              variant="outline"
              size="sm"
              className="min-w-16 any-pointer-coarse:min-h-11"
              onClick={() => onEscolher(h)}
            >
              {h}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
