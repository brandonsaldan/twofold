import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const pages = []
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await collect(path)
    else if (path.endsWith('.html')) pages.push(path)
  }
}
await collect('dist')
const scripts = new Set()
const styles = new Set()
const hash = source => `'sha256-${createHash('sha256').update(source).digest('base64')}'`
for (const page of pages) {
  const html = await readFile(page, 'utf8')
  for (const match of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) if (match[2] && !(match[1] || '').includes('application/ld+json')) scripts.add(hash(match[2]))
  for (const match of html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/g)) if (match[1]) styles.add(hash(match[1]))
}
const policy = [
  `default-src 'self'`,
  `script-src 'self' ${[...scripts].join(' ')}`,
  `style-src 'self' ${[...styles].join(' ')}`,
  `style-src-attr 'none'`,
  `img-src 'self' data:`,
  `font-src 'self'`,
  `connect-src 'self'`,
  `worker-src 'self'`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`
].join('; ')
for (const page of pages) {
  const html = await readFile(page, 'utf8')
  const metaPolicy = policy.replace("; frame-ancestors 'none'", '')
  const tag = `<meta http-equiv="Content-Security-Policy" content="${metaPolicy.replaceAll('"', '&quot;')}">`
  if (!html.includes('<meta charset="utf-8">')) throw new Error(`No charset meta in ${page}`)
  await writeFile(page, html.replace('<meta charset="utf-8">', `<meta charset="utf-8">${tag}`))
}
const assets = []
async function assetsIn(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await assetsIn(path)
    else if (!path.endsWith('.map')) assets.push(`/${path.slice(5).replaceAll('\\', '/')}`)
  }
}
const uncached = /^\/(?:snps|explore|conditions|medicines|genes)\/|^\/(?:sitemap\.xml|robots\.txt|data\/search\.json|404\.html|og\.png)$|^\/sitemaps\/|\/\.|\.(?:woff|txt)$/
await assetsIn('dist')
const precached = []
for (const asset of assets.filter(asset => !uncached.test(asset))) {
  const digest = createHash('sha256').update(await readFile(join('dist', asset))).digest('hex').slice(0, 16)
  precached.push([asset, digest])
}
const worker = `const CACHE='twofold';const FILES=new Map(${JSON.stringify(precached)});const key=path=>path+'?v='+FILES.get(path);const keyOf=request=>{const url=new URL(request.url);return url.pathname+url.search};self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(async cache=>{const stored=new Set((await cache.keys()).map(keyOf));await Promise.all([...FILES.keys()].filter(path=>!stored.has(key(path))).map(async path=>{const response=await fetch(path,path.startsWith('/_astro/')?{}:{cache:'no-cache'});if(!response.ok)throw new Error(path);await cache.put(key(path),response)}))}).then(()=>self.skipWaiting()))});self.addEventListener('activate',event=>{event.waitUntil(Promise.all([caches.keys().then(names=>Promise.all(names.filter(name=>name!==CACHE).map(name=>caches.delete(name)))),caches.open(CACHE).then(async cache=>{const wanted=new Set([...FILES.keys()].map(key));await Promise.all((await cache.keys()).filter(request=>!wanted.has(keyOf(request))).map(request=>cache.delete(request)))})]).then(()=>self.clients.claim()))});self.addEventListener('fetch',event=>{if(event.request.method!=='GET')return;const url=new URL(event.request.url);if(url.origin!==self.location.origin)return;const path=event.request.mode==='navigate'?(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname+'/index.html'):url.pathname;if(!FILES.has(path))return;event.respondWith(caches.open(CACHE).then(cache=>cache.match(key(path))).then(cached=>cached||fetch(event.request)))})`
await writeFile('dist/sw.js', worker)
process.stdout.write(`CSP hashes: ${scripts.size} scripts, ${styles.size} styles across ${pages.length} pages, ${precached.length} of ${assets.length} files precached\n`)
