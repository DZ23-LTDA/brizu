import { describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({
  respostas: [] as Array<Array<{ address: string; family: number }>>,
}));
vi.mock("node:dns", async (original) => {
  const real = await original<typeof import("node:dns")>();
  const lookup = (
    _h: string,
    _o: unknown,
    cb: (e: Error | null, a: Array<{ address: string; family: number }>) => void,
  ) => cb(null, dns.respostas.shift() ?? [{ address: "200.147.1.10", family: 4 }]);
  return { ...real, lookup, default: { ...real, lookup } };
});

import {
  FONTES_NOVIDADES,
  ipInterno,
  lookupSeguro,
  _usarTransporteParaTeste,
  _zerarNovidadesParaTeste,
  buscarNovidades,
  lerComLimite,
  lerFeed,
} from "@/lib/conteudo/novidades.server";

const claudia = FONTES_NOVIDADES.find((f) => f.id === "claudia")!;
const agora = new Date("2026-11-23T12:00:00Z");

function feed(itens: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>X</title>${itens}</channel></rss>`;
}

describe("mural de novidades (RSS)", () => {
  it("lê título, link e data, decodificando CDATA e entidades", () => {
    const lista = lerFeed(
      feed(`<item><title><![CDATA[Lilás acinzentado &#233; o novo nude]]></title>
        <link>https://claudia.abril.com.br/beleza/unhas-lilas</link>
        <pubDate>Mon, 23 Nov 2026 10:00:00 +0000</pubDate></item>`),
      claudia,
      agora,
    );
    expect(lista).toEqual([
      {
        titulo: "Lilás acinzentado é o novo nude",
        link: "https://claudia.abril.com.br/beleza/unhas-lilas",
        fonte: "Claudia",
        publicadoEm: "2026-11-23T10:00:00.000Z",
      },
    ]);
  });

  it("entidade numérica fora do Unicode não derruba a leitura do feed", () => {
    const lista = lerFeed(
      feed(`<item><title>Cor&#999999999; do ano &#x110000;chegou &#233;</title>
        <link>https://claudia.abril.com.br/beleza/cor-do-ano</link>
        <pubDate>Mon, 23 Nov 2026 10:00:00 +0000</pubDate></item>`),
      claudia,
      agora,
    );
    expect(lista.map((n) => n.titulo)).toEqual(["Cor do ano chegou é"]);
  });

  it("descarta link de outro domínio, http, javascript e matéria antiga", () => {
    const lista = lerFeed(
      feed(`
        <item><title>Golpe no link de outro site</title><link>https://golpe.example/x</link></item>
        <item><title>Link sem https da revista</title><link>http://claudia.abril.com.br/x</link></item>
        <item><title>Link com javascript</title><link>javascript:alert(1)</link></item>
        <item><title>Matéria de 2023, antiga</title><link>https://claudia.abril.com.br/velha</link>
          <pubDate>Tue, 04 Jul 2023 10:00:00 +0000</pubDate></item>`),
      claudia,
      agora,
    );
    expect(lista).toEqual([]);
  });

  it("tira HTML do título (não injeta marcação na página)", () => {
    const [n] = lerFeed(
      feed(`<item><title><![CDATA[<b>Negrito</b> <script>x</script>no título]]></title>
        <link>https://claudia.abril.com.br/a</link></item>`),
      claudia,
      agora,
    );
    expect(n.titulo).toBe("Negrito xno título");
  });

  it("visitas simultâneas compartilham uma só atualização e falha geral não repete fetch", async () => {
    _zerarNovidadesParaTeste();
    const fetchMock = vi.fn(async (_url: string) => new Response("<rss></rss>", { status: 200 }));
    _usarTransporteParaTeste((url) => fetchMock(url));
    try {
      await Promise.all([buscarNovidades(), buscarNovidades(), buscarNovidades()]);
      // 3 fontes, uma única rodada mesmo com 3 visitas ao mesmo tempo.
      expect(fetchMock).toHaveBeenCalledTimes(FONTES_NOVIDADES.length);
      // Tudo vazio = falha geral: a próxima visita NÃO busca de novo (espera de 5 min).
      expect(await buscarNovidades()).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(FONTES_NOVIDADES.length);
    } finally {
      _usarTransporteParaTeste(null);
      _zerarNovidadesParaTeste();
    }
  });

  it("não segue redirecionamento para fora do domínio da revista, nem de passagem", async () => {
    _zerarNovidadesParaTeste();
    const pedidos: string[] = [];
    _usarTransporteParaTeste(
      vi.fn(async (url: string) => {
        pedidos.push(url);
        if (url.includes("claudia.abril.com.br/beleza/feed")) {
          return new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data" },
          });
        }
        return new Response("<rss></rss>", { status: 200 });
      }),
    );
    try {
      await buscarNovidades();
      expect(pedidos.some((u) => u.includes("169.254.169.254"))).toBe(false);
      expect(pedidos.every((u) => new URL(u).protocol === "https:")).toBe(true);
    } finally {
      _usarTransporteParaTeste(null);
      _zerarNovidadesParaTeste();
    }
  });

  it("a conexão recusa host que resolve para IP interno (mesmo lookup que conecta)", async () => {
    const resolver = () =>
      new Promise<string>((ok) =>
        lookupSeguro("claudia.abril.com.br", {}, (erro, endereco) =>
          ok(erro ? `erro:${erro.message}` : String(endereco)),
        ),
      );
    for (const interno of ["169.254.169.254", "10.0.0.5", "fe80::1", "203.0.113.9"]) {
      dns.respostas.push([{ address: interno, family: interno.includes(":") ? 6 : 4 }]);
      expect(await resolver()).toBe("erro:destino_interno");
    }
    // Um público e um interno no mesmo nome: recusa (não escolhe "o bom").
    dns.respostas.push([
      { address: "192.0.66.136", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    expect(await resolver()).toBe("erro:destino_interno");
    dns.respostas.push([{ address: "192.0.66.136", family: 4 }]);
    expect(await resolver()).toBe("192.0.66.136");
  });

  it("redirecionamento para subdomínio da revista também é recusado (só host exato)", async () => {
    _zerarNovidadesParaTeste();
    const pedidos: string[] = [];
    _usarTransporteParaTeste(
      vi.fn(async (url: string) => {
        pedidos.push(url);
        if (url === "https://claudia.abril.com.br/beleza/feed/") {
          return new Response(null, {
            status: 301,
            headers: { location: "https://interno.claudia.abril.com.br/x" },
          });
        }
        return new Response("<rss></rss>", { status: 200 });
      }),
    );
    try {
      await buscarNovidades();
      expect(pedidos.some((u) => u.includes("interno."))).toBe(false);
    } finally {
      _usarTransporteParaTeste(null);
      _zerarNovidadesParaTeste();
    }
  });

  it("classifica faixas internas de IP", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.0.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "192.0.2.10",
      "198.51.100.7",
      "203.0.113.9",
    ])
      expect(ipInterno(ip), ip).toBe(true);
    for (const ip of ["200.147.1.10", "8.8.8.8", "2804:14c::1", "192.0.66.136"])
      expect(ipInterno(ip), ip).toBe(false);
  });

  it("corta resposta grande durante a leitura, sem baixar tudo", async () => {
    let entregues = 0;
    const pedaco = new Uint8Array(64 * 1024).fill(97);
    const corpo = new ReadableStream<Uint8Array>({
      pull(c) {
        entregues++;
        if (entregues > 1000) c.close();
        else c.enqueue(pedaco);
      },
    });
    expect(await lerComLimite(new Response(corpo), 200 * 1024)).toBeNull();
    expect(entregues).toBeLessThan(10); // parou logo depois de passar de 200 KB

    const declarado = new Response("x", { headers: { "content-length": "999999999" } });
    expect(await lerComLimite(declarado, 1000)).toBeNull();
    expect(await lerComLimite(new Response("<rss/>"), 1000)).toBe("<rss/>");
  });

  it("todas as fontes são https e o domínio confere com a url", () => {
    for (const f of FONTES_NOVIDADES) {
      const url = new URL(f.url);
      expect(url.protocol).toBe("https:");
      expect(url.hostname).toBe(f.dominio);
    }
  });
});
