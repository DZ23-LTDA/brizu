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

type Rotulos = {
  lista: string;
  aberto: string;
  fechado: string;
  /** "Abertura de Segunda", "Fechamento de Segunda" */
  inicio: string;
  fim: string;
  viraODia: string;
};

const DO_ESTABELECIMENTO: Rotulos = {
  lista: "Horário de funcionamento por dia",
  aberto: "Aberto",
  fechado: "Fechado",
  inicio: "Abertura",
  fim: "Fechamento",
  viraODia: AVISO_VIRA_O_DIA,
};

/**
 * O horário de funcionamento da semana (F20): UM componente para as telas de Funcionamento e de Configurações.
 * Sete linhas, de segunda a domingo: Aberto/Fechado, abertura, fechamento e (só quando a tela edita) o intervalo.
 * A regra do horário é a única de horario-valido.ts: abertura igual ao fechamento é erro (e uma linha antiga
 * assim, vinda do banco, aparece com o mesmo aviso: "Horário inválido: corrija"); fechar antes de abrir é o dia
 * seguinte e vale, com o aviso de que fecha depois da meia-noite. O horário próprio do profissional usa a mesma
 * lista, com os rótulos dele e as regras a mais em `erroDe` e `avisoDe`.
 */
export function HorarioDaSemana({
  dias,
  onMudar,
  comIntervalo = false,
  desabilitado = false,
  idBase = "horario",
  rotulos = DO_ESTABELECIMENTO,
  erroDe = erroDoDia,
  avisoDe,
}: {
  dias: readonly DiaEditavel[];
  onMudar: (weekday: number, novo: DiaEditavel) => void;
  comIntervalo?: boolean;
  desabilitado?: boolean;
  /** prefixo dos ids (duas listas na mesma tela não repetem id) */
  idBase?: string;
  rotulos?: Rotulos;
  /** o que impede o dia de ser salvo */
  erroDe?: (d: DiaEditavel) => string | null;
  /** o que é aceito, mas a pessoa precisa saber */
  avisoDe?: (d: DiaEditavel) => string | null;
}) {
  return (
    <ul className="divide-y rounded-lg border bg-card" aria-label={rotulos.lista}>
      {DIAS_DA_SEMANA.map(({ weekday, nome }) => {
        const d = dias.find((x) => x.weekday === weekday);
        if (!d) return null;
        const id = `${idBase}-${weekday}`;
        const erro = erroDe(d);
        const vira =
          !d.closed && !erro && viraODia({ closed: false, opens_at: d.open, closes_at: d.close });
        const aviso = d.closed || erro ? null : (avisoDe?.(d) ?? null);
        const campos = d.closed || desabilitado;
        const descrito = erro || vira || aviso ? `${id}-aviso` : undefined;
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
                  aria-label={`${nome}: ${rotulos.aberto.toLowerCase()}`}
                  onCheckedChange={(aberto) => onMudar(weekday, alternarDia(d, aberto))}
                />
                <span
                  className={`text-sm ${d.closed ? "text-muted-foreground" : "font-medium"}`}
                  aria-hidden="true"
                >
                  {d.closed ? rotulos.fechado : rotulos.aberto}
                </span>
              </div>
            </div>
            <div className="grid gap-2 sm:col-start-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id={`${id}-abre`}
                  type="time"
                  className="w-32"
                  aria-label={`${rotulos.inicio} de ${nome}`}
                  aria-invalid={erro ? true : undefined}
                  aria-describedby={descrito}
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
                  aria-label={`${rotulos.fim} de ${nome}`}
                  aria-invalid={erro ? true : undefined}
                  aria-describedby={descrito}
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
              ) : descrito ? (
                <p id={descrito} className="text-sm text-muted-foreground">
                  {[vira && rotulos.viraODia, aviso].filter(Boolean).join(" ")}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
