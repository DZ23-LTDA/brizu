import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  gravarBeneficios,
  lerServicosDoClube,
  type BeneficioDoClube,
} from "@/lib/financeiro/clube";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Quantas vezes por período o plano cobre cada serviço. Vazio: não cobre. */
export function BeneficiosDoPlano({
  loja,
  plano,
  onFechar,
  onMudou,
}: {
  loja: string;
  plano: { id: string; nome: string; beneficios: BeneficioDoClube[] };
  onFechar: () => void;
  onMudou: () => void;
}) {
  const [servicos, setServicos] = useState<{ id: string; name: string }[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [quantidades, setQuantidades] = useState<Record<string, string>>(() =>
    Object.fromEntries(plano.beneficios.map((b) => [b.service_id, String(b.quantidade)])),
  );
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    let saiu = false;
    lerServicosDoClube(loja).then(
      (lidos) => !saiu && setServicos(lidos),
      (e) => {
        logger.error("[clube] serviços não carregaram", resumoDoErro(e));
        if (!saiu) setFalhou(true);
      },
    );
    return () => {
      saiu = true;
    };
  }, [loja, tentativa]);

  // um serviço desativado que o plano já cobria continua na lista, para poder sair dela
  const ativos = new Set(servicos?.map((s) => s.id));
  const linhas = [
    ...(servicos ?? []),
    ...plano.beneficios
      .filter((b) => !ativos.has(b.service_id))
      .map((b) => ({ id: b.service_id, name: `${b.servico} (inativo)` })),
  ];
  const escolhidos = Object.entries(quantidades).filter(([, q]) => q.trim() !== "");
  const invalido = escolhidos.some(([, q]) => !/^[1-9]\d?$/.test(q.trim()));

  async function salvar() {
    if (invalido || salvando) return;
    setSalvando(true);
    try {
      await gravarBeneficios(
        loja,
        plano.id,
        escolhidos.map(([service_id, q]) => ({ service_id, quantidade: Number(q) })),
      );
      toast.success("Benefícios salvos. Valem para quem entrar daqui em diante.");
      onMudou();
      onFechar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      setSalvando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Benefícios de {plano.nome}</DialogTitle>
          <DialogDescription>
            Quantas vezes por período o plano cobre cada serviço. Quem já participa continua com o
            que contratou. O uso que sobra no fim do período fica com o estabelecimento, sem
            comissão.
          </DialogDescription>
        </DialogHeader>
        {falhou ? (
          <AvisoDeErro
            mensagem="Não foi possível carregar os serviços."
            onTentar={() => {
              setFalhou(false);
              setTentativa((n) => n + 1);
            }}
          />
        ) : !servicos ? (
          <div className="flex justify-center py-6" role="status" aria-label="Carregando">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : linhas.length === 0 ? (
          <p className="text-sm text-muted-foreground">Cadastre um serviço antes.</p>
        ) : (
          <ul className="space-y-2">
            {linhas.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3">
                <label htmlFor={`beneficio-${s.id}`} className="min-w-0 break-words text-sm">
                  {s.name}
                </label>
                <Input
                  id={`beneficio-${s.id}`}
                  className="w-20 shrink-0"
                  inputMode="numeric"
                  maxLength={2}
                  placeholder="0"
                  value={quantidades[s.id] ?? ""}
                  onChange={(e) => setQuantidades((q) => ({ ...q, [s.id]: e.target.value }))}
                />
              </li>
            ))}
          </ul>
        )}
        {invalido && (
          <p className="text-sm text-destructive" role="alert">
            Use um número de 1 a 99, ou deixe vazio para não cobrir o serviço.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>
            Voltar
          </Button>
          <Button onClick={() => void salvar()} disabled={!servicos || invalido || salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Salvar benefícios
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
