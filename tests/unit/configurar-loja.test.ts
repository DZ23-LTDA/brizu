import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODELOS_EXPEDIENTE, modeloExpediente } from "@/lib/expediente-modelos";
import { SERVICOS_SUGERIDOS, sugestoesParaRamos } from "@/lib/servicos-sugeridos";
import { RAMO_IDS } from "@/lib/ramos";
import { diasFechadosDoExpediente } from "@/lib/dias-fechados.functions";
import { caminhoDoAssistente, extensaoDaFoto } from "@/lib/fotos-assistente";

describe("assistente: modelos de horário", () => {
  it("cada modelo tem os 7 dias, um de cada, com horário coerente", () => {
    for (const m of MODELOS_EXPEDIENTE) {
      expect(m.dias.map((d) => d.weekday).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
      for (const d of m.dias) {
        if (d.closed) {
          expect(d.opens_at).toBeNull();
        } else {
          expect(d.opens_at && d.closes_at && d.opens_at < d.closes_at).toBe(true);
        }
      }
    }
  });

  it("o modelo terça a sábado fecha domingo e segunda (mesma regra da agenda pública)", () => {
    const m = modeloExpediente("ter-sab")!;
    expect(diasFechadosDoExpediente(m.dias)).toEqual([0, 1]);
  });

  it("modelo desconhecido não existe", () => {
    expect(modeloExpediente("qualquer")).toBeUndefined();
  });
});

describe("assistente: serviços sugeridos", () => {
  it("todo ramo do Brizu tem sugestões válidas", () => {
    for (const ramo of RAMO_IDS) {
      const lista = SERVICOS_SUGERIDOS[ramo];
      expect(lista.length).toBeGreaterThan(0);
      for (const s of lista) {
        expect(s.nome.length).toBeGreaterThanOrEqual(2);
        expect(s.duracao).toBeGreaterThanOrEqual(5);
        expect(s.preco).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("junta vários ramos começando pelo principal, sem repetir nome", () => {
    const lista = sugestoesParaRamos(["academia", "aulas"]);
    expect(lista[0].nome).toBe("Aula experimental");
    const nomes = lista.map((s) => s.nome.toLowerCase());
    expect(new Set(nomes).size).toBe(nomes.length);
  });

  it("ramo desconhecido é ignorado", () => {
    expect(sugestoesParaRamos(["nao-existe"])).toEqual([]);
  });
});

describe("assistente: gravação transacional no banco", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
    "utf8",
  );

  it("as duas funções rodam com a sessão do usuário, só para o dono, com lock por loja", () => {
    for (const fn of ["brizu_assistente_servicos", "brizu_assistente_equipe"]) {
      const corpo = sql.slice(sql.indexOf(`FUNCTION public.${fn}(`));
      const fim = corpo.indexOf("$$;");
      const def = corpo.slice(0, fim);
      expect(def).toContain("SECURITY INVOKER");
      expect(def).toContain("owner_id = v_uid");
      expect(def).toContain("pg_advisory_xact_lock");
    }
  });

  it("anon não executa; authenticated executa", () => {
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_assistente_servicos\([^)]*\) FROM PUBLIC, anon/,
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_assistente_equipe\([^)]*\) FROM PUBLIC, anon/,
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.brizu_assistente_equipe\([^)]*\) TO authenticated/,
    );
  });
});

describe("assistente: fotos e faxina", () => {
  it("a faxina só aceita caminhos exatos da pasta do assistente", () => {
    const loja = "3a674076-695b-4c1c-8350-96920ad25824";
    const arq = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
    expect(caminhoDoAssistente(`${loja}/assistente/logo-${arq}.webp`)).toBe(true);
    expect(caminhoDoAssistente(`${loja}/galeria/foto-${arq}.webp`)).toBe(false);
    expect(caminhoDoAssistente(`${loja}/logo-${arq}.webp`)).toBe(false);
    expect(caminhoDoAssistente(`${loja}/assistente/../logo-${arq}.webp`)).toBe(false);
  });

  it("as políticas da pasta são restritivas e usam a coluna do ARQUIVO (não shops.name)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql.match(/AS RESTRICTIVE/g)?.length).toBe(3);
    expect(sql).not.toMatch(/storage_shop_id\(bucket_id, name\)/);
    expect(sql.match(/storage_shop_id\(objects\.bucket_id, objects\.name\)/g)?.length).toBe(3);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_fotos_assistente_orfas[\s\S]*FROM PUBLIC, anon, authenticated/,
    );
  });
});

describe("assistente: sem corrida entre salvar foto e faxina", () => {
  const sql = readFileSync("supabase/migrations/20261124001200_brizu_fotos_assistente.sql", "utf8");

  it("foto do assistente com mais de 12 h não vira logo/capa (a faxina só mexe acima de 24 h)", () => {
    expect(sql).toContain("CREATE TRIGGER brizu_foto_assistente_recente");
    expect(sql).toContain("BEFORE UPDATE OF logo_url, cover_url ON public.shops");
    expect(sql).toMatch(/created_at >= clock_timestamp\(\) - interval '12 hours'/);
  });

  it("o agendamento da faxina pode ser refeito depois do deploy e só o serviço chama", () => {
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.brizu_agendar_faxina_fotos()");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.brizu_agendar_faxina_fotos\(\) FROM PUBLIC, anon, authenticated/,
    );
    expect(sql).toContain("IF NOT public.brizu_agendar_faxina_fotos() THEN");
  });

  it("a rota de faxina usa 24 h (mais que as 12 h da trava)", () => {
    const rota = readFileSync("src/routes/api/public/hooks/faxina-fotos.ts", "utf8");
    expect(rota).toMatch(/const HORAS = 24;/);
  });
});

describe("assistente: isolamento e publicação", () => {
  it("logo/capa do assistente só pode ser da PRÓPRIA loja", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain(
      "private.storage_shop_id('shop-assets', v_caminho) IS DISTINCT FROM NEW.id",
    );
  });

  it("o último passo confere e publica na MESMA transação, com a loja travada", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def).toMatch(/owner_id = v_uid AND business_type = 'barbearia'\s+FOR UPDATE/);
    // ordem: assistente -> barber-onboarding -> linha da loja (sem impasse)
    expect(def.indexOf("'brizu_assistente:'")).toBeLessThan(def.indexOf("'barber-onboarding:'"));
    expect(def.indexOf("'barber-onboarding:'")).toBeLessThan(def.indexOf("FOR UPDATE"));
    expect(def.indexOf("barber_onboarding_readiness")).toBeGreaterThan(-1);
    expect(def.indexOf("barber_onboarding_readiness")).toBeLessThan(
      def.indexOf("bookings_enabled = true"),
    );
    expect(def).toContain("'bookings_disabled'");
    const fn = readFileSync("src/lib/configurar-loja.functions.ts", "utf8");
    expect(fn).toContain('"brizu_assistente_publicar"');
  });

  it("a contagem de vínculos da equipe só vale para serviço e profissional ativos", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql).toMatch(
      /JOIN public\.professionals p ON p\.id = ps\.professional_id AND p\.shop_id = _shop_id AND p\.active/,
    );
    expect(sql).toMatch(/AND sv\.active AND sv\.public_visible/);
  });
});

describe("assistente: rodar de novo não desfaz o que o dono arrumou", () => {
  it("só liga o que foi CRIADO nesta execução (nada existente é religado)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql).not.toContain("NOT EXISTS (SELECT 1 FROM public.professional_services x");
    expect(sql).toContain("FROM unnest(v_novos) AS pid");
    expect(sql).toContain("FROM public.professionals p, unnest(v_novos) AS sid");
    expect(sql.match(/RETURNING id INTO v_id;/g)?.length).toBe(3);
  });
});

describe("assistente: tela final só diz 'no ar' com confirmação do servidor", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("pronta exige publicação confirmada", () => {
    expect(tela).toContain("const pronta = publicado && faltando.length === 0;");
    expect(tela).toContain("Tentar publicar de novo");
  });
});

describe("assistente: contato exigido para concluir", () => {
  it("o passo de contato pede telefone com DDD e grava em shops.phone", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("digitos.length < 10 || digitos.length > 13");
    expect(tela).toContain("phone: digitos,");
  });
});

describe("assistente: dados certos na loja certa", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("UF precisa ser duas letras", () => {
    expect(tela).toContain("!/^[A-Za-z]{2}$/.test(uf.trim())");
  });
  it("voltar ao passo de contato usa o que acabou de ser salvo", () => {
    expect(tela).toContain("setShop((atual) => (atual ? { ...atual, ...salvo } : atual));");
  });
  it("com várias lojas e sem contexto ativo, manda escolher (não pega a primeira)", () => {
    expect(tela).toContain("lojasAdmin.length === 1");
    expect(tela).toContain('navigate({ to: "/escolher-contexto", replace: true });');
  });
});

describe("assistente: só lojas do motor do Brizu", () => {
  it("lê a loja com business_type 'barbearia' (o mesmo exigido pela conclusão)", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain('.eq("business_type", "barbearia")');
  });
  it("toda empresa nova do Brizu nasce com esse motor", () => {
    const schema = readFileSync(
      "supabase/migrations/20261124000000_brizu_schema_inicial.sql",
      "utf8",
    );
    const fn = schema.slice(schema.indexOf("FUNCTION private.create_shop_with_owner("));
    const corpo = fn.slice(0, fn.indexOf("$$;"));
    expect(corpo).toMatch(/business_type,[\s\S]*'barbearia'/);
  });
});

describe("assistente: o banco só tem lojas do motor do Brizu", () => {
  it("a constraint shops_motor_brizu impede qualquer business_type diferente de 'barbearia'", () => {
    const sql = readFileSync("supabase/migrations/20261124000400_brizu_ramos.sql", "utf8");
    expect(sql).toMatch(/shops_motor_brizu[\s\S]*business_type = 'barbearia'/);
  });
  it("as RPCs do assistente também conferem o motor (defesa extra)", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql.match(/owner_id = v_uid AND business_type = 'barbearia'/g)?.length).toBe(4);
  });
});

describe("assistente: retomar não apaga o horário configurado", () => {
  it("loja com horário começa em 'Manter o horário que já tenho' e não regrava", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("Manter o horário que já tenho");
    expect(tela).toContain('setModelo("manter")');
    expect(tela).toMatch(/if \(modelo === "manter"\) \{\s+onPronto\(\);\s+return;/);
  });
});

describe("assistente: falha ao ler o horário não vira 'sem horário'", () => {
  const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
  it("Continuar só libera com leitura confirmada e há botão de tentar de novo", () => {
    expect(tela).toContain('disabled={salvando || leitura !== "ok"}');
    expect(tela).toContain('if (leitura !== "ok") return;');
    expect(tela).toContain("Para não apagar nada, tente de novo.");
  });
  it("a publicação pega o mesmo lock do gatilho das tabelas de dependência", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def.indexOf("'barber-onboarding:'")).toBeGreaterThan(-1);
    expect(def.indexOf("'barber-onboarding:'")).toBeLessThan(
      def.indexOf("barber_onboarding_readiness"),
    );
  });
});

describe("assistente: loja com todos os dias fechados", () => {
  it("oferece manter a loja fechada, sem impor (toda loja nasce assim)", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain('setResumoAtual("loja fechada todos os dias");');
  });
  it("a verificação pós-deploy da faxina usa o segredo do Vault e exige 200", () => {
    const v = readFileSync("scripts/verificar-faxina-deploy.mjs", "utf8");
    expect(v).toContain("CRON_SECRET_DO_VAULT");
    expect(v).toContain("if (r.status !== 200)");
  });
});

describe("assistente: trocar de loja não mistura dados", () => {
  it("os passos são recriados por loja e o assistente recomeça", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("<Card key={shop.id}");
    expect(tela).toContain("if (loading || !shop || shop.id !== lojaId) {");
    expect(tela).toMatch(/setShop\(null\);\s+setPasso\(passoInicial\);/);
  });
});

describe("assistente: URL do cron sem barra dupla", () => {
  it("o job tira a barra final do BARBER_HOOK_BASE_URL antes de juntar a rota", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toMatch(
      /url := rtrim\(\(\s+SELECT decrypted_secret FROM vault\.decrypted_secrets\s+WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1\s+\), '\/'\) \|\| '\/api\/public\/hooks\/faxina-fotos'/,
    );
  });
});

describe("faxina: galeria também é uso", () => {
  it("lista de órfãs e reconferência excluem shop_photos.storage_path", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain("SELECT 1 FROM public.shop_photos ph WHERE ph.storage_path = o.name");
    const rota = readFileSync("src/routes/api/public/hooks/faxina-fotos.ts", "utf8");
    expect(rota).toContain('.from("shop_photos")');
  });
});

describe("faxina: galeria segue a mesma trava de idade", () => {
  it("shop_photos só aceita foto do assistente recente e da própria loja", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001200_brizu_fotos_assistente.sql",
      "utf8",
    );
    expect(sql).toContain("BEFORE INSERT OR UPDATE OF storage_path, shop_id ON public.shop_photos");
    expect(sql).toContain(
      "private.storage_shop_id('shop-assets', NEW.storage_path) IS DISTINCT FROM NEW.shop_id",
    );
  });
  it("o passo de horário exige o motor do Brizu", () => {
    const fn = readFileSync("src/lib/configurar-loja.functions.ts", "utf8");
    expect(fn).toContain('.eq("business_type", "barbearia")');
  });
});

describe("assistente: publicar e concluir são uma coisa só", () => {
  it("a RPC de publicar conclui o onboarding na mesma transação", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    const corpo = sql.slice(sql.indexOf("FUNCTION public.brizu_assistente_publicar("));
    const def = corpo.slice(0, corpo.indexOf("$$;"));
    expect(def.indexOf("bookings_enabled = true")).toBeLessThan(
      def.indexOf("PERFORM public.complete_barber_onboarding(_shop_id);"),
    );
  });
  it("a tela não chama mais a conclusão separada", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).not.toContain("completeOnboarding");
  });
});

describe("assistente: equipe sem serviço agendável não grava nada", () => {
  it("a RPC falha por dentro (rollback), não depois de gravar", () => {
    const sql = readFileSync(
      "supabase/migrations/20261124001100_brizu_assistente_transacional.sql",
      "utf8",
    );
    expect(sql).toMatch(/IF v_vinculos = 0 THEN\s+RAISE EXCEPTION 'equipe_sem_servico_agendavel'/);
    const fn = readFileSync("src/lib/configurar-loja.functions.ts", "utf8");
    expect(fn).not.toContain("if (!resultado.vinculos)");
  });
});

describe("fotos do assistente: extensão sempre minúscula pelo tipo", () => {
  it("JPG/JPEG/PNG maiúsculos ou sem conversão viram extensão que a faxina aceita", () => {
    const uuid = "16b8b789-17de-461b-b6a2-b6e4e5b5e52b";
    const loja = "3a674076-695b-4c1c-8350-96920ad25824";
    for (const [mime, esperado] of [
      ["image/jpeg", "jpg"],
      ["IMAGE/JPEG", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["image/avif", "avif"],
      ["application/octet-stream", "webp"],
    ] as const) {
      const ext = extensaoDaFoto(mime);
      expect(ext).toBe(esperado);
      expect(caminhoDoAssistente(`${loja}/assistente/logo-${uuid}.${ext}`)).toBe(true);
    }
  });
  it("a tela usa o tipo do arquivo, não o nome", () => {
    const tela = readFileSync("src/routes/_authenticated/configurar.tsx", "utf8");
    expect(tela).toContain("extensaoDaFoto(pronto.file.type)");
    expect(tela).not.toContain('pronto.file.name.split(".")');
  });
});
