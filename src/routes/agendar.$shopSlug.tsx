import { buscarDiasFechados } from "@/lib/dias-fechados.functions";
import { dataDoRascunho, rascunhoComDataRuim } from "@/lib/data-do-rascunho";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, useCallback, useRef } from "react";
import { ChevronLeft, Loader2, Scissors } from "lucide-react";
import { format } from "date-fns";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { type Slot } from "@/lib/slots";
import { releaseHold } from "@/lib/slot-holds";
import { trackMarketplaceEvent } from "@/lib/marketplace-analytics";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Professional, Service, Shop } from "@/integrations/supabase/types-helpers";
import { PublicHeader } from "@/components/public/public-header";
import { PublicFooter } from "@/components/public/public-footer";
import { seoMeta } from "@/lib/seo";
import { getBarberCatalogProfile } from "@/lib/barber-catalog.server";

import { BookingProgress } from "@/components/booking-wizard/BookingProgress";
import {
  StepService,
  StepProfessional,
  StepDate,
  StepTime,
  StepSummary,
  StepClientInfo,
} from "@/components/booking-wizard/BookingWizardSteps";
import {
  ConfirmationScreen,
  type BookingConfirmationData,
} from "@/components/booking-wizard/BookingConfirmation";
import type { Step, BookingDraft } from "@/components/booking-wizard/types";

const BOOKING_DRAFT_KEY = "bookingDraft";
/** Referência estável: evita reexecutar o carregamento a cada render. */
const SEM_DIAS_FECHADOS: readonly number[] = [];

export const Route = createFileRoute("/agendar/$shopSlug")({
  // Só para a prévia do link (WhatsApp/redes): nome e foto reais da empresa.
  // Se o perfil não estiver publicado, a prévia fica genérica e a tela segue igual.
  loader: async ({ params }) => {
    // Dias fechados: na dúvida volta [] e nada é bloqueado (a etapa de horário decide).
    const slugValido = /^[a-z0-9-]{1,160}$/.test(params.shopSlug);
    const diasFechados = slugValido
      ? await buscarDiasFechados({ data: { slug: params.shopSlug } }).catch(() => [] as number[])
      : [];
    try {
      const profile = await getBarberCatalogProfile({ data: { slug: params.shopSlug } });
      return profile
        ? { nome: profile.name, imagem: profile.image_url, diasFechados }
        : { nome: null, imagem: null, diasFechados };
    } catch {
      return { nome: null, imagem: null, diasFechados };
    }
  },
  head: ({ params, loaderData }) => {
    const shopName =
      loaderData?.nome ??
      params.shopSlug
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    return seoMeta({
      ...(loaderData?.imagem ? { image: loaderData.imagem } : {}),
      title: `Agendar Horário em ${shopName} — Brizu`,
      description: `Agende seu horário online em ${shopName} pelo Brizu. Simples, rápido e com confirmação automática via WhatsApp.`,
      path: `/agendar/${params.shopSlug}`,
      // Fluxo de agendamento: conteúdo quase igual ao da página da empresa
      // (/$slug), que é a que deve aparecer na busca. Só o canonical aponta
      // para ela (o Google não recomenda somar noindex a canonical para outra
      // página); o og:url continua sendo este link, para a prévia levar ao fluxo.
      canonicalPath: `/${params.shopSlug}`,
    });
  },
  component: BookingWizard,
});

function readBookingDraft(shopSlug: string): BookingDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(BOOKING_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BookingDraft>;
    return parsed.shopSlug === shopSlug && typeof parsed.shopId === "string"
      ? (parsed as BookingDraft)
      : null;
  } catch {
    return null;
  }
}

function writeBookingDraft(draft: BookingDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(BOOKING_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Aba privada, cota cheia ou armazenamento bloqueado: o agendamento segue
    // sem rascunho (só não é retomado se a pessoa recarregar a página).
  }
}

function clearBookingDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(BOOKING_DRAFT_KEY);
  } catch {
    // armazenamento bloqueado: nada a limpar
  }
}

function BookingWizard() {
  const { shopSlug } = Route.useParams();
  const diasFechados = Route.useLoaderData()?.diasFechados ?? SEM_DIAS_FECHADOS;
  const [authResolved, setAuthResolved] = useState(false);
  const [authedUser, setAuthedUser] = useState<{ id: string; email: string | null } | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [shop, setShop] = useState<Shop | null>(null);
  const [shopLoading, setShopLoading] = useState(true);
  const [shopError, setShopError] = useState<string | null>(null);

  const [services, setServices] = useState<Service[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [service, setService] = useState<Service | null>(null);
  const [professional, setProfessional] = useState<Professional | null>(null);
  const [date, setDate] = useState<Date | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [holdId, setHoldId] = useState<string | null>(null);
  const [holdExpiresAt, setHoldExpiresAt] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<BookingConfirmationData | null>(null);
  const releaseRef = useRef<string | null>(null);
  releaseRef.current = holdId;

  const handleRelease = useCallback(async () => {
    if (releaseRef.current) {
      const id = releaseRef.current;
      setHoldId(null);
      setHoldExpiresAt(null);
      await releaseHold(id);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (releaseRef.current) {
        void releaseHold(releaseRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      setAuthedUser(
        data.session?.user
          ? { id: data.session.user.id, email: data.session.user.email ?? null }
          : null,
      );
      setAuthResolved(true);
      const draft = readBookingDraft(shopSlug);
      if (data.session?.user && draft && !rascunhoComDataRuim(draft, diasFechados)) {
        if (draft.time) setStep(6);
      }
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      setAuthedUser(
        session?.user ? { id: session.user.id, email: session.user.email ?? null } : null,
      );
      const draft = readBookingDraft(shopSlug);
      if (
        event === "SIGNED_IN" &&
        draft &&
        draft.time &&
        !rascunhoComDataRuim(draft, diasFechados)
      ) {
        setStep(6);
      }
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [shopSlug, diasFechados]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setShopLoading(true);
      const { data: s, error } = await supabase
        .from("marketplace_shops" as never)
        .select("*")
        .eq("slug", shopSlug)
        .eq("business_type", "barbearia")
        .maybeSingle();
      if (cancelled) return;
      if (error || !s) {
        /*
         * NÃO dizer "Barbearia não encontrada" aqui.
         *
         * Esta consulta lê `marketplace_shops`, que é uma PROJEÇÃO PÚBLICA
         * filtrada por prontidão. Uma barbearia que existe, está configurada e
         * tem dono — mas ainda não tem serviço público vinculado a profissional
         * ativo (o `no_bookable_service_professional` de
         * `shop_ready_for_bookings`) — não aparece nesta projeção.
         *
         * Medido em produção (GOAL-NEXT-01 · REQ-N05): três barbearias reais
         * caíram nesta linha e a página dizia "Barbearia não encontrada." para
         * lojas que existem. O dono tentava abrir o próprio link público e
         * concluía que o sistema havia perdido a loja.
         *
         * A mensagem abaixo é a MESMA que o caminho de prontidão usa logo
         * adiante: as duas condições são idênticas do ponto de vista de quem
         * tenta agendar. E ela dá uma saída (falar com o estabelecimento).
         */
        setShopError(
          "Esta empresa ainda não está recebendo agendamentos online. Fale direto com o estabelecimento.",
        );
        setShopLoading(false);
        return;
      }
      const shopRow = s as unknown as Shop;
      setShop(shopRow);

      /*
       * PRONTIDÃO REAL antes de oferecer o fluxo. Estar visível no marketplace não
       * é o mesmo que estar pronta para atender: `bookings_enabled` nasce `true` por
       * DEFAULT no banco, e havia barbearia publicada sem UM serviço e sem UM
       * profissional. O servidor já recusa (book_appointment_guest devolve
       * 'shop_not_ready_for_booking'), mas deixar a pessoa preencher o formulário
       * inteiro para só então falhar é desonesto — a recusa vem aqui, na entrada.
       */
      const { data: pronta, error: readinessError } = await supabase.rpc(
        "dz23_shop_ready_for_booking" as never,
        {
          _shop_id: shopRow.id,
        } as never,
      );
      if (cancelled) return;
      if (readinessError) {
        setShopError(
          "Não foi possível confirmar a agenda desta empresa agora. Tente novamente em instantes.",
        );
        setShopLoading(false);
        return;
      }
      if (pronta !== true) {
        setShopError(
          "Esta empresa ainda não está recebendo agendamentos online. Fale direto com o estabelecimento.",
        );
        setShopLoading(false);
        return;
      }

      const { data: srv, error: servicesError } = await supabase
        .from("public_services" as never)
        .select("*")
        .eq("shop_id", shopRow.id)
        .eq("active", true)
        .order("name");
      if (cancelled) return;
      if (servicesError) {
        setShopError(
          "Não foi possível carregar os serviços desta empresa agora. Tente novamente em instantes.",
        );
        setShopLoading(false);
        return;
      }
      const serviceRows = (srv ?? []) as unknown as Service[];
      setServices(serviceRows);

      const draft = readBookingDraft(shopSlug);
      let professionalRows: Professional[] = [];
      if (draft?.serviceId) {
        const { data: eligible } = await supabase.rpc(
          "list_public_booking_professionals" as never,
          { _shop_id: shopRow.id, _service_id: draft.serviceId } as never,
        );
        if (cancelled) return;
        professionalRows = (eligible ?? []) as unknown as Professional[];
      }
      setProfessionals(professionalRows);

      if (draft && draft.shopId === shopRow.id) {
        const draftService = draft.serviceId
          ? (serviceRows.find((item) => item.id === draft.serviceId) ?? null)
          : null;
        const draftProfessional = draft.professionalId
          ? (professionalRows.find((item) => item.id === draft.professionalId) ?? null)
          : null;
        setService(draftService);
        setProfessional(draftProfessional);
        // Rascunho numa data que a loja passou a fechar: descarta data e horário
        // e volta para a escolha de data (que já mostra o dia como fechado).
        const draftDate = dataDoRascunho(draft.date);
        if (rascunhoComDataRuim(draft, diasFechados)) {
          // Persiste o rascunho sem data/horário: nenhum outro caminho (ex.: o
          // efeito de login) volta a promover a etapa 6 com o dia fechado.
          writeBookingDraft({ ...draft, date: null, time: null });
          setDate(null);
          setSlot(null);
          setStep(draftProfessional || draft.professionalId === null ? 3 : 2);
          setShopLoading(false);
          return;
        }
        setDate(draftDate);

        if (draft.time && draft.duration) {
          setSlot({
            start: new Date(draft.time),
            end: new Date(new Date(draft.time).getTime() + draft.duration * 60_000),
            iso: draft.time,
            label: format(new Date(draft.time), "HH:mm"),
          });
        }

        if (draft.time && draftProfessional) setStep(6);
        else if (draftDate) setStep(4);
        else if (draft.professionalId) setStep(3);
        else if (draft.serviceId) setStep(2);
      }
      setShopLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [shopSlug, diasFechados]);

  if (shopLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground motion-reduce:animate-none" />
      </div>
    );
  }

  if (shopError || !shop) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-4">
        <Card className="p-8 text-center max-w-md">
          <h1 className="text-xl font-semibold">Agendamento indisponível</h1>
          <p className="text-sm text-muted-foreground mt-2">
            {shopError ?? "Confira o link e tente novamente."}
          </p>
          <Link to="/" className="mt-4 inline-block text-primary hover:underline">
            Ir para o site
          </Link>
        </Card>
      </div>
    );
  }

  if (confirmation) {
    return (
      <ConfirmationScreen
        shopName={shop.name}
        {...confirmation}
        onNewBooking={() => {
          setConfirmation(null);
          setService(null);
          setProfessional(null);
          setDate(null);
          setSlot(null);
          clearBookingDraft();
          setStep(1);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <PublicHeader />
      <div id="main-content" className="sr-only">
        Conteúdo principal de agendamento
      </div>
      {/* <div>, não <header>: o cabeçalho fixo global já é o `banner` da página.
          Dois banners na árvore de acessibilidade quebram a navegação por
          landmarks — medido, esta rota tinha banner=2. */}
      {/* espaço do topo = altura medida do cabeçalho fixo + recorte da tela (item 12);
          7rem é a altura dele antes da primeira medição */}
      <div className="border-b border-border bg-background pt-[calc(var(--altura-cabecalho,7rem)_+_env(safe-area-inset-top))]">
        <div className="mx-auto max-w-2xl px-4 py-4 flex items-center gap-3">
          <Scissors className="h-5 w-5 text-primary" />
          <div className="min-w-0">
            <div className="font-semibold truncate">{shop.name}</div>
            <div className="text-xs text-muted-foreground">Etapa {step} de 6</div>
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-2xl px-4 py-6 flex-1 w-full">
        <BookingProgress
          step={step}
          service={service}
          professional={professional}
          date={date}
          slot={slot}
        />

        {step > 1 && (
          <Button
            variant="ghost"
            size="sm"
            className="mb-3"
            onClick={() => {
              if (step === 5) void handleRelease();
              setStep((s) => (s - 1) as Step);
            }}
          >
            <ChevronLeft className="h-4 w-4 mr-1" /> Voltar
          </Button>
        )}

        {step === 1 && (
          <StepService
            services={services}
            onPick={async (s) => {
              const { data: eligible, error } = await supabase.rpc(
                "list_public_booking_professionals" as never,
                { _shop_id: shop.id, _service_id: s.id } as never,
              );
              if (error) {
                toast.error("Não foi possível carregar os profissionais deste serviço.");
                return;
              }
              setProfessionals((eligible ?? []) as unknown as Professional[]);
              setService(s);
              setProfessional(null);
              setDate(null);
              setSlot(null);
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: s.id,
                serviceName: s.name,
                professionalId: null,
                professionalName: null,
                date: null,
                time: null,
                duration: s.duration_minutes,
                price: s.price,
              });
              setStep(2);
            }}
          />
        )}
        {step === 2 && service && (
          <StepProfessional
            professionals={professionals}
            onPick={(p) => {
              setProfessional(p);
              setDate(null);
              setSlot(null);
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: service.id,
                serviceName: service.name,
                professionalId: p?.id ?? null,
                professionalName: p?.name ?? "Sem preferência",
                date: null,
                time: null,
                duration: service.duration_minutes,
                price: service.price,
              });
              setStep(3);
            }}
          />
        )}
        {step === 3 && service && (
          <StepDate
            date={date}
            diasFechados={diasFechados}
            onPick={(d) => {
              setDate(d);
              setSlot(null);
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: service.id,
                serviceName: service.name,
                professionalId: professional?.id ?? null,
                professionalName: professional?.name ?? null,
                date: format(d, "yyyy-MM-dd"),
                time: null,
                duration: service.duration_minutes,
                price: service.price,
              });
              setStep(4);
            }}
          />
        )}
        {step === 4 && service && date && (
          <StepTime
            service={service}
            professional={professional}
            professionals={professionals}
            date={date}
            onTrocarData={() => setStep(3)}
            onPick={(s, p) => {
              setSlot(s);
              if (p) setProfessional(p);
              writeBookingDraft({
                shopId: shop.id,
                shopSlug,
                serviceId: service.id,
                serviceName: service.name,
                professionalId: p?.id ?? professional?.id ?? null,
                professionalName: p?.name ?? professional?.name ?? null,
                date: format(date, "yyyy-MM-dd"),
                time: s.iso,
                duration: service.duration_minutes,
                price: service.price,
              });
              setStep(5);
            }}
          />
        )}
        {step === 5 && service && slot && (
          <StepSummary
            shop={shop}
            service={service}
            professional={professional!}
            slot={slot}
            holdId={holdId}
            holdExpiresAt={holdExpiresAt}
            authResolved={authResolved}
            canHold={false}
            onHoldCreated={(id, exp) => {
              setHoldId(id);
              setHoldExpiresAt(exp);
            }}
            onHoldExpired={() => {
              setHoldId(null);
              setHoldExpiresAt(null);
              setSlot(null);
              setStep(4);
              toast.error("Reserva expirada.");
            }}
            onContinue={() => setStep(6)}
          />
        )}
        {step === 6 && service && slot && (
          <StepClientInfo
            shop={shop}
            service={service}
            professional={professional!}
            slot={slot}
            authedUser={authedUser}
            onBooked={(c) => {
              clearBookingDraft();
              setConfirmation(c);
            }}
          />
        )}
      </main>
      <PublicFooter />
    </div>
  );
}
