import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Megaphone, Send, Loader2, CheckCircle2, AlertCircle, Clock } from "lucide-react";
import { toast } from "sonner";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import {
  contarPublicoDaCampanha,
  createCampaign,
  listCampaigns,
  startCampaign,
} from "@/lib/clientes/campaigns.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/mensagens")({
  head: () => ({ meta: [{ title: "Campanhas WhatsApp — Brizu" }] }),
  component: CampanhasPage,
});

function statusBadge(status: string) {
  const map: Record<
    string,
    {
      variant: "default" | "secondary" | "destructive" | "outline";
      icon: typeof CheckCircle2;
      label: string;
    }
  > = {
    draft: { variant: "outline", icon: Clock, label: "Rascunho" },
    queued: {
      variant: "secondary",
      icon: Clock,
      label: "Na fila para envio",
    },
    sending: { variant: "default", icon: Send, label: "Enviando" },
    completed: { variant: "default", icon: CheckCircle2, label: "Concluída" },
    canceled: { variant: "outline", icon: AlertCircle, label: "Cancelada" },
    failed: { variant: "destructive", icon: AlertCircle, label: "Falhou" },
  };
  const s = map[status] ?? map.draft;
  const Icon = s.icon;
  return (
    <Badge variant={s.variant} className="gap-1">
      <Icon className="h-3 w-3" />
      {s.label}
    </Badge>
  );
}

function CampanhasPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();

  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  // troca de loja: o rascunho digitado era para a loja anterior
  const [lojaDoRascunho, setLojaDoRascunho] = useState(shop?.id ?? null);
  // só limpa numa troca real entre lojas (um "sem loja" passageiro não apaga o texto)
  if (shop?.id && shop.id !== lojaDoRascunho) {
    // a primeira resolução (sem loja -> A) não apaga o que já foi digitado
    if (lojaDoRascunho) {
      setName("");
      setMessage("");
    }
    setLojaDoRascunho(shop.id);
  }

  const listFn = useServerFn(listCampaigns);
  const createFn = useServerFn(createCampaign);
  const startFn = useServerFn(startCampaign);
  const contarFn = useServerFn(contarPublicoDaCampanha);
  // disparar envia de verdade: o clique abre a confirmação desta campanha
  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);

  const { data: campaigns, isLoading } = useQuery({
    enabled: !!shop?.id,
    queryKey: ["campaigns", shop?.id],
    queryFn: () => listFn({ data: { shopId: shop!.id } }),
    refetchInterval: 5000,
  });

  const create = useMutation({
    // a campanha vai para a loja do rascunho (a mesma do render do clique)
    mutationFn: () => {
      // só cria na loja do rascunho se ela ainda for a loja em vigor
      if (!lojaDoRascunho || lojaDoRascunho !== shop?.id)
        throw new Error("Escolha o estabelecimento antes de criar a campanha.");
      return createFn({ data: { shopId: lojaDoRascunho, name, message } });
    },
    onSuccess: () => {
      toast.success("Campanha criada");
      setName("");
      setMessage("");
      qc.invalidateQueries({ queryKey: ["campaigns", shop?.id] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  // só confirma rascunho da lista em vigor (trocar de loja fecha a confirmação)
  const aConfirmar = campaigns?.find((c) => c.id === confirmandoId && c.status === "draft");
  const publico = useQuery({
    enabled: !!shop?.id && !!aConfirmar,
    queryKey: ["campaign-publico", shop?.id, confirmandoId],
    queryFn: () => contarFn({ data: { shopId: shop!.id } }),
    // o número da confirmação é o de agora, nunca um guardado
    gcTime: 0,
  });

  const quantos = (n: number) => `${n} ${doRamo(n === 1 ? "cliente" : "clientes")}`;
  const start = useMutation({
    mutationFn: (campaignId: string) => startFn({ data: { campaignId } }),
    onSuccess: (r) => {
      if (r.queued === 0) {
        toast.success("Ninguém aceitou receber divulgação: nada foi enviado.");
      } else {
        // sem número: `queued` inclui quem a entrega ainda vai pular e não bate com o confirmado
        toast.success(
          r.entrouAgora
            ? "Campanha na fila. As mensagens saem automaticamente."
            : "Esta campanha já estava na fila.",
        );
      }
      qc.invalidateQueries({ queryKey: ["campaigns", shop?.id] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (!shop)
    return <div className="p-6 text-sm text-muted-foreground">Cadastre uma empresa primeiro.</div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Megaphone className="h-6 w-6" /> Campanhas WhatsApp
        </h1>
        <p className="text-sm text-muted-foreground">
          {doRamo("Envie mensagens pelo WhatsApp aos clientes que aceitaram divulgação.")}
        </p>
      </div>

      <Card className="p-4 space-y-3">
        <h2 className="font-medium">Nova campanha</h2>
        <div className="space-y-2">
          <Label>Nome interno</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex: Black Friday novembro"
          />
        </div>
        <div className="space-y-2">
          <Label>Mensagem</Label>
          <Textarea
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Olá! Temos uma promoção especial..."
          />
          <p className="text-xs text-muted-foreground">
            Só recebe quem aceitou divulgação. Quem recebeu outra campanha ou um convite de retorno
            há menos de 7 dias é pulado.
          </p>
        </div>
        <Button
          onClick={() => create.mutate()}
          disabled={!name.trim() || !message.trim() || create.isPending}
        >
          {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Criar
          rascunho
        </Button>
      </Card>

      <Card className="p-4">
        <h2 className="font-medium mb-3">Campanhas recentes</h2>
        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
            <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
          </div>
        ) : !campaigns || campaigns.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma campanha criada ainda.</p>
        ) : (
          <div className="space-y-2">
            {campaigns.map((c) => {
              const progress =
                c.total_recipients > 0
                  ? Math.round(((c.sent_count + c.failed_count) / c.total_recipients) * 100)
                  : 0;
              const puladas = c.puladas;
              return (
                <div
                  key={c.id}
                  className="border rounded-md p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium truncate">{c.name}</span>
                      {statusBadge(c.status)}
                    </div>
                    <p className="text-xs text-muted-foreground truncate mt-0.5">{c.message}</p>
                    {c.total_recipients > 0 && (
                      <p className="text-xs mt-1">
                        {c.sent_count} enviadas, {c.failed_count} falhas, {c.total_recipients} total
                        ({progress}%)
                      </p>
                    )}
                    {puladas > 0 && (
                      <p className="text-xs mt-1">
                        {puladas} {puladas === 1 ? "pulada" : "puladas"}: já{" "}
                        {puladas === 1 ? "recebeu" : "receberam"} outra divulgação sua há menos de 7
                        dias
                      </p>
                    )}
                  </div>
                  {c.status === "draft" && (
                    <Button
                      size="sm"
                      onClick={() => setConfirmandoId(c.id)}
                      disabled={start.isPending}
                    >
                      <Send className="h-3 w-3 mr-1" /> Disparar
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <AlertDialog
        open={!!aConfirmar}
        onOpenChange={(aberto) => {
          if (!aberto) setConfirmandoId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {publico.isError
                ? "Não deu para contar quem vai receber"
                : !publico.data
                  ? "Conferindo quem vai receber…"
                  : publico.data.vaoReceber === 0
                    ? "Ninguém vai receber agora"
                    : `Enviar para ${quantos(publico.data.vaoReceber)}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {publico.isError ? (
                "Nada foi enviado. Feche e tente de novo."
              ) : (
                <>
                  A mensagem de “{aConfirmar?.name}” é enviada automaticamente pelo WhatsApp do
                  estabelecimento (que precisa estar conectado), só a quem aceitou divulgação.
                  Depois de confirmar, não dá para cancelar por aqui.
                  {publico.data && publico.data.puladosRecentes > 0 && (
                    <>
                      {" "}
                      Ficam de fora os que já receberam divulgação há menos de 7 dias:{" "}
                      {publico.data.puladosRecentes}{" "}
                      {publico.data.puladosRecentes === 1 ? "recebeu" : "receberam"}.
                    </>
                  )}
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              disabled={publico.isError || !publico.data?.vaoReceber}
              onClick={() => {
                if (aConfirmar) start.mutate(aConfirmar.id);
                setConfirmandoId(null);
              }}
            >
              Enviar agora
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
