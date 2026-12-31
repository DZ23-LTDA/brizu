import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  getWhatsAppStatus,
  switchWhatsAppProvider,
  updateMetaCredentials,
} from "@/lib/atendimento/whatsapp-hub.functions";
import { useUserContexts } from "@/hooks/use-contexts";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  CheckCircle2,
  AlertCircle,
  QrCode,
  Settings2,
  MessageSquare,
  ShieldCheck,
  Zap,
  Loader2,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { EvolutionConnector } from "@/components/admin/EvolutionConnector";
import { MetaOficialConnector } from "@/components/admin/MetaOficialConnector";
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
import { PROVIDER_SWITCH_NOTICE } from "@/lib/contracts/whatsapp.contract";
import { cn } from "@/lib/utils";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const ROTULOS_STATUS: Record<string, string> = {
  open: "Conectado",
  connected: "Conectado",
  connecting: "Conectando",
  close: "Desconectado",
  closed: "Desconectado",
  disconnected: "Desconectado",
};

/** Status do provedor em português (o provedor devolve em inglês). */
function rotuloStatus(status?: string | null): string {
  if (!status) return "Desconectado";
  return ROTULOS_STATUS[status.toLowerCase()] ?? status;
}

export const Route = createFileRoute("/_authenticated/admin/whatsapp")({
  component: WhatsAppDashboard,
});

function WhatsAppDashboard() {
  const { contexts } = useUserContexts();
  const { shop, loading: shopLoading } = useActiveShop({ kind: "admin" });
  const queryClient = useQueryClient();
  const shopId = shop?.id;
  // papel na loja resolvida (não no contexto ativo, que pode ser de outra loja)
  const canManage =
    !!shop?.id &&
    contexts.some((c) => c.kind === "admin" && c.shopId === shop.id && c.role === "owner");
  // Confirmação explícita antes de trocar o canal de atendimento.
  const [pendingProvider, setPendingProvider] = useState<"meta" | "evolution" | null>(null);
  // troca de loja: a confirmação pendente era da loja anterior
  const [lojaDaConfirmacao, setLojaDaConfirmacao] = useState(shopId ?? null);
  if (shopId && shopId !== lojaDaConfirmacao) {
    if (lojaDaConfirmacao) setPendingProvider(null);
    setLojaDaConfirmacao(shopId);
  }

  const getStatusFn = useServerFn(getWhatsAppStatus);
  const switchProviderFn = useServerFn(switchWhatsAppProvider);
  const updateMetaFn = useServerFn(updateMetaCredentials);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ["whatsapp-status", shopId],
    queryFn: () => getStatusFn({ data: { shopId: shopId! } }),
    enabled: !!shopId,
  });

  const switchMutation = useMutation({
    mutationFn: (provider: "meta" | "evolution") =>
      switchProviderFn({ data: { shopId: shopId!, provider } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["whatsapp-status"] });
      toast.success("Provedor atualizado com sucesso");
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Falha ao trocar o provedor.")),
  });

  const metaMutation = useMutation({
    mutationFn: (creds: {
      phoneNumberId: string;
      wabaId?: string;
      accessToken?: string;
      verifyToken?: string;
      appSecret?: string;
    }) => updateMetaFn({ data: { shopId: shopId!, ...creds } }),

    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["whatsapp-status"] });
      toast.success("Credenciais da Meta salvas");
    },
    onError: (error: Error) =>
      toast.error(mensagemDeErroParaTela(error, "Falha ao salvar as credenciais.")),
  });

  if (isLoading || shopLoading) {
    return (
      <div className="flex items-center justify-center h-96">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  // loja resolvida e nenhuma: antes girava para sempre (PLANO-BRIZU 2.3b)
  if (!shopId) {
    return (
      <Card className="m-4 p-6 text-sm text-muted-foreground" role="status">
        Escolha ou cadastre uma empresa para configurar o WhatsApp.
      </Card>
    );
  }

  if (isError || !data) {
    return (
      <AvisoDeErro
        className="m-4"
        mensagem="Não foi possível carregar o estado do WhatsApp desta empresa."
        onTentar={() => void refetch()}
        tentando={isFetching}
      />
    );
  }

  const activeProvider = data?.activeProvider || "evolution";
  /** Config pública (não secreta) do provedor Meta Cloud, se já salva. */
  const cloudProviders = (data?.providers ?? []) as Array<{
    provider: string;
    config?: { phone_number_id?: string; waba_id?: string } | null;
    posseProvadaEm?: string | null;
    avisoDaConexao?: string | null;
  }>;
  const cloudProvider = cloudProviders.find((p) => p.provider === "cloud_api");
  const cloudConfig = cloudProvider?.config ?? {};
  // B2: número salvo sem a Meta ter confirmado que é desta empresa: as mensagens não chegam
  const posseAConfirmar = Boolean(cloudConfig.phone_number_id) && !cloudProvider?.posseProvadaEm;
  const hasCloudProvider = cloudProviders.some((p) => p.provider === "cloud_api");

  const isConnected = data?.status === "connected";

  return (
    // sem o p-4 no celular: o layout do painel já dá o recuo (padding duplo a
    // 390 px, PLANO-BRIZU 2.3e)
    <div className="space-y-6 max-w-7xl mx-auto md:p-6 animate-in fade-in slide-in-from-bottom-4">
      {/* Header com Identidade Premium */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground flex items-center gap-2">
            {/* sem o selo "Premium": a tela vale para todo plano e o selo confundia com o
                plano Premium (PLANO-BRIZU 2.3c) */}
            WhatsApp Unificado
          </h1>
          <p className="text-muted-foreground mt-1">
            Gestão centralizada de canais oficiais e Evolution API.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button asChild variant="outline" className="gap-2 border-gold/20 hover:border-gold/50">
            <Link to="/admin/atendimento">
              <MessageSquare className="h-4 w-4" /> Abrir Atendimento
            </Link>
          </Button>
        </div>
      </div>

      {/* Grid de Status Superior */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Card Provedor Ativo */}
        <Card className="border-gold/10 bg-card/50 backdrop-blur-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Zap className="h-4 w-4 text-gold-ink" /> Provedor Ativo
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-2xl font-bold capitalize">
                {activeProvider === "meta" ? "Meta API" : activeProvider}
              </span>
              <Badge
                className={cn(
                  "capitalize",
                  isConnected
                    ? "bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20"
                    : "bg-status-aviso-bg text-status-aviso-fg border-status-aviso/20",
                )}
              >
                {rotuloStatus(data?.status)}
              </Badge>
            </div>
          </CardContent>
        </Card>

        {/* Card Situação do Número */}
        <Card className="border-gold/10 bg-card/50 backdrop-blur-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-gold-ink" /> Situação
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              {isConnected ? (
                <>
                  <CheckCircle2 className="h-5 w-5 text-status-sucesso-fg" />
                  <span className="text-lg font-medium">Operacional</span>
                </>
              ) : (
                <>
                  <AlertCircle className="h-5 w-5 text-status-aviso-fg" />
                  <span className="text-lg font-medium">Ação Necessária</span>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        {/* O backend nao expoe health da IA nesta consulta. Nao declare online
            sem ter medido o provedor; isso escondia configuracao ausente. */}
        <Card className="border-gold/10 bg-card/50 backdrop-blur-sm">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-4 w-4 text-gold-ink" aria-hidden="true" /> Sofia, a assistente
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-lg font-medium">Disponibilidade</span>
              <Badge variant="outline" className="text-muted-foreground">
                Não verificada
              </Badge>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Depende do canal ativo e do provedor de IA configurado no servidor.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Tabs de Configuração */}
      <Tabs defaultValue={activeProvider} className="space-y-6">
        <TabsList className="bg-muted/50 p-1 border border-gold/10 grid grid-cols-2 w-full max-w-md">
          <TabsTrigger
            value="evolution"
            className="gap-2 data-[state=active]:bg-gold data-[state=active]:text-gold-foreground"
          >
            <QrCode className="h-4 w-4" /> Evolution API
          </TabsTrigger>
          <TabsTrigger
            value="meta"
            className="gap-2 data-[state=active]:bg-gold data-[state=active]:text-gold-foreground"
          >
            <Settings2 className="h-4 w-4" /> Meta Cloud API
          </TabsTrigger>
        </TabsList>

        <TabsContent value="evolution" className="space-y-6">
          <Card
            className={cn(
              "border-gold/10 overflow-hidden transition-opacity",
              activeProvider !== "evolution" && "opacity-60 grayscale-[0.5]",
            )}
          >
            <CardHeader className="bg-muted/30">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Conexão via QR Code</CardTitle>
                  <CardDescription>
                    Conexão estável via Evolution API para aparelhos convencionais.
                  </CardDescription>
                </div>
                {activeProvider === "evolution" && (
                  <Badge className="bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/30 text-xs">
                    Provedor Ativo
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-6">
              <div className="flex flex-col md:flex-row gap-8 items-center md:items-start">
                <div className="w-full max-w-[300px] border rounded-lg p-4 bg-card flex items-center justify-center min-h-[300px] shadow-inner">
                  <EvolutionConnector shopId={shopId} shopData={shop} canManage={canManage} />
                </div>
                <div className="min-w-0 flex-1 space-y-6 break-words">
                  <div className="space-y-3">
                    <h3 className="font-semibold text-lg flex items-center gap-2">
                      <QrCode className="h-5 w-5 text-gold-ink" /> Próximos Passos:
                    </h3>
                    <ul className="space-y-3">
                      {[
                        "Abra o WhatsApp no seu celular principal.",
                        "Vá em Aparelhos Conectados > Conectar um Aparelho.",
                        "Escaneie o QR Code ao lado.",
                        "Aguarde a sincronização completa (Sofia entrará em ação automaticamente).",
                      ].map((step, i) => (
                        <li
                          key={i}
                          className="flex gap-3 text-sm text-muted-foreground items-start"
                        >
                          <span className="h-5 w-5 rounded-full bg-gold/10 text-gold-ink flex items-center justify-center text-xs font-bold shrink-0">
                            {i + 1}
                          </span>
                          {step}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-4 flex flex-col gap-2">
                    <Button
                      disabled={
                        !canManage || activeProvider === "evolution" || switchMutation.isPending
                      }
                      onClick={() => setPendingProvider("evolution")}
                      className="h-auto min-h-9 w-full whitespace-normal bg-gold text-gold-foreground hover:bg-gold/90 any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11 md:w-auto"
                    >
                      {switchMutation.isPending && (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      )}
                      Ativar Evolution como Provedor Principal
                    </Button>
                    {activeProvider === "evolution" && (
                      <p className="text-xs text-muted-foreground flex items-center gap-1">
                        <ShieldCheck className="h-3 w-3 text-status-sucesso-fg" /> Evolution está
                        roteando Sofia e Inbox no momento.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="meta" className="space-y-6">
          <Card
            className={cn(
              "border-gold/10 overflow-hidden transition-opacity",
              activeProvider !== "meta" && "opacity-60 grayscale-[0.5]",
            )}
          >
            <CardHeader className="bg-muted/30">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Configuração Meta Cloud API</CardTitle>
                  <CardDescription>
                    Canal oficial verificado da Meta, por um parceiro autorizado.
                  </CardDescription>
                </div>
                {activeProvider === "meta" && (
                  <Badge className="bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/30 text-xs">
                    Provedor Ativo
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-6">
              {/* atalho de 1 clique (Cadastro Incorporado); some sozinho se o app
                  da plataforma não estiver configurado nesta instalação */}
              <div className="mb-6 max-w-2xl">
                <MetaOficialConnector shopId={shopId} canManage={canManage} />
              </div>
              {posseAConfirmar && (
                <div
                  role="alert"
                  className="mb-6 max-w-2xl rounded-lg border border-status-aviso/30 bg-status-aviso-bg p-4 text-sm text-status-aviso-fg"
                >
                  <p className="font-medium">Confirme que este número é da sua empresa</p>
                  {cloudProvider?.avisoDaConexao && (
                    <p className="mt-1">{cloudProvider.avisoDaConexao}</p>
                  )}
                  <p className="mt-1">
                    Por segurança, o Brizu agora confere na Meta se o número pertence à sua conta
                    comercial. Até essa confirmação, as mensagens que chegam por este número não
                    entram no atendimento.{" "}
                    {canManage
                      ? "Confira o ID da conta comercial (WABA) e clique em “Salvar Credenciais” de novo: o token já salvo é usado, não precisa digitá-lo outra vez."
                      : "Peça à dona da empresa para salvar as credenciais da Meta de novo nesta tela."}
                  </p>
                </div>
              )}
              <form
                // o que foi digitado para uma loja não vai para a outra
                key={shopId}
                className="space-y-6 max-w-2xl"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!canManage) {
                    toast.error("Somente o dono pode alterar credenciais do WhatsApp.");
                    return;
                  }
                  const formData = new FormData(e.currentTarget);
                  const str = (key: string) => String(formData.get(key) ?? "").trim();
                  // Campos secretos vazios não são enviados: o backend mantém o valor atual.
                  const accessToken = str("accessToken");
                  const verifyToken = str("verifyToken");
                  const appSecret = str("appSecret");
                  metaMutation.mutate({
                    phoneNumberId: str("phoneNumberId"),
                    wabaId: str("wabaId") || undefined,
                    ...(accessToken ? { accessToken } : {}),
                    ...(verifyToken ? { verifyToken } : {}),
                    ...(appSecret ? { appSecret } : {}),
                  });
                }}
              >
                <div className="grid gap-6 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="phoneNumberId" className="text-xs text-muted-foreground">
                      ID do número (Phone Number ID)
                    </Label>
                    <Input
                      id="phoneNumberId"
                      name="phoneNumberId"
                      placeholder="ID numérico da Meta..."
                      defaultValue={cloudConfig.phone_number_id || ""}
                      required
                      className="bg-muted/20"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="wabaId" className="text-xs text-muted-foreground">
                      ID da conta comercial (WhatsApp Business Account ID)
                    </Label>
                    <Input
                      id="wabaId"
                      name="wabaId"
                      placeholder="ID da conta comercial..."
                      defaultValue={cloudConfig.waba_id || ""}
                      className="bg-muted/20"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="verifyToken" className="text-xs text-muted-foreground">
                      Código de verificação do webhook (Verify Token)
                    </Label>
                    <Input
                      id="verifyToken"
                      name="verifyToken"
                      type="password"
                      autoComplete="off"
                      placeholder="Defina no App da Meta..."
                      aria-describedby="meta-secret-help"
                      className="bg-muted/20"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="appSecret" className="text-xs text-muted-foreground">
                      Chave secreta do app (App Secret, quando exigida)
                    </Label>
                    <Input
                      id="appSecret"
                      name="appSecret"
                      type="password"
                      autoComplete="off"
                      placeholder="Somente se o app exigir assinatura"
                      aria-describedby="meta-secret-help"
                      className="bg-muted/20"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="accessToken" className="text-xs text-muted-foreground">
                    Token de acesso permanente (Permanent Access Token, do System User)
                  </Label>
                  <Input
                    id="accessToken"
                    name="accessToken"
                    type="password"
                    autoComplete="off"
                    placeholder="Insira o Token EAAB..."
                    aria-describedby="meta-secret-help"
                    className="bg-muted/20"
                  />
                  <p id="meta-secret-help" className="text-xs text-muted-foreground">
                    Por segurança, credenciais salvas nunca voltam para o navegador, nem mascaradas.
                    Deixe em branco para manter o valor atual.
                  </p>
                </div>

                <div className="bg-gold/5 p-4 rounded-lg border border-gold/10 flex items-start gap-4">
                  <div className="h-10 w-10 rounded-full bg-gold/10 flex items-center justify-center shrink-0">
                    <ExternalLink className="h-5 w-5 text-gold-ink" />
                  </div>
                  <div className="text-sm">
                    <p className="font-semibold text-foreground mb-1">
                      Endereço de retorno (webhook):
                    </p>
                    <p className="text-muted-foreground leading-relaxed">
                      No Painel de Desenvolvedor da Meta, configure a URL abaixo no produto
                      "WhatsApp &gt; Configuration". Marque as permissões{" "}
                      <code className="text-gold-ink">messages</code>.
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      <code className="flex-1 p-2 bg-background rounded text-xs font-mono break-all border border-gold/10">
                        {window.location.origin}/api/public/meta-webhook
                      </code>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        className="h-8 text-xs"
                        onClick={() => {
                          navigator.clipboard.writeText(
                            `${window.location.origin}/api/public/meta-webhook`,
                          );
                          toast.success("Copiado!");
                        }}
                      >
                        Copiar
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="pt-4 flex flex-col sm:flex-row gap-3">
                  <Button
                    type="submit"
                    disabled={!canManage || metaMutation.isPending}
                    className="bg-gold hover:bg-gold/90 text-gold-foreground flex-1 sm:flex-none"
                  >
                    {metaMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Salvar Credenciais
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 sm:flex-none border-gold/20 hover:bg-gold/5"
                    disabled={!canManage || activeProvider === "meta" || switchMutation.isPending}
                    onClick={() => {
                      if (!hasCloudProvider) {
                        toast.error("Salve as credenciais antes de ativar a Meta.");
                        return;
                      }
                      setPendingProvider("meta");
                    }}
                  >
                    Ativar Meta Cloud
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <AlertDialog
        open={pendingProvider !== null}
        onOpenChange={(o) => !o && setPendingProvider(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Trocar para {pendingProvider === "meta" ? "Meta Oficial" : "QR Code (Evolution)"}?
            </AlertDialogTitle>
            <AlertDialogDescription>{PROVIDER_SWITCH_NOTICE}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Manter como está</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingProvider) switchMutation.mutate(pendingProvider);
                setPendingProvider(null);
              }}
            >
              Confirmar troca
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Footer / Ajuda */}
      <div className="text-center pt-8 border-t border-gold/5">
        <p className="text-sm text-muted-foreground flex items-center justify-center gap-2">
          Precisa de ajuda com a configuração oficial?{" "}
          {/* era um texto com cara de link que não levava a lugar nenhum (PLANO-BRIZU 2.3c) */}
          <Link
            to="/contato"
            className="text-gold-ink font-medium underline underline-offset-2 any-pointer-coarse:inline-block any-pointer-coarse:py-3"
          >
            Fale com o suporte do Brizu.
          </Link>
        </p>
      </div>
    </div>
  );
}
