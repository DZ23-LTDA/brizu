import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { cnpjValido, normalizarCnpj } from "@/lib/comum/cnpj";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { EscolhaDeRamos } from "@/components/shop/escolha-de-ramos";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import {
  dadosDaCriacaoDeLoja,
  platformCreateShopWizard,
} from "@/lib/plataforma/platform-ops.functions";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { PLANO, rotulo } from "@/lib/comum/rotulos";
import { nomesDosRamos, type RamoId } from "@/lib/loja/ramos";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import { TRIAL_DAYS } from "@/lib/financeiro/billing/trial";

export const Route = createFileRoute("/_authenticated/platform/create-shop")({
  component: CreateShopWizardPage,
});

const CHAVE_DO_ENVIO = "brizu:criar-loja:envio";
const chaveDeIdempotencia = (formJson: string) => chaveDoEnvioGuardada(CHAVE_DO_ENVIO, formJson);

const FLAGS = ["marketplace", "sofia", "whatsapp", "finance", "loyalty", "campaigns"];

function CreateShopWizardPage() {
  const navigate = useNavigate();
  const createFn = useServerFn(platformCreateShopWizard);
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    name: "",
    cnpj: "",
    city: "",
    state: "",
    zip: "",
    address: "",
    owner_name: "",
    owner_email: "",
    owner_phone: "",
    plan: "starter" as (typeof TIERS)[number],
    plan_cycle: "monthly" as "monthly" | "sixMonth" | "yearly",
    trial_days: TRIAL_DAYS,
    flags: [...FLAGS],
    ramos: [] as RamoId[],
  });

  const lookupCNPJ = async () => {
    // texto, não só dígitos: o CNPJ alfanumérico tem letras (TEC-09)
    // valida o texto digitado antes de normalizar: lixo não é "consertado"
    if (!cnpjValido(form.cnpj)) return;
    const canonico = normalizarCnpj(form.cnpj);
    try {
      const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${canonico}`);
      if (!r.ok) return;
      const d = await r.json();
      setForm((f) => ({
        ...f,
        name: f.name || d.razao_social || d.nome_fantasia || "",
        city: d.municipio ?? f.city,
        state: d.uf ?? f.state,
        zip: d.cep ?? f.zip,
        address: [d.logradouro, d.numero, d.bairro].filter(Boolean).join(", "),
      }));
    } catch {
      /* ignore */
    }
  };

  const lookupCEP = async () => {
    const digits = form.zip.replace(/\D/g, "");
    if (digits.length !== 8) return;
    try {
      const r = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
      const d = await r.json();
      if (d?.erro) return;
      setForm((f) => ({
        ...f,
        city: d.localidade ?? f.city,
        state: d.uf ?? f.state,
        address: [d.logradouro, d.bairro].filter(Boolean).join(", ") || f.address,
      }));
    } catch {
      /* ignore */
    }
  };

  // uma chave de idempotência por envio (migração 20261124002070): tentar de novo
  // com os mesmos dados (erro de rede, duplo clique) devolve a mesma loja; dados
  // mudados são um envio novo, com chave nova
  // A chave fica no sessionStorage, presa aos dados NORMALIZADOS (os mesmos do
  // hash da intenção no banco): recarregar a página depois de uma resposta
  // perdida reenvia com a MESMA chave; um espaço ou a caixa do e-mail não geram
  // outra loja (auditoria 002070, rodadas 2 e 3)
  const chaveDoEnvio = () => chaveDeIdempotencia(JSON.stringify(dadosDaCriacaoDeLoja(form)));

  const submit = useMutation({
    mutationFn: () => createFn({ data: { ...form, idempotency_key: chaveDoEnvio() } }),
    onSuccess: () => {
      esquecerChaveDoEnvio(CHAVE_DO_ENVIO);
      toast.success("Empresa criada com sucesso");
      navigate({ to: `/platform/barbershops` });
    },
    onError: (e: Error) => {
      // erro terminal para esta chave (loja removida depois; chave usada com
      // outros dados): o próximo envio ganha chave nova
      if (/foi removida|já foi usado/.test(e.message)) esquecerChaveDoEnvio(CHAVE_DO_ENVIO);
      toast.error(mensagemDeErroParaTela(e));
    },
  });

  const toggleFlag = (f: string) =>
    setForm((s) => ({
      ...s,
      flags: s.flags.includes(f) ? s.flags.filter((x) => x !== f) : [...s.flags, f],
    }));

  return (
    <div className="space-y-6 max-w-3xl">
      <header>
        <h1 className="text-2xl font-bold">Criar empresa (M17)</h1>
        <p className="text-sm text-muted-foreground">Cadastro manual completo e auditado.</p>
      </header>

      <div className="flex gap-2 text-xs">
        {["Empresa", "Proprietário", "Plano", "Módulos", "Revisão"].map((label, i) => (
          <div
            key={label}
            className={`flex-1 rounded-md border p-2 text-center ${step === i + 1 ? "bg-primary text-primary-foreground" : "bg-muted"}`}
          >
            {i + 1}. {label}
          </div>
        ))}
      </div>

      <Card className="p-6 space-y-4">
        {step === 1 && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="cs-1">CNPJ</Label>
                <div className="flex gap-2">
                  <Input
                    id="cs-1"
                    value={form.cnpj}
                    onChange={(e) => setForm({ ...form, cnpj: e.target.value })}
                    onBlur={lookupCNPJ}
                    placeholder="00.000.000/0000-00"
                    autoCapitalize="characters"
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="cs-2">CEP</Label>
                <Input
                  id="cs-2"
                  value={form.zip}
                  onChange={(e) => setForm({ ...form, zip: e.target.value })}
                  onBlur={lookupCEP}
                  placeholder="00000-000"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="cs-3">Nome da empresa *</Label>
              <Input
                id="cs-3"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Label htmlFor="cs-4">Cidade</Label>
                <Input
                  id="cs-4"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="cs-5">UF</Label>
                <Input
                  id="cs-5"
                  maxLength={2}
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="cs-6">Endereço</Label>
              <Input
                id="cs-6"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <EscolhaDeRamos
              legenda="Ramo de atividade *"
              ajuda="Pode marcar mais de um; o primeiro é o principal. A dona recebe um aviso para confirmar."
              ramos={form.ramos}
              aoMudar={(ramos) => setForm({ ...form, ramos })}
            />
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <div>
              <Label htmlFor="cs-7">Nome do proprietário *</Label>
              <Input
                id="cs-7"
                value={form.owner_name}
                onChange={(e) => setForm({ ...form, owner_name: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="cs-8">Email *</Label>
              <Input
                id="cs-8"
                type="email"
                value={form.owner_email}
                onChange={(e) => setForm({ ...form, owner_email: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="cs-9">WhatsApp</Label>
              <Input
                id="cs-9"
                value={form.owner_phone}
                onChange={(e) => setForm({ ...form, owner_phone: e.target.value })}
                placeholder="+55 11 99999-9999"
              />
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <div>
              <Label htmlFor="cs-10">Plano</Label>
              <Select
                value={form.plan}
                onValueChange={(v) => setForm({ ...form, plan: v as typeof form.plan })}
              >
                <SelectTrigger id="cs-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIERS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {rotulo(PLANO, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="cs-11">Ciclo</Label>
                <Select
                  value={form.plan_cycle}
                  onValueChange={(v) =>
                    setForm({ ...form, plan_cycle: v as typeof form.plan_cycle })
                  }
                >
                  <SelectTrigger id="cs-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="monthly">Mensal</SelectItem>
                    <SelectItem value="yearly">Anual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="cs-12">Dias de teste</Label>
                <Input
                  id="cs-12"
                  type="number"
                  min={0}
                  max={90}
                  value={form.trial_days}
                  onChange={(e) => setForm({ ...form, trial_days: Number(e.target.value) })}
                />
              </div>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-2">
            <Label>Módulos ativos</Label>
            {FLAGS.map((f) => (
              <label key={f} className="flex min-h-11 items-center gap-3 capitalize">
                <Checkbox checked={form.flags.includes(f)} onCheckedChange={() => toggleFlag(f)} />
                {f}
              </label>
            ))}
          </div>
        )}

        {step === 5 && (
          <div className="space-y-2 text-sm">
            <div>
              <b>Empresa:</b> {form.name} ({form.city}/{form.state})
            </div>
            <div>
              <b>Ramo:</b> {nomesDosRamos(form.ramos)}
            </div>
            <div>
              <b>Dono:</b> {form.owner_name} — {form.owner_email}
            </div>
            <div>
              <b>Plano:</b> {rotulo(PLANO, form.plan)} ({form.plan_cycle}) · trial {form.trial_days}
              d
            </div>
            <div>
              <b>Módulos:</b> {form.flags.join(", ") || "—"}
            </div>
          </div>
        )}

        <div className="flex justify-between pt-4">
          <Button variant="outline" disabled={step === 1} onClick={() => setStep(step - 1)}>
            Voltar
          </Button>
          {step < 5 ? (
            <Button
              onClick={() => setStep(step + 1)}
              disabled={
                (step === 1 && (!form.name || form.ramos.length === 0)) ||
                (step === 2 && (!form.owner_name || !form.owner_email))
              }
            >
              Próximo
            </Button>
          ) : (
            <Button onClick={() => submit.mutate()} disabled={submit.isPending}>
              {submit.isPending ? "Criando..." : "Concluir"}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
