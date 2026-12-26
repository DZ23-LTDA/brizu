import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  alternarDia,
  DIAS_DA_SEMANA,
  erroDoDia,
  type DiaEditavel,
} from "@/lib/agenda/expediente/expediente-da-semana";
import { AVISO_VIRA_O_DIA, viraODia } from "@/lib/agenda/expediente/horario-valido";

/**
 * O horário de funcionamento da semana (F20): UM componente para as telas de Funcionamento e de Configurações.
 * Sete linhas, de segunda a domingo: Aberto/Fechado, abertura, fechamento e (só quando a tela edita) o intervalo.
 * A regra do horário é a única de horario-valido.ts: abertura igual ao fechamento é erro (e uma linha antiga
 * assim, vinda do banco, aparece com o mesmo aviso: "Horário inválido: corrija"); fechar antes de abrir é o dia
 * seguinte e vale, com o aviso de que fecha depois da meia-noite.
 */
export function HorarioDaSemana({
  dias,
  onMudar,
  comIntervalo = false,
  desabilitado = false,
  idBase = "horario",
}: {
  dias: readonly DiaEditavel[];
  onMudar: (weekday: number, novo: DiaEditavel) => void;
  comIntervalo?: boolean;
  desabilitado?: boolean;
  /** prefixo dos ids (duas listas na mesma tela não repetem id) */
  idBase?: string;
}) {
  return (
    <ul
      className="divide-y rounded-lg border bg-card"
      aria-label="Horário de funcionamento por dia"
    >
      {DIAS_DA_SEMANA.map(({ weekday, nome }) => {
        const d = dias.find((x) => x.weekday === weekday);
        if (!d) return null;
        const id = `${idBase}-${weekday}`;
        const erro = erroDoDia(d);
        const vira =
          !d.closed && !erro && viraODia({ closed: false, opens_at: d.open, closes_at: d.close });
        const campos = d.closed || desabilitado;
        return (
          <li key={weekday} className="grid gap-3 p-4 sm:grid-cols-[8rem_auto_1fr] sm:items-start">
            <div className="flex items-center gap-3 sm:contents">
              <Label
                htmlFor={`${id}-aberto`}
                className={`w-24 text-base sm:w-auto sm:pt-2 ${d.closed ? "font-medium text-muted-foreground" : "font-semibold"}`}
              >
                {nome}
              </Label>
              <div className="flex items-center gap-2 sm:pt-1.5">
                <Switch
                  id={`${id}-aberto`}
                  checked={!d.closed}
                  disabled={desabilitado}
                  aria-label={`${nome}: aberto`}
                  onCheckedChange={(aberto) => onMudar(weekday, alternarDia(d, aberto))}
                />
                <span
                  className={`text-sm ${d.closed ? "text-muted-foreground" : "font-medium"}`}
                  aria-hidden="true"
                >
                  {d.closed ? "Fechado" : "Aberto"}
                </span>
              </div>
            </div>
            <div className="grid gap-2 sm:col-start-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id={`${id}-abre`}
                  type="time"
                  className="w-32"
                  aria-label={`Abertura de ${nome}`}
                  aria-invalid={erro ? true : undefined}
                  aria-describedby={erro || vira ? `${id}-aviso` : undefined}
                  value={d.open}
                  disabled={campos}
                  onChange={(e) => onMudar(weekday, { ...d, open: e.target.value })}
                />
                <span className="text-muted-foreground" aria-hidden="true">
                  às
                </span>
                <Input
                  id={`${id}-fecha`}
                  type="time"
                  className="w-32"
                  aria-label={`Fechamento de ${nome}`}
                  aria-invalid={erro ? true : undefined}
                  aria-describedby={erro || vira ? `${id}-aviso` : undefined}
                  value={d.close}
                  disabled={campos}
                  onChange={(e) => onMudar(weekday, { ...d, close: e.target.value })}
                />
              </div>
              {comIntervalo && !d.closed && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-full text-sm text-muted-foreground sm:w-auto">Intervalo</span>
                  <Input
                    id={`${id}-pausa-inicio`}
                    type="time"
                    className="w-32"
                    aria-label={`Início do intervalo de ${nome}`}
                    value={d.breakStart}
                    disabled={desabilitado}
                    onChange={(e) => onMudar(weekday, { ...d, breakStart: e.target.value })}
                  />
                  <span className="text-muted-foreground" aria-hidden="true">
                    às
                  </span>
                  <Input
                    id={`${id}-pausa-fim`}
                    type="time"
                    className="w-32"
                    aria-label={`Fim do intervalo de ${nome}`}
                    value={d.breakEnd}
                    disabled={desabilitado}
                    onChange={(e) => onMudar(weekday, { ...d, breakEnd: e.target.value })}
                  />
                </div>
              )}
              {erro ? (
                <p
                  id={`${id}-aviso`}
                  role="alert"
                  className="text-sm font-medium text-status-faltou-fg"
                >
                  {erro}
                </p>
              ) : vira ? (
                <p id={`${id}-aviso`} className="text-sm text-muted-foreground">
                  {AVISO_VIRA_O_DIA}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
