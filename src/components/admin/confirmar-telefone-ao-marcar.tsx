/**
 * "Confirmar o telefone de quem marca sem conta" (3448). Dona, sócia e administração ligam; a gerência vê. Grava na hora.
 */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { confirmacaoDoNumero } from "@/lib/atendimento/prova-do-numero.functions";

const codigoDe = (erro: unknown) => (erro as { message?: string } | null)?.message;

export function ConfirmarTelefoneAoMarcar({ shopId }: { shopId: string }) {
  const cliente = useQueryClient();
  const chave = ["confirmacao-do-numero", shopId];
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: chave,
    queryFn: () => confirmacaoDoNumero({ data: { shopId } }),
    retry: (vezes, erro) => codigoDe(erro) !== "forbidden" && vezes < 2,
  });
  const [gravando, setGravando] = useState(false);

  // recepção e profissional não veem a opção
  if (codigoDe(error) === "forbidden") return null;
  if (error) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar a confirmação do telefone."
        onTentar={() => void refetch()}
        tentando={isFetching}
      />
    );
  }
  if (!data) return null;

  const mudar = async (ligar: boolean) => {
    setGravando(true);
    try {
      cliente.setQueryData(chave, await confirmacaoDoNumero({ data: { shopId, ligar } }));
      toast.success(
        ligar ? "Confirmação do telefone ligada." : "Confirmação do telefone desligada.",
      );
    } catch (erro) {
      toast.error(
        codigoDe(erro) === "plano_sem_acesso"
          ? "O plano do estabelecimento não permite ligar agora."
          : "Não foi possível salvar. Confira a conexão e tente de novo.",
      );
    } finally {
      setGravando(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-4">
        <div>
          <Label htmlFor="confirmar-telefone">Confirmar o telefone de quem marca sem conta</Label>
          <p id="confirmar-telefone-ajuda" className="text-xs text-muted-foreground">
            Antes de marcar, a pessoa manda uma mensagem pronta ao WhatsApp do estabelecimento.
            Ajuda contra reserva com número falso ou de outra pessoa. Não impede faltas, nem quem
            usa o próprio número. É um passo a mais: algumas pessoas podem desistir.
            {data.pode_mudar ? "" : " Só a dona, a sócia ou a administração muda."}
          </p>
        </div>
        <Switch
          id="confirmar-telefone"
          aria-describedby="confirmar-telefone-ajuda"
          checked={data.ligada_em !== null}
          disabled={gravando || !data.pode_mudar}
          onCheckedChange={(valor) => void mudar(valor)}
        />
      </div>
      {data.ligada_em ? (
        data.no_ar ? (
          <p className="text-xs text-muted-foreground">
            Valendo, pelo WhatsApp conectado ao estabelecimento.
          </p>
        ) : (
          <p role="status" className="text-sm text-status-aviso-fg">
            Suspensa: o WhatsApp do estabelecimento está desconectado, e as pessoas estão marcando
            sem confirmar o telefone. Ela volta sozinha quando ele conectar.{" "}
            <Link to="/admin/whatsapp" className="underline underline-offset-2">
              Conectar o WhatsApp
            </Link>
          </p>
        )
      ) : null}
    </div>
  );
}
