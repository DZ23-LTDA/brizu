import { HumanAlertCenter } from "@/components/human-alert-center";

/**
 * Lugar da central de alertas de atendimento humano no cabeçalho do painel.
 *
 * Sem loja resolvida (carregando, sem escolha ou sem loja) a central não monta e,
 * portanto, não consulta nada; no lugar fica um espaço do mesmo tamanho do botão
 * "Atendente". Sem ele, o botão entrava depois e refazia a quebra de linha da fileira
 * de ações (CLS em todas as telas do painel).
 */
export function CentralHumanaDoCabecalho({ shopId }: { shopId: string | null | undefined }) {
  if (shopId) return <HumanAlertCenter />;
  return (
    <span
      aria-hidden="true"
      data-testid="reserva-central-humana"
      className="inline-block h-8 w-[7.4rem] shrink-0 any-pointer-coarse:h-11"
    />
  );
}
