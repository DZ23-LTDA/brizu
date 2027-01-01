import { createFileRoute } from "@tanstack/react-router";
import { useState, useMemo, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Upload,
  Trash2,
  FileSpreadsheet,
  Link2,
  Download,
  Copy,
  RefreshCw,
  Ban,
} from "lucide-react";
import { toast } from "sonner";
import {
  previewMarketplaceImport,
  runMarketplaceImport,
  listMarketplaceImports,
  rollbackMarketplaceImport,
  generateClaimInvitesForImport,
  listClaimableShops,
  generateClaimInviteForShop,
  revokeClaimInviteForShop,
  bulkGenerateClaimInvites,
  runAppBarberImport,
  finalizeAppBarberImport,
} from "@/lib/loja/marketplace-import.functions";
import { baixarCsv, gerarCsv } from "@/lib/comum/csv";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import type { RamoId } from "@/lib/loja/ramos";

const SYSTEM_FIELDS = [
  { value: "", label: "— Ignorar —" },
  { value: "name", label: "Nome" },
  { value: "phone", label: "Telefone" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
  { value: "cnpj", label: "CNPJ" },
  { value: "address", label: "Endereço" },
  { value: "city", label: "Cidade" },
  { value: "state", label: "Estado (UF)" },
  { value: "zip", label: "CEP" },
  { value: "instagram_url", label: "Instagram" },
  { value: "facebook_url", label: "Facebook" },
  { value: "website_url", label: "Website" },
  { value: "latitude", label: "Latitude" },
  { value: "longitude", label: "Longitude" },
  { value: "source_platform", label: "Plataforma origem" },
  { value: "source_url", label: "URL origem" },
  { value: "services_json", label: "Serviços (JSON)" },
  { value: "hours_json", label: "Horários (JSON)" },
  { value: "images_json", label: "Imagens (JSON)" },
  { value: "ramos", label: "Ramo" },
];

/** O seletor não aceita opção de valor vazio (derruba a tela); no mapeamento, coluna ignorada é "". */
const IGNORAR = "ignorar";

const AUTO_MAP: Record<string, string> = {
  nome: "name",
  name: "name",
  razao: "name",
  telefone: "phone",
  phone: "phone",
  celular: "phone",
  whatsapp: "whatsapp",
  wpp: "whatsapp",
  zap: "whatsapp",
  email: "email",
  "e-mail": "email",
  cnpj: "cnpj",
  endereco: "address",
  endereço: "address",
  address: "address",
  cidade: "city",
  city: "city",
  municipio: "city",
  estado: "state",
  state: "state",
  uf: "state",
  cep: "zip",
  zip: "zip",
  instagram: "instagram_url",
  insta: "instagram_url",
  facebook: "facebook_url",
  site: "website_url",
  website: "website_url",
  lat: "latitude",
  latitude: "latitude",
  lng: "longitude",
  longitude: "longitude",
  lon: "longitude",
  plataforma: "source_platform",
  source: "source_platform",
  origem: "source_platform",
  source_url: "source_url",
  url_origem: "source_url",
  link: "source_url",
  servicos: "services_json",
  serviços: "services_json",
  services: "services_json",
  horarios: "hours_json",
  horários: "hours_json",
  hours: "hours_json",
  imagens: "images_json",
  fotos: "images_json",
  images: "images_json",
  ramo: "ramos",
  ramos: "ramos",
};

function autoMap(headers: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of headers) {
    const key = h
      .toString()
      .toLowerCase()
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    out[h] = AUTO_MAP[key] ?? "";
  }
  return out;
}

export const Route = createFileRoute("/_authenticated/platform/imports")({
  component: ImportsPage,
});

function baixarCsvDosConvites(
  convites: Array<{ shop_id: string; name: string; slug: string; claim_url: string }>,
) {
  const linhas = convites.map((i) => [
    i.shop_id,
    i.name,
    i.slug,
    `${window.location.origin}${i.claim_url}`,
  ]);
  baixarCsv(
    `claim-invites-${Date.now()}.csv`,
    gerarCsv([["shop_id", "name", "slug", "claim_url"], ...linhas], ","),
  );
}

function EscolhaDoLote(props: {
  ramos: RamoId[];
  aoMudar: (ramos: RamoId[]) => void;
  desligado: boolean;
}) {
  return (
    <EscolhaDeRamos
      legenda="Ramo do lote (obrigatório)"
      ajuda="Vale para todas as linhas; o primeiro marcado é o principal. Se o arquivo mistura ramos, use uma coluna de ramo. Quem já está no Brizu mantém o ramo que tem. A dona confirma ou troca ao receber."
      {...props}
    />
  );
}

function ImportsPage() {
  const qc = useQueryClient();
  const previewFn = useServerFn(previewMarketplaceImport);
  const runFn = useServerFn(runMarketplaceImport);
  const listFn = useServerFn(listMarketplaceImports);
  const rollbackFn = useServerFn(rollbackMarketplaceImport);
  const listClaimsFn = useServerFn(listClaimableShops);
  const genOneFn = useServerFn(generateClaimInviteForShop);
  const revokeFn = useServerFn(revokeClaimInviteForShop);
  const bulkGenFn = useServerFn(bulkGenerateClaimInvites);

  type ImportRow = Record<string, unknown>;
  type PreviewData = {
    total: number;
    valid: number;
    invalid: number;
    duplicates: number;
    sample: ImportRow[];
  };
  const [filename, setFilename] = useState<string>("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [geocode, setGeocode] = useState(true);
  // um lote é de um ramo só, escolhido por quem importa; arquivo com ramos misturados traz a coluna
  const [ramos, setRamos] = useState<RamoId[]>([]);
  const ramoPorLinha = Object.values(mapping).includes("ramos");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [generatedLinks, setGeneratedLinks] = useState<Record<string, string>>({});
  const [paraDesfazer, setParaDesfazer] = useState<{
    id: string;
    arquivo: string;
    linhas: number;
  } | null>(null);
  const [conviteParaRevogar, setConviteParaRevogar] = useState<{ id: string; nome: string } | null>(
    null,
  );

  // AppBarber-specific batch state
  const isAppBarber =
    headers.length === 3 &&
    headers.includes("url") &&
    headers.includes("path") &&
    headers.includes("text");
  const [abEnrich, setAbEnrich] = useState(true);
  const [abBatchSize, setAbBatchSize] = useState(50);
  const [abRunning, setAbRunning] = useState(false);
  const [abImportId, setAbImportId] = useState<string | null>(null);
  const [abReport, setAbReport] = useState<{
    processed: number;
    created: number;
    duplicates: number;
    errors: number;
    skipped_non_br: number;
    skipped_unparsed: number;
    with_photo: number;
    without_photo: number;
  }>({
    processed: 0,
    created: 0,
    duplicates: 0,
    errors: 0,
    skipped_non_br: 0,
    skipped_unparsed: 0,
    with_photo: 0,
    without_photo: 0,
  });
  const abRunFn = useServerFn(runAppBarberImport);
  const abFinalizeFn = useServerFn(finalizeAppBarberImport);

  const list = useQuery({ queryKey: ["mp-imports"], queryFn: () => listFn() });
  const claimable = useQuery({
    queryKey: ["mp-claimable"],
    queryFn: () => listClaimsFn({ data: {} }),
  });

  const buildAbsolute = (path: string) =>
    typeof window !== "undefined" ? `${window.location.origin}${path}` : path;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Link copiado");
    } catch {
      toast.error("Falha ao copiar");
    }
  };

  const genOneMut = useMutation({
    mutationFn: (shopId: string) => genOneFn({ data: { shop_id: shopId } }),
    onSuccess: (d) => {
      const url = buildAbsolute(d.claim_url);
      setGeneratedLinks((m) => ({ ...m, [d.shop_id]: url }));
      copy(url);
      qc.invalidateQueries({ queryKey: ["mp-claimable"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const revokeMut = useMutation({
    mutationFn: (shopId: string) => revokeFn({ data: { shop_id: shopId } }),
    onSuccess: (_d, shopId) => {
      toast.success("Convite revogado");
      setGeneratedLinks((m) => {
        const next = { ...m };
        delete next[shopId];
        return next;
      });
      qc.invalidateQueries({ queryKey: ["mp-claimable"] });
    },
    // sem toast de erro: a confirmação (ConfirmarAcao) mostra a falha dentro do diálogo
  });

  const bulkMut = useMutation({
    mutationFn: (ids: string[]) => bulkGenFn({ data: { shop_ids: ids } }),
    onSuccess: (d) => {
      toast.success(`${d.generated} convites gerados · ${d.skipped} ignorados`);
      baixarCsvDosConvites(d.invites);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["mp-claimable"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const buildCsv = (
    rows: Array<{
      id: string;
      name: string | null;
      city: string | null;
      state: string | null;
      phone: string | null;
      whatsapp: string | null;
      source_url: string | null;
      claim_status: string | null;
      invite?: { status: string; expires_at: string } | null;
    }>,
    extraLinks: Record<string, string> = {},
  ) => {
    const header = [
      "shop_id",
      "name",
      "city",
      "state",
      "phone",
      "whatsapp",
      "source_url",
      "claim_status",
      "claim_url",
      "invite_status",
      "expires_at",
    ];
    const body = rows
      .filter((s) => s.claim_status === "imported" || s.claim_status === "invited")
      .map((s) => [
        s.id,
        s.name,
        s.city,
        s.state,
        s.phone,
        s.whatsapp,
        s.source_url,
        s.claim_status,
        extraLinks[s.id] ?? generatedLinks[s.id] ?? "",
        s.invite?.status,
        s.invite?.expires_at,
      ]);
    return gerarCsv([header, ...body], ",");
  };

  const exportTableCsv = () => {
    const rows = claimable.data?.shops ?? [];
    baixarCsv(`claimable-shops-${Date.now()}.csv`, buildCsv(rows));
  };

  const generateMissingAndExport = async () => {
    const rows = (claimable.data?.shops ?? []).filter(
      (s) => s.claim_status === "imported" || s.claim_status === "invited",
    );
    const missing = rows.filter(
      (s) => !generatedLinks[s.id] && (!s.invite || s.invite.status !== "active"),
    );
    const extra: Record<string, string> = {};
    if (missing.length) {
      try {
        const d = await bulkGenFn({ data: { shop_ids: missing.map((s) => s.id) } });
        for (const inv of d.invites) extra[inv.shop_id] = buildAbsolute(inv.claim_url);
        toast.success(`${d.generated} convites gerados`);
        qc.invalidateQueries({ queryKey: ["mp-claimable"] });
      } catch (e) {
        toast.error(mensagemDeErroParaTela(e, "Falha ao gerar convites"));
        return;
      }
    }
    baixarCsv(`claimable-shops-${Date.now()}.csv`, buildCsv(rows, extra));
  };

  const onFile = useCallback(async (file: File) => {
    setFilename(file.name);
    setPreview(null);
    setRamos([]);
    const ext = file.name.split(".").pop()?.toLowerCase();
    let parsed: ImportRow[] = [];
    if (ext === "xlsx" || ext === "xls") {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf);
      const ws = wb.Sheets[wb.SheetNames[0]];
      parsed = XLSX.utils.sheet_to_json(ws, { defval: "" });
    } else {
      const text = await file.text();
      const out = Papa.parse(text, { header: true, skipEmptyLines: true });
      parsed = out.data as ImportRow[];
    }
    if (!parsed.length) {
      toast.error("Arquivo vazio");
      return;
    }
    const hdrs = Object.keys(parsed[0]);
    setHeaders(hdrs);
    setRows(parsed);
    setMapping(autoMap(hdrs));
    toast.success(`${parsed.length} linhas carregadas`);
  }, []);

  const previewMut = useMutation({
    mutationFn: () => previewFn({ data: { rows, mapping } }),
    onSuccess: (d) => {
      setPreview(d);
      toast.success("Preview gerado");
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const runMut = useMutation({
    mutationFn: () =>
      runFn({
        data: { rows, mapping, filename, geocode, ramos: ramoPorLinha ? undefined : ramos },
      }),
    onSuccess: (d) => {
      toast.success(
        `Importado: ${d.created} criadas · ${d.updated} atualizadas · ${d.duplicates} dup · ${d.ignored} ignoradas · ${d.errors} erro · ${d.ignored_placeholder_image ?? 0} img placeholder`,
      );
      setRows([]);
      setHeaders([]);
      setMapping({});
      setPreview(null);
      setFilename("");
      qc.invalidateQueries({ queryKey: ["mp-imports"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const claimFn = useServerFn(generateClaimInvitesForImport);
  const claimMut = useMutation({
    mutationFn: (id: string) => claimFn({ data: { import_id: id } }),
    onSuccess: (d) => {
      toast.success(`${d.generated} convites gerados`);
      baixarCsvDosConvites(d.invites);
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const rollbackMut = useMutation({
    mutationFn: (id: string) => rollbackFn({ data: { import_id: id } }),
    onSuccess: (d) => {
      const feito =
        d.removed === 0
          ? "Não havia mais estabelecimentos desta importação"
          : `${d.removed} ${d.removed === 1 ? "estabelecimento removido" : "estabelecimentos removidos"}`;
      if (d.marcada) toast.success(feito);
      else
        toast.warning(
          `${feito}, mas o histórico ainda mostra a importação como concluída. Desfaça de novo para corrigir.`,
        );
      qc.invalidateQueries({ queryKey: ["mp-imports"] });
    },
    // sem toast de erro: a confirmação (ConfirmarAcao) mostra a falha dentro do diálogo
  });

  const totals = useMemo(() => {
    const imports = list.data?.imports ?? [];
    return {
      total: imports.reduce(
        (a: number, i: { success_rows: number; duplicate_rows: number; error_rows: number }) =>
          a + i.success_rows,
        0,
      ),
      dup: imports.reduce(
        (a: number, i: { success_rows: number; duplicate_rows: number; error_rows: number }) =>
          a + i.duplicate_rows,
        0,
      ),
      err: imports.reduce(
        (a: number, i: { success_rows: number; duplicate_rows: number; error_rows: number }) =>
          a + i.error_rows,
        0,
      ),
    };
  }, [list.data]);

  return (
    <div className="space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-bold">Importações do Marketplace</h1>
        <p className="text-muted-foreground">Importe estabelecimentos em massa via CSV ou Excel.</p>
      </header>

      <div className="grid grid-cols-3 gap-4">
        <Card className="p-4">
          <div className="text-muted-foreground text-sm">Total importado</div>
          <div className="text-2xl font-bold">{totals.total}</div>
        </Card>
        <Card className="p-4">
          <div className="text-muted-foreground text-sm">Duplicados</div>
          <div className="text-2xl font-bold">{totals.dup}</div>
        </Card>
        <Card className="p-4">
          <div className="text-muted-foreground text-sm">Erros</div>
          <div className="text-2xl font-bold">{totals.err}</div>
        </Card>
      </div>

      <Card className="p-6">
        <h2 className="font-semibold mb-3 flex items-center gap-2">
          <Upload className="size-4" /> 1. Upload
        </h2>
        <label className="border-2 border-dashed rounded-lg p-8 flex flex-col items-center gap-2 cursor-pointer hover:bg-muted/50 transition">
          <FileSpreadsheet className="size-8 text-muted-foreground" />
          <span className="text-sm">{filename || "Arraste ou clique para enviar CSV / XLSX"}</span>
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          />
        </label>
        <a
          href="/template-marketplace-import.csv"
          download
          className="text-sm text-primary hover:underline mt-3 inline-flex items-center any-pointer-coarse:min-h-11"
        >
          Baixar template oficial (AppBarber-compatible)
        </a>
      </Card>

      {isAppBarber && (
        <Card className="p-6 border-primary/40">
          <h2 className="font-semibold mb-1">Detectado CSV do AppBarber ({rows.length} linhas)</h2>
          <p className="text-muted-foreground text-sm mb-4">
            Parse automático de nome/endereço/cidade/UF, dedup por <code>source_url</code> · fotos
            extraídas via best-effort (AppBarber bloqueia bots, então a maioria ficará com imagem
            padrão Brizu e <code>has_real_photos=false</code>).
          </p>

          <div className="grid grid-cols-2 gap-4 mb-4">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={abEnrich}
                onChange={(e) => setAbEnrich(e.target.checked)}
                disabled={abRunning}
              />
              Tentar extrair fotos reais (best-effort)
            </label>
            <label className="flex items-center gap-2 text-sm">
              Tamanho do lote:
              <input
                type="number"
                min={10}
                max={200}
                value={abBatchSize}
                onChange={(e) =>
                  setAbBatchSize(Math.max(10, Math.min(200, Number(e.target.value) || 50)))
                }
                disabled={abRunning}
                className="w-20 rounded border border-input px-2 py-1 text-sm"
              />
            </label>
          </div>

          <div className="mb-4">
            <EscolhaDoLote ramos={ramos} aoMudar={setRamos} desligado={abRunning} />
          </div>

          <div className="grid grid-cols-4 gap-3 mb-4 text-sm">
            <Badge variant="outline">Processadas: {abReport.processed}</Badge>
            <Badge className="bg-status-sucesso text-white">Criadas: {abReport.created}</Badge>
            <Badge variant="secondary">Duplicadas: {abReport.duplicates}</Badge>
            <Badge variant="destructive">Erros: {abReport.errors}</Badge>
            <Badge variant="outline">Não-BR: {abReport.skipped_non_br}</Badge>
            <Badge variant="outline">Sem parse: {abReport.skipped_unparsed}</Badge>
            <Badge className="bg-status-info text-white">Com foto: {abReport.with_photo}</Badge>
            <Badge variant="outline">Sem foto: {abReport.without_photo}</Badge>
          </div>

          <div className="flex gap-2">
            <Button
              disabled={abRunning || ramos.length === 0}
              onClick={async () => {
                setAbRunning(true);
                setAbReport({
                  processed: 0,
                  created: 0,
                  duplicates: 0,
                  errors: 0,
                  skipped_non_br: 0,
                  skipped_unparsed: 0,
                  with_photo: 0,
                  without_photo: 0,
                });
                try {
                  let importId: string | null = null;
                  for (let i = 0; i < rows.length; i += abBatchSize) {
                    const chunk = rows.slice(i, i + abBatchSize) as Array<{
                      url: string;
                      path?: string;
                      text: string;
                    }>;
                    const cleaned = chunk
                      .map((r) => ({
                        url: String(r.url ?? "").trim(),
                        path: r.path ?? null,
                        text: String(r.text ?? ""),
                      }))
                      .filter((r) => r.url && r.text);
                    if (!cleaned.length) continue;
                    const res = await abRunFn({
                      data: {
                        rows: cleaned,
                        filename,
                        offset: i,
                        enrich: abEnrich,
                        import_id: importId ?? undefined,
                        ramos,
                      },
                    });
                    importId = res.import_id;
                    setAbImportId(importId);
                    setAbReport((prev) => ({
                      processed: prev.processed + res.processed,
                      created: prev.created + res.created,
                      duplicates: prev.duplicates + res.duplicates,
                      errors: prev.errors + res.errors,
                      skipped_non_br: prev.skipped_non_br + res.skipped_non_br,
                      skipped_unparsed: prev.skipped_unparsed + res.skipped_unparsed,
                      with_photo: prev.with_photo + res.with_photo,
                      without_photo: prev.without_photo + res.without_photo,
                    }));
                  }
                  if (importId) await abFinalizeFn({ data: { import_id: importId } });
                  toast.success("Importação AppBarber concluída");
                  qc.invalidateQueries({ queryKey: ["mp-imports"] });
                  qc.invalidateQueries({ queryKey: ["mp-claimable"] });
                } catch (e) {
                  toast.error(mensagemDeErroParaTela(e, "Falha na importação"));
                } finally {
                  setAbRunning(false);
                }
              }}
            >
              {abRunning
                ? `Importando… ${abReport.processed}/${rows.length}`
                : `Importar ${rows.length} linhas do AppBarber`}
            </Button>
            {abImportId && !abRunning && (
              <Button
                variant="outline"
                onClick={() => {
                  setRows([]);
                  setHeaders([]);
                  setMapping({});
                  setFilename("");
                  setAbImportId(null);
                }}
              >
                Limpar
              </Button>
            )}
          </div>
        </Card>
      )}

      {!isAppBarber && headers.length > 0 && (
        <Card className="p-6">
          <h2 className="font-semibold mb-3">
            2. Mapeamento ({headers.length} colunas · {rows.length} linhas)
          </h2>
          <div className="grid grid-cols-2 gap-3 max-h-80 overflow-y-auto">
            {headers.map((h) => (
              <div key={h} className="flex items-center gap-2">
                <span className="text-sm font-mono w-1/2 truncate">{h}</span>
                <Select
                  value={mapping[h] || IGNORAR}
                  onValueChange={(v) => setMapping((m) => ({ ...m, [h]: v === IGNORAR ? "" : v }))}
                >
                  <SelectTrigger className="w-1/2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SYSTEM_FIELDS.map((f) => (
                      <SelectItem key={f.value} value={f.value || IGNORAR}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-4">
            <Button onClick={() => previewMut.mutate()} disabled={previewMut.isPending}>
              3. Gerar Preview
            </Button>
            <label className="flex items-center gap-2 text-sm ml-4">
              <input
                type="checkbox"
                checked={geocode}
                onChange={(e) => setGeocode(e.target.checked)}
              />
              Geocodificar via CEP (BrasilAPI)
            </label>
          </div>
        </Card>
      )}

      {preview && (
        <Card className="p-6">
          <h2 className="font-semibold mb-3">4. Preview</h2>
          <div className="flex gap-4 mb-4">
            <Badge variant="secondary">Total: {preview.total}</Badge>
            <Badge className="bg-status-sucesso text-white">Válidos: {preview.valid}</Badge>
            <Badge variant="destructive">Inválidos: {preview.invalid}</Badge>
            <Badge variant="outline">Duplicados: {preview.duplicates}</Badge>
          </div>
          {ramoPorLinha ? (
            <p className="mb-4 text-sm text-muted-foreground">
              O ramo vem da coluna do arquivo. Linha sem ramo, ou com um que o Brizu não conhece, é
              recusada. Quem já está no Brizu mantém o ramo que tem.
            </p>
          ) : (
            <div className="mb-4">
              <EscolhaDoLote ramos={ramos} aoMudar={setRamos} desligado={runMut.isPending} />
            </div>
          )}
          <Button
            onClick={() => runMut.mutate()}
            disabled={
              runMut.isPending || preview.valid === 0 || (!ramoPorLinha && ramos.length === 0)
            }
          >
            {runMut.isPending ? "Importando…" : `Importar ${preview.valid} estabelecimentos`}
          </Button>
        </Card>
      )}

      <Card className="p-6">
        <h2 className="font-semibold mb-3">Histórico</h2>
        {list.error && (
          <AvisoDeErro
            mensagem={mensagemDeErroParaTela(list.error, "O histórico não carregou.")}
            onTentar={() => void list.refetch()}
            tentando={list.isFetching}
          />
        )}
        <Table rotuloDaRolagem="Histórico de importações">
          <TableHeader>
            <TableRow>
              <TableHead>Arquivo</TableHead>
              <TableHead>Data</TableHead>
              <TableHead>Total</TableHead>
              <TableHead>OK</TableHead>
              <TableHead>Dup</TableHead>
              <TableHead>Erro</TableHead>
              <TableHead>Status</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(list.data?.imports ?? []).map((i) => (
              <TableRow key={i.id}>
                <TableCell className="font-mono text-xs">{i.filename}</TableCell>
                <TableCell>{new Date(i.created_at).toLocaleString("pt-BR")}</TableCell>
                <TableCell>{i.total_rows}</TableCell>
                <TableCell className="text-status-sucesso-fg ">{i.success_rows}</TableCell>
                <TableCell>{i.duplicate_rows}</TableCell>
                <TableCell className="text-status-erro-fg ">{i.error_rows}</TableCell>
                <TableCell>
                  <Badge variant={i.status === "completed" ? "default" : "outline"}>
                    {i.status}
                  </Badge>
                </TableCell>
                <TableCell className="flex gap-1">
                  {i.status === "completed" && i.success_rows > 0 && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Gerar convites de reivindicação (CSV)"
                        onClick={() => claimMut.mutate(i.id)}
                        disabled={claimMut.isPending}
                      >
                        <Link2 className="size-4" />
                        <Download className="size-3 ml-1" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setParaDesfazer({ id: i.id, arquivo: i.filename, linhas: i.success_rows })
                        }
                        aria-label={
                          i.success_rows === 1
                            ? "Remover o estabelecimento importado"
                            : `Remover os ${i.success_rows} estabelecimentos importados`
                        }
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      <Card className="p-6">
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <div>
            <h2 className="font-semibold">
              Estabelecimentos importados: convites de reivindicação
            </h2>
            <p className="text-muted-foreground text-sm">
              Apenas estabelecimentos com status <code>imported</code> ou <code>invited</code>{" "}
              aparecem aqui.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={selected.size === 0 || bulkMut.isPending}
              onClick={() => bulkMut.mutate(Array.from(selected))}
            >
              <Link2 className="size-4 mr-1" />
              Gerar em massa ({selected.size})
            </Button>
            <Button size="sm" variant="ghost" onClick={exportTableCsv}>
              <Download className="size-4 mr-1" /> Exportar CSV
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={generateMissingAndExport}
              disabled={bulkMut.isPending}
              title="Gera convites para estabelecimentos sem link ativo e exporta CSV completo"
            >
              <Download className="size-4 mr-1" /> Gerar faltantes + CSV
            </Button>
          </div>
        </div>
        <Table rotuloDaRolagem="Estabelecimentos importados para convidar">
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <label className="inline-flex cursor-pointer items-center justify-center any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos"
                    checked={
                      (claimable.data?.shops?.length ?? 0) > 0 &&
                      selected.size === (claimable.data?.shops?.length ?? 0)
                    }
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? new Set((claimable.data?.shops ?? []).map((s) => s.id))
                          : new Set(),
                      )
                    }
                  />
                </label>
              </TableHead>
              <TableHead>Nome</TableHead>
              <TableHead>Cidade/UF</TableHead>
              <TableHead>Telefone / WhatsApp</TableHead>
              <TableHead>Origem</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Convite</TableHead>
              <TableHead>Link</TableHead>
              <TableHead className="text-right">Ações</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(claimable.data?.shops ?? []).map((s) => {
              const link = generatedLinks[s.id];
              const inviteStatus = s.invite?.status ?? "—";
              const eligible = s.claim_status === "imported" || s.claim_status === "invited";
              return (
                <TableRow key={s.id}>
                  <TableCell>
                    <label className="inline-flex cursor-pointer items-center justify-center any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11">
                      <input
                        type="checkbox"
                        checked={selected.has(s.id)}
                        onChange={(e) => {
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(s.id);
                            else next.delete(s.id);
                            return next;
                          });
                        }}
                      />
                    </label>
                  </TableCell>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell>
                    {s.city ?? "—"}/{s.state ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs">
                    {s.phone ?? "—"}
                    {s.whatsapp ? ` · ${s.whatsapp}` : ""}
                  </TableCell>
                  <TableCell>
                    {s.source_url ? (
                      <a
                        href={s.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline text-xs"
                      >
                        abrir
                      </a>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={s.claim_status === "invited" ? "default" : "outline"}>
                      {s.claim_status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        inviteStatus === "active"
                          ? "default"
                          : inviteStatus === "revoked"
                            ? "destructive"
                            : "outline"
                      }
                    >
                      {inviteStatus}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[220px]">
                    {link ? (
                      <code className="text-xs truncate block">{link}</code>
                    ) : s.invite?.status === "active" ? (
                      <span className="text-xs text-muted-foreground">
                        gere novo para ver o link
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    {eligible && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title={
                          s.invite?.status === "active"
                            ? "Gerar novo link (revoga o atual)"
                            : "Gerar link"
                        }
                        onClick={() => genOneMut.mutate(s.id)}
                        disabled={genOneMut.isPending}
                      >
                        {s.invite?.status === "active" ? (
                          <RefreshCw className="size-4" />
                        ) : (
                          <Link2 className="size-4" />
                        )}
                      </Button>
                    )}
                    {link && (
                      <Button size="sm" variant="ghost" title="Copiar" onClick={() => copy(link)}>
                        <Copy className="size-4" />
                      </Button>
                    )}
                    {s.invite?.status === "active" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Revogar convite"
                        onClick={() => setConviteParaRevogar({ id: s.id, nome: s.name })}
                        disabled={revokeMut.isPending}
                      >
                        <Ban className="size-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {(claimable.data?.shops?.length ?? 0) === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="text-center text-muted-foreground py-6">
                  Nenhum estabelecimento importado pendente.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
      <ConfirmarAcao
        aberto={paraDesfazer !== null}
        onFechar={() => setParaDesfazer(null)}
        titulo={
          paraDesfazer?.linhas === 1
            ? "Remover o estabelecimento desta importação?"
            : "Remover os estabelecimentos desta importação?"
        }
        descricao={
          paraDesfazer &&
          `${paraDesfazer.linhas === 1 ? "O estabelecimento importado do arquivo" : `Os ${paraDesfazer.linhas} estabelecimentos importados do arquivo`} ${paraDesfazer.arquivo} ${paraDesfazer.linhas === 1 ? "sai" : "saem"} do cadastro da plataforma.`
        }
        rotuloConfirmar={
          paraDesfazer?.linhas === 1 ? "Remover estabelecimento" : "Remover estabelecimentos"
        }
        onConfirmar={() => (paraDesfazer ? rollbackMut.mutateAsync(paraDesfazer.id) : undefined)}
      />
      <ConfirmarAcao
        aberto={conviteParaRevogar !== null}
        onFechar={() => setConviteParaRevogar(null)}
        titulo="Revogar o convite ativo?"
        descricao={
          conviteParaRevogar &&
          `O link de convite de ${conviteParaRevogar.nome} deixa de funcionar. Para convidar de novo é preciso gerar outro link.`
        }
        rotuloConfirmar="Revogar convite"
        onConfirmar={() =>
          conviteParaRevogar ? revokeMut.mutateAsync(conviteParaRevogar.id) : undefined
        }
      />
    </div>
  );
}
