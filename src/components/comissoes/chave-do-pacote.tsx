import { useEffect, useState } from "react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { definirComissaoEmPacote, lerComissaoEmPacote } from "@/lib/financeiro/comissoes";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Liga e desliga a comissão de sessão de pacote. Quem usa troca a `key` quando a loja muda. */
export function ChaveDoPacote({ loja }: { loja: string }) {
  const [ligada, setLigada] = useState<boolean | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let saiu = false;
    lerComissaoEmPacote(loja).then(
      (valor) => {
        if (!saiu) setLigada(valor);
      },
      (e) => {
        logger.error("Comissões: falha ao ler a regra de pacote", resumoDoErro(e));
        if (!saiu) setFalhou(true);
      },
    );
    return () => {
      saiu = true;
    };
  }, [loja, tentativa]);

  async function mudar(nova: boolean) {
    setSalvando(true);
    try {
      await definirComissaoEmPacote(loja, nova);
      setLigada(nova);
      toast.success(
        nova ? "Sessão de pacote gera comissão." : "Sessão de pacote não gera comissão.",
      );
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível mudar a regra. Tente de novo."));
    } finally {
      setSalvando(false);
    }
  }

  if (falhou) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível ler a regra de comissão dos pacotes."
        onTentar={() => {
          setFalhou(false);
          setTentativa((n) => n + 1);
        }}
      />
    );
  }
  return (
    <Card className="flex items-center justify-between gap-4 p-4">
      <div className="space-y-1">
        <Label htmlFor="comissao-em-pacote">Comissão em sessão de pacote</Label>
        <p id="comissao-em-pacote-ajuda" className="text-sm text-muted-foreground">
          Cada sessão concluída conta o valor pago no pacote dividido pelas sessões. Um pacote de R$
          200 com 4 sessões conta R$ 50 em cada. No clube de assinatura, o valor do período é
          dividido entre os usos incluídos, na proporção do preço de cada serviço; o uso que sobra
          fica com o estabelecimento, sem comissão. Mudar aqui vale só para os próximos
          atendimentos.
        </p>
      </div>
      <Switch
        id="comissao-em-pacote"
        aria-describedby="comissao-em-pacote-ajuda"
        checked={ligada ?? false}
        disabled={ligada === null || salvando}
        onCheckedChange={(nova) => void mudar(nova)}
      />
    </Card>
  );
}
