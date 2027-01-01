import { format } from "date-fns";
import { Card } from "@/components/ui/card";
import type { ServicoComValor } from "@/lib/agenda/precos-publicos";
import { outroRelogio } from "@/lib/cliente/fuso-da-loja";
import { Professional } from "@/integrations/supabase/types-helpers";
import { Slot } from "@/lib/slots";
import { Step } from "./types";
import { ID_DO_RESUMO, posicoes, type CampoDoResumo } from "./passos";

export function BookingProgress({
  step,
  service,
  professional,
  date,
  slot,
  fuso,
  trocas = {},
  bloqueado = false,
  profissionalPrimeiro = false,
}: {
  /** A loja pede o profissional antes do serviço: o resumo segue a ordem. */
  profissionalPrimeiro?: boolean;
  step: Step;
  service: ServicoComValor | null;
  professional: Professional | null;
  date: Date | null;
  slot: Slot | null;
  /** shops.timezone: diz a hora do aparelho a quem está em outro relógio */
  fuso: string;
  /** Campos com "Trocar"; sem entrada, o campo não tem atalho. */
  trocas?: Partial<Record<CampoDoResumo, () => void>>;
  /** Envio em curso: os atalhos esperam a resposta (TEC-23). */
  bloqueado?: boolean;
}) {
  // No primeiro passo, sem nada escolhido, o resumo seria cinco linhas de "ainda não escolhido"
  // acima do título: a primeira coisa lida não informava nada. Ele aparece com a primeira escolha
  // (ou já no passo 1, quando o link trouxe o serviço ou o profissional).
  if (step === 1 && !service && !professional && !date && !slot) return null;
  const outro = slot && outroRelogio(slot.start, fuso);
  const posicao = posicoes(profissionalPrimeiro);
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
    // campo vazio aparece sem ✓ e por extenso; o ✓ só quando preenchido (proposta Hallmark, item 6).
    // O cartão fica no topo enquanto a pessoa rola a etapa; o número do passo está no cabeçalho.
    <Card
      id={ID_DO_RESUMO}
      role="region"
      aria-label="Resumo do agendamento"
      // nos dados não fica preso ao topo: com o teclado aberto cobriria o campo
      className={`${step === 6 ? "" : "sticky top-0 z-10 [@media(max-height:500px)]:static "}mb-5 grid grid-cols-2 gap-x-3 gap-y-2 p-3 text-xs text-muted-foreground`}
    >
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
        valor={slot && (outro ? `${slot.label} (${outro.noAparelho} no seu aparelho)` : slot.label)}
        vazio={step === 3 && date ? "escolha abaixo" : "ainda não escolhido"}
      />
      <ItemResumo rotulo="Valor" valor={service?.precoEmTexto ?? null} vazio="depende do serviço" />
    </Card>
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
          // mouse: área um pouco maior que o texto; dedo: caixa de 44 px, sem sobrepor as vizinhas
          className="relative ml-1 underline underline-offset-2 text-primary after:absolute after:-inset-x-2 after:-inset-y-1 disabled:opacity-50 any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11 any-pointer-coarse:items-center any-pointer-coarse:justify-center any-pointer-coarse:after:hidden"
        >
          Trocar
        </button>
      )}
    </span>
  );
}

/**
 * Uma parte por passo; o texto "Passo X de N" ao lado é quem informa. O trilho
 * das partes que faltam usa o token do contorno de campo (--input), que tem 3:1
 * contra o fundo e o cartão nos dois temas (PH-13; bg-muted sumia no escuro).
 */
export function BarraDePassos({ atual, total }: { atual: number; total: number }) {
  return (
    <div aria-hidden="true" className="mt-1.5 flex gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={`h-1 flex-1 rounded-full ${i < atual ? "bg-primary" : "bg-input"}`}
        />
      ))}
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
