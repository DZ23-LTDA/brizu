import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  conferir,
  lerExpostas,
  linhaDoChamador,
  sobrecargasExpostas,
  TETO_DE_PENDENTES,
  type Papel,
  type Registro,
} from "../support/rotinas-expostas";

const roteiro = readFileSync("scripts/cutover/reconciliar-acl-funcoes.sql", "utf8");
const registro = JSON.parse(readFileSync("tests/unit/rotinas-expostas.json", "utf8")) as Registro;
const ler = (arquivo: string) => (existsSync(arquivo) ? readFileSync(arquivo, "utf8") : null);
const expostas = lerExpostas(roteiro);
const migracoes = readdirSync("supabase/migrations")
  .filter((f) => f.endsWith(".sql"))
  .map((f) => `supabase/migrations/${f}`);

/** As 20 rotinas que a 20261124003140 deixou sem EXECUTE para o navegador, por falta de chamador. */
const SEM_CHAMADOR = [
  "beauty_onboarding_readiness",
  "complete_beauty_onboarding",
  "dz23_beauty_record_eye_service",
  "dz23_beauty_record_nail_extension",
  "dz23_beauty_record_nail_service",
  "dz23_beauty_record_procedure",
  "dz23_queue_whatsapp_message",
  "dz23_reconcile_whatsapp_campaign_delivery",
  "dz23_record_cash_entry",
  "dz23_replace_professional_schedule",
  "dz23_save_beauty_professional_profile",
  "dz23_set_client_archived",
  "dz23_set_club_subscription_status",
  "dz23_start_club_subscription",
  "dz23_whatsapp_conversation_action",
  "check_slot_conflict",
  "request_refund",
  "create_shop_with_owner",
  "complete_barber_onboarding",
  "beauty_team_has_dependencies",
];

describe("rotinas de public que o navegador executa: todas com chamador", () => {
  it("o registro fechado bate com o roteiro do corte e cada chamador existe", () => {
    expect(conferir(expostas, registro, ler, migracoes)).toEqual([]);
  });

  it("o roteiro do corte tem o que ler (nenhum falso verde por arquivo vazio)", () => {
    expect(expostas.size).toBeGreaterThan(50);
    expect(expostas.has("is_shop_manager")).toBe(true);
  });

  it("as 20 rotinas sem chamador (3140 e 3144) não estão expostas", () => {
    for (const nome of SEM_CHAMADOR) {
      expect(expostas.has(nome), nome).toBe(false);
    }
  });

  it("nenhuma rotina exposta tem sobrecarga (o registro é por nome)", () => {
    expect(sobrecargasExpostas(roteiro)).toEqual([]);
  });

  it("as 20 rotinas sem chamador continuam sem chamador no app (se uma ganhar tela, devolva o GRANT numa migração e registre o chamador)", () => {
    const nomes = SEM_CHAMADOR.map((n) => new RegExp(`["'\`]${n}["'\`]`));
    const achados: string[] = [];
    const varrer = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const caminho = join(dir, e);
        if (e === "node_modules" || e === ".git") continue;
        if (statSync(caminho).isDirectory()) {
          varrer(caminho);
        } else if (/\.(tsx?|mjs|js)$/.test(e) && !/types\.ts$/.test(caminho.replace(/\\/g, "/"))) {
          const linhas = readFileSync(caminho, "utf8").split("\n");
          linhas.forEach((l, i) => {
            const corte = l.trimStart();
            if (corte.startsWith("//") || corte.startsWith("*") || corte.startsWith("/*")) return;
            SEM_CHAMADOR.forEach((n, k) => {
              if (nomes[k]!.test(l)) achados.push(`${n}: ${caminho}:${i + 1}`);
            });
          });
        }
      }
    };
    for (const raiz of ["src", "server", "services", "scripts", "tools"]) {
      if (existsSync(raiz)) varrer(raiz);
    }
    expect(achados).toEqual([]);
  });

  it("as pendentes são poucas e cada uma diz por quê", () => {
    const pendentes = Object.entries(registro).filter(([, r]) => r.chamador.tipo === "pendente");
    expect(pendentes.length).toBeLessThanOrEqual(TETO_DE_PENDENTES);
  });

  it("mostra arquivo:linha de cada chamador (relatório, não afirma nada além de achar a linha)", () => {
    const linhas: string[] = [];
    for (const [nome, r] of Object.entries(registro)) {
      if (r.chamador.tipo === "pendente") continue;
      const l = linhaDoChamador(nome, r.chamador, ler);
      expect(l, nome).not.toBeNull();
      linhas.push(`${nome} -> ${r.chamador.arquivo}:${l}`);
    }
    expect(linhas.length).toBeGreaterThan(50);
  });
});

describe("o próprio inventário reprova o que deve reprovar (mutações)", () => {
  const base = new Map<string, Papel[]>([["fazer_algo", ["authenticated"]]]);
  const arquivos: Record<string, string> = {
    "src/lib/a.ts": 'await supabase.rpc("fazer_algo", {});',
    "supabase/migrations/20261124000001_x.sql":
      "CREATE FUNCTION public.fazer_algo() RETURNS void AS $$ BEGIN END $$;\n-- fazer_algo comentado\nSELECT public.fazer_algo();",
    "tests/sql/paridade.sql": "SELECT public.fazer_algo();",
  };
  const lerFalso = (a: string) => arquivos[a] ?? null;
  const ok: Registro = {
    fazer_algo: { papeis: ["authenticated"], chamador: { tipo: "app", arquivo: "src/lib/a.ts" } },
  };

  it("registro certo: sem erro", () => {
    expect(conferir(base, ok, lerFalso)).toEqual([]);
  });

  it("rotina nova exposta sem registro reprova", () => {
    const comNova = new Map(base).set("rotina_nova", ["authenticated"]);
    const erros = conferir(comNova, ok, lerFalso);
    expect(erros).toHaveLength(1);
    expect(erros[0]).toMatch(/rotina_nova: exposta a authenticated e sem registro/);
  });

  it("papel novo (anon) em rotina já registrada reprova", () => {
    const comAnon = new Map<string, Papel[]>([["fazer_algo", ["anon", "authenticated"]]]);
    expect(conferir(comAnon, ok, lerFalso).join("\n")).toMatch(
      /papéis expostos anon\/authenticated/,
    );
  });

  it("registro de rotina que deixou de ser exposta reprova", () => {
    expect(conferir(new Map(), ok, lerFalso).join("\n")).toMatch(/já não está exposta/);
  });

  it("chamador que não cita a rotina (ou arquivo que sumiu) reprova", () => {
    const semUso: Registro = {
      fazer_algo: {
        papeis: ["authenticated"],
        chamador: { tipo: "app", arquivo: "src/lib/outra.ts" },
      },
    };
    expect(conferir(base, semUso, lerFalso).join("\n")).toMatch(/não usa a rotina/);
    const outroNome: Registro = {
      fazer_algo: { papeis: ["authenticated"], chamador: { tipo: "app", arquivo: "src/lib/a.ts" } },
    };
    const lerOutro = (a: string) => (a === "src/lib/a.ts" ? 'rpc("outro_nome")' : null);
    expect(conferir(base, outroNome, lerOutro).join("\n")).toMatch(/não usa a rotina/);
  });

  describe("tipo sql: o chamador é um objeto de banco de verdade", () => {
    const MIG = "supabase/migrations/20261124000001_x.sql";
    const sqlReg = (
      objeto: "FUNCTION" | "POLICY" | "TRIGGER" | "VIEW",
      nome: string,
    ): Registro => ({
      fazer_algo: {
        papeis: ["authenticated"],
        chamador: { tipo: "sql", arquivo: MIG, objeto, nome },
      },
    });
    const migracao = [
      "CREATE FUNCTION public.fazer_algo() RETURNS void AS $$ BEGIN END $$;",
      "-- fazer_algo() comentado",
      "CREATE POLICY ve_so_da_loja ON public.t FOR SELECT USING (public.fazer_algo());",
      "CREATE OR REPLACE FUNCTION public.outra() RETURNS void AS $f$ BEGIN PERFORM public.fazer_algo(); END $f$;",
      "CREATE VIEW public.v AS SELECT 1 AS um;",
      "RAISE NOTICE 'fazer_algo(' ;",
      "COMMENT ON FUNCTION public.fazer_algo() IS 'fazer_algo() e usada pela politica';",
      "",
    ].join("\n");
    const lerMig = (a: string) => (a === MIG ? migracao : null);

    it("política e função que de fato chamam a rotina valem", () => {
      expect(conferir(base, sqlReg("POLICY", "ve_so_da_loja"), lerMig, [MIG])).toEqual([]);
      expect(conferir(base, sqlReg("FUNCTION", "outra"), lerMig, [MIG])).toEqual([]);
    });

    it("o próprio CREATE da rotina, o comentário, o COMMENT ON e um texto solto não valem", () => {
      const erros = conferir(base, sqlReg("FUNCTION", "fazer_algo"), lerMig, [MIG]).join("\n");
      expect(erros).toMatch(/não usa a rotina/);
      expect(conferir(base, sqlReg("VIEW", "v"), lerMig, [MIG]).join("\n")).toMatch(
        /não usa a rotina/,
      );
      expect(conferir(base, sqlReg("POLICY", "nao_existe"), lerMig, [MIG]).join("\n")).toMatch(
        /não usa a rotina|foi apagado/,
      );
    });

    it("um CREATE comentado e um comentário no fim da instrução não enganam o parser", () => {
      const comentado =
        "-- CREATE POLICY fantasma ON public.t USING (public.fazer_algo());\nCREATE POLICY real ON public.t USING (true); -- fim; fazer_algo(\nSELECT 1;";
      const ler2 = (a: string) => (a === MIG ? comentado : null);
      expect(conferir(base, sqlReg("POLICY", "fantasma"), ler2, [MIG]).join("\n")).toMatch(
        /não usa a rotina|foi apagado/,
      );
      expect(conferir(base, sqlReg("POLICY", "real"), ler2, [MIG]).join("\n")).toMatch(
        /não usa a rotina/,
      );
    });

    it("objeto apagado por migração posterior deixa de valer como chamador", () => {
      const depois = "supabase/migrations/20261124000002_y.sql";
      const lerAmbas = (a: string) =>
        a === depois ? "DROP POLICY IF EXISTS ve_so_da_loja ON public.t;" : lerMig(a);
      const erros = conferir(base, sqlReg("POLICY", "ve_so_da_loja"), lerAmbas, [MIG, depois]).join(
        "\n",
      );
      expect(erros).toMatch(/foi apagado numa migração posterior/);
      // recriado depois do DROP: volta a valer
      const recria = "supabase/migrations/20261124000003_z.sql";
      const lerTres = (a: string) =>
        a === recria
          ? "CREATE POLICY ve_so_da_loja ON public.t FOR SELECT USING (public.fazer_algo());"
          : lerAmbas(a);
      expect(
        conferir(base, sqlReg("POLICY", "ve_so_da_loja"), lerTres, [MIG, depois, recria]),
      ).toEqual([]);
    });

    it("config do papel (db_pre_request) vale só com a linha de configuração", () => {
      const cfg = "supabase/migrations/20261124000004_c.sql";
      const reg: Registro = {
        fazer_algo: {
          papeis: ["authenticated"],
          chamador: { tipo: "config-do-papel", arquivo: cfg },
        },
      };
      const com = (a: string) =>
        a === cfg
          ? "ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.fazer_algo';"
          : null;
      const sem = (a: string) =>
        a === cfg ? "-- db_pre_request fazer_algo\nSELECT 'fazer_algo';" : null;
      expect(conferir(base, reg, com)).toEqual([]);
      expect(conferir(base, reg, sem).join("\n")).toMatch(/não usa a rotina/);
    });
  });

  it("teste ou tipo gerado não vale como chamador do app", () => {
    for (const arquivo of [
      "src/lib/a.test.ts",
      "src/integrations/supabase/types.ts",
      "tests/unit/x.ts",
    ]) {
      const r: Registro = {
        fazer_algo: { papeis: ["authenticated"], chamador: { tipo: "app", arquivo } },
      };
      expect(conferir(base, r, () => '"fazer_algo"').length, arquivo).toBeGreaterThan(0);
    }
  });

  it("menção em comentário do código não vale como chamador do app", () => {
    const soComentario = (a: string) =>
      a === "src/lib/a.ts"
        ? '// supabase.rpc("fazer_algo")\n * "fazer_algo"\n/* "fazer_algo" */'
        : null;
    expect(conferir(base, ok, soComentario).join("\n")).toMatch(/não usa a rotina/);
  });

  it("sobrecarga exposta é detectada (o registro é por nome)", () => {
    const r = [
      "GRANT EXECUTE ON ROUTINE public.dupla(uuid) TO authenticated;",
      "GRANT EXECUTE ON ROUTINE public.dupla(uuid,text) TO authenticated;",
      "GRANT EXECUTE ON ROUTINE public.simples(uuid) TO authenticated, service_role;",
      "GRANT EXECUTE ON ROUTINE public.interna(uuid) TO service_role;",
      "GRANT EXECUTE ON ROUTINE public.interna(uuid,text) TO service_role;",
    ].join("\n");
    expect(sobrecargasExpostas(r)).toEqual(["dupla"]);
  });

  it("pendente exige motivo e respeita o teto", () => {
    const semMotivo: Registro = {
      fazer_algo: { papeis: ["authenticated"], chamador: { tipo: "pendente", motivo: "" } },
    };
    expect(conferir(base, semMotivo, lerFalso).join("\n")).toMatch(/pendente sem motivo/);
    const muitas = new Map<string, Papel[]>();
    const reg: Registro = {};
    for (let i = 0; i <= TETO_DE_PENDENTES; i++) {
      muitas.set(`r${i}`, ["authenticated"]);
      reg[`r${i}`] = {
        papeis: ["authenticated"],
        chamador: { tipo: "pendente", motivo: "sai no lote do gatilho de user_id" },
      };
    }
    expect(conferir(muitas, reg, lerFalso).join("\n")).toMatch(/rotinas pendentes \(teto/);
  });

  it("lerExpostas: só conta anon, authenticated e PUBLIC; service_role sozinho não é exposição", () => {
    const r = [
      "GRANT EXECUTE ON ROUTINE public.so_servidor(uuid) TO service_role;",
      "GRANT EXECUTE ON ROUTINE public.aberta(uuid,text) TO anon, authenticated, service_role;",
      "GRANT EXECUTE ON ROUTINE public.do_login(timestamp with time zone) TO authenticated;",
      "GRANT EXECUTE ON ROUTINE public.para_todos() TO PUBLIC;",
    ].join("\n");
    expect([...lerExpostas(r)]).toEqual([
      ["aberta", ["anon", "authenticated"]],
      ["do_login", ["authenticated"]],
      ["para_todos", ["PUBLIC"]],
    ]);
  });
});
