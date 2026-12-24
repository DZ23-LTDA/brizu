import { CartaoDeAtendimento, type AtendimentoDaLista } from "@/components/agenda/lista-do-dia";
import { FUSO_PLATAFORMA, diaNaLoja, hojeNaLoja, rotuloDia, somarDias } from "@/lib/shop-clock";

/**
 * A Semana no celular: lista agrupada por dia (domingo a sábado, no relógio da loja),
 * no lugar da grade de 7 colunas que pedia ~900 px de rolagem lateral. Cada dia tem o
 * título com a data e a contagem, e os atendimentos em cartões por horário.
 */
export function SemanaEmLista({
  atendimentos,
  semanaISO,
  profissionalId,
  fuso = FUSO_PLATAFORMA,
  onAbrir,
}: {
  atendimentos: AtendimentoDaLista[];
  /** o domingo da semana (data pura, relógio da loja) */
  semanaISO: string;
  profissionalId: string | null;
  /** o fuso da loja (shops.timezone): decide o "hoje" e em que dia cada atendimento cai */
  fuso?: string;
  onAbrir: (id: string) => void;
}) {
  const hoje = hojeNaLoja(new Date(), fuso);
  const dias = Array.from({ length: 7 }, (_, i) => somarDias(semanaISO, i));
  const filtrados = atendimentos.filter(
    (a) => !profissionalId || a.professional_id === profissionalId,
  );
  return (
    <div className="space-y-5">
      {dias.map((dia) => {
        const doDia = filtrados
          .filter((a) => diaNaLoja(a.starts_at, fuso) === dia)
          .sort((x, y) => x.starts_at.localeCompare(y.starts_at));
        const titulo = rotuloDia(dia, { weekday: "long", day: "2-digit", month: "short" });
        return (
          <section key={dia} aria-label={titulo} data-testid="semana-dia" data-dia={dia}>
            <h3 className="mb-2 flex items-baseline justify-between text-sm font-semibold">
              <span className="capitalize">
                {titulo}
                {dia === hoje ? " · hoje" : ""}
              </span>
              <span className="text-xs font-normal text-muted-foreground">
                {doDia.length === 0
                  ? "sem atendimentos"
                  : doDia.length === 1
                    ? "1 atendimento"
                    : `${doDia.length} atendimentos`}
              </span>
            </h3>
            {doDia.length > 0 && (
              <ul className="space-y-2">
                {doDia.map((a) => (
                  <li key={a.id}>
                    <CartaoDeAtendimento
                      a={a}
                      mostrarProfissional={!profissionalId}
                      fuso={fuso}
                      onAbrir={onAbrir}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
