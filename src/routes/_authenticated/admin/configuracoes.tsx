import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Loader2, Upload, Play, Send, Bot } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { previewVoice } from "@/lib/voice-preview.functions";
import { sendSofiaWhatsAppVoiceTest } from "@/lib/sofia-barber.functions";
import { lookupCep, lookupCnpj } from "@/lib/lookup.functions";
import { useServerFn } from "@tanstack/react-start";
import type { NoShowRule } from "@/integrations/supabase/types-helpers";
import type { TablesInsert } from "@/integrations/supabase/types";
import { PublicBookingLink } from "@/components/shop/public-booking-link";
import { AMENITY_DEFS } from "@/components/shop/amenity-defs";
import {
  getShopBanner,
  getShopLogo,
  handleShopBannerError,
  handleShopLogoError,
} from "@/lib/default-images";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";

type VoiceMode = "auto" | "audio_only" | "text_only" | "audio_plus_text";
type VoiceProfile = "premium" | "moderna" | "tradicional";

export const Route = createFileRoute("/_authenticated/admin/configuracoes")({
  component: SettingsPage,
});

const DAYS: { key: string; label: string }[] = [
  { key: "mon", label: "Segunda" },
  { key: "tue", label: "Terça" },
  { key: "wed", label: "Quarta" },
  { key: "thu", label: "Quinta" },
  { key: "fri", label: "Sexta" },
  { key: "sat", label: "Sábado" },
  { key: "sun", label: "Domingo" },
];

type DayHours = { open: string; close: string; closed: boolean };
type BusinessHours = Record<string, DayHours>;
type Branding = { primary_color: string; accent_color: string; font: string };

const DEFAULT_HOURS: BusinessHours = {
  mon: { open: "09:00", close: "19:00", closed: false },
  tue: { open: "09:00", close: "19:00", closed: false },
  wed: { open: "09:00", close: "19:00", closed: false },
  thu: { open: "09:00", close: "19:00", closed: false },
  fri: { open: "09:00", close: "19:00", closed: false },
  sat: { open: "09:00", close: "18:00", closed: false },
  sun: { open: "09:00", close: "13:00", closed: true },
};

const DEFAULT_BRANDING: Branding = {
  primary_color: "#0ea5e9",
  accent_color: "#f59e0b",
  font: "Inter",
};

function SettingsPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop, loading: loadingShop } = useCurrentShop(user?.id, activeCtx?.shopId);

  // Identidade
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [logoPath, setLogoPath] = useState<string | null>(null);
  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  /*
   * Publicação é opt-in. Uma barbearia nova permanece privada e com agendamento
   * desligado até o proprietário concluir a configuração e ativar cada opção.
   */
  const [marketplaceVisible, setMarketplaceVisible] = useState(false);
  const [bookingsEnabled, setBookingsEnabled] = useState(false);

  // Endereço
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [stateUf, setStateUf] = useState("");
  const [zip, setZip] = useState("");
  const [cnpj, setCnpj] = useState("");
  const [legalName, setLegalName] = useState("");

  // Lookup states (opcionais — não bloqueiam o salvar)
  const [cepLoading, setCepLoading] = useState(false);
  const [cepError, setCepError] = useState<string | null>(null);
  const [cnpjLoading, setCnpjLoading] = useState(false);
  const [cnpjError, setCnpjError] = useState<string | null>(null);
  const runCepLookup = useServerFn(lookupCep);
  const runCnpjLookup = useServerFn(lookupCnpj);

  function onlyDigits(s: string) {
    return (s || "").replace(/\D+/g, "");
  }

  async function handleCepBlur() {
    const digits = onlyDigits(zip);
    setCepError(null);
    if (!digits) return;
    if (digits.length !== 8) {
      setCepError("CEP deve ter 8 dígitos (opcional).");
      return;
    }
    setCepLoading(true);
    try {
      const r = await runCepLookup({ data: { cep: digits } });
      if (r.street && !address) setAddress(r.street);
      if (r.city && !city) setCity(r.city);
      if (r.state && !stateUf) setStateUf(r.state);
      toast.success("Endereço preenchido pelo CEP");
    } catch (e) {
      setCepError(
        (e as Error).message || "Não foi possível consultar o CEP. Preencha manualmente.",
      );
    } finally {
      setCepLoading(false);
    }
  }

  async function handleCnpjBlur() {
    const digits = onlyDigits(cnpj);
    setCnpjError(null);
    if (!digits) return;
    if (digits.length !== 14) {
      setCnpjError("CNPJ deve ter 14 dígitos (opcional).");
      return;
    }
    setCnpjLoading(true);
    try {
      const r = await runCnpjLookup({ data: { cnpj: digits } });
      if (r.razao_social && !legalName) setLegalName(r.razao_social);
      if (!name && (r.nome_fantasia || r.razao_social)) setName(r.nome_fantasia || r.razao_social);
      if (!phone && r.telefone) setPhone(r.telefone);
      if (!zip && r.cep) setZip(r.cep);
      if (!address && r.logradouro) {
        setAddress([r.logradouro, r.numero, r.bairro].filter(Boolean).join(", "));
      }
      if (!city && r.municipio) setCity(r.municipio);
      if (!stateUf && r.uf) setStateUf(r.uf);
      toast.success("Dados da empresa preenchidos pelo CNPJ");
    } catch (e) {
      setCnpjError(
        (e as Error).message || "Não foi possível consultar o CNPJ. Preencha manualmente.",
      );
    } finally {
      setCnpjLoading(false);
    }
  }

  // Redes
  const [instagram, setInstagram] = useState("");
  const [facebook, setFacebook] = useState("");
  const [tiktok, setTiktok] = useState("");
  const [website, setWebsite] = useState("");

  // Formas de pagamento
  const PAYMENT_OPTIONS: { key: string; label: string }[] = [
    { key: "dinheiro", label: "Dinheiro" },
    { key: "cartao_credito", label: "Cartão de Crédito" },
    { key: "cartao_debito", label: "Cartão de Débito" },
    { key: "pix", label: "PIX" },
  ];
  const [paymentMethods, setPaymentMethods] = useState<string[]>(["pix"]);
  function togglePaymentMethod(key: string) {
    setPaymentMethods((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  }

  // Comodidades
  const [amenitiesMap, setAmenitiesMap] = useState<Record<string, boolean>>({});
  function toggleAmenity(key: string) {
    setAmenitiesMap((cur) => ({ ...cur, [key]: !cur[key] }));
  }

  // Horários / Branding / Domínio
  const [hoursMap, setHoursMap] = useState<BusinessHours>(DEFAULT_HOURS);
  const [branding, setBranding] = useState<Branding>(DEFAULT_BRANDING);
  const [publicDomain, setPublicDomain] = useState("");

  // No-show
  const [rule, setRule] = useState<NoShowRule | null>(null);
  const [penalty, setPenalty] = useState(0);
  const [hours, setHours] = useState(24);

  const [saving, setSaving] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [loading, setLoading] = useState(true);

  // Voz Sofia
  const [voiceMode, setVoiceMode] = useState<VoiceMode>("auto");
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfile>("moderna");
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const [simulateAudioTest, setSimulateAudioTest] = useState(true);
  const [sendingVoiceTest, setSendingVoiceTest] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const logoInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

  // Onboarding
  const [onbName, setOnbName] = useState("");
  const [onbSlug, setOnbSlug] = useState("");
  const [onbPhone, setOnbPhone] = useState("");
  const [creating, setCreating] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; slug?: string }>({});

  function validateOnboarding() {
    const n = onbName.trim();
    const s = onbSlug.trim().toLowerCase();
    const errs: { name?: string; slug?: string } = {};
    if (n.length < 3) errs.name = "Nome deve ter ao menos 3 caracteres";
    else if (n.length > 80) errs.name = "Nome deve ter no máximo 80 caracteres";
    if (s.length < 3) errs.slug = "Slug deve ter ao menos 3 caracteres";
    else if (s.length > 40) errs.slug = "Slug deve ter no máximo 40 caracteres";
    else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s))
      errs.slug = "Use letras minúsculas, números e hífens";
    return { name: n, slug: s, errors: errs };
  }

  async function createShop() {
    const v = validateOnboarding();
    setErrors(v.errors);
    if (Object.keys(v.errors).length > 0) return;
    setCreating(true);
    const { data: existing } = await supabase
      .from("shops")
      .select("id")
      .eq("slug", v.slug)
      .maybeSingle();
    if (existing) {
      setCreating(false);
      setErrors({ slug: "Este slug já está em uso" });
      return;
    }
    const { error } = await supabase.rpc("create_shop_with_owner", {
      _name: v.name,
      _slug: v.slug,
      _phone: onbPhone.trim() || undefined,
    });
    setCreating(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Barbearia criada!");
    window.location.reload();
  }

  // Resolve signed URLs for preview
  async function resolveSigned(path: string | null): Promise<string | null> {
    if (!path) return null;
    return createOptimizedSignedImageUrl({
      storage: supabase.storage,
      bucket: "shop-assets",
      path,
      expiresIn: 3600,
    });
  }

  useEffect(() => {
    if (loadingShop) return;
    if (!shop) {
      setLoading(false);
      return;
    }
    const s = shop as unknown as Record<string, unknown>;
    setName(shop.name);
    setPhone(shop.phone ?? "");
    setWhatsapp("");
    setLogoPath((s.logo_url as string) ?? null);
    setCoverPath((s.cover_url as string) ?? null);
    setAddress((s.address as string) ?? "");
    setCity((s.city as string) ?? "");
    setStateUf((s.state as string) ?? "");
    setZip((s.zip as string) ?? "");
    setCnpj("");
    setLegalName("");
    setInstagram((s.instagram_url as string) ?? "");
    setFacebook((s.facebook_url as string) ?? "");
    setTiktok((s.tiktok_url as string) ?? "");
    setWebsite((s.website_url as string) ?? "");
    setPaymentMethods((s.payment_methods as string[]) ?? ["pix"]);
    setHoursMap({ ...DEFAULT_HOURS, ...((s.business_hours as BusinessHours) ?? {}) });
    setBranding({ ...DEFAULT_BRANDING, ...((s.branding as Branding) ?? {}) });
    setPublicDomain((s.public_domain as string) ?? "");
    setVoiceMode((s.ai_voice_mode as VoiceMode) ?? "auto");
    setVoiceProfile((s.ai_voice_profile as VoiceProfile) ?? "moderna");
    setVoiceEnabled((s.ai_voice_enabled as boolean) ?? true);
    setAmenitiesMap((s.amenities as Record<string, boolean>) ?? {});
    setMarketplaceVisible((s.marketplace_visible as boolean) ?? true);
    setBookingsEnabled((s.bookings_enabled as boolean) ?? true);

    (async () => {
      const [signedLogo, signedCover, ruleRes, sensRes] = await Promise.all([
        resolveSigned((s.logo_url as string) ?? null),
        resolveSigned((s.cover_url as string) ?? null),
        supabase.from("no_show_rules").select("*").eq("shop_id", shop.id).maybeSingle(),
        // Owner/admin-only sensitive fields (email, cnpj, legal_name, whatsapp_instance,
        // whatsapp_instance_name, mp_preapproval_id). Returns rows only when caller
        // passes the `is_shop_owner` check inside the RPC.
        supabase.rpc("get_shop_sensitive_settings" as never, { _shop_id: shop.id } as never),
      ]);
      setLogoUrl(signedLogo);
      setCoverUrl(signedCover);
      const r = ruleRes.data as unknown as NoShowRule | null;
      if (r) {
        setRule(r);
        setPenalty(r.penalty_pct);
        setHours(r.hours_notice_required);
      }
      const sensRows = (sensRes as { data?: unknown }).data as
        | Array<{
            cnpj?: string | null;
            legal_name?: string | null;
            whatsapp_instance?: string | null;
          }>
        | null
        | undefined;
      const sens = Array.isArray(sensRows) ? sensRows[0] : null;
      if (sens) {
        setCnpj(sens.cnpj ?? "");
        setLegalName(sens.legal_name ?? "");
        setWhatsapp(sens.whatsapp_instance ?? "");
      }
      setLoading(false);
    })();
  }, [shop, loadingShop]);

  async function uploadAsset(file: File, kind: "logo" | "cover") {
    if (!shop) return;
    let prepared: Awaited<ReturnType<typeof prepareBrowserImage>>;
    try {
      prepared = await prepareBrowserImage(file, {
        allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/avif"],
        maxInputBytes: 10 * 1024 * 1024,
        maxBytes: MEDIA_BUCKET_UPLOAD_LIMIT_BYTES["shop-assets"],
        targetBytes: 200 * 1024,
        compressToWebp: true,
      });
    } catch {
      toast.error(
        "Envie uma imagem JPEG, PNG, WebP ou AVIF válida, que possa ser otimizada para até 200 KB.",
      );
      return;
    }
    const ext = prepared.file.name.split(".").pop() ?? "webp";
    const path = `${shop.id}/${kind}-${Date.now()}.${ext}`;
    const { error } = await supabase.storage
      .from("shop-assets")
      .upload(path, prepared.file, { upsert: true, contentType: prepared.file.type });
    if (error) {
      toast.error(error.message);
      return;
    }
    const signed = await resolveSigned(path);
    if (kind === "logo") {
      setLogoPath(path);
      setLogoUrl(signed);
    } else {
      setCoverPath(path);
      setCoverUrl(signed);
    }
    toast.success(`${kind === "logo" ? "Logo" : "Capa"} carregada`);
  }

  async function saveAll() {
    if (!shop) return;
    setSaving(true);
    const { error } = await supabase
      .from("shops")
      .update({
        name,
        /*
         * O LINK PÚBLICO SEGUE A AGENDA.
         *
         * `/agendar/<slug>` lê a view `marketplace_shops`, que filtra por
         * `marketplace_visible = true`. Aqui a tela tem DOIS switches —
         * "Aparecer no marketplace" e "Aceitar agendamento online" — e só o
         * segundo diz na própria ajuda que "libera o link público de
         * agendamento". Não libera: sozinho ele deixa a loja fora da view.
         *
         * Medido em produção (GOAL-NEXT-01 · REQ-N05): liguei o switch "Aceitar
         * agendamento online", ele gravou `bookings_enabled = true`,
         * `shop_ready_for_bookings` passou a dizer ready=true, o aviso de
         * prontidão do painel desapareceu — e `marketplace_visible` continuou
         * **false**, então a loja seguiu fora de `marketplace_shops` e o link
         * público respondeu "ainda não está recebendo agendamentos".
         *
         * O dono acabou de fazer tudo certo e o produto o contradisse.
         *
         * O DZ23 Beleza já resolve assim, e o comentário de lá diz o porquê
         * (`onboarding.contract.ts`, saveBookingSettings): "Ligar um sem o outro
         * entregaria à cliente um link que não abre."
         *
         * Ligar a agenda LIGA a visibilidade. Desligar a agenda NÃO derruba a
         * vitrine (a loja pode continuar listada sem agendamento online), então
         * a regra é de mão única — é a que não quebra a promessa da etiqueta.
         */
        marketplace_visible: bookingsEnabled ? true : marketplaceVisible,
        bookings_enabled: bookingsEnabled,
        phone: phone || null,
        whatsapp_instance: whatsapp || null,
        logo_url: logoPath,
        cover_url: coverPath,
        address: address || null,
        city: city || null,
        state: stateUf || null,
        zip: zip || null,
        cnpj: onlyDigits(cnpj) || null,
        legal_name: legalName || null,
        instagram_url: instagram || null,
        facebook_url: facebook || null,
        tiktok_url: tiktok || null,
        website_url: website || null,
        payment_methods: paymentMethods.length > 0 ? paymentMethods : ["pix"],
        amenities: amenitiesMap,
        business_hours: hoursMap,
        branding,
        public_domain: publicDomain || null,
        ai_voice_mode: voiceMode,
        ai_voice_profile: voiceProfile,
        ai_voice_enabled: voiceEnabled,
      } as never)
      .eq("id", shop.id);

    // Sincroniza tabela business_hours (fonte primária do motor de disponibilidade).
    // Mantém o jsonb shops.business_hours acima (alimenta marketplace_shops/perfil público).
    if (!error) {
      const DAY_TO_WEEKDAY: Record<string, number> = {
        sun: 0,
        mon: 1,
        tue: 2,
        wed: 3,
        thu: 4,
        fri: 5,
        sat: 6,
      };
      /*
       * Montado com o tipo real da tabela em vez de `any`. O `.filter()`
       * anterior não estreitava `weekday`, então a linha só compilava com a
       * checagem desligada — e um dia da semana desconhecido teria ido para o
       * banco como `undefined`.
       */
      const rows: TablesInsert<"business_hours">[] = [];
      for (const [k, v] of Object.entries(hoursMap)) {
        const weekday = DAY_TO_WEEKDAY[k];
        if (weekday === undefined) continue;
        rows.push({
          shop_id: shop.id,
          weekday,
          opens_at: v.closed ? null : v.open || null,
          closes_at: v.closed ? null : v.close || null,
          break_start: null,
          break_end: null,
          closed: !!v.closed,
        });
      }

      /*
       * Só apaga o horário atual se houver um novo para gravar. Antes o DELETE
       * era incondicional: um `hoursMap` vazio zerava o funcionamento da loja e,
       * se o INSERT falhasse, o erro era descartado e a barbearia ficava sem
       * horário nenhum — sem nada na tela indicando isso.
       */
      if (rows.length > 0) {
        const del = await supabase.from("business_hours").delete().eq("shop_id", shop.id);
        if (del.error) {
          toast.error("Erro ao atualizar horários: " + del.error.message);
          setSaving(false);
          return;
        }
        const ins = await supabase.from("business_hours").insert(rows);
        if (ins.error) {
          toast.error("Erro ao gravar horários: " + ins.error.message);
          setSaving(false);
          return;
        }
      }
    }

    setSaving(false);
    if (error) toast.error(error.message);
    else {
      /*
       * Sincroniza o switch com o que a regra GRAVOU.
       *
       * O update acima força `marketplace_visible: true` quando
       * `bookings_enabled` é true (o link público lê a view `marketplace_shops`,
       * filtrada por essa coluna). Mas isso acontece só no banco: o estado do
       * componente continua false, e o switch "Aparecer no marketplace" segue
       * desenhado como desligado numa loja que já está publicada.
       *
       * Medido em produção: banco `marketplace_visible = true`, catálogo abrindo
       * normalmente, e o switch mostrando desligado. Banco certo, tela errada —
       * o mesmo tipo de incoerência que fez o dono desconfiar do produto antes.
       */
      if (bookingsEnabled && !marketplaceVisible) setMarketplaceVisible(true);
      toast.success("Configurações salvas");
    }
  }

  async function saveRule() {
    if (!shop) return;
    setSavingRule(true);
    const payload = {
      shop_id: shop.id,
      penalty_pct: penalty,
      hours_notice_required: hours,
    };
    const q = rule
      ? supabase.from("no_show_rules").update(payload).eq("id", rule.id)
      : supabase.from("no_show_rules").insert(payload);
    const { error } = await q;
    setSavingRule(false);
    if (error) toast.error(error.message);
    else toast.success("Regras de no-show salvas");
  }

  async function playPreview() {
    setPreviewing(true);
    try {
      const res = await previewVoice({ data: { profile: voiceProfile } });
      if (!res.ok) {
        toast.error(res.error || "Falha no preview");
        return;
      }
      const src = `data:${res.mimetype};base64,${res.base64}`;
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = src;
      await audioRef.current.play();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro no preview");
    } finally {
      setPreviewing(false);
    }
  }

  async function sendVoiceTest() {
    if (!shop) return;
    const phone = testPhone.replace(/\D/g, "");
    if (phone.length < 10) {
      toast.error("Digite um WhatsApp válido com DDD");
      return;
    }
    setSendingVoiceTest(true);
    try {
      const { error } = await supabase
        .from("shops")
        .update({
          ai_voice_mode: voiceMode,
          ai_voice_profile: voiceProfile,
          ai_voice_enabled: voiceEnabled,
        } as never)
        .eq("id", shop.id);
      if (error) throw new Error(error.message);
      const res = await sendSofiaWhatsAppVoiceTest({
        data: { shop_id: shop.id, phone, simulate_audio: simulateAudioTest },
      });
      if (!res.ok) throw new Error(res.error || res.skipped || "Teste não enviado");
      toast.success("Teste enviado para o WhatsApp informado");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Falha ao enviar teste");
    } finally {
      setSendingVoiceTest(false);
    }
  }

  if (loadingShop || loading)
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );

  if (!shop) {
    return (
      <div className="space-y-6 max-w-2xl">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Criar barbearia</h1>
          <p className="text-sm text-muted-foreground">
            Você ainda não cadastrou sua barbearia. Comece agora.
          </p>
        </div>
        <Card className="p-6 space-y-4">
          <div className="grid gap-1.5">
            <Label>Nome da barbearia</Label>
            <Input
              value={onbName}
              onChange={(e) => {
                setOnbName(e.target.value);
                if (errors.name) setErrors((p) => ({ ...p, name: undefined }));
              }}
              placeholder="Ex: Barbearia do João"
              aria-invalid={!!errors.name}
            />
            {errors.name && <p className="text-xs text-destructive">{errors.name}</p>}
          </div>
          <div className="grid gap-1.5">
            <Label>Slug (URL pública)</Label>
            <Input
              value={onbSlug}
              onChange={(e) => {
                setOnbSlug(e.target.value.toLowerCase());
                if (errors.slug) setErrors((p) => ({ ...p, slug: undefined }));
              }}
              placeholder="ex: barbearia-do-joao"
              aria-invalid={!!errors.slug}
            />
            {errors.slug ? (
              <p className="text-xs text-destructive">{errors.slug}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Link público: /agendar/{onbSlug || "seu-slug"}
              </p>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label>Telefone (opcional)</Label>
            <Input value={onbPhone} onChange={(e) => setOnbPhone(e.target.value)} />
          </div>
          <Button onClick={createShop} disabled={creating}>
            {creating && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Criar barbearia
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Configurações</h1>
          <p className="text-sm text-muted-foreground">
            Identidade, endereço, redes, horários, branding e regras operacionais.
          </p>
        </div>
        <Button onClick={saveAll} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
          Salvar tudo
        </Button>
      </div>

      <Tabs defaultValue="identidade">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="identidade">Identidade</TabsTrigger>
          <TabsTrigger value="contato">Contato & Endereço</TabsTrigger>
          <TabsTrigger value="recebimentos" asChild>
            <Link to="/admin/configuracoes/recebimentos">Recebimentos</Link>
          </TabsTrigger>
          <TabsTrigger value="redes">Redes</TabsTrigger>
          <TabsTrigger value="horarios">Horários</TabsTrigger>
          <TabsTrigger value="branding">Branding</TabsTrigger>
          <TabsTrigger value="dominio">Domínio</TabsTrigger>
          {/* Aba No-show removida — gerenciado em "Proteção". */}
          <TabsTrigger value="voz">Voz Sofia</TabsTrigger>
        </TabsList>

        <TabsContent value="identidade" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Identidade</h2>
            <div className="grid gap-1.5">
              <Label>Nome</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid md:grid-cols-2 gap-4">
              <AssetUploader
                label="Logo"
                url={logoUrl}
                onPick={() => logoInput.current?.click()}
                aspect="square"
              />
              <AssetUploader
                label="Capa"
                url={coverUrl}
                onPick={() => coverInput.current?.click()}
                aspect="cover"
              />
            </div>
            <input
              ref={logoInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              hidden
              onChange={(e) => e.target.files?.[0] && uploadAsset(e.target.files[0], "logo")}
            />
            <input
              ref={coverInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif"
              hidden
              onChange={(e) => e.target.files?.[0] && uploadAsset(e.target.files[0], "cover")}
            />
          </Card>

          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Publicação</h2>
            <p className="text-sm text-muted-foreground">
              Enquanto a barbearia ainda não tem serviços e horários no jeito, dá para mantê-la fora
              do catálogo público sem perder nada do painel.
            </p>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="mkt-visible">Aparecer no catálogo público</Label>
                <p className="text-xs text-muted-foreground">
                  Mostra a barbearia em /sou-cliente, na busca e no sitemap.
                </p>
              </div>
              <Switch
                id="mkt-visible"
                checked={marketplaceVisible}
                onCheckedChange={setMarketplaceVisible}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="bookings-enabled">Aceitar agendamento online</Label>
                <p className="text-xs text-muted-foreground">
                  Libera o link público de agendamento. Ligar aqui também publica a barbearia no
                  marketplace, porque é de lá que o link lê os dados.
                </p>
              </div>
              <Switch
                id="bookings-enabled"
                checked={bookingsEnabled}
                onCheckedChange={setBookingsEnabled}
              />
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="contato" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Contato & Endereço</h2>
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label>Telefone</Label>
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>WhatsApp (instância)</Label>
                <Input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} />
              </div>
            </div>
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label>
                  CNPJ{" "}
                  <span className="text-xs text-muted-foreground">
                    (opcional — autopreenche dados)
                  </span>
                </Label>
                <div className="relative">
                  <Input
                    value={cnpj}
                    onChange={(e) => setCnpj(e.target.value)}
                    onBlur={handleCnpjBlur}
                    placeholder="00.000.000/0000-00"
                    maxLength={18}
                  />
                  {cnpjLoading && (
                    <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
                  )}
                </div>
                {cnpjError && <p className="text-xs text-destructive">{cnpjError}</p>}
              </div>
              <div className="grid gap-1.5">
                <Label>
                  Razão Social <span className="text-xs text-muted-foreground">(opcional)</span>
                </Label>
                <Input
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                  placeholder="Nome registrado da empresa"
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>Endereço</Label>
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Rua, número, complemento"
              />
            </div>
            <div className="grid md:grid-cols-3 gap-4">
              <div className="grid gap-1.5">
                <Label>Cidade</Label>
                <Input value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label>Estado</Label>
                <Input
                  value={stateUf}
                  onChange={(e) => setStateUf(e.target.value.toUpperCase().slice(0, 2))}
                  placeholder="SP"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>
                  CEP{" "}
                  <span className="text-xs text-muted-foreground">(opcional — autopreenche)</span>
                </Label>
                <div className="relative">
                  <Input
                    value={zip}
                    onChange={(e) => setZip(e.target.value)}
                    onBlur={handleCepBlur}
                    placeholder="00000-000"
                    maxLength={9}
                  />
                  {cepLoading && (
                    <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
                  )}
                </div>
                {cepError && <p className="text-xs text-destructive">{cepError}</p>}
              </div>
            </div>

            <div className="space-y-4 pt-4 border-t">
              <div className="flex items-center justify-between">
                <div>
                  <Label>Recebimentos e Pagamentos</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    Gerencie como você recebe dos seus clientes (Cartão, PIX, Presencial).
                  </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link to="/admin/configuracoes/recebimentos">Configurar Recebimentos</Link>
                </Button>
              </div>
            </div>

            <div className="space-y-2 pt-4 border-t">
              <Label>Informações no Perfil Público</Label>
              <p className="text-xs text-muted-foreground">
                Destaque as formas de pagamento que o cliente visualiza ao pesquisar sua barbearia.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                {PAYMENT_OPTIONS.map((opt) => {
                  const checked = paymentMethods.includes(opt.key);
                  return (
                    <label
                      key={opt.key}
                      className="flex items-center gap-2 text-sm cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePaymentMethod(opt.key)}
                        className="h-4 w-4"
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t">
              <Label>Comodidades</Label>
              <p className="text-xs text-muted-foreground">
                Marque o que sua barbearia oferece. Aparece no perfil público.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                {AMENITY_DEFS.map((a) => {
                  const Icon = a.icon;
                  const checked = !!amenitiesMap[a.key];
                  return (
                    <label
                      key={a.key}
                      className="flex items-center gap-2 text-sm cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAmenity(a.key)}
                        className="h-4 w-4"
                      />
                      <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
                      <span>{a.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="redes" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Redes Sociais</h2>
            <div className="grid gap-1.5">
              <Label>Instagram</Label>
              <Input
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                placeholder="https://instagram.com/sua-barbearia"
              />
            </div>
            <div className="grid gap-1.5">
              <Label>Facebook</Label>
              <Input value={facebook} onChange={(e) => setFacebook(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label>TikTok</Label>
              <Input value={tiktok} onChange={(e) => setTiktok(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label>Website</Label>
              <Input value={website} onChange={(e) => setWebsite(e.target.value)} />
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="horarios" className="space-y-4 pt-4">
          <Card className="p-6 space-y-3">
            <h2 className="font-semibold">Horários de funcionamento</h2>
            {DAYS.map((d) => {
              const h = hoursMap[d.key] ?? { open: "09:00", close: "19:00", closed: false };
              return (
                <div key={d.key} className="flex items-center gap-3 flex-wrap py-1">
                  <div className="w-24 text-sm font-medium">{d.label}</div>
                  <Switch
                    checked={!h.closed}
                    onCheckedChange={(v) =>
                      setHoursMap((m) => ({ ...m, [d.key]: { ...h, closed: !v } }))
                    }
                  />
                  <Input
                    type="time"
                    className="w-32"
                    value={h.open}
                    disabled={h.closed}
                    onChange={(e) =>
                      setHoursMap((m) => ({ ...m, [d.key]: { ...h, open: e.target.value } }))
                    }
                  />
                  <span className="text-muted-foreground">às</span>
                  <Input
                    type="time"
                    className="w-32"
                    value={h.close}
                    disabled={h.closed}
                    onChange={(e) =>
                      setHoursMap((m) => ({ ...m, [d.key]: { ...h, close: e.target.value } }))
                    }
                  />
                  {h.closed && <span className="text-xs text-muted-foreground">Fechado</span>}
                </div>
              );
            })}
          </Card>
        </TabsContent>

        <TabsContent value="branding" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Branding</h2>
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label>Cor primária</Label>
                <div className="flex gap-2 items-center">
                  <Input
                    type="color"
                    className="w-16 h-10 p-1"
                    value={branding.primary_color}
                    onChange={(e) => setBranding((b) => ({ ...b, primary_color: e.target.value }))}
                  />
                  <Input
                    value={branding.primary_color}
                    onChange={(e) => setBranding((b) => ({ ...b, primary_color: e.target.value }))}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label>Cor de destaque</Label>
                <div className="flex gap-2 items-center">
                  <Input
                    type="color"
                    className="w-16 h-10 p-1"
                    value={branding.accent_color}
                    onChange={(e) => setBranding((b) => ({ ...b, accent_color: e.target.value }))}
                  />
                  <Input
                    value={branding.accent_color}
                    onChange={(e) => setBranding((b) => ({ ...b, accent_color: e.target.value }))}
                  />
                </div>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>Fonte</Label>
              <Input
                value={branding.font}
                onChange={(e) => setBranding((b) => ({ ...b, font: e.target.value }))}
                placeholder="Inter"
              />
            </div>
            <div
              className="rounded-md p-4 text-white"
              style={{ background: branding.primary_color, fontFamily: branding.font }}
            >
              Pré-visualização — {name || "sua barbearia"}
              <div className="text-sm mt-1" style={{ color: branding.accent_color }}>
                Botões e destaques usarão essa cor de acento.
              </div>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="dominio" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Domínio público</h2>
            <div className="grid gap-1.5">
              <Label>Slug atual</Label>
              <Input value={shop.slug} disabled />
            </div>
            <div className="grid gap-1.5">
              <Label>Link público de agendamento</Label>
              <PublicBookingLink slug={shop.slug} shopName={shop.name ?? undefined} />
            </div>
            <div className="grid gap-1.5">
              <Label>Domínio customizado (opcional)</Label>
              <Input
                value={publicDomain}
                onChange={(e) => setPublicDomain(e.target.value)}
                placeholder="agendar.suabarbearia.com"
              />
              <p className="text-xs text-muted-foreground">
                Configure o DNS apontando para o servidor após salvar.
              </p>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="noshow" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Regras de no-show</h2>
            <div className="grid gap-1.5">
              <Label>Penalidade (%)</Label>
              <div className="flex gap-2 flex-wrap">
                {[0, 20, 50, 100].map((v) => (
                  <Button
                    key={v}
                    type="button"
                    variant={penalty === v ? "default" : "outline"}
                    onClick={() => setPenalty(v)}
                  >
                    {v}%
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>Antecedência mínima para cancelamento (horas)</Label>
              <Input
                type="number"
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              />
            </div>
            <Button onClick={saveRule} disabled={savingRule}>
              {savingRule && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Salvar regras
            </Button>
          </Card>
        </TabsContent>
        <TabsContent value="voz" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Voz da Sofia</h2>
            <p className="text-sm text-muted-foreground">
              Configure como a Sofia responde no WhatsApp: somente texto, somente áudio, ambos ou
              modo automático (responde em áudio quando o cliente envia áudio ou em modo inclusivo).
            </p>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label>Modo de resposta</Label>
                <Select value={voiceMode} onValueChange={(v) => setVoiceMode(v as VoiceMode)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Automático (recomendado)</SelectItem>
                    <SelectItem value="text_only">Somente texto</SelectItem>
                    <SelectItem value="audio_only">Somente áudio</SelectItem>
                    <SelectItem value="audio_plus_text">Áudio + texto</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <Label>Perfil de voz</Label>
                <Select
                  value={voiceProfile}
                  onValueChange={(v) => setVoiceProfile(v as VoiceProfile)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="premium">Premium (sage — sofisticada)</SelectItem>
                    <SelectItem value="moderna">Moderna (alloy — neutra)</SelectItem>
                    <SelectItem value="tradicional">Tradicional (verse — calorosa)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <Switch checked={voiceEnabled} onCheckedChange={setVoiceEnabled} id="voice-enabled" />
              <Label htmlFor="voice-enabled" className="cursor-pointer">
                Habilitar geração de áudio (TTS)
              </Label>
            </div>

            <div className="pt-2">
              <Button type="button" variant="outline" onClick={playPreview} disabled={previewing}>
                {previewing ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Play className="h-4 w-4 mr-2" />
                )}
                Ouvir prévia da voz
              </Button>
              <p className="text-xs text-muted-foreground mt-2">
                A prévia usa o perfil selecionado. Salve as configurações para aplicar ao WhatsApp.
              </p>
            </div>

            <div className="border-t pt-4 space-y-3">
              <h3 className="text-sm font-semibold">Enviar teste para meu WhatsApp</h3>
              <div className="grid md:grid-cols-[1fr_auto] gap-3 items-end">
                <div className="grid gap-1.5">
                  <Label>WhatsApp de teste</Label>
                  <Input
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder="Ex: 11999999999"
                    inputMode="tel"
                  />
                </div>
                <Button type="button" onClick={sendVoiceTest} disabled={sendingVoiceTest}>
                  {sendingVoiceTest ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4 mr-2" />
                  )}
                  Enviar teste
                </Button>
              </div>
              <div className="flex items-center gap-3">
                <Switch
                  checked={simulateAudioTest}
                  onCheckedChange={setSimulateAudioTest}
                  id="simulate-audio-test"
                />
                <Label htmlFor="simulate-audio-test" className="cursor-pointer">
                  Simular cliente enviando áudio
                </Label>
              </div>
            </div>
          </Card>
        </TabsContent>
        <TabsContent value="integracoes" className="mt-4">
          <Card className="p-0 border-none bg-transparent shadow-none">
            <div className="flex flex-col items-center justify-center py-12 space-y-4">
              <Bot className="h-12 w-12 text-gold-ink opacity-20" />
              <div className="text-center space-y-1">
                <h3 className="font-bold text-lg">Central de Integrações</h3>
                <p className="text-sm text-muted-foreground">
                  O Gerenciamento de Integrações foi movido para uma página dedicada.
                </p>
              </div>
              <Button asChild>
                <Link to="/admin/configuracoes/integracoes">Acessar Integrações</Link>
              </Button>
            </div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function AssetUploader({
  label,
  url,
  onPick,
  aspect,
}: {
  label: string;
  url: string | null;
  onPick: () => void;
  aspect: "square" | "cover";
}) {
  const imageSrc = aspect === "square" ? getShopLogo(url) : getShopBanner(url);
  const handleImageError = aspect === "square" ? handleShopLogoError : handleShopBannerError;

  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      <div
        className={
          "relative border border-dashed rounded-md flex items-center justify-center bg-muted/30 overflow-hidden " +
          (aspect === "square" ? "aspect-square max-w-[200px]" : "aspect-[3/1]")
        }
      >
        <img
          src={imageSrc}
          alt={label}
          className="w-full h-full object-cover"
          onError={handleImageError}
        />
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onPick}>
        <Upload className="h-4 w-4 mr-2" />
        Enviar {label.toLowerCase()}
      </Button>
    </div>
  );
}
