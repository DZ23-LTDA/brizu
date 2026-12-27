// @vitest-environment node
/** A guarda da lista fora do banco: nunca regrava, expira em 35 dias, e a união não esconde apagamento. */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { gravarLista } from "@/lib/lgpd/lista-de-apagamentos.server";
// @ts-expect-error script sem tipos
import { unir } from "../../scripts/db/unir-lista-de-apagamentos.mjs";

let pasta = "";
beforeEach(() => void (pasta = mkdtempSync(join(tmpdir(), "apagamentos-"))));
afterEach(() => rmSync(pasta, { recursive: true, force: true }));

const lista = (externo: string) => ({
  contas: [],
  mensagens: [{ shop_id: "loja", external_id: externo }],
  fichas: [],
});
const em = (quando: string) => new Date(quando);

it("a segunda gravação do dia não troca a primeira", async () => {
  const a = await gravarLista(pasta, lista("boa"), em("2026-12-26T10:07:00Z"));
  const b = await gravarLista(pasta, lista("de banco restaurado"), em("2026-12-26T11:07:00Z"));

  expect(a).toBe("apagamentos-2026-12-26.json");
  expect(b).toBe("apagamentos-2026-12-26-110700000.json");
  expect(readFileSync(join(pasta, a), "utf8")).toContain("boa");
  expect(readdirSync(pasta).sort()).toEqual([b, a].sort());
});

it("passados 35 dias o arquivo sai; o que não é da lista fica", async () => {
  writeFileSync(join(pasta, "apagamentos-2026-11-01.json"), "{}");
  writeFileSync(join(pasta, "apagamentos-2026-11-21.json"), "{}");
  writeFileSync(join(pasta, "outra-coisa.txt"), "x");

  await gravarLista(pasta, lista("a"), em("2026-12-26T10:07:00Z"));

  expect(readdirSync(pasta).sort()).toEqual([
    "apagamentos-2026-11-21.json",
    "apagamentos-2026-12-26.json",
    "outra-coisa.txt",
  ]);
});

it("sem a pasta, falha e não a cria", async () => {
  const ausente = join(pasta, "volume-que-nao-existe");
  await expect(gravarLista(ausente, lista("a"))).rejects.toThrow();
  expect(readdirSync(pasta)).toEqual([]);
});

it("a união junta todos os anteriores ao incidente, avisa o cortado e ignora o posterior", async () => {
  await gravarLista(pasta, lista("um"), em("2026-12-25T10:07:00Z"));
  await gravarLista(pasta, lista("dois"), em("2026-12-26T10:07:00Z"));
  await gravarLista(pasta, lista("depois"), em("2026-12-26T12:07:00Z"));
  writeFileSync(join(pasta, "apagamentos-2026-12-26-090000000.json"), '{"gerado_em":"2026-12-');

  const r = unir(pasta, "2026-12-26T11:00:00Z");

  expect(r.saida.mensagens.map((m: { external_id: string }) => m.external_id)).toEqual([
    "um",
    "dois",
  ]);
  expect(r.ilegiveis).toEqual(["apagamentos-2026-12-26-090000000.json"]);
});

it("sem nenhum arquivo anterior, a união para em vez de devolver lista vazia", () => {
  expect(() => unir(pasta, "2026-12-26T11:00:00Z")).toThrow();
});

it("arquivo sem data ou com forma errada é avisado, não some calado", async () => {
  await gravarLista(pasta, lista("um"), em("2026-12-25T10:07:00Z"));
  writeFileSync(join(pasta, "apagamentos-2026-12-25-080000000.json"), '{"mensagens":[]}');
  writeFileSync(
    join(pasta, "apagamentos-2026-12-25-090000000.json"),
    '{"gerado_em":"2026-12-25T09:00:00Z","mensagens":{"external_id":"x"}}',
  );

  const r = unir(pasta, "2026-12-26T11:00:00Z");

  expect(r.ilegiveis).toEqual([
    "apagamentos-2026-12-25-080000000.json",
    "apagamentos-2026-12-25-090000000.json",
  ]);
  expect(r.saida.mensagens).toHaveLength(1);
});

it("lista sem uma das três categorias não é gravada nem aceita na união", async () => {
  const incompleta = { contas: [], mensagens: [] };
  await expect(gravarLista(pasta, incompleta, em("2026-12-25T10:07:00Z"))).rejects.toThrow();
  expect(readdirSync(pasta)).toEqual([]);

  await gravarLista(pasta, lista("um"), em("2026-12-25T10:07:00Z"));
  writeFileSync(
    join(pasta, "apagamentos-2026-12-25-080000000.json"),
    '{"gerado_em":"2026-12-25T08:00:00Z","contas":[],"mensagens":[]}',
  );
  expect(unir(pasta, "2026-12-26T11:00:00Z").ilegiveis).toEqual([
    "apagamentos-2026-12-25-080000000.json",
  ]);
});

it("os vencidos saem mesmo quando a gravação de hoje falha (disco cheio não trava a limpeza)", async () => {
  writeFileSync(join(pasta, "apagamentos-2026-11-01.json"), "{}");
  const naoSerializavel = { contas: [1n], mensagens: [], fichas: [] };

  await expect(gravarLista(pasta, naoSerializavel, em("2026-12-26T10:07:00Z"))).rejects.toThrow();

  expect(readdirSync(pasta)).toEqual([]);
});

it("a hora do incidente sem fuso é recusada: viraria o fuso de quem roda", () => {
  expect(() => unir(pasta, "2026-12-26T11:00:00")).toThrow(/fuso/);
});

it("o índice das mensagens apagadas é criado fora da transação, com CONCURRENTLY", () => {
  const migracao = readFileSync(
    "supabase/migrations/20261124003437_brizu_lista_de_apagamentos_fora_do_banco.sql",
    "utf8",
  );
  expect(migracao).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i);
  expect(readFileSync("docs/deploy/indices-pos-deploy.sql", "utf8")).toContain(
    "CREATE INDEX CONCURRENTLY IF NOT EXISTS whatsapp_messages_apagada_em_idx",
  );
});

it("arquivo com item nulo ou sem identificador vai para os ilegíveis", async () => {
  await gravarLista(pasta, lista("um"), em("2026-12-25T10:07:00Z"));
  const ruins = ["[null]", '[{"shop_id":"loja"}]'];
  for (const [n, mensagens] of ruins.entries())
    writeFileSync(
      join(pasta, `apagamentos-2026-12-25-0${n}0000000.json`),
      `{"gerado_em":"2026-12-25T08:00:00Z","contas":[],"fichas":[],"mensagens":${mensagens}}`,
    );

  const r = unir(pasta, "2026-12-26T11:00:00Z");

  expect(r.ilegiveis).toHaveLength(2);
  expect(r.saida.mensagens).toHaveLength(1);
});

it("um item ruim não leva os bons do mesmo arquivo, e os posteriores ao incidente são contados", async () => {
  await gravarLista(pasta, lista("depois"), em("2026-12-27T10:07:00Z"));
  writeFileSync(
    join(pasta, "apagamentos-2026-12-25.json"),
    '{"gerado_em":"2026-12-25T08:00:00Z","contas":[],"fichas":[],"mensagens":[null,{"shop_id":"loja","external_id":"boa"}]}',
  );

  const r = unir(pasta, "2026-12-26T11:00:00Z");

  expect(r.saida.mensagens).toEqual([{ shop_id: "loja", external_id: "boa" }]);
  expect(r.ilegiveis).toEqual(["apagamentos-2026-12-25.json"]);
  expect(r.depois).toBe(1);
});
