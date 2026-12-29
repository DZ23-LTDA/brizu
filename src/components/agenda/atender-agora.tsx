import { useEffect, useId, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CLASSE_DO_SELECT } from "@/components/agenda/blocks-panel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { atenderAgora } from "@/lib/agenda-v2.functions";
import type { ClienteAchado } from "@/lib/clientes/busca-de-cliente";
import { clientesAtendidos, filtrarPorNome } from "@/lib/clientes/clientes-atendidos";
import { useOnline } from "@/lib/comum/conexao";
import { AVISO_SEM_CONEXAO, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

const SUGESTOES = 5;

/**
 * Quem chegou sem hora marcada, na agenda do próprio profissional: o serviço que ele faz e o nome. Começa agora;
 * o preço, a duração e se cabe antes do próximo são do banco. Quem ele já atendeu aparece para escolher, e o
 * atendimento vai para a ficha; os demais ficam só com o nome.
 *
 * Monte com `key={professionalId}`: trocar de estabelecimento descarta o que estava aberto.
 */
export function AtenderAgora({
  shopId,
  professionalId,
  onAtendido,
}: {
  shopId: string;
  professionalId: string;
  onAtendido: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const id = useId();
  const online = useOnline();
  const atenderFn = useServerFn(atenderAgora);
  const [aberto, setAberto] = useState(false);
  const [nome, setNome] = useState("");
  const [cliente, setCliente] = useState<ClienteAchado | null>(null);
  const [servicoId, setServicoId] = useState("");
  const [servicos, setServicos] = useState<Array<{ id: string; name: string }> | null>(null);
  const [atendidos, setAtendidos] = useState<ClienteAchado[]>([]);
  const [falhou, setFalhou] = useState(false);
  const [releitura, setReleitura] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!aberto) return;
    let cancelado = false;
    setFalhou(false);
    void (async () => {
      const { data, error } = await supabase
        .from("services")
        .select("id, name, professional_services!inner(service_id)")
        .eq("professional_services.professional_id", professionalId)
        .eq("shop_id", shopId)
        .eq("active", true)
        .order("name");
      if (cancelado) return;
      if (error) {
        logger.error("Atender agora: serviços não carregaram", resumoDoErro(error));
        setFalhou(true);
        return;
      }
      setServicos(data);
      if (data.length === 1) setServicoId(data[0]!.id);
    })();
    // as sugestões são um atalho: sem elas, o nome digitado continua valendo
    clientesAtendidos(professionalId)
      .then((lista) => {
        if (!cancelado) setAtendidos(lista);
      })
      .catch((e: unknown) =>
        logger.warn("Atender agora: clientes não carregaram", resumoDoErro(e)),
      );
    return () => {
      cancelado = true;
    };
  }, [aberto, shopId, professionalId, releitura]);

  function abrir(abre: boolean) {
    if (salvando) return;
    if (abre) {
      setNome("");
      setCliente(null);
      setServicoId("");
      setErro(null);
    }
    setAberto(abre);
  }

  async function confirmar() {
    if (salvando) return;
    if (!nome.trim()) return setErro(doRamo("Digite o nome do cliente."));
    if (!servicoId) return setErro("Escolha o serviço.");
    if (!online) return setErro(AVISO_SEM_CONEXAO);
    setErro(null);
    setSalvando(true);
    try {
      await atenderFn({
        data: {
          professionalId,
          serviceId: servicoId,
          ...(cliente ? { clientId: cliente.id } : { nome }),
        },
      });
      toast.success("Atendimento começado.");
      setAberto(false);
      onAtendido();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e));
    } finally {
      setSalvando(false);
    }
  }

  const sugestoes =
    !cliente && nome.trim().length >= 2 ? filtrarPorNome(atendidos, nome).slice(0, SUGESTOES) : [];

  return (
    <Dialog open={aberto} onOpenChange={abrir}>
      <DialogTrigger asChild>
        <Button className="min-h-11">Atender agora</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Atender agora</DialogTitle>
          <DialogDescription>Para quem chegou sem hora marcada. Começa agora.</DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void confirmar();
          }}
        >
          <fieldset disabled={salvando} className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-nome`}>{doRamo("Nome do cliente")}</Label>
              <Input
                id={`${id}-nome`}
                value={nome}
                maxLength={80}
                autoComplete="off"
                aria-describedby={`${id}-nome-aviso`}
                onChange={(e) => {
                  setNome(e.target.value);
                  setCliente(null);
                  setErro(null);
                }}
              />
              <p id={`${id}-nome-aviso`} className="text-xs text-muted-foreground">
                Só o nome. Não escreva telefone nem informação de saúde.
              </p>
              {cliente && (
                <p role="status" className="text-xs text-muted-foreground">
                  Vai para a ficha de quem você já atendeu.
                </p>
              )}
              {sugestoes.length > 0 && (
                <ul aria-label="Quem você já atendeu" className="flex flex-wrap gap-2">
                  {sugestoes.map((c) => (
                    <li key={c.id}>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        onClick={() => {
                          setNome(c.name);
                          setCliente(c);
                        }}
                      >
                        {c.name}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-servico`}>Serviço</Label>
              <select
                id={`${id}-servico`}
                className={CLASSE_DO_SELECT}
                value={servicoId}
                onChange={(e) => {
                  setServicoId(e.target.value);
                  setErro(null);
                }}
              >
                <option value="">Selecione...</option>
                {servicos?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>
        </form>
        {falhou && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            Não deu para carregar os seus serviços. Tente de novo.
            <Button size="sm" variant="outline" onClick={() => setReleitura((n) => n + 1)}>
              Tentar de novo
            </Button>
          </div>
        )}
        {servicos?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nenhum serviço está ligado a você. Peça à gerência.
          </p>
        )}
        {erro && (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <DialogFooter>
          <Button type="submit" form={`${id}-form`} className="min-h-11" disabled={salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Atender agora
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
