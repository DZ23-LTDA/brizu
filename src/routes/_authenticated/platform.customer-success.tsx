import { linkWhatsApp } from "@/lib/comum/format";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Mail, Phone } from "lucide-react";
import { platformCustomerSuccess } from "@/lib/plataforma/platform-centers.functions";
import { LogoMarca } from "@/components/logo-marca";

export const Route = createFileRoute("/_authenticated/platform/customer-success")({
  component: CSPage,
});

type Row = {
  id: string;
  name: string;
  slug: string;
  plan: string | null;
  plan_status: string | null;
  trial_ends_at: string | null;
  created_at: string;
  appointments_30d: number;
  owner_email: string | null;
  owner_phone: string | null;
  owner_last_sign_in: string | null;
};

function List({ rows }: { rows: Row[] }) {
  if (!rows.length)
    return (
      <p className="text-sm text-muted-foreground p-4 text-center">
        Nenhum cliente nesta categoria.
      </p>
    );
  return (
    <div className="divide-y divide-border">
      {rows.map((r) => (
        <div key={r.id} className="flex items-center justify-between py-3 gap-3">
          <div className="min-w-0">
            <div className="font-medium truncate">{r.name}</div>
            <div className="text-xs text-muted-foreground truncate">
              {r.owner_email ?? "sem owner"} · plano {r.plan ?? "free"} · status{" "}
              {r.plan_status ?? "—"} · {r.appointments_30d} agendamentos 30d
              {r.owner_last_sign_in
                ? ` · último login ${new Date(r.owner_last_sign_in).toLocaleDateString("pt-BR")}`
                : " · nunca logou"}
              {r.trial_ends_at
                ? ` · trial até ${new Date(r.trial_ends_at).toLocaleDateString("pt-BR")}`
                : ""}
            </div>
          </div>
          <div className="flex gap-1 shrink-0">
            {r.owner_phone && (
              <Button size="icon" variant="outline" asChild title="WhatsApp">
                <a
                  href={linkWhatsApp(r.owner_phone)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="WhatsApp"
                >
                  <LogoMarca marca="whatsapp" />
                </a>
              </Button>
            )}
            {r.owner_email && (
              <Button size="icon" variant="outline" asChild title="E-mail">
                <a href={`mailto:${r.owner_email}`}>
                  <Mail className="w-4 h-4" />
                </a>
              </Button>
            )}
            {r.owner_phone && (
              <Button size="icon" variant="ghost" asChild title="Telefone">
                <a href={`tel:${r.owner_phone}`}>
                  <Phone className="w-4 h-4" />
                </a>
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function CSPage() {
  const fn = useServerFn(platformCustomerSuccess);
  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryKey: ["cs-feed"],
    queryFn: () => fn(),
  });

  if (isLoading) return <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>;
  // com dados de uma leitura anterior, a tela os mantém e avisa que a atualização falhou
  const aviso = error && (
    <AvisoDeErro
      mensagem={mensagemDeErroParaTela(error)}
      onTentar={() => void refetch()}
      tentando={isFetching}
    />
  );
  if (aviso && !data) return aviso;
  if (!data) return null;

  const counts = {
    trials: data.trials.length,
    overdue: data.overdue.length,
    cancelRisk: data.cancelRisk.length,
    noUse: data.noUse.length,
    noLogin: data.noLogin.length,
  };

  return (
    <div className="space-y-6">
      {aviso}
      <div>
        <h1 className="text-2xl font-bold">Customer Success</h1>
        <p className="text-sm text-muted-foreground">
          Clientes em risco, sem uso e oportunidades de retenção.
        </p>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Teste ativo</div>
          <div className="text-2xl font-bold">{counts.trials}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Sem login</div>
          <div className="text-2xl font-bold">{counts.noLogin}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Inadimplentes</div>
          <div className="text-2xl font-bold">{counts.overdue}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Risco cancelamento</div>
          <div className="text-2xl font-bold">{counts.cancelRisk}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Sem uso (30d)</div>
          <div className="text-2xl font-bold">{counts.noUse}</div>
        </Card>
      </div>

      <Tabs defaultValue="trials">
        <TabsList>
          <TabsTrigger value="trials">
            Teste{" "}
            <Badge variant="secondary" className="ml-2">
              {counts.trials}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="noLogin">
            Sem login{" "}
            <Badge variant="secondary" className="ml-2">
              {counts.noLogin}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="overdue">
            Inadimplentes{" "}
            <Badge variant="secondary" className="ml-2">
              {counts.overdue}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="cancelRisk">
            Risco{" "}
            <Badge variant="secondary" className="ml-2">
              {counts.cancelRisk}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="noUse">
            Sem uso{" "}
            <Badge variant="secondary" className="ml-2">
              {counts.noUse}
            </Badge>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="trials">
          <Card className="p-4">
            <List rows={data.trials} />
          </Card>
        </TabsContent>
        <TabsContent value="noLogin">
          <Card className="p-4">
            <List rows={data.noLogin} />
          </Card>
        </TabsContent>
        <TabsContent value="overdue">
          <Card className="p-4">
            <List rows={data.overdue} />
          </Card>
        </TabsContent>
        <TabsContent value="cancelRisk">
          <Card className="p-4">
            <List rows={data.cancelRisk} />
          </Card>
        </TabsContent>
        <TabsContent value="noUse">
          <Card className="p-4">
            <List rows={data.noUse} />
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
