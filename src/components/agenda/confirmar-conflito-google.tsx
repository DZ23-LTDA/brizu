import { Suspense, lazy, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { MENSAGEM_CONFLITO_GOOGLE, MENSAGEM_FORA_DO_EXPEDIENTE } from "@/lib/agenda-acoes";
import { temDiaAberto } from "@/lib/agenda/expediente/expediente-da-loja";

// o caminho por papel só carrega (e só lê os papéis da conta) quando a loja está
// sem horário: o resto da agenda não depende disso. Se o pedaço não carregar (rede
// ruim, deploy trocado), o aviso segue sem o caminho: a confirmação nunca quebra.
const CaminhoDoHorario = lazy(() =>
  import("@/components/agenda/caminho-do-horario").catch(() => ({ default: () => null })),
);

/** Por que o banco pediu a confirmação da equipe. */
export type MotivoDoAviso = "google" | "expediente" | "intervalo";

const MESMO_ASSIM = {
  marcar: "Marcar mesmo assim",
  mover: "Mover mesmo assim",
  trocar: "Trocar mesmo assim",
};

const DETALHE: Record<MotivoDoAviso, string> = {
  google: `${MENSAGEM_CONFLITO_GOOGLE} Confira com o profissional antes: o compromisso do Google continua lá.`,
  expediente: `${MENSAGEM_FORA_DO_EXPEDIENTE} Confirme só se for um encaixe combinado com o profissional.`,
  intervalo: "Este pacote pede um intervalo entre sessões. Confirme só se for o combinado.",
};

/**
 * Aviso da agenda que só a equipe confirma: conflito com a agenda do Google do
 * profissional (decisão E1, migração 20261124002320) ou horário fora do expediente
 * da loja (decisão E2, migração 20261124002370). O banco recusa com o código do
 * motivo quando a equipe ainda não confirmou; aqui ela decide marcar (ou mover) mesmo
 * assim. O mesmo vale para o intervalo entre sessões do pacote (20261124003702). A Sofia
 * nunca passa por esta tela. Fora do expediente numa loja sem nenhum
 * dia aberto, o aviso explica que falta cadastrar o horário e leva até lá.
 */
export function ConfirmarConflitoGoogle({
  aberto,
  acao,
  motivo = "google",
  lojaId,
  detalhe,
  onCancelar,
  onConfirmar,
}: {
  aberto: boolean;
  /** "marcar" no agendamento rápido, "mover" no arrastar da agenda, "trocar" na troca de serviço. */
  acao: keyof typeof MESMO_ASSIM;
  motivo?: MotivoDoAviso;
  /** loja do pedido: com ela, o aviso do expediente confere se há horário cadastrado */
  lojaId?: string;
  /** texto com os dados do pedido, no lugar do genérico do motivo */
  detalhe?: string;
  onCancelar: () => void;
  onConfirmar: () => void;
}) {
  // o botão de confirmar do Radix também FECHA o diálogo: esse fechamento não é um
  // cancelamento (senão a grade recarregava junto com o movimento confirmado)
  const confirmouRef = useRef(false);
  // cada abertura começa sem confirmação: o mesmo diálogo reabre em sequência
  // (fora do expediente e depois o Google) e um "Voltar" nunca pode ser engolido
  useEffect(() => {
    if (aberto) confirmouRef.current = false;
  }, [aberto]);
  // cada abertura monta um diálogo novo: reaberto no meio da animação de saída, o
  // Radix remontava só o overlay (que sai antes) e ele ia para o fim do body, POR
  // CIMA do conteúdo reaproveitado, e o aviso não recebia mais clique
  const [aberturas, setAberturas] = useState({ aberto, n: 0 });
  if (aberturas.aberto !== aberto) {
    setAberturas({ aberto, n: aberto ? aberturas.n + 1 : aberturas.n });
  }

  // loja que, na leitura DESTA abertura, não tinha nenhum dia aberto (a chave é a
  // loja: a leitura de outra loja nunca vale para esta)
  const [lojaSemHorario, setLojaSemHorario] = useState<string | null>(null);
  useEffect(() => {
    // cada abertura (ou troca de loja/motivo) esquece a leitura anterior: até a
    // nova chegar, e se ela falhar, vale o aviso genérico
    setLojaSemHorario(null);
    if (!aberto || motivo !== "expediente" || !lojaId) return;
    let vivo = true;
    try {
      void supabase
        .from("business_hours")
        .select("closed, opens_at, closes_at")
        .eq("shop_id", lojaId)
        .then(
          ({ data, error }) => {
            // erro de leitura: fica o aviso genérico (a confirmação continua valendo)
            if (!vivo || error || !data) return;
            setLojaSemHorario(temDiaAberto(data) ? null : lojaId);
          },
          () => {},
        );
    } catch {
      // sem leitura possível: o aviso genérico basta
    }
    return () => {
      vivo = false;
    };
  }, [aberto, motivo, lojaId]);
  const semHorario = motivo === "expediente" && !!lojaId && lojaSemHorario === lojaId;

  return (
    <AlertDialog
      key={aberturas.n}
      open={aberto}
      onOpenChange={(abrir) => {
        if (abrir) return;
        if (confirmouRef.current) {
          confirmouRef.current = false;
          return;
        }
        onCancelar();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{MESMO_ASSIM[acao]}?</AlertDialogTitle>
          <AlertDialogDescription>
            {semHorario && lojaId ? (
              <>
                Seu estabelecimento ainda não tem horário de funcionamento cadastrado. Até
                cadastrar, todo horário conta como fora do expediente e a Sofia não marca nada.{" "}
                {/* o caminho certo para cada papel: quem abre Configurações recebe o
                    link; os demais (ex.: recepção), quem procurar */}
                <Suspense fallback={null}>
                  <CaminhoDoHorario lojaId={lojaId} />
                </Suspense>
              </>
            ) : (
              (detalhe ?? DETALHE[motivo])
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              confirmouRef.current = true;
              onConfirmar();
            }}
          >
            {MESMO_ASSIM[acao]}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
