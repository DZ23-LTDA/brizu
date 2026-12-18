import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  comprimirResposta,
  escolherCodificacao,
  TAMANHO_MINIMO,
} from "@/lib/infra/compressao-http";

/*
 * G6 item 9 (b): HTML do SSR e JSON comprimidos pelo próprio app, com brotli ou
 * gzip conforme o Accept-Encoding, sem quebrar o streaming e sem tocar no que
 * não deve ser comprimido.
 */
const HTML = `<!doctype html><html><body>${"<p>Brizu agenda</p>".repeat(200)}</body></html>`;

function pedido(acceptEncoding: string | null, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (acceptEncoding !== null) headers.set("accept-encoding", acceptEncoding);
  return new Request("http://localhost/planos", { ...init, headers });
}

function resposta(corpo: string, headers: Record<string, string> = {}, status = 200) {
  return new Response(corpo, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

async function bytes(r: Response) {
  return Buffer.from(await r.arrayBuffer());
}

describe("escolherCodificacao", () => {
  it.each([
    ["br, gzip", "br"],
    ["gzip, deflate", "gzip"],
    ["br;q=0, gzip", "gzip"],
    ["gzip;q=0.5, br;q=0.1", "gzip"],
    ["gzip;q=1, br;q=1", "br"],
    ["*", "br"],
    ["*, br;q=0", "gzip"],
    ["identity", null],
    ["br;q=0, gzip;q=0", null],
    [null, null],
  ])("%s -> %s", (aceito, esperado) => {
    expect(escolherCodificacao(aceito)).toBe(esperado);
  });
});

describe("comprimirResposta", () => {
  it("brotli: corpo volta igual, Vary somado ao que havia, sem content-length", async () => {
    const r = comprimirResposta(
      pedido("br, gzip"),
      resposta(HTML, { vary: "Origin", "content-length": String(HTML.length) }),
    );
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(r.headers.get("vary")).toBe("Origin, Accept-Encoding, Cookie, Authorization");
    expect(r.headers.get("content-length")).toBeNull();
    const comprimido = await bytes(r);
    expect(comprimido.length).toBeLessThan(HTML.length / 4);
    expect(brotliDecompressSync(comprimido).toString()).toBe(HTML);
  });

  it("gzip quando o navegador não aceita brotli; ETag forte vira fraco", async () => {
    const r = comprimirResposta(pedido("gzip"), resposta(HTML, { etag: '"abc"' }));
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(r.headers.get("etag")).toBe('W/"abc"');
    expect(gunzipSync(await bytes(r)).toString()).toBe(HTML);
  });

  it("sem Accept-Encoding útil: sem compressão, mas com Vary", async () => {
    const r = comprimirResposta(pedido("identity"), resposta(HTML));
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(r.headers.get("vary")).toBe("Accept-Encoding, Cookie, Authorization");
    expect((await bytes(r)).toString()).toBe(HTML);
  });

  it.each([
    ["SSE", { "content-type": "text/event-stream" }],
    ["imagem", { "content-type": "image/webp" }],
    ["já comprimida", { "content-encoding": "br" }],
    ["no-transform", { "cache-control": "public, no-transform" }],
    ["pequena com content-length", { "content-length": "100" }],
  ])("nunca comprime: %s", async (_caso, headers) => {
    const original = resposta(HTML, headers);
    const r = comprimirResposta(pedido("br, gzip"), original);
    expect(r).toBe(original);
  });

  it("nunca comprime: HEAD, Range e status diferente de 200", async () => {
    for (const [req, res] of [
      [pedido("br", { method: "HEAD" }), resposta(HTML)],
      [pedido("br", { headers: { range: "bytes=0-10" } }), resposta(HTML)],
      [pedido("br"), resposta(HTML, {}, 404)],
    ] as const) {
      expect(comprimirResposta(req, res)).toBe(res);
    }
  });

  it("streaming sem tamanho: só HTML é comprimido (JSON sem content-length vai como veio)", () => {
    const corpo = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("y".repeat(TAMANHO_MINIMO * 2)));
          c.close();
        },
      });
    const json = new Response(corpo(), { headers: { "content-type": "application/json" } });
    expect(comprimirResposta(pedido("br"), json)).toBe(json);
    const html = comprimirResposta(
      pedido("br"),
      new Response(corpo(), { headers: { "content-type": "text/html" } }),
    );
    expect(html.headers.get("content-encoding")).toBe("br");
  });

  it("cookie desconhecido (sessão com nome novo) também bloqueia: lista do que é permitido", () => {
    for (const cookie of [
      "sid=abc",
      "_ga=1; jwt=xyz",
      "uid=1",
      "__Host-u=1",
      "sessao=1",
      // nomes que imitam os do Google não passam
      "_gcl_auth=1",
      "_gat_token=1",
      "_dc_gtm_session=1",
      // cabeçalhos Cookie repetidos juntados com vírgula
      "_ga=1, sb-x-auth-token=2",
    ]) {
      const r = comprimirResposta(pedido("br", { headers: { cookie } }), resposta(HTML));
      expect(r.headers.get("content-encoding")).toBeNull();
      // a versão sem compressão também avisa o cache de que varia pelo Cookie
      expect(r.headers.get("vary")).toBe("Accept-Encoding, Cookie, Authorization");
    }
    for (const cookie of [
      "_ga=1",
      "_ga_ABC123=GS1; _gid=2",
      "_gcl_au=1; _gat_UA-123-1=1",
      "_gat_gtag_UA_123_1=1; _dc_gtm_UA-123-1=1",
    ]) {
      const r = comprimirResposta(pedido("br", { headers: { cookie } }), resposta(HTML));
      expect(r.headers.get("content-encoding")).toBe("br");
    }
  });

  it("cookie de sessão bloqueia; cookie de medição (_ga) não", () => {
    const sessao = comprimirResposta(
      pedido("br", { headers: { cookie: "_ga=1; sb-abc-auth-token=x" } }),
      resposta(HTML),
    );
    expect(sessao.headers.get("content-encoding")).toBeNull();
    const medicao = comprimirResposta(
      pedido("br", { headers: { cookie: "_ga=GA1.1.1; _ga_ABC123XY=GS1" } }),
      resposta(HTML),
    );
    expect(medicao.headers.get("content-encoding")).toBe("br");
  });

  it("streaming do SSR: o primeiro pedaço comprimido sai antes de a página acabar", async () => {
    const enc = new TextEncoder();
    let fechar!: () => void;
    const primeiro = "<html><head>" + "x".repeat(TAMANHO_MINIMO * 2) + "</head>";
    const corpo = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(primeiro));
        fechar = () => {
          c.enqueue(enc.encode("<body>resto</body></html>"));
          c.close();
        };
      },
    });
    const r = comprimirResposta(
      pedido("gzip"),
      new Response(corpo, { headers: { "content-type": "text/html" } }),
    );
    expect(r.headers.get("content-encoding")).toBe("gzip");
    const leitor = r.body!.getReader();
    // a origem ainda não fechou: mesmo assim já há bytes comprimidos (flush)
    const pedaco = await Promise.race([
      leitor.read(),
      new Promise((_, falha) => setTimeout(() => falha(new Error("sem flush")), 2000)),
    ]);
    expect((pedaco as ReadableStreamReadResult<Uint8Array>).value?.byteLength).toBeGreaterThan(0);
    fechar();
    const partes = [Buffer.from((pedaco as ReadableStreamReadResult<Uint8Array>).value!)];
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      partes.push(Buffer.from(value));
    }
    expect(gunzipSync(Buffer.concat(partes)).toString()).toBe(
      primeiro + "<body>resto</body></html>",
    );
  });

  it("SSR que manda pouco e pausa (suspense): não segura o primeiro pedaço", async () => {
    const enc = new TextEncoder();
    let fechar!: () => void;
    const corpo = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode("<html><head><title>Brizu</title></head>"));
        c.enqueue(enc.encode("<body>"));
        fechar = () => {
          c.enqueue(enc.encode("x".repeat(TAMANHO_MINIMO * 2) + "</body></html>"));
          c.close();
        };
      },
    });
    const inicio = Date.now();
    const r = comprimirResposta(
      pedido("br"),
      new Response(corpo, { headers: { "content-type": "text/html" } }),
    );
    // a origem ainda está aberta e com menos de 1 KB: mesmo assim a resposta sai logo
    expect(Date.now() - inicio).toBeLessThan(1000);
    expect(r.headers.get("content-encoding")).toBe("br");
    const leitor = r.body!.getReader();
    const primeiro = await leitor.read();
    expect(primeiro.value?.byteLength).toBeGreaterThan(0);
    fechar();
    const partes = [Buffer.from(primeiro.value!)];
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      partes.push(Buffer.from(value));
    }
    expect(brotliDecompressSync(Buffer.concat(partes)).toString()).toBe(
      "<html><head><title>Brizu</title></head><body>" +
        "x".repeat(TAMANHO_MINIMO * 2) +
        "</body></html>",
    );
  });

  it("cliente que desiste no meio: o corpo de origem (SSR) é cancelado", async () => {
    let cancelado = false;
    const corpo = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("y".repeat(TAMANHO_MINIMO * 2)));
      },
      cancel() {
        cancelado = true;
      },
    });
    const r = comprimirResposta(
      pedido("gzip"),
      new Response(corpo, { headers: { "content-type": "text/html" } }),
    );
    const leitor = r.body!.getReader();
    await leitor.read();
    await leitor.cancel("cliente saiu");
    for (let i = 0; i < 50 && !cancelado; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(cancelado).toBe(true);
  });

  it("JSON público (GET anônimo) também é comprimido", async () => {
    const json = JSON.stringify({ itens: Array.from({ length: 200 }, (_, i) => ({ i })) });
    const r = comprimirResposta(
      pedido("br"),
      new Response(json, {
        headers: { "content-type": "application/json", "content-length": String(json.length) },
      }),
    );
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(brotliDecompressSync(await bytes(r)).toString()).toBe(json);
  });

  it("BREACH: nada com sessão ou personalizado é comprimido", async () => {
    // segredo + texto refletido do pedido: o caso clássico do oráculo de tamanho
    const segredo = JSON.stringify({ token: "segredo-da-sessao", eco: "x".repeat(2000) });
    const json = () => new Response(segredo, { headers: { "content-type": "application/json" } });
    // com Authorization: sem compressão, e o Vary avisa o cache
    const comToken = comprimirResposta(
      pedido("br", { headers: { authorization: "Bearer abc" } }),
      new Response(segredo, {
        headers: { "content-type": "application/json", "content-length": String(segredo.length) },
      }),
    );
    expect(comToken.headers.get("content-encoding")).toBeNull();
    expect(comToken.headers.get("vary")).toContain("Authorization");
    const casos: [Request, Response][] = [
      [pedido("br", { method: "POST", body: "{}" }), json()],
      [
        pedido("br"),
        new Response(segredo, {
          headers: { "content-type": "application/json", "set-cookie": "s=1" },
        }),
      ],
      [
        pedido("br"),
        new Response(segredo, {
          headers: { "content-type": "application/json", "cache-control": "private, max-age=0" },
        }),
      ],
    ];
    for (const [req, res] of casos) {
      expect(comprimirResposta(req, res)).toBe(res);
    }
  });
});
