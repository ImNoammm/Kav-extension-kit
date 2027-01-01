// An extension and a bundle, as Kav's ext/Package.kt and ext/Bundle.kt read them. A bundle (.kavb) is a zip of
// bundle.json ({"format": 1, "name": "...", "nameHe": "...", "icon": "icon.png"}), the source's picture when it names one, and one
// folder per extension, named as its manifest names it, holding
// its manifest.json, its dex and its own files. Every extension is Android code (Native.kt): one without, a JavaScript
// one or one with no code, was made for an older Kav, and Kav lists it but never runs it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { ACTIONS, API4, ARCHIVE, BUNDLE, CAPABILITIES, CHANGES, EXPLANATIONS, KINDS, LINE_KEYS, NATIVE, PACKAGE, PARTS, PICTURES, SEARCHING, SLOTS, THEME, cleanName } from './format.js';
import { contrast, readLanguage, readScreens, readTheme, readWidgets, readWords } from './screens.js';
import { int, object, objects, str, strictObject, strings, TrustError } from './strictjson.js';
import { BadArchive, readZip, safePath, writeZip } from './zip.js';

export const sha256hex = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Package.kt, Manifest.OLDER: Kav's words for an extension without Android code.
export const OLDER = 'made for an older version of Kav';

// A theme package (Package.kt, Manifest.isTheme): "kind": "theme". Kav calls it a theme and applies one at a time.
export const isTheme = (json) => json.kind === 'theme';

// A language package (Package.kt, Manifest.isLanguage): "kind": "language". Kav's words in another language, one applied at
// a time.
export const isLanguage = (json) => json.kind === 'language';

// Android code only (Manifest.older): a JavaScript manifest, or one with no "native" at all. A theme or a language may
// bring no code: its look, or its words, are data.
export const isOlder = (json) => Object.hasOwn(json, 'runtime') || (!Object.hasOwn(json, 'native') && !isTheme(json) && !isLanguage(json));

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

// A manifest read and checked as Kav checks it (Package.kt, Manifest.check). Throws TrustError.
export function readManifest(bytes) {
  const json = strictObject(bytes, PACKAGE.maxManifest);
  const w = 'manifest.json';
  const name = str(json, 'name', w);
  const m = {
    json,
    name,
    // Cleaned, as Kav prints it in its own screens; any script, emoji included.
    displayName: cleanName(str(json, 'displayName', w)) || name,
    // Its name and description for a rider who has Kav in Hebrew, shown in place of displayName and description
    // there; '' when it has none.
    displayNameHe: cleanName(str(json, 'displayNameHe', w)),
    version: str(json, 'version', w),
    release: int(json, 'release', w, -1),
    minKav: int(json, 'minKav', w, 0),
    api: int(json, 'api', w, 1),
    description: str(json, 'description', w),
    descriptionHe: str(json, 'descriptionHe', w),
    permissions: [...strings(json, 'permissions', w)].sort(),
    // What it adds that Kav can't see in its code; another word is ignored.
    adds: [...new Set(strings(json, 'adds', w).filter((a) => PACKAGE.adds.includes(a)))],
    issues: str(json, 'issues', w),
    homepage: str(json, 'homepage', w),
    icon: str(json, 'icon', w),
    screenshots: strings(json, 'screenshots', w),
    // A theme ("kind": "theme"), a language ("kind": "language"), or an extension (any other kind, or none).
    isTheme: isTheme(json),
    isLanguage: isLanguage(json),
    // A contribution's old "domain" is ignored.
    contributions: objects(json, 'contributions', w).map((c) => ({
      id: str(c, 'id', w), capability: str(c, 'capability', w), permissions: [...strings(c, 'permissions', w)].sort(),
      // A "results.add" that knows of stops on the way, and so is asked on searches with them.
      stops: c.stops === true,
    })),
    tags: {},
    explanations: {},
    // Its own Android code (Native.kt): { dex, entry }, or null.
    native: null,
    // The functions of Kav's it hooks (MethodHooks.kt, declared): { class, method, params }. Kav leaves out an entry
    // that isn't one.
    hooks: (Array.isArray(json.hooks) ? json.hooks : []).filter((h) => isObject(h) && typeof h.class === 'string' && h.class !== ''
      && typeof h.method === 'string' && h.method !== '').map((h) => ({ class: h.class, method: h.method,
      params: Array.isArray(h.params) ? h.params.map((p) => (typeof p === 'string' ? p : '')) : [] })),
  };
  const tags = object(json, 'tags', w) ?? {};
  for (const [k, v] of Object.entries(tags)) if (isObject(v)) m.tags[k] = { en: str(v, 'en', w), he: str(v, 'he', w) };

  // The publisher's reasons for the lines Kav shows: { "<line key>": { "en": "...", "he": "..." } }. "reasons" in api
  // 2; "explanations", its old name, is still read.
  const notes = json.reasons ?? json.explanations;
  if (notes !== undefined && notes !== null) {
    if (!isObject(notes) || Object.values(notes).some((v) => !isObject(v))) throw new TrustError('bad reasons');
    for (const [k, v] of Object.entries(notes)) m.explanations[k] = { en: str(v, 'en', w), he: str(v, 'he', w) };
  }

  if (json.format !== 1) throw new TrustError('unknown package format');
  if (isOlder(json)) throw new TrustError(`${OLDER}: Kav runs Android code only (Kotlin or Java), with "native" in the manifest (docs/native.md); only a theme ("kind": "theme") or a language ("kind": "language") may bring none`);
  if (!PACKAGE.name.test(m.name)) throw new TrustError('bad package name');
  if (m.version.trim() === '' || m.version.length > PACKAGE.maxVersion) throw new TrustError('bad version');
  if (m.release < 1) throw new TrustError('bad release number');
  if (m.contributions.some((c) => !PACKAGE.contribution.test(c.id)) || new Set(m.contributions.map((c) => c.id)).size !== m.contributions.length)
    throw new TrustError('bad contribution ids');
  // A capability or API this Kav doesn't know installs and does nothing (minKav says what it needs).
  if (m.permissions.some((x) => !PACKAGE.contribution.test(x)) || m.contributions.some((c) => !PACKAGE.contribution.test(c.capability) || c.permissions.some((x) => !PACKAGE.contribution.test(x))))
    throw new TrustError('bad permission or capability name');
  if (m.description.length > PACKAGE.maxDescription || m.descriptionHe.length > PACKAGE.maxDescription) throw new TrustError('text too long');
  for (const u of [m.issues, m.homepage]) if (u !== '' && !u.startsWith('https://')) throw new TrustError('bad link');
  if (Object.values(m.explanations).some((v) => v.en.length > EXPLANATIONS.maxText || v.he.length > EXPLANATIONS.maxText))
    throw new TrustError(`bad reasons (each at most ${EXPLANATIONS.maxText} characters)`);
  const tagList = Object.entries(m.tags);
  if (tagList.length > PACKAGE.maxTags || tagList.some(([k, v]) => !PACKAGE.contribution.test(k) || v.en.trim() === '' || v.en.length > PACKAGE.maxTagWords || v.he.length > PACKAGE.maxTagWords))
    throw new TrustError('bad tags');
  if (Object.hasOwn(json, 'native')) {
    const n = json.native;
    if (!isObject(n)) throw new TrustError('bad native');
    m.native = { dex: typeof n.dex === 'string' ? n.dex : '', entry: typeof n.entry === 'string' ? n.entry : '' };
    if (!NATIVE.entry.test(m.native.entry)) throw new TrustError('native: bad entry class (a full class name, like "org.example.hello.Hello")');
  }
  // Its pages and settings, its theme, its language and its home screen widgets (lib/screens.js).
  m.screens = readScreens(m);
  m.theme = readTheme(m);
  m.language = readLanguage(m);
  m.widgets = readWidgets(m);
  return m;
}

// The lines Kav shows a rider about an extension, from its manifest alone (ExtUses.kt, of). Each line has the key a
// publisher's reason names it by, what it is, its detail (the kind, what it adds, what it changes, the permissions) and
// the publisher's reason, if any. Kav words the lines itself.
export function riderLines(m) {
  const caps = new Set(m.contributions.map((c) => c.capability));
  const line = (key, what, detail = []) => ({ key, what, detail, note: m.explanations[key] ?? null });
  const out = [];
  for (const c of KINDS) if (caps.has(c)) out.push(line(c, 'kind', [c]));
  if (caps.has('page.provide')) out.push(line('page.provide', 'screens'));
  if (m.screens.pages.some((p) => p.tab)) out.push(line('tab', 'tab'));
  if (caps.has('home.body')) out.push(line('home.body', 'home'));
  if (caps.has('theme') || m.isTheme) out.push(line('theme', 'look'));
  if (m.isLanguage) out.push(line('language', 'language'));
  // What it says it adds that Kav can't see in its code.
  for (const a of m.adds) out.push(line(a, 'adds', [a]));
  // Its cards on Kav's own screens, on once it's switched on.
  for (const [key, k] of Object.entries(SLOTS)) if (caps.has(k.capability)) out.push(line(k.capability, `slot-${key}`));
  // Its widgets on the home screen.
  if (caps.has('widget.provide')) out.push(line('widget.provide', 'widgets'));
  // API 4: the actions it takes over, the parts of Kav's screens it changes, and hooks on Kav's own code.
  const actions = ACTIONS.filter((a) => caps.has(`action.${a}`));
  if (actions.length) out.push(line('actions', 'actions', actions));
  const parts = PARTS.filter((p) => caps.has(`part.${p}`));
  if (parts.length) out.push(line('parts', 'parts', parts));
  if (caps.has('hooks')) out.push(line('hooks', 'hooks'));
  // A picture of Kav's screen with its pieces' boxes (Kav.capture), never their text nor what is typed.
  if (caps.has('screen.capture')) out.push(line('screen.capture', 'sees-screen'));
  if (SEARCHING.some((c) => caps.has(c))) out.push(line('searches', 'sees-searches'));
  const changes = CHANGES.filter((c) => caps.has(c));
  if (changes.length) out.push(line('results', 'changes-results', changes));
  // One with settings keeps the rider's values.
  if (m.screens.settings.length > 0) out.push(line('data', 'keeps-data'));
  // Its own Android code, inside Kav, with full access.
  if (m.native) out.push(line('native', 'native'));
  const permissions = [...new Set([...m.permissions, ...m.contributions.flatMap((c) => c.permissions)])];
  if (permissions.length) out.push(line('permissions', 'permissions', permissions));
  return out;
}

// Every field Kav reads from a manifest (Package.kt, Manifest; Pages.kt; Looks.kt; Languages.kt; Native.kt).
const MANIFEST_FIELDS = ['format', 'name', 'displayName', 'displayNameHe', 'displayNames', 'kind', 'version', 'release', 'minKav', 'api', 'description', 'descriptionHe', 'descriptions',
  'permissions', 'adds', 'issues', 'homepage', 'icon', 'screenshots', 'contributions', 'tags', 'reasons', 'explanations',
  'pages', 'settings', 'theme', 'language', 'widgets', 'native', 'hooks'];

// Text that reads well on a ground: 4.5:1 for text, 3:1 for the live, problem and critical colours (WCAG).
const READABLE = [['text', 4.5], ['textSecondary', 4.5], ['realtime', 3], ['problem', 3], ['critical', 3]];

// What Kav would accept but an author almost certainly did not mean. Not refusals: Kav installs these.
export function manifestWarnings(m) {
  const out = [];
  // Kav reads the fields it knows and ignores the rest, so a misspelled one is silently lost.
  for (const k of Object.keys(m.json)) {
    if (MANIFEST_FIELDS.includes(k)) continue;
    const near = MANIFEST_FIELDS.find((f) => f.toLowerCase() === k.toLowerCase() || f.toLowerCase() === `${k.toLowerCase()}s` || `${f.toLowerCase()}s` === k.toLowerCase());
    out.push(`unknown manifest field "${k}": Kav accepts the package and ignores the field, so whatever it holds is lost. ${near ? `Did you mean "${near}"?` : `Remove it, or check its spelling against docs/format.md`}`);
  }
  if (Object.hasOwn(m.json, 'explanations') && !Object.hasOwn(m.json, 'reasons')) out.push('"explanations" is the old name of "reasons": Kav still reads it, but write "reasons"');
  for (const c of m.json.contributions ?? []) if (isObject(c) && Object.hasOwn(c, 'domain')) { out.push('a contribution\'s "domain" is ignored since Kav 5: every part of an extension has every power its manifest declares. Remove "domain"'); break; }
  if (m.api < 4 && m.contributions.some((c) => API4.includes(c.capability))) out.push(`"api" is ${m.api}, but actions, parts and hooks need "api": 4: Kav refuses their calls (Kav.action, part, hook) from an extension that says less`);
  const overScreen = m.contributions.some((c) => c.capability === 'screen.capture' || c.capability === 'part.screen.overlay');
  if (m.api < 5 && overScreen) out.push(`"api" is ${m.api}, but screen.capture and the part screen.overlay need "api": 5 and minKav 48`);
  // Declared hooks: Kav checks them as the extension starts, and leaves out what this Kav doesn't have.
  const hooking = m.contributions.some((c) => c.capability === 'hooks');
  if (hooking && m.hooks.length === 0) out.push('it hooks, but lists no "hooks" in the manifest: list each function you hook ({"class", "method", "params"}) so kavx check can hold them against each Kav, and Kav can tell riders when one is gone');
  if (Array.isArray(m.json.hooks) && m.json.hooks.length !== m.hooks.length) out.push('an entry of "hooks" isn\'t {"class", "method", "params": [types]}: Kav leaves it out');
  if (!hooking && m.hooks.length > 0) out.push('"hooks" lists functions, but no contribution has capability "hooks": Kav refuses the hooks');
  for (const c of m.contributions) if (!CAPABILITIES.includes(c.capability)) out.push(`contribution "${c.id}": "${c.capability}" is not a capability this Kav runs, so it installs and does nothing. The capabilities are ${CAPABILITIES.join(', ')}`);
  const shown = new Set(riderLines(m).map((l) => l.key));
  for (const k of Object.keys(m.explanations)) {
    if (!LINE_KEYS.includes(k)) out.push(`reason "${k}": Kav has no line with that key, so it is never shown. The keys are ${LINE_KEYS.join(', ')}`);
    else if (!shown.has(k)) out.push(`reason "${k}": this extension has no such line, so Kav never shows it`);
    else if (k === 'data' || k === 'native') out.push(`reason "${k}": Kav has no line for it on the extension's page, so it is never shown`);
  }
  if (m.native && m.native.dex === '') out.push('"native" names no "dex": Kav refuses it ("dex": "classes.dex", which kavx bundle writes)');
  // A theme's readability is the maker's to check: Kav refuses nothing for it. The kit checks what it can see.
  for (const [look, colours] of Object.entries(m.theme?.looks ?? {})) {
    const c = (r) => (colours[r] ? parseInt(colours[r].slice(1), 16) >>> 0 : null);
    for (const g of ['bg', 'surface', 'surfaceRaised']) {
      if (c(g) === null) continue;
      for (const [r, min] of READABLE) if (c(r) !== null && contrast(c(r), c(g)) < min) out.push(`theme ${look}: ${r} on ${g} is ${contrast(c(r), c(g)).toFixed(2)}:1, below ${min}:1, so it may be hard to read`);
    }
  }
  // A skin's piece Kav leaves out is drawn as Kav's own part, so the maker is told.
  const skin = m.json.theme?.skin;
  if (skin !== null && typeof skin === 'object' && !Array.isArray(skin)) {
    for (const k of Object.keys(skin)) {
      if (k === 'background') { if (!m.theme?.skin?.background) out.push(`theme skin: its background isn't a plain path to a PNG, JPEG or WebP, so Kav leaves it out`); }
      else if (!THEME.skin.pieces.includes(k)) out.push(`theme skin: "${k}" is not a piece Kav draws, so it is left out. The pieces are ${THEME.skin.pieces.join(', ')}`);
      else if (!m.theme?.skin?.pieces[k]) out.push(`theme skin: "${k}" is left out: its image must be a plain path to a PNG and its insets four whole numbers from 0 to ${THEME.skin.insetMax}`);
    }
  }
  if (m.issues === '') out.push('no "issues" link: riders are sent to the source\'s GitHub issues, and get no link at all for a bundle added from a file');
  return out;
}

// One extension's files checked as Kav checks them before anything is written (Package.kt, Packages.check): its
// manifest's rules, its icon, and compiled Android code only as the native code its manifest declares.
export function checkExtension(files) {
  const bytes = files.get(PACKAGE.manifest);
  if (!bytes) throw new TrustError('no manifest.json');
  const m = readManifest(bytes);
  if (m.icon !== '' && (!files.has(m.icon) || !PACKAGE.icon.test(m.icon.toLowerCase()))) throw new TrustError("its icon isn't a picture in it");
  checkPictures(m.screenshots, files);
  // Kav draws its own font where a theme's isn't in its package; a maker is told instead.
  if (m.theme?.font && !files.has(m.theme.font)) throw new TrustError(`its theme's font isn't in it: ${m.theme.font}`);
  if (m.theme?.skin) checkSkin(m.theme.skin, files);
  // A language's file of texts, in its package and one Kav can read (Languages.check).
  if (m.language) {
    if (!files.has(m.language.words)) throw new TrustError(`language: its words aren't in the package: ${m.language.words}`);
    m.language.texts = readWords(files.get(m.language.words));
  }
  if (m.native && (!safePath(m.native.dex) || !m.native.dex.endsWith('.dex') || !files.has(m.native.dex))) throw new TrustError("native: its dex isn't in it");
  const dex = [...files.keys()].find((n) => n.toLowerCase().endsWith('.dex') && n !== m.native?.dex);
  if (dex !== undefined) throw new TrustError(`it can't bring code it doesn't declare: ${dex}`);
  return m;
}

// The files of an extension's folder: manifest.json first, the rest by name. Files and folders whose names start with
// a dot are left out. Throws for anything a bundle can't hold.
export function readFolder(dir) {
  const found = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.')) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw new TrustError(`link: ${p} (a bundle can't hold links)`);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) found.push(p);
    }
  };
  walk('');
  if (!found.includes(PACKAGE.manifest)) throw new TrustError(`no manifest.json in ${dir}`);
  const order = [PACKAGE.manifest, ...found.filter((n) => n !== PACKAGE.manifest)];
  const files = new Map();
  const folded = new Set();
  for (const n of order) {
    if (!safePath(n)) throw new TrustError(`unsafe path: ${n} (use ASCII letters, digits, ".", "_" and "-" only, at most ${ARCHIVE.maxDepth} folders deep)`);
    if (folded.has(n.toLowerCase())) throw new TrustError(`two files named ${n} when capitals are ignored`);
    folded.add(n.toLowerCase());
    if (ARCHIVE.nested.some((x) => n.toLowerCase().endsWith(x))) throw new TrustError(`nested archive or code: ${n}`);
    const bytes = fs.readFileSync(path.join(dir, n));
    if (bytes.length > ARCHIVE.maxFile) throw new TrustError(`file too large: ${n}`);
    files.set(n, bytes);
  }
  return files;
}

// A bundle as Kav reads it (Bundle.kt, read): the archive's rules, bundle.json, nothing at the top but it, and each
// folder an extension named as its manifest names it, checked; one without Android code kept, marked older. Returns
// { name, sha256, size, extensions: [{ name, manifest, files, older }], icon, banner, screenshots }, or throws TrustError.
export function readBundle(archive) {
  let files;
  try { files = readZip(archive); } catch (e) {
    if (e instanceof BadArchive) throw new TrustError(e.message);
    throw e;
  }
  const headBytes = files.get(BUNDLE.file);
  const head = headBytes ? strictObject(headBytes, 16 << 10) : {};
  if (Object.hasOwn(head, 'format') && head.format !== 1) throw new TrustError('unknown bundle format');
  const iconName = typeof head.icon === 'string' ? head.icon : '';
  const loose = [...files.keys()].find((n) => !n.includes('/') && n !== BUNDLE.file && n !== iconName);
  if (loose !== undefined) throw new TrustError(`a file outside the extensions' folders: ${loose}`);
  let icon = null;
  if (iconName !== '') {
    icon = files.get(iconName);
    if (!icon) throw new TrustError("its icon isn't in it");
    if (!pictureSize(icon)) throw new TrustError(`its icon isn't a PNG or JPEG of at most ${BUNDLE.iconMaxBytes >> 10} KB and ${BUNDLE.iconMaxSide} by ${BUNDLE.iconMaxSide} pixels`);
  }
  const banner = typeof head.banner === 'string' ? head.banner : '';
  const screenshots = Array.isArray(head.screenshots) ? strings(head, 'screenshots', BUNDLE.file) : [];
  checkPictures(screenshots, files);
  if (banner !== '') checkPictures([banner], files);
  const byFolder = new Map();
  for (const [n, b] of files) {
    if (!n.includes('/')) continue;
    const folder = n.slice(0, n.indexOf('/'));
    if (!byFolder.has(folder)) byFolder.set(folder, new Map());
    byFolder.get(folder).set(n.slice(folder.length + 1), b);
  }
  if (byFolder.size === 0) throw new TrustError('no extensions in it');
  if (byFolder.size > BUNDLE.most) throw new TrustError(`more than ${BUNDLE.most} extensions`);
  const extensions = [...byFolder.keys()].sort().map((folder) => {
    const own = byFolder.get(folder);
    const bytes = own.get(PACKAGE.manifest);
    if (!bytes) throw new TrustError(`${folder}: no manifest.json`);
    const json = strictObject(bytes, PACKAGE.maxManifest);
    if (json.name !== folder) throw new TrustError(`${folder}: its folder isn't named as its manifest names it`);
    if (!PACKAGE.name.test(folder)) throw new TrustError(`${folder}: bad name`);
    if (isOlder(json)) return { name: folder, manifest: null, json, files: own, older: true };
    return { name: folder, manifest: checkExtension(own), json, files: own, older: false };
  });
  return { name: cleanName(typeof head.name === 'string' ? head.name : ''), nameHe: cleanName(typeof head.nameHe === 'string' ? head.nameHe : ''),
    sha256: sha256hex(archive), size: archive.length, extensions, icon, banner, screenshots };
}

// A theme's skin against its package's files, where Kav would drop a picture without a word (ExtLook.skinOf): each
// piece's PNG in it, at most THEME.skin.pieceSide pixels a side and wider and taller than its insets; the background a
// PNG, JPEG or WebP in it.
function checkSkin(skin, files) {
  for (const [k, p] of Object.entries(skin.pieces)) {
    const b = files.get(p.image);
    if (!b) throw new TrustError(`its theme's ${k} picture isn't in it: ${p.image}`);
    const png = b.length >= 24 && b.subarray(0, 8).equals(PNG) && b.toString('latin1', 12, 16) === 'IHDR';
    if (!png) throw new TrustError(`its theme's ${k} picture isn't a PNG: ${p.image}`);
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (w > THEME.skin.pieceSide || h > THEME.skin.pieceSide) throw new TrustError(`its theme's ${k} picture is ${w} by ${h} pixels; at most ${THEME.skin.pieceSide} a side`);
    const [l, t, r, bt] = p.insets;
    if (l + r > w || t + bt > h) throw new TrustError(`its theme's ${k} insets [${p.insets.join(', ')}] don't fit its ${w} by ${h} picture`);
  }
  if (skin.background) {
    const b = files.get(skin.background);
    if (!b) throw new TrustError(`its theme's background picture isn't in it: ${skin.background}`);
    const kind = b.subarray(0, 8).equals(PNG) || (b[0] === 0xff && b[1] === 0xd8) || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');
    if (!kind) throw new TrustError(`its theme's background isn't a PNG, JPEG or WebP: ${skin.background}`);
  }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// SourceImages.size: a PNG's or a JPEG's width and height from its header, when within the limits; null otherwise.
function pictureSize(b, maxBytes = BUNDLE.iconMaxBytes, maxSide = BUNDLE.iconMaxSide) {
  if (b.length > maxBytes) return null;
  let wh = null;
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString('latin1', 12, 16) === 'IHDR') wh = [b.readUInt32BE(16), b.readUInt32BE(20)];
  else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) break;
      const marker = b[i + 1], len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) { wh = [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; break; }
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return wh && wh.every((v) => v >= 1 && v <= maxSide) ? wh : null;
}

// SourceImages.check: the files these name, each a picture Kav takes.
function checkPictures(names, files) {
  if (names.length > PICTURES.shots) throw new TrustError(`more than ${PICTURES.shots} screenshots`);
  for (const n of names) {
    if (!files.has(n)) throw new TrustError(`a picture isn't in it: ${n}`);
    if (!pictureSize(files.get(n), PICTURES.maxBytes, PICTURES.maxSide)) throw new TrustError(`a picture isn't a PNG or JPEG of at most ${PICTURES.maxBytes >> 20} MB and ${PICTURES.maxSide} by ${PICTURES.maxSide} pixels: ${n}`);
  }
}

// A bundle from extensions' files (each a Map, as readFolder gives it), named name (and nameHe for riders with Kav in
// Hebrew), with the source's picture (icon, the bytes of a PNG or JPEG) or none. Read back as Kav would before it is
// returned; an extension without Android code is refused here. banner (a picture's bytes) and screenshots (a list of them) are the source's own: they go in the first
// extension's folder, as Kav 5.5 and older refuse a bundle with more at its top.
export function bundle(extensions, name = '', icon = null, nameHe = '', { banner = null, screenshots = [] } = {}) {
  const own = new Map([...(banner ? [['banner', banner]] : []), ...screenshots.map((b, i) => [`screenshot-${i + 1}`, b])]
    .map(([n, b]) => [`source-pictures/${n}.${b[0] === 0xff ? 'jpg' : 'png'}`, b]));
  const at = [...own.keys()].map((n) => `${extensions.length ? checkExtension(extensions[0]).name : ''}/${n}`);
  const head = { format: 1, ...(name ? { name } : {}), ...(nameHe ? { nameHe } : {}), ...(icon ? { icon: 'icon.png' } : {}),
    ...(banner ? { banner: at.shift() } : {}), ...(at.length ? { screenshots: at } : {}) };
  const all = new Map([[BUNDLE.file, Buffer.from(JSON.stringify(head))]]);
  extensions = extensions.map((files, i) => (i === 0 ? new Map([...files, ...own]) : files));
  if (icon) all.set('icon.png', icon);
  const names = new Set();
  for (const files of extensions) {
    const m = checkExtension(files);
    if (names.has(m.name)) throw new TrustError(`two extensions named ${m.name}`);
    names.add(m.name);
    for (const [n, b] of files) all.set(`${m.name}/${n}`, b);
  }
  const archive = writeZip(all);
  if (archive.length > ARCHIVE.maxArchive) throw new TrustError('bundle too large');
  return { archive, ...readBundle(archive) };
}

// A declared hook as Kav's lists write it: "<class> <method>(<types>)".
export const hookLine = (h) => `${h.class} ${h.method}(${h.params.join(',')})`;

// The functions a Kav version's release build has (api/hookable/<version>.txt.gz, tools/hookable.js), and which
// versions the kit knows.
export function hookableVersions(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => /^(\d+)\.txt\.gz$/.exec(n)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b) : [];
}

export function hookable(dir, version) {
  const text = zlib.gunzipSync(fs.readFileSync(path.join(dir, `${version}.txt.gz`))).toString('utf8');
  return new Set(text.split('\n').filter((l) => l && !l.startsWith('#')));
}

// The declared hooks a Kav version doesn't have.
export const missingHooks = (m, functions) => m.hooks.filter((h) => !functions.has(hookLine(h)));
