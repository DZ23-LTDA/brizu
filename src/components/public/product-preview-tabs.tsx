/**
 * ProductPreviewTabs — bloco "Veja por dentro" da landing.
 *
 * Este componente concentra os painéis reais do sistema (agenda, caixa, comissões
 * e área do cliente) alimentados com dados DEMO. Como é conteúdo abaixo da dobra e
 * carrega componentes relativamente pesados, ele é isolado num chunk próprio e
 * importado via React.lazy pela rota "/" — mantendo o bundle inicial enxuto.
 *
 * Nenhuma chamada a Supabase/Auth acontece aqui: todos os dados vêm de src/demo.
 */
import { memo } from "react";
import { Monitor, Smartphone, PieChart, Layout } from "lucide-react";

import { cn } from "@/lib/utils";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { TimelineDay, TimelineLegend } from "@/components/agenda/timeline-day";
import { CaixaView } from "@/components/admin/caixa-view";
import { ComissoesView } from "@/components/admin/comissoes-view";
import { ClienteAppView } from "@/components/app/cliente-app-view";
import {
  DEMO_AGENDA_DATA,
  DEMO_CAIXA_DATA,
  DEMO_COMISSOES_DATA,
  DEMO_CLIENTE_DATA,
} from "@/demo/product-preview-data";

const TRIGGER_CLASS =
  "px-6 py-3 rounded-xl data-[state=active]:bg-gold data-[state=active]:text-gold-foreground font-bold uppercase text-[10px] tracking-widest gap-2";

/**
 * Moldura de "navegador"/"celular" ao redor de cada preview.
 *
 * A moldura imita um sistema em uso e, sem aviso, passa por captura de tela de
 * uma loja real — mas os nomes, telefones e valores vêm de src/demo e são
 * fictícios. Por isso o rótulo de demonstração fica dentro da própria moldura,
 * visível junto do conteúdo (e não só em comentário ou no alt de imagem).
 */
const MockupFrame = memo(function MockupFrame({
  children,
  isMobile = false,
}: {
  children: React.ReactNode;
  isMobile?: boolean;
}) {
  return (
    <div className="w-full">
      {/* No celular não existe barra de navegador para acomodar o aviso, então
          ele fica logo acima da moldura — sempre visível, sem cobrir a tela. */}
      {isMobile && (
        <p className="text-center text-[10px] uppercase tracking-widest text-muted-foreground mb-3">
          Demonstração — dados ilustrativos
        </p>
      )}
      <div
        className={cn(
          "relative mx-auto border border-border shadow-2xl bg-card",
          isMobile
            ? "w-[320px] rounded-[3rem] p-4 border-[12px] border-muted aspect-[9/19.5]"
            : "w-full rounded-2xl overflow-hidden border-2",
        )}
      >
        {!isMobile && (
          <div className="h-8 bg-muted/50 border-b border-border flex items-center px-4 gap-1.5 sticky top-0 z-30">
            <div className="w-2.5 h-2.5 rounded-full bg-destructive/40" />
            <div className="w-2.5 h-2.5 rounded-full bg-yellow-500/40" />
            <div className="w-2.5 h-2.5 rounded-full bg-green-500/40" />
            <div className="ml-4 h-5 px-2 flex items-center bg-background/50 rounded-md border border-border/50 text-[9px] uppercase tracking-widest text-muted-foreground whitespace-nowrap">
              Demonstração — dados ilustrativos
            </div>
          </div>
        )}

        <div
          className={cn(
            "relative bg-background overflow-hidden",
            !isMobile ? "p-2 md:p-6" : "h-full",
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
});

function ProductPreviewTabs() {
  return (
    <Tabs defaultValue="agenda" className="w-full">
      <TabsList className="flex flex-wrap justify-center mb-12 bg-surface/50 p-1 rounded-2xl border border-border h-auto">
        <TabsTrigger value="agenda" className={TRIGGER_CLASS}>
          <Monitor className="w-4 h-4" /> Agenda
        </TabsTrigger>
        <TabsTrigger value="caixa" className={TRIGGER_CLASS}>
          <PieChart className="w-4 h-4" /> Caixa
        </TabsTrigger>
        <TabsTrigger value="comissoes" className={TRIGGER_CLASS}>
          <Layout className="w-4 h-4" /> Comissões
        </TabsTrigger>
        <TabsTrigger value="app" className={TRIGGER_CLASS}>
          <Smartphone className="w-4 h-4" /> Área do Cliente
        </TabsTrigger>
      </TabsList>

      {/* Aviso único do bloco: as telas são do produto, os dados não são de
          nenhuma loja. Fica acima das abas para ser lido antes das telas. */}
      <p className="text-center text-xs text-muted-foreground -mt-8 mb-8">
        Telas reais do sistema preenchidas com dados fictícios, apenas para demonstração. Nomes,
        telefones e valores não correspondem a clientes ou lojas reais.
      </p>

      <TabsContent value="agenda" className="mt-0 outline-none">
        <MockupFrame>
          <div className="space-y-6">
            <TimelineDay
              date={new Date().toISOString().slice(0, 10)}
              professionals={DEMO_AGENDA_DATA.professionals}
              appointments={DEMO_AGENDA_DATA.appointments as never}
              blocks={DEMO_AGENDA_DATA.blocks as never}
              startHour={8}
              endHour={18}
            />
            <div className="flex justify-center pb-4">
              <TimelineLegend />
            </div>
          </div>
        </MockupFrame>
      </TabsContent>

      <TabsContent value="caixa" className="mt-0 outline-none">
        <MockupFrame>
          <div className="p-4 md:p-6 bg-background rounded-xl min-h-[400px]">
            <CaixaView
              sessions={DEMO_CAIXA_DATA.sessions as never}
              movements={DEMO_CAIXA_DATA.movements as never}
              demo
            />
          </div>
        </MockupFrame>
      </TabsContent>

      <TabsContent value="comissoes" className="mt-0 outline-none">
        <MockupFrame>
          <div className="p-4 md:p-6 bg-background rounded-xl min-h-[400px]">
            <ComissoesView groups={DEMO_COMISSOES_DATA as never} demo />
          </div>
        </MockupFrame>
      </TabsContent>

      <TabsContent value="app" className="mt-0 outline-none">
        <MockupFrame isMobile>
          <ClienteAppView data={DEMO_CLIENTE_DATA as never} demo />
        </MockupFrame>
      </TabsContent>
    </Tabs>
  );
}

export default ProductPreviewTabs;
