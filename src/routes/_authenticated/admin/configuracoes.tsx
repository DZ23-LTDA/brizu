import { CartaoBaixarMeusDados } from "@/components/conta/cartao-baixar-meus-dados";
import { CartaoExcluirConta } from "@/components/conta/cartao-excluir-conta";
import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";
import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, Upload, Play, Send, Bot } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { OrdemDoAgendamento } from "@/components/admin/ordem-do-agendamento";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { previewVoice } from "@/lib/loja/voice-preview.functions";
import { sendSofiaWhatsAppVoiceTest } from "@/lib/sofia/sofia-barber.functions";
import { lookupCep, lookupCnpj } from "@/lib/clientes/lookup.functions";
import { CNPJ_INVALIDO, cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";
import { useServerFn } from "@tanstack/react-start";
import type { NoShowRule } from "@/integrations/supabase/types-helpers";
import type { TablesInsert } from "@/integrations/supabase/types";
import { PublicBookingLink } from "@/components/shop/public-booking-link";
import { RamosEditor } from "@/components/shop/ramos-editor";
import { FusoDaLoja, type RespostaDoFuso } from "@/components/admin/fuso-da-loja";
import { MunicipioDaLoja } from "@/components/admin/municipio-da-loja";
import { AMENITY_DEFS } from "@/components/shop/amenity-defs";
import {
  getShopBanner,
  getShopLogo,
  handleShopBannerError,
  handleShopLogoError,
} from "@/lib/conteudo/default-images";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { MEDIA_BUCKET_UPLOAD_LIMIT_BYTES } from "@/lib/media/image-upload-boundary";
import { createOptimizedSignedImageUrl } from "@/lib/media/storage-image-delivery";
import { HorarioDaSemana } from "@/components/admin/horario-da-semana";
import { erroDoDia, type DiaEditavel } from "@/lib/agenda/expediente/expediente-da-semana";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type VoiceMode = "auto" | "audio_only" | "text_only" | "audio_plus_text";
type VoiceProfile = "premium" | "moderna" | "tradicional";

/**
 * Abas que um link pode abrir direto (?aba=contato), ex.: o aviso do /comecar.
 * "recebimentos" fica de fora de propósito: na lista de abas ele é um link para a
 * rota filha /admin/configuracoes/recebimentos, não uma aba com conteúdo aqui.
 */
const ABAS_DE_CONFIGURACOES = [
  "identidade",
  "contato",
  "redes",
  "horarios",
  "branding",
  "dominio",
  "voz",
] as const;
type AbaDeConfiguracoes = (typeof ABAS_DE_CONFIGURACOES)[number];

export const Route = createFileRoute("/_authenticated/admin/configuracoes")({
  // valor fora da lista é ignorado (abre na Identidade, como antes)
  validateSearch: (s: Record<string, unknown>): { aba?: AbaDeConfiguracoes } =>
    (ABAS_DE_CONFIGURACOES as readonly unknown[]).includes(s.aba)
      ? { aba: s.aba as AbaDeConfiguracoes }
      : {},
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

const DIA_DO_WEEKDAY: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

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

/**
 * As subtelas (/admin/configuracoes/recebimentos e /integracoes) são rotas
 * filhas desta. Sem um <Outlet/>, elas nunca apareciam: a URL mudava e a tela
 * continuava a das Configurações. Com uma filha ativa, mostra só a filha
 * (mesmo padrão do Financeiro).
 */
function SettingsPage() {
  const filhas = useChildMatches();
  if (filhas.length === 0) return <ConfiguracoesGerais />;
  return (
    <div className="space-y-3 p-4 md:p-6">
      <Link
        to="/admin/configuracoes"
        className="inline-flex min-h-10 any-pointer-coarse:min-h-11 items-center text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        ← Configurações
      </Link>
      <Outlet />
    </div>
  );
}

function ConfiguracoesGerais() {
  // confere de novo aqui: a busca pode chegar sem passar pela validação (ex.: na
  // hidratação), e uma aba que não existe deixaria nenhuma aba selecionada
  const { aba } = Route.useSearch();
  const abaInicial: AbaDeConfiguracoes = (ABAS_DE_CONFIGURACOES as readonly unknown[]).includes(aba)
    ? (aba as AbaDeConfiguracoes)
    : "identidade";
  // controlada: segue a URL também quando ela muda com a tela montada (voltar e
  // avançar do navegador); o clique numa aba troca só a tela, sem mexer na URL
  const [abaAtual, setAbaAtual] = useState<string>(abaInicial);
  useEffect(() => setAbaAtual(abaInicial), [abaInicial]);
  const { shop, loading: loadingShop } = useActiveShop({ kind: "admin" });
  // loja de onde o formulário foi preenchido: na troca de loja, por um render a
  // loja nova chega antes de o efeito trocar os campos; gravar nesse intervalo
  // levaria os dados da anterior para a nova
  const [lojaDoFormulario, setLojaDoFormulario] = useState<string | null>(null);
  const formularioDaLoja = !!shop && lojaDoFormulario === shop.id;
  // a carga do formulário desta loja falhou: o "Salvar tudo" fica desabilitado e
  // diz que é preciso recarregar (sem a regra de no-show, gravar a sobrescreveria)
  const [falhaNaCarga, setFalhaNaCarga] = useState<string | null>(null);
  /** gravar só com o formulário desta loja já carregado; senão avisa */
  function formularioPronto(): boolean {
    if (formularioDaLoja) return true;
    toast.info("Aguarde as configurações desta loja terminarem de carregar.");
    return false;
  }
  // CNPJ, razão social e instância do WhatsApp só voltam para o banco se a leitura
  // deles (só dono/admin) trouxe os valores desta loja; senão a gravação os omite
  // em vez de apagá-los com null
  const [sensiveisDaLoja, setSensiveisDaLoja] = useState<string | null>(null);
  const sensiveisEditaveis = !!shop && sensiveisDaLoja === shop.id;
  // loja em vigor AGORA: consulta iniciada pela pessoa (CEP, CNPJ, upload) que
  // responder depois da troca não preenche o formulário da loja nova
  const lojaAtualRef = useRef<string | null>(shop?.id ?? null);
  lojaAtualRef.current = shop?.id ?? null;
  // a carga do formulário segue o ID da loja, não o objeto: a releitura do
  // contexto que traz outro objeto da MESMA loja não pode zerar o que a dona
  // digitou nem deixar o "Salvar tudo" travado numa carga desnecessária. O efeito
  // lê a loja do render que chegou à tela por esta referência, atualizada no
  // commit (useLayoutEffect roda antes dos efeitos): um render que não chega à
  // tela não troca a loja que o efeito lê
  const idDaLoja = shop?.id ?? null;
  const lojaRef = useRef(shop);
  useLayoutEffect(() => {
    lojaRef.current = shop;
  });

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
  // município na lista do IBGE (feriados da cidade e do estado); nulo = a escolher
  const [codigoIbge, setCodigoIbge] = useState<number | null>(null);
  // o que a loja respondeu em "Agora são 14:32 aí na loja?" (gravado na hora, fora do Salvar tudo)
  const [respostaDoFuso, setRespostaDoFuso] = useState<RespostaDoFuso>({
    escolhido: null,
    confirmadoEm: null,
  });
  // respostas gravadas nesta tela: a releitura do Salvar tudo sabe se ficou velha no caminho
  const respostasDoFusoRef = useRef(0);
  // o endereço atual (para a releitura depois de salvar não pisar no que a dona digitou)
  const enderecoRef = useRef("");
  enderecoRef.current = `${city}|${stateUf}|${codigoIbge ?? ""}`;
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
    const loja = shop?.id ?? null;
    setCepLoading(true);
    try {
      const r = await runCepLookup({ data: { cep: digits } });
      if (lojaAtualRef.current !== loja) return;
      if (r.street && !address) setAddress(r.street);
      if (r.city && !city) setCity(r.city);
      if (r.state && !stateUf) setStateUf(r.state);
      toast.success("Endereço preenchido pelo CEP");
    } catch (e) {
      if (lojaAtualRef.current !== loja) return;
      setCepError(
        mensagemDeErroParaTela(e, "Não foi possível consultar o CEP. Preencha manualmente."),
      );
    } finally {
      setCepLoading(false);
    }
  }

  async function handleCnpjBlur() {
    // texto, não só dígitos: o CNPJ alfanumérico tem letras (TEC-09)
    setCnpjError(null);
    if (!cnpj.trim()) return;
    // valida o texto digitado antes de normalizar: lixo não é "consertado"
    if (!cnpjValido(cnpj)) {
      setCnpjError(CNPJ_INVALIDO);
      return;
    }
    const loja = shop?.id ?? null;
    setCnpjLoading(true);
    try {
      const r = await runCnpjLookup({ data: { cnpj: normalizarCnpj(cnpj) } });
      if (lojaAtualRef.current !== loja) return;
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
      if (lojaAtualRef.current !== loja) return;
      setCnpjError(
        mensagemDeErroParaTela(e, "Não foi possível consultar o CNPJ. Preencha manualmente."),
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
  // só regrava o expediente se a dona mexeu nele nesta tela (Funcionamento
  // também edita a tabela; salvar outro campo aqui não pode desfazer aquilo)
  const [diasAlterados, setDiasAlterados] = useState<ReadonlySet<string>>(new Set());
  // horário como estava ao abrir a tela (conferido antes de gravar)
  const [horasCarregadas, setHorasCarregadas] = useState<BusinessHours>({});
  const alterarHoras = (dia: string, f: (m: BusinessHours) => BusinessHours) => {
    setHoursMap(f);
    setDiasAlterados((s) => new Set(s).add(dia));
  };
  // os sete dias como o componente de horário os edita (a regra única de horario-valido.ts vale aqui também)
  const diasParaEditar: DiaEditavel[] = DAYS.map((d) => {
    const h = hoursMap[d.key] ?? { open: "09:00", close: "19:00", closed: false };
    return {
      weekday: DIA_DO_WEEKDAY[d.key]!,
      existe: true,
      closed: !!h.closed,
      open: h.open ?? "",
      close: h.close ?? "",
      breakStart: "",
      breakEnd: "",
    };
  });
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
    const shop = lojaRef.current;
    if (!shop) {
      setLoading(false);
      return;
    }
    let cancelado = false;
    // nada da loja anterior fica no formulário enquanto esta carrega; e as
    // gravações só voltam quando a carga terminar (setLojaDoFormulario no fim)
    setLojaDoFormulario(null);
    setFalhaNaCarga(null);
    setSensiveisDaLoja(null);
    setRule(null);
    setPenalty(0);
    setHours(24);
    setLogoUrl(null);
    setCoverUrl(null);
    setCepError(null);
    setCnpjError(null);
    const s = shop as unknown as Record<string, unknown>;
    setName(shop.name);
    setPhone(shop.phone ?? "");
    setWhatsapp("");
    setLogoPath((s.logo_url as string) ?? null);
    setCoverPath((s.cover_url as string) ?? null);
    setAddress((s.address as string) ?? "");
    setCity((s.city as string) ?? "");
    setStateUf(((s.state as string) ?? "").trim().toUpperCase());
    setCodigoIbge((s.codigo_ibge as number | null) ?? null);
    setRespostaDoFuso({
      escolhido: shop.fuso_escolhido,
      confirmadoEm: shop.fuso_confirmado_em,
    });
    setZip((s.zip as string) ?? "");
    setCnpj("");
    setLegalName("");
    setInstagram((s.instagram_url as string) ?? "");
    setFacebook((s.facebook_url as string) ?? "");
    setTiktok((s.tiktok_url as string) ?? "");
    setWebsite((s.website_url as string) ?? "");
    setPaymentMethods((s.payment_methods as string[]) ?? ["pix"]);
    // shops.business_hours é o espelho da tabela business_hours mantido pelo
    // banco (gatilho business_hours_sync_shop_projection e, na loja, o
    // zz_shops_expediente_derivado da migração 20261124001490): ler daqui é
    // ler a tabela
    setHoursMap({ ...DEFAULT_HOURS, ...((s.business_hours as BusinessHours) ?? {}) });
    setHorasCarregadas((s.business_hours as BusinessHours) ?? {});
    setDiasAlterados(new Set());
    setBranding({ ...DEFAULT_BRANDING, ...((s.branding as Branding) ?? {}) });
    setPublicDomain((s.public_domain as string) ?? "");
    setVoiceMode((s.ai_voice_mode as VoiceMode) ?? "auto");
    setVoiceProfile((s.ai_voice_profile as VoiceProfile) ?? "moderna");
    setVoiceEnabled((s.ai_voice_enabled as boolean) ?? true);
    setAmenitiesMap((s.amenities as Record<string, boolean>) ?? {});
    setMarketplaceVisible((s.marketplace_visible as boolean) ?? true);
    setBookingsEnabled((s.bookings_enabled as boolean) ?? true);

    (async () => {
      try {
        const [signedLogo, signedCover, ruleRes, sensRes] = await Promise.all([
          resolveSigned((s.logo_url as string) ?? null),
          resolveSigned((s.cover_url as string) ?? null),
          supabase.from("no_show_rules").select("*").eq("shop_id", shop.id).maybeSingle(),
          // Owner/admin-only sensitive fields (email, cnpj, legal_name, whatsapp_instance,
          // whatsapp_instance_name, mp_preapproval_id). Returns rows only when caller
          // passes the `is_shop_owner` check inside the RPC.
          supabase.rpc("get_shop_sensitive_settings", { _shop_id: shop.id }),
        ]);
        // trocou de loja enquanto lia: a resposta é da anterior, descarta
        if (cancelado) return;
        // sem saber a regra de no-show atual, salvar criaria outra por cima: falha
        if (ruleRes.error) throw ruleRes.error;
        // a RPC só abre para a dona principal: "forbidden" (42501) para gerente/admin
        // é esperado — a tela segue e a gravação omite os campos sensíveis. Outro
        // erro (rede etc.) bloqueia como os demais.
        const erroSensiveis = (sensRes as { error?: { code?: string } | null }).error;
        if (erroSensiveis && erroSensiveis.code !== "42501") throw erroSensiveis;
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
          setSensiveisDaLoja(shop.id);
        }
        // só agora o formulário inteiro é desta loja (regra, sensíveis e imagens
        // incluídos): as gravações conferem isso
        setLojaDoFormulario(shop.id);
      } catch {
        // sem a carga completa as gravações continuam bloqueadas: liberar aqui
        // gravaria valores padrão por cima da regra de no-show de verdade
        if (cancelado) return;
        setFalhaNaCarga(shop.id);
        toast.error("Não foi possível carregar as configurações desta loja. Recarregue a página.");
      } finally {
        if (!cancelado) setLoading(false);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [idDaLoja, loadingShop]);

  async function uploadAsset(file: File, kind: "logo" | "cover") {
    if (!shop || !formularioPronto()) return;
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
      toast.error(mensagemDeErroParaTela(error));
      return;
    }
    const signed = await resolveSigned(path);
    if (lojaAtualRef.current !== shop.id) return;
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
    if (!shop || !formularioPronto()) return;
    // só os dias que a dona mexeu aqui: abertura igual ao fechamento (ou sem hora) não é gravada (F20)
    const diaComErro = diasParaEditar.find((d) => {
      const chave = DAYS.find((x) => DIA_DO_WEEKDAY[x.key] === d.weekday)?.key ?? "";
      return diasAlterados.has(chave) && erroDoDia(d) !== null;
    });
    if (diaComErro) {
      const nome = DAYS.find((x) => DIA_DO_WEEKDAY[x.key] === diaComErro.weekday)?.label;
      toast.error(`${nome}: ${erroDoDia(diaComErro)}`);
      return;
    }
    // CNPJ inválido não é gravado: antes o salvamento aceitava qualquer texto
    // (revisão DeepSeek, TEC-09). Vazio continua valendo como "sem CNPJ".
    if (sensiveisDaLoja === shop.id && cnpj.trim() && !cnpjValido(cnpj)) {
      setCnpjError(CNPJ_INVALIDO);
      toast.error(CNPJ_INVALIDO);
      return;
    }
    setSaving(true);
    const enderecoEnviado = `${city}|${stateUf}|${codigoIbge ?? ""}`;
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
        logo_url: logoPath,
        cover_url: coverPath,
        address: address || null,
        city: city || null,
        state: stateUf || null,
        // escolhido: o banco põe cidade e UF oficiais; nulo com cidade nova: o banco
        // procura o único município com esse nome na UF (nunca adivinha)
        codigo_ibge: codigoIbge,
        zip: zip || null,
        // só com os valores reais lidos desta loja (senão ficam como estão no banco)
        ...(sensiveisDaLoja === shop.id
          ? {
              whatsapp_instance: whatsapp || null,
              cnpj: normalizarCnpj(cnpj) || null,
              legal_name: legalName || null,
            }
          : {}),
        instagram_url: instagram || null,
        facebook_url: facebook || null,
        tiktok_url: tiktok || null,
        website_url: website || null,
        payment_methods: paymentMethods.length > 0 ? paymentMethods : ["pix"],
        amenities: amenitiesMap,
        branding,
        public_domain: publicDomain || null,
        ai_voice_mode: voiceMode,
        ai_voice_profile: voiceProfile,
        ai_voice_enabled: voiceEnabled,
      })
      .eq("id", shop.id);

    // Expediente: a tabela business_hours é a fonte única (motor de horários,
    // Funcionamento, página pública via espelho no banco). Só grava se a dona
    // mudou o horário aqui; upsert por dia preserva o intervalo (break_*).
    if (!error && diasAlterados.size > 0) {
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
        // só os dias mexidos aqui; os outros ficam como estão na tabela
        if (!diasAlterados.has(k)) continue;
        const weekday = DAY_TO_WEEKDAY[k];
        if (weekday === undefined) continue;
        rows.push({
          shop_id: shop.id,
          weekday,
          opens_at: v.open || null,
          closes_at: v.close || null,
          closed: !!v.closed,
        });
      }

      /*
       * Gravação por (loja, dia): nunca apaga o expediente (antes era DELETE +
       * INSERT, e uma falha no INSERT deixava a loja sem horário nenhum).
       */
      if (rows.length > 0) {
        // Compare-and-swap de todos os dias numa transação só (RPC
        // salvar_expediente_cas): cada dia só muda se ainda tem o horário que
        // esta tela leu ao abrir (comparado por minuto). Mudou em outra tela/aba
        // = nada é gravado e a dona vê quais dias conflitaram. O intervalo
        // (break_*) não é tocado.
        const diaDoWeekday = Object.fromEntries(
          Object.entries(DAY_TO_WEEKDAY).map(([dia, wd]) => [wd, dia]),
        ) as Record<number, string>;
        const dias = rows.map((r) => {
          const antes = horasCarregadas[diaDoWeekday[r.weekday]];
          return {
            weekday: r.weekday,
            opens_at: r.opens_at ?? "",
            closes_at: r.closes_at ?? "",
            closed: !!r.closed,
            antes: antes
              ? { open: antes.open || "", close: antes.close || "", closed: !!antes.closed }
              : null,
          };
        });
        const cas = await supabase.rpc("salvar_expediente_cas", { _shop_id: shop.id, _dias: dias });
        if (cas.error) {
          if (cas.error.code === "BH409") {
            const wds = (cas.error.message.split(":")[1] ?? "").split(",").map(Number);
            const nomes = wds
              .map((wd) => DAYS.find((d) => d.key === diaDoWeekday[wd])?.label ?? String(wd))
              .join(", ");
            toast.error(
              `O horário de ${nomes} mudou em outra tela; nada do expediente foi alterado. Recarregue a página para ver o atual.`,
            );
          } else {
            toast.error(
              mensagemDeErroParaTela(cas.error, "Erro ao gravar horários. Tente de novo."),
            );
          }
          setSaving(false);
          return;
        }
        setDiasAlterados(new Set());
        setHorasCarregadas((h) => {
          const novo = { ...h };
          for (const dia of diasAlterados) if (hoursMap[dia]) novo[dia] = hoursMap[dia];
          return novo;
        });
      }
    }

    setSaving(false);
    if (error) toast.error(mensagemDeErroParaTela(error));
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
      // o banco decide o município (escolhido, ou o único com o nome digitado)
      // e põe cidade e UF oficiais: a tela mostra o que ficou gravado. Só
      // reescreve se a dona não mexeu nesses campos enquanto salvava.
      const loja = shop.id;
      const reler = () =>
        supabase
          .from("shops")
          .select("codigo_ibge, city, state, fuso_escolhido, fuso_confirmado_em")
          .eq("id", loja)
          .maybeSingle();
      let respostas = respostasDoFusoRef.current;
      let releitura = await reler();
      // o relógio foi respondido enquanto a leitura vinha: ela pode ser de antes da resposta
      while (respostas !== respostasDoFusoRef.current) {
        respostas = respostasDoFusoRef.current;
        releitura = await reler();
      }
      const { data: gravado, error: erroReleitura } = releitura;
      if (lojaAtualRef.current === loja) {
        if (erroReleitura || !gravado) {
          toast.warning(
            "Configurações salvas, mas não deu para conferir o município gravado. Recarregue a página.",
          );
          return;
        }
        // mudar para um município de outro fuso desfaz a resposta: a tela pergunta de novo
        setRespostaDoFuso({
          escolhido: gravado.fuso_escolhido,
          confirmadoEm: gravado.fuso_confirmado_em,
        });
        if (enderecoRef.current === enderecoEnviado) {
          setCodigoIbge(gravado.codigo_ibge ?? null);
          setCity(gravado.city ?? "");
          setStateUf((gravado.state ?? "").trim().toUpperCase());
        }
      }
      toast.success("Configurações salvas");
    }
  }

  async function saveRule() {
    if (!shop || !formularioPronto()) return;
    setSavingRule(true);
    const payload = {
      shop_id: shop.id,
      penalty_pct: penalty,
      hours_notice_required: hours,
    };
    const q = rule
      ? supabase.from("no_show_rules").update(payload).eq("id", rule.id).eq("shop_id", shop.id)
      : supabase.from("no_show_rules").insert(payload);
    const { error } = await q;
    setSavingRule(false);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else toast.success("Regras de no-show salvas");
  }

  async function playPreview() {
    setPreviewing(true);
    try {
      if (!shop) return;
      const res = await previewVoice({ data: { shopId: shop.id, profile: voiceProfile } });
      if (!res.ok) {
        toast.error(mensagemDeErroParaTela(res.error, "Falha no preview"));
        return;
      }
      const src = `data:${res.mimetype};base64,${res.base64}`;
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = src;
      await audioRef.current.play();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Erro no preview"));
    } finally {
      setPreviewing(false);
    }
  }

  async function sendVoiceTest() {
    if (!shop || !formularioPronto()) return;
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
        })
        .eq("id", shop.id);
      if (error) throw new Error(error.message);
      const res = await sendSofiaWhatsAppVoiceTest({
        data: { shop_id: shop.id, phone, simulate_audio: simulateAudioTest },
      });
      if (!res.ok) throw new Error(res.error || res.skipped || "Teste não enviado");
      toast.success("Teste enviado para o WhatsApp informado");
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Falha ao enviar teste"));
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
    // O cadastro da empresa (com os ramos) fica num lugar só: /comecar.
    return (
      <div className="space-y-6 max-w-2xl">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Criar empresa</h1>
          <p className="text-sm text-muted-foreground">
            Você ainda não cadastrou sua empresa. Comece agora.
          </p>
        </div>
        <Card className="p-6 space-y-4">
          <p className="text-sm text-muted-foreground">
            O cadastro pergunta o seu ramo (salão, barbearia, estética, tattoo, massagem, pilates e
            personal, entre outros) para o painel já vir do jeito certo.
          </p>
          <Button asChild>
            <Link to="/comecar">Cadastrar minha empresa</Link>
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
        <div className="flex flex-col items-end gap-1">
          <Button
            onClick={saveAll}
            disabled={saving || !formularioDaLoja}
            aria-describedby={formularioDaLoja ? undefined : "salvar-tudo-motivo"}
          >
            {/* gira só enquanto há algo em andamento; na falha de carga, não */}
            {(saving || (!formularioDaLoja && !(shop && falhaNaCarga === shop.id))) && (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            )}
            Salvar tudo
          </Button>
          {/* sempre montada: o leitor de tela anuncia quando o texto muda */}
          <p id="salvar-tudo-motivo" role="status" className="text-xs text-muted-foreground">
            {formularioDaLoja
              ? ""
              : shop && falhaNaCarga === shop.id
                ? "Não foi possível carregar as configurações. Recarregue a página para salvar."
                : "Carregando as configurações desta loja…"}
          </p>
        </div>
      </div>

      <Tabs value={abaAtual} onValueChange={setAbaAtual}>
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
              <Label htmlFor="cfg-campo-1">Nome</Label>
              <Input id="cfg-campo-1" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <RamosEditor shopId={shop.id} ramosAtuais={shop.ramos} />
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
              Enquanto a empresa ainda não tem serviços e horários no jeito, dá para mantê-la fora
              do catálogo público sem perder nada do painel.
            </p>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="mkt-visible">Aparecer no catálogo público</Label>
                <p className="text-xs text-muted-foreground">
                  Mostra a empresa em /sou-cliente, na busca e no sitemap.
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
                  Libera o link público de agendamento. Ligar aqui também publica a empresa no
                  marketplace, porque é de lá que o link lê os dados.
                </p>
              </div>
              <Switch
                id="bookings-enabled"
                checked={bookingsEnabled}
                onCheckedChange={setBookingsEnabled}
              />
            </div>
            {shop && <OrdemDoAgendamento shopId={shop.id} />}
          </Card>
        </TabsContent>

        <TabsContent value="contato" className="space-y-4 pt-4">
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold">Contato & Endereço</h2>
            {!sensiveisEditaveis && formularioDaLoja && (
              <p className="text-xs text-muted-foreground">
                Instância do WhatsApp, CNPJ e razão social só podem ser vistos e alterados pela dona
                da loja.
              </p>
            )}
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="cfg-campo-2">Telefone</Label>
                <Input id="cfg-campo-2" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cfg-campo-3">WhatsApp (instância)</Label>
                <Input
                  id="cfg-campo-3"
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(e.target.value)}
                  disabled={!sensiveisEditaveis}
                />
              </div>
            </div>
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <Label>
                  CNPJ{" "}
                  <span className="text-xs text-muted-foreground">
                    (opcional; preenche os dados sozinho)
                  </span>
                </Label>
                <div className="relative">
                  <Input
                    value={cnpj}
                    onChange={(e) => setCnpj(e.target.value)}
                    onBlur={handleCnpjBlur}
                    placeholder="00.000.000/0000-00"
                    autoCapitalize="characters"
                    maxLength={18}
                    disabled={!sensiveisEditaveis}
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
                  disabled={!sensiveisEditaveis}
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-campo-4">Endereço</Label>
              <Input
                id="cfg-campo-4"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Rua, número, complemento"
              />
            </div>
            <div className="grid md:grid-cols-3 gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="cfg-campo-5">Cidade</Label>
                <Input
                  id="cfg-campo-5"
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    setCodigoIbge(null);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cfg-campo-6">Estado</Label>
                <Input
                  id="cfg-campo-6"
                  value={stateUf}
                  onChange={(e) => {
                    setStateUf(e.target.value.toUpperCase().slice(0, 2));
                    setCodigoIbge(null);
                  }}
                  placeholder="SP"
                />
              </div>
              <div className="grid gap-1.5">
                <Label>
                  CEP{" "}
                  <span className="text-xs text-muted-foreground">
                    (opcional; preenche sozinho)
                  </span>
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
            <MunicipioDaLoja
              uf={stateUf}
              cidade={city}
              codigoIbge={codigoIbge}
              onEscolher={(codigo, nome) => {
                setCodigoIbge(codigo);
                setCity(nome);
              }}
              onTrocar={() => setCodigoIbge(null)}
            />
            {shop && formularioDaLoja && (
              <FusoDaLoja
                key={shop.id}
                shopId={shop.id}
                codigoIbge={codigoIbge}
                emUso={shop.timezone}
                resposta={respostaDoFuso}
                onResposta={(resposta) => {
                  if (lojaAtualRef.current !== shop.id) return;
                  respostasDoFusoRef.current += 1;
                  setRespostaDoFuso(resposta);
                }}
              />
            )}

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
                Destaque as formas de pagamento que o cliente visualiza ao pesquisar sua empresa.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                {PAYMENT_OPTIONS.map((opt) => {
                  const checked = paymentMethods.includes(opt.key);
                  return (
                    <label
                      key={opt.key}
                      className="flex items-center gap-2 text-sm cursor-pointer select-none any-pointer-coarse:min-h-11"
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
                Marque o que sua empresa oferece. Aparece no perfil público.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                {AMENITY_DEFS.map((a) => {
                  const Icon = a.icon;
                  const checked = !!amenitiesMap[a.key];
                  return (
                    <label
                      key={a.key}
                      className="flex items-center gap-2 text-sm cursor-pointer select-none any-pointer-coarse:min-h-11"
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
              <Label htmlFor="cfg-campo-7">Instagram</Label>
              <Input
                id="cfg-campo-7"
                value={instagram}
                onChange={(e) => setInstagram(e.target.value)}
                placeholder="https://instagram.com/sua-empresa"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-campo-8">Facebook</Label>
              <Input
                id="cfg-campo-8"
                value={facebook}
                onChange={(e) => setFacebook(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-campo-9">TikTok</Label>
              <Input id="cfg-campo-9" value={tiktok} onChange={(e) => setTiktok(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-campo-10">Website</Label>
              <Input
                id="cfg-campo-10"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="horarios" className="space-y-4 pt-4">
          <Card className="p-6 space-y-3">
            <h2 className="font-semibold">Horários de funcionamento</h2>
            <HorarioDaSemana
              idBase="cfg-horario"
              dias={diasParaEditar}
              onMudar={(weekday, novo) => {
                const dia = DAYS.find((d) => DIA_DO_WEEKDAY[d.key] === weekday)?.key;
                if (!dia) return;
                alterarHoras(dia, (m) => ({
                  ...m,
                  [dia]: { open: novo.open, close: novo.close, closed: novo.closed },
                }));
              }}
            />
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
              <Label htmlFor="cfg-campo-11">Fonte</Label>
              <Input
                id="cfg-campo-11"
                value={branding.font}
                onChange={(e) => setBranding((b) => ({ ...b, font: e.target.value }))}
                placeholder="Inter"
              />
            </div>
            <div
              className="rounded-md p-4 text-white"
              style={{ background: branding.primary_color, fontFamily: branding.font }}
            >
              Pré-visualização: {name || "sua empresa"}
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
              <Label htmlFor="cfg-campo-12">Endereço atual do link</Label>
              <Input id="cfg-campo-12" value={shop.slug} disabled />
            </div>
            <div className="grid gap-1.5">
              <Label id="rotulo-do-link-publico">Link público de agendamento</Label>
              <PublicBookingLink
                rotuladoPor="rotulo-do-link-publico"
                slug={shop.slug}
                shopName={shop.name ?? undefined}
                publicado={shop.marketplace_visible === true && shop.plan_status === "active"}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cfg-campo-13">Domínio customizado (opcional)</Label>
              <Input
                id="cfg-campo-13"
                value={publicDomain}
                onChange={(e) => setPublicDomain(e.target.value)}
                placeholder="agendar.suaempresa.com"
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
              <Label htmlFor="cfg-campo-14">Antecedência mínima para cancelamento (horas)</Label>
              <Input
                id="cfg-campo-14"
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
                    <SelectItem value="premium">Premium (sage, sofisticada)</SelectItem>
                    <SelectItem value="moderna">Moderna (alloy, neutra)</SelectItem>
                    <SelectItem value="tradicional">Tradicional (verse, calorosa)</SelectItem>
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
                  <Label htmlFor="cfg-campo-15">WhatsApp de teste</Label>
                  <Input
                    id="cfg-campo-15"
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

      <CartaoPasskeys />
      <CartaoBaixarMeusDados />
      <CartaoExcluirConta />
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
