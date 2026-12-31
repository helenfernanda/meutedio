#!/usr/bin/env node
// Gera um feed RSS 2.0 das notícias da Agência Brasília (Node 18+, sem dependências).
import { readFile, writeFile, rename } from 'node:fs/promises';

const BASE = process.env.BASE_URL || 'https://agenciabrasilia.df.gov.br';
const SAIDA = process.argv[2] || 'agencia-brasilia.xml';
const CACHE = `${SAIDA}.cache.json`;
const MAX = 40;

async function baixar(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'agencia-rss/1.0 (feed pessoal)' },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return r.text();
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', atilde: 'ã', otilde: 'õ',
  acirc: 'â', ecirc: 'ê', ocirc: 'ô', agrave: 'à', ccedil: 'ç' };
const decodar = (s = '') => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e] ?? m;
  const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
const xml = (s) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function meta(html, nome) {
  for (const [tag] of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const attr = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attr[m[1].toLowerCase()] = m[2] ?? m[3];
    if (attr.property === nome || attr.name === nome) return decodar(attr.content || '').trim();
  }
  return '';
}

function links(html) {
  const out = [];
  for (const m of html.matchAll(/href\s*=\s*["']([^"']*\/w\/[^"'#?]+)/gi)) {
    const u = new URL(decodar(m[1]), BASE);
    if (u.host === new URL(BASE).host) out.push(u.href);
  }
  return out;
}

function data(html) {
  const iso = meta(html, 'article:published_time');
  if (iso && !isNaN(new Date(iso))) return new Date(iso).toISOString();
  const texto = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  // primeira data dd/mm/aaaa da página, no horário de Brasília
  const m = texto.match(/\b(\d{2})\/(\d{2})\/(20\d{2})(?:\D{1,12}?(\d{1,2})[:h](\d{2}))?/);
  if (!m) return null;
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${(m[4] || '12').padStart(2, '0')}:${m[5] || '00'}:00-03:00`);
  return isNaN(d) || d > Date.now() + 86400000 ? null : d.toISOString();
}

const paginas = await Promise.allSettled([baixar(`${BASE}/noticias`), baixar(`${BASE}/`)]);
const urls = [...new Set(paginas.flatMap((p) => (p.status === 'fulfilled' ? links(p.value) : [])))].slice(0, MAX);
if (!urls.length) {
  console.error('Nenhuma notícia encontrada.', paginas.map((p) => p.reason?.message || 'página ok'));
  process.exit(1);
}

let cache = {};
try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch {}

const itens = [];
for (const url of urls) {
  if (!cache[url]) {
    try {
      const h = await baixar(url);
      const titulo = meta(h, 'og:title') || decodar(h.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || url).trim();
      cache[url] = {
        titulo: titulo.replace(/\s+-\s+Agência Brasília$/, ''),
        resumo: meta(h, 'og:description') || meta(h, 'description'),
        data: data(h) || new Date().toISOString(),
      };
    } catch (e) {
      console.error(e.message);
      continue;
    }
  }
  itens.push({ url, ...cache[url] });
}
if (!itens.length) process.exit(1);
itens.sort((a, b) => b.data.localeCompare(a.data));

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Agência Brasília (não oficial)</title>
<link>${xml(BASE)}</link>
<description>Notícias da Agência Brasília</description>
<language>pt-BR</language>
${itens.map((i) => `<item>
<title>${xml(i.titulo)}</title>
<link>${xml(i.url)}</link>
<guid isPermaLink="true">${xml(i.url)}</guid>
<pubDate>${new Date(i.data).toUTCString()}</pubDate>
<description>${xml(i.resumo)}</description>
</item>`).join('\n')}
</channel></rss>
`;

await writeFile(`${SAIDA}.tmp`, rss);
await rename(`${SAIDA}.tmp`, SAIDA);
await writeFile(CACHE, JSON.stringify(cache));
console.log(`${itens.length} itens gravados em ${SAIDA}`);
