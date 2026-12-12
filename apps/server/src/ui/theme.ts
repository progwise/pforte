import { createHash } from 'node:crypto'

/** The colours of a theme. Every page is drawn with these and nothing else. */
export interface Colors {
  background: string
  surface: string
  text: string
  /** Hints and footer links. */
  muted: string
  border: string
  /** The main button. */
  primary: string
  primaryText: string
  link: string
  danger: string
  dangerBackground: string
}

export interface FontFile {
  /** Where pforte serves the file. */
  url: string
  weight: number
  style: 'normal' | 'italic'
  format: 'woff2' | 'woff'
}

export interface Font {
  family: string
  files: FontFile[]
}

export interface FooterLink {
  /** One text for all languages, or a text per language (`en` is the fallback). */
  label: string | Record<string, string>
  url: string
}

/** A file pforte serves for the pages: the logo, the signet or a font. */
export interface Asset {
  /** Path below `/brand/`. */
  path: string
  type: string
  bytes: Uint8Array
}

export interface Theme {
  colors: Colors
  radius: string
  fonts: { body?: Font; heading?: Font }
  /** The logo above the pages, as a URL under `/brand/`. */
  logoUrl?: string
  /** A second logo for narrow places, as a URL under `/brand/`: the one-line bar and the tab of the browser. */
  logoSmallUrl?: string
  /** The icon of the browser tab, as a URL under `/brand/`. */
  iconUrl?: string
  links: FooterLink[]
  assets: Asset[]
  /** The name shown with (or instead of) the logo. */
  name?: string
  /**
   * The dark variant of the pages, for an application or a device that asks for dark. A theme without it is light
   * for everybody. `logoTile` puts the logo on a tile in the light colour of the card, where it was drawn for.
   */
  dark?: { colors: Colors; logoTile: boolean }
}

/**
 * Up to this width the bar of the account pages and of the administration is one line. From there on the sections
 * fit side by side, for most logos, languages and names.
 */
export const ONE_LINE_BAR = '75rem'

/** The neutral look pforte has without a branding folder. */
export const DEFAULT_COLORS: Colors = {
  background: '#f4f5f7',
  surface: '#ffffff',
  text: '#1b1f24',
  muted: '#57606a',
  border: '#d0d7de',
  primary: '#0b5cad',
  primaryText: '#ffffff',
  link: '#0b5cad',
  danger: '#82071e',
  dangerBackground: '#ffebe9',
}

export const DEFAULT_RADIUS = '8px'

/**
 * pforte's signet: an arched doorway with a keyhole, which is also a person standing in it. It is drawn on a tile in
 * the colours of the main button, so it can be read on every background, the dark tab of a browser included.
 * `site/src/favicon.svg` is this drawing in the neutral colours; a test keeps the two the same.
 */
export const signetSvg = ({ primary, primaryText }: Pick<Colors, 'primary' | 'primaryText'>) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="48" height="48"><rect width="32" height="32" rx="6" fill="${primary}"/><path fill="${primaryText}" fill-rule="evenodd" d="M8 28V12a8 8 0 0 1 16 0v16zM12 28h8l-2.5-10.45a3.4 3.4 0 1 0-3 0z"/></svg>`

/** A theme before it has an icon: the neutral look, for a brand to change. */
export const plainTheme = (): Theme => ({ colors: { ...DEFAULT_COLORS }, radius: DEFAULT_RADIUS, fonts: {}, links: [], assets: [] })

/**
 * Gives the theme the icon of the browser tab: its own logo, the small one if it has two, or else the signet in its
 * colours. The signet is also the logo above the pages of a theme that has neither a logo nor a name to show there.
 */
export const withSignet = (theme: Theme): Theme => {
  if (theme.logoUrl) return { ...theme, iconUrl: theme.logoSmallUrl ?? theme.logoUrl }
  const bytes = Buffer.from(signetSvg(theme.colors))
  const path = `${createHash('sha256').update(bytes).digest('hex').slice(0, 10)}/pforte.svg`
  const url = `/brand/${path}`
  return { ...theme, assets: [...theme.assets, { path, type: 'image/svg+xml', bytes }], iconUrl: url, logoUrl: theme.name ? undefined : url }
}

/** The look pforte has without a branding folder: neutral colours, light and dark, and its own signet. */
export const defaultTheme = (): Theme => withSignet(withDark(plainTheme()))

// --- contrast, so a theme that cannot be read is noticed at startup

const channel = (value: number) => {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

const luminance = (hex: string) => {
  const full = hex.length === 4 ? `#${Array.from(hex.slice(1), (digit) => digit + digit).join('')}` : hex
  const [r, g, b] = [1, 3, 5].map((start) => channel(Number.parseInt(full.slice(start, start + 2), 16)))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** WCAG contrast ratio of two colours, from 1 (same) to 21 (black on white). */
export const contrastRatio = (a: string, b: string) => {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (lighter! + 0.05) / (darker! + 0.05)
}

/** Pairs that have to be readable, with the ratio WCAG asks of normal text. `where` names the page they are on. */
const lowContrast = (colors: Colors, where = '') => {
  const pairs: [string, string, string][] = [
    ['text', colors.text, colors.surface],
    ['text on the page background', colors.text, colors.background],
    ['the main button (primary and primaryText)', colors.primary, colors.primaryText],
    ['links on the card', colors.link, colors.surface],
    ['links on the page background', colors.link, colors.background],
    ['hints (muted)', colors.muted, colors.surface],
    ['error messages (danger)', colors.danger, colors.dangerBackground],
  ]
  return pairs
    .map(([what, a, b]) => ({ what, ratio: contrastRatio(a, b) }))
    .filter(({ ratio }) => ratio < 4.5)
    .map(({ what, ratio }) => `Low contrast for ${what}${where}: ${ratio.toFixed(1)}:1 (4.5:1 is the minimum for readable text).`)
}

/** What is hard to read in a theme, in its light colours and in its dark ones. */
export const contrastWarnings = ({ colors, dark }: Pick<Theme, 'colors' | 'dark'>) => [...lowContrast(colors), ...(dark ? lowContrast(dark.colors, ' on a dark page') : [])]

// --- the dark variant, calculated from the colours of the light one

/** The parts of a dark page that are the same for every installation: they carry no colour of a brand. */
const DARK_BASE = {
  background: '#111418',
  surface: '#1b2027',
  text: '#e7eaee',
  muted: '#a3acb8',
  border: '#3a424d',
  danger: '#ffb4ab',
  dangerBackground: '#4c1519',
} satisfies Partial<Colors>

const toHsl = (hex: string) => {
  const full = hex.length === 4 ? `#${Array.from(hex.slice(1), (digit) => digit + digit).join('')}` : hex
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(full.slice(start, start + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  if (max === min) return { hue: 0, saturation: 0, lightness }
  const spread = max - min
  const saturation = spread / (1 - Math.abs(2 * lightness - 1))
  const hue = max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4
  return { hue: hue * 60, saturation, lightness }
}

const fromHsl = ({ hue, saturation, lightness }: { hue: number; saturation: number; lightness: number }) => {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const part = (offset: number) => {
    const k = (offset + hue / 30) % 12
    const value = lightness - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(value * 255).toString(16).padStart(2, '0')
  }
  return `#${part(0)}${part(8)}${part(4)}`
}

/**
 * The colour itself if it stands out from every one of `against` by `ratio`, else the nearest step of its own hue
 * that does. Lighter first, which is what a dark ground asks for; then darker, for a ground a brand chose that is
 * not dark, where no lighter step can do it. Where neither end does (two grounds far apart), black or white,
 * whichever stands out more.
 */
const readable = (color: string, against: string[], ratio: number) => {
  const reads = (candidate: string) => against.every((other) => contrastRatio(candidate, other) >= ratio)
  if (reads(color)) return color.toLowerCase()
  const hsl = toHsl(color)
  const at = (lightness: number) => fromHsl({ ...hsl, lightness: lightness / 100 })
  for (let lightness = Math.ceil(hsl.lightness * 100); lightness <= 100; lightness++) if (reads(at(lightness))) return at(lightness)
  for (let lightness = Math.floor(hsl.lightness * 100); lightness >= 0; lightness--) if (reads(at(lightness))) return at(lightness)
  const weakest = (candidate: string) => Math.min(...against.map((other) => contrastRatio(candidate, other)))
  return weakest('#ffffff') >= weakest('#000000') ? '#ffffff' : '#000000'
}

/**
 * The dark colours that go with a set of light ones. Background, card, text, hints, lines and errors are pforte's
 * own. What carries the brand is kept and only made readable: a link is lightened in its own hue until it reads on
 * the card and on the page (4.5:1), the main button until its shape stands out from the card (3:1). The text on the
 * button stays if it still reads there, else it is black or white: one of the two reads on every colour.
 *
 * `chosen` are the dark colours a brand names itself. They are taken as they are, and what is calculated is
 * calculated for them: a link for the card the brand chose, the text of a button for the button it chose. A card
 * that is not dark gets a darker link and button, since no lighter one reads on it.
 */
export const darkColors = (light: Colors, chosen: Partial<Colors> = {}): Colors => {
  const ground = { ...DARK_BASE, ...chosen }
  const primary = chosen.primary ?? readable(light.primary, [ground.surface], 3)
  const reads = (text: string) => contrastRatio(primary, text) >= 4.5
  const primaryText = chosen.primaryText ?? (reads(light.primaryText) ? light.primaryText : reads('#ffffff') ? '#ffffff' : '#000000')
  return { ...ground, primary, primaryText, link: chosen.link ?? readable(light.link, [ground.surface, ground.background], 4.5) }
}

/** Gives the theme the dark variant that is calculated from its colours. */
export const withDark = (theme: Theme): Theme => ({ ...theme, dark: { colors: darkColors(theme.colors), logoTile: false } })

// --- the stylesheet

const stack = (font?: Font) => (font ? `"${font.family}", ` : '') + 'system-ui, -apple-system, "Segoe UI", sans-serif'

/** The stylesheet of the pages. Every value in it was checked when the theme was loaded. */
export const buildCss = (theme: Theme) => {
  const { colors, radius, fonts } = theme
  const faces = Object.values(fonts)
    .flatMap((font) => font.files.map((file) => ({ family: font.family, file })))
    .map(
      ({ family, file }) =>
        `@font-face { font-family: "${family}"; src: url("${file.url}") format("${file.format}"); font-weight: ${file.weight}; font-style: ${file.style}; font-display: swap; }`,
    )
    .join('\n')

  const variables = (set: Colors) => `--background: ${set.background}; --surface: ${set.surface}; --text: ${set.text}; --muted: ${set.muted};
  --border: ${set.border}; --primary: ${set.primary}; --primary-text: ${set.primaryText}; --link: ${set.link};
  --danger: ${set.danger}; --danger-background: ${set.dangerBackground};`
  /**
   * The dark variant, for the page (`root`) it applies to. Besides the colours of the theme: the green of a
   * confirmation and the text on a red button, which read on a light page as they are, and what the browser draws
   * itself (the autofill of a field, a scroll bar). The logo keeps the ground it was drawn for.
   */
  const darkFor = (root: string, dark: NonNullable<Theme['dark']>) => `${root} {
  ${variables(dark.colors)}
  --ok: #7bd88f; --on-danger: var(--danger-background); color-scheme: dark;
}${dark.logoTile ? `\n${root} .logo { padding: 0.3rem 0.5rem; background: ${colors.surface}; border-radius: var(--radius-small); }` : ''}`
  // Dark where the application said so (`data-color-scheme`, see `color-scheme.ts`); where nobody said anything, where the device does.
  const darkVariant = theme.dark
    ? `
${darkFor(':root[data-color-scheme="dark"]', theme.dark)}
@media (prefers-color-scheme: dark) {
${darkFor(':root:not([data-color-scheme="light"])', theme.dark)}
}`
    : ''

  return `${faces}
:root {
  ${variables(colors)}
  --ok: #2e7d32; --on-danger: #fff;${theme.dark ? ' color-scheme: light;' : ''}
  --radius: ${radius}; --radius-small: calc(${radius} * 0.66);
  --input-border: color-mix(in srgb, var(--text) 45%, var(--surface));
  --font-body: ${stack(fonts.body)}; --font-heading: ${fonts.heading ? stack(fonts.heading) : 'var(--font-body)'};
}${darkVariant}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1rem;
  padding: 1rem; font: 16px/1.5 var(--font-body); background: var(--background); color: var(--text); }
main { width: 100%; max-width: 24rem; background: var(--surface); padding: 2rem; border-radius: var(--radius);
  box-shadow: 0 1px 4px rgb(0 0 0 / 15%); }
.logo { display: block; max-width: 12rem; max-height: 4rem; margin: 0 auto 1.5rem; }
.brand { margin: 0 0 1.5rem; text-align: center; font: 600 1.1rem var(--font-heading); }
h1 { margin: 0 0 1.5rem; font: 600 1.4rem/1.3 var(--font-heading); }
label { display: block; margin-bottom: 0.25rem; font-weight: 600; font-family: var(--font-heading); }
input { width: 100%; padding: 0.7rem; margin-bottom: 1rem; font: inherit; color: inherit; background: var(--surface);
  border: 1px solid var(--input-border); border-radius: var(--radius-small); }
/* A field that shows something and cannot be changed. */
input[readonly] { background: var(--background); }
input:focus-visible, button:focus-visible, a:focus-visible { outline: 3px solid color-mix(in srgb, var(--link) 60%, transparent); outline-offset: 2px; }
input#code { text-align: center; font-size: 1.6rem; letter-spacing: 0.5em; padding-left: 0.5em; font-variant-numeric: tabular-nums; }
button { width: 100%; padding: 0.75rem; font: 600 1rem var(--font-heading); color: var(--primary-text); background: var(--primary);
  border: 0; border-radius: var(--radius-small); cursor: pointer; }
button.secondary { margin-top: 0.5rem; color: var(--link); background: transparent; }
/* A link that belongs to the form above it: under its button, in line with the buttons that follow. */
p.aside { margin: 0.75rem 0 0.25rem; text-align: center; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
[hidden] { display: none !important; }
label.check { display: flex; gap: 0.5rem; align-items: flex-start; margin-bottom: 1rem; font-weight: 400; font-family: var(--font-body); }
label.check input { width: auto; margin: 0.3rem 0 0; }
a { color: var(--link); }
small { color: var(--muted); }
input + p { margin: -0.5rem 0 1rem; }
.error { margin-bottom: 1rem; padding: 0.6rem; color: var(--danger); background: var(--danger-background); border-radius: var(--radius-small); }
nav.links { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.25rem 1.25rem; font-size: 0.875rem; }
nav.links a { color: var(--muted); }

/* The administration: a wide layout with a bar and sections, tables and forms. */
body.manage { display: block; padding: 0; min-height: 100vh; }
.bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 1.5rem; padding: 0 1rem;
  background: var(--surface); border-bottom: 1px solid var(--border); box-shadow: 0 1px 3px rgb(0 0 0 / 8%); }
/* Each of the three has its own room above and below, so nothing touches an edge, also where the bar wraps. */
.bar .who { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: 0.5rem 0; font-size: 0.9rem; color: var(--muted); }
.bar form { margin: 0; }
.bar button { width: auto; padding: 0.5rem 0.9rem; margin: 0; }
.bar .logo, .bar .brand { margin: 0.5rem 0; max-height: 2.5rem; font-size: 1rem; }
/* Where there are two logos, the browser picks one by the width of the screen: the picture itself takes no room. */
.bar picture { display: contents; }
nav.sections { display: flex; flex-wrap: wrap; gap: 0.25rem; }
nav.sections a { display: inline-flex; align-items: center; min-height: 3.5rem; padding: 0 0.9rem; border-bottom: 3px solid transparent;
  color: var(--text); font: 600 0.95rem var(--font-heading); text-decoration: none; }
nav.sections a:hover { background: var(--background); }
nav.sections a[aria-current="page"] { border-bottom-color: var(--link); color: var(--link); }
.page { max-width: 66rem; margin: 1.5rem auto 3rem; padding: 0 1rem; background: transparent; box-shadow: none; border-radius: 0; }
.page > h1 { margin-bottom: 1.25rem; font-size: 1.7rem; }
.page h2 { margin: 2rem 0 0.75rem; font: 600 1.15rem var(--font-heading); }
.flash { margin-bottom: 1rem; padding: 0.75rem 1rem; border-radius: var(--radius-small); border: 1px solid var(--border); background: var(--surface); }
.flash.ok { border-color: var(--ok); }
.flash.error { border-color: var(--danger); color: var(--danger); background: var(--danger-background); }
.panel { padding: 1rem 1.25rem; margin-bottom: 1rem; background: var(--surface); border-radius: var(--radius); box-shadow: 0 1px 3px rgb(0 0 0 / 12%); }
table.list { width: 100%; border-collapse: collapse; background: var(--surface); border-radius: var(--radius-small); overflow: hidden; box-shadow: 0 1px 3px rgb(0 0 0 / 12%); }
table.list th, table.list td { padding: 0.7rem 0.85rem; text-align: left; vertical-align: top; border-bottom: 1px solid var(--border); }
table.list th { font: 600 0.85rem var(--font-heading); color: var(--muted); }
table.list tr:last-child td { border-bottom: 0; }
.scroll { overflow-x: auto; }
.badge { display: inline-block; padding: 0.1rem 0.55rem; border-radius: 999px; border: 1px solid var(--border); font-size: 0.8rem; background: var(--background); }
.badge.active { border-color: var(--ok); color: var(--ok); }
.badge.locked, .badge.deactivated { border-color: var(--danger); color: var(--danger); }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 1rem 0; }
.actions form { margin: 0; }
a.button, .page button { display: inline-flex; align-items: center; justify-content: center; width: auto; min-height: 2.75rem; padding: 0 1.1rem; margin: 0;
  border: 0; border-radius: var(--radius-small); background: var(--primary); color: var(--primary-text); font: 600 1rem var(--font-heading); text-decoration: none; cursor: pointer; }
a.button.secondary, .page button.secondary { background: transparent; color: var(--link); box-shadow: inset 0 0 0 1px var(--input-border); margin-top: 0; }
.page button.danger { background: var(--danger); color: var(--on-danger); }
.page form.fields, .page div.fields { display: grid; gap: 0.25rem 1rem; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); align-items: start; }
.page form.fields.stack, .page div.fields.stack { grid-template-columns: minmax(0, 40rem); }
.page form.fields .submit { align-self: end; margin-bottom: 0.75rem; display: flex; flex-wrap: wrap; gap: 0.5rem; }
.page input:not([type="checkbox"]), .page select { min-height: 3rem; }
.page small.muted { display: block; margin: -0.25rem 0 1rem; }
.page form.fields > label, .page form.fields > div, .page div.fields > div { margin: 0; }
.page form.fields input, .page form.fields select, .page div.fields input, .page div.fields select { margin-bottom: 0.75rem; }
/* The heading of a form with its buttons beside it: "Cancel" and the button that sends the form. It is the top of the panel its form is in. */
.form-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem;
  margin: -1rem -1.25rem 1rem; padding: 0.75rem 1.25rem; background: var(--surface); border-bottom: 1px solid var(--border); border-radius: var(--radius) var(--radius) 0 0; }
.form-head h1, .form-head h2 { margin: 0; font: 600 1.35rem/1.3 var(--font-heading); overflow-wrap: anywhere; }
.form-head .buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-left: auto; }
/* A form below a list, such as the one for a new claim type, stands apart from it. */
.scroll + .panel { margin-top: 1.5rem; }
/* A form in parts, each with its heading and fields, is long: the form of a user has a row for every claim type. Its
   heading stays in sight while it is scrolled, where it fits one line and leaves room below it: not on a phone, where
   it would take a third of what the keyboard leaves. What is scrolled to stops below it. */
@media (min-width: 40rem) and (min-height: 32rem) {
  form.parts .form-head { position: sticky; top: 0; z-index: 1; }
  html:has(form.parts .form-head) { scroll-padding-top: 5.5rem; }
}
form.parts section + section { margin-top: 0.5rem; border-top: 1px solid var(--border); }
form.parts section > h2, form.parts section > h3 { margin: 1rem 0 0.75rem; font: 600 1.15rem var(--font-heading); }
form.parts section:first-of-type > h2, form.parts section:first-of-type > h3 { margin-top: 0; }
/* The claims of a user: a row for each claim type, with a box that says whether the person has the claim. */
table.claims { width: 100%; border-collapse: collapse; table-layout: fixed; }
table.claims th, table.claims td { padding: 0.6rem 0.5rem; text-align: left; vertical-align: top; border-bottom: 1px solid var(--border); }
table.claims tbody tr:last-child th, table.claims tbody tr:last-child td { border-bottom: 0; }
table.claims thead th { font: 600 0.85rem var(--font-heading); color: var(--muted); }
table.claims thead th:first-child { width: 5.5rem; text-align: center; }
table.claims thead th:nth-child(2) { width: 32%; }
table.claims tbody th { font-weight: 400; overflow-wrap: anywhere; }
table.claims tbody th label { margin: 0; padding-top: 0.75rem; }
table.claims label.include { display: flex; align-items: center; justify-content: center; min-height: 3rem; margin: 0; }
table.claims td input:not([type="checkbox"]), table.claims td textarea { margin: 0; }
/* A format can be two hundred characters without a place to break: it wraps wherever it has to, as does what is wrong with a value. */
.page table.claims small { display: block; margin: 0.25rem 0 0; overflow-wrap: anywhere; }
/* A row whose box is not ticked steps back. Its field can still be typed into: nothing here runs a script that could close and open it. */
table.claims tr:not(:has(input[type="checkbox"]:checked)) th label { font-weight: 400; color: var(--muted); }
table.claims tr:not(:has(input[type="checkbox"]:checked)) :is(input[type="text"], textarea):not(:focus) { background: var(--background); border-color: var(--border); }
.page textarea { width: 100%; padding: 0.7rem; margin-bottom: 0.25rem; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--input-border); border-radius: var(--radius-small); }
.page select { width: 100%; padding: 0.7rem; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--input-border); border-radius: var(--radius-small); }
.muted { color: var(--muted); }
.field-error { display: block; color: var(--danger); }
.page label.check { align-items: center; min-height: 2.75rem; margin: 0; }
.page label.check input, .page input[type="checkbox"] { width: 1.25rem; height: 1.25rem; margin: 0; }
fieldset.group { margin: 0 0 1rem; padding: 0; border: 0; }
fieldset.group legend { padding: 0; margin-bottom: 0.25rem; font-weight: 600; }
fieldset.group label.check { min-height: 2.25rem; }
code.secret { display: block; padding: 0.8rem; margin: 1rem 0; overflow-wrap: anywhere; font: 1rem ui-monospace, monospace; background: var(--background); border: 1px solid var(--border); border-radius: var(--radius-small); user-select: all; }
.cards { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); }
.cards .panel { margin: 0; }
.cards h2, .panel > h2:first-child { margin-top: 0; }
.events { background: var(--surface); border-radius: var(--radius-small); box-shadow: 0 1px 3px rgb(0 0 0 / 12%); overflow: hidden; }
.events .cols { display: grid; grid-template-columns: 13rem 1.2fr 1.2fr 1.2fr 8rem; gap: 0.25rem 1rem; align-items: start; padding: 0.7rem 0.85rem; }
.events .head { font: 600 0.85rem var(--font-heading); color: var(--muted); }
.events .event { border-top: 1px solid var(--border); }
.events summary { cursor: pointer; list-style: none; }
.events summary::-webkit-details-marker { display: none; }
.events summary > span:first-child::before { content: "▸"; display: inline-block; width: 1rem; color: var(--link); }
.events details[open] > summary > span:first-child::before { content: "▾"; }
.events .event:not(details) .cols > span:first-child { padding-left: 1rem; }
.events summary:hover { background: var(--background); }
.events .body { padding: 0 0.85rem 0.85rem 2.35rem; }
.events .body pre { margin: 0; padding: 0.7rem; overflow-x: auto; font: 0.85rem/1.4 ui-monospace, monospace; background: var(--background); border-radius: var(--radius-small); }
.events .body p { margin: 0.5rem 0 0; }
.events small { display: block; }
@media (max-width: 50rem) { .events .head { display: none; } .events .cols { grid-template-columns: 1fr; } }
.nowrap { white-space: nowrap; }
table.list small { display: block; }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 0.4rem 1.25rem; margin: 0; }
dl.facts dt { color: var(--muted); }
dl.facts dd { margin: 0; }
@media (max-width: 40rem) { dl.facts { grid-template-columns: 1fr; } dl.facts dt { margin-top: 0.5rem; } }
form.below { margin-top: 1rem; }
.avatar { display: block; width: 6rem; height: 6rem; margin-bottom: 0.4rem; border-radius: 50%; background: var(--background); }
/* The list of users: the search and the filters, the table and the bar with the pages are one card. */
.page > .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; margin-bottom: 1.25rem; }
.page > .heading h1 { margin: 0; font-size: 1.7rem; }
.results { background: var(--surface); border-radius: var(--radius); box-shadow: 0 1px 3px rgb(0 0 0 / 12%); overflow: hidden; }
.results .filters { display: grid; grid-template-columns: 11rem minmax(0, 1fr); gap: 0.6rem 0.75rem; padding: 0.85rem 1rem; }
.results .filters input, .results .filters select { min-height: 2.5rem; margin: 0; padding: 0.4rem 0.7rem; }
.results .filters .search { position: relative; grid-column: 1 / -1; }
.results .filters .search input { padding-left: 2.7rem; }
.results .filters .search button { position: absolute; inset: 0.2rem auto 0.2rem 0.2rem; width: 2.2rem; min-height: 0; padding: 0; background: transparent; color: var(--muted); }
.results .filters .search button:hover { background: var(--background); color: var(--link); }
.results .filters .claim { display: grid; grid-template-columns: minmax(0, 14rem) minmax(0, 9rem) minmax(0, 1fr); gap: 0.5rem; min-width: 0; }
.results .filters :disabled { border-color: var(--border); background: var(--background); color: var(--muted); }
/* The columns keep their width whatever the page holds and whatever it is sorted by. */
table.users { width: 100%; min-width: 36rem; table-layout: fixed; border-collapse: collapse; }
table.users col.user { width: 56%; }
table.users col.status { width: 18%; }
table.users col.last { width: 26%; }
table.users th, table.users td { padding: 0.65rem 1rem; text-align: left; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
table.users th { background: var(--background); font: 600 0.85rem var(--font-heading); color: var(--muted); white-space: nowrap; }
table.users th[aria-sort] { background: color-mix(in srgb, var(--link) 10%, var(--surface)); color: var(--link); }
table.users th a { color: inherit; text-decoration: none; }
table.users th a:hover { text-decoration: underline; }
table.users th a[aria-current] { font-weight: 800; }
table.users th .separator { margin: 0 0.5rem; color: var(--muted); }
table.users td a { font-weight: 600; }
table.users .email { display: block; color: var(--muted); font-size: 0.9rem; }
table.users tbody tr:hover { background: color-mix(in srgb, var(--link) 4%, var(--surface)); }
table.users td.empty { padding: 1.5rem 1rem; }
nav.pagination { display: flex; flex-wrap: wrap; align-items: stretch; min-height: 3rem; border-top: 1px solid var(--border); color: var(--muted); font-size: 0.9rem; font-variant-numeric: tabular-nums; }
nav.pagination form, nav.pagination .range { display: flex; align-items: center; gap: 0.5rem; margin: 0; padding: 0.25rem 1rem; white-space: nowrap; }
nav.pagination form:first-child { border-right: 1px solid var(--border); }
nav.pagination .range { flex: 1; }
nav.pagination label { display: flex; align-items: center; gap: 0.4rem; margin: 0; font: inherit; }
nav.pagination select { width: auto; min-height: 2.25rem; padding: 0.2rem 0.3rem; border-color: transparent; background: transparent; }
nav.pagination button { min-height: 2.25rem; padding: 0 0.7rem; font-size: 0.9rem; }
nav.pagination .step { display: inline-flex; align-items: center; justify-content: center; width: 3rem; border-left: 1px solid var(--border); color: var(--link); font-size: 1.5rem; line-height: 1; text-decoration: none; }
nav.pagination a.step:hover { background: var(--background); }
nav.pagination span.step { background: var(--background); color: var(--muted); }

/*
 * The bar is one line wherever the wide one does not fit one row: the logo and the sections as a menu that opens, with
 * the button to sign out at its end. A width alone does not say "desk": a phone held sideways and a tablet held
 * upright are wider than a phone and still too narrow for the sections side by side.
 */
details.menu { display: none; }
@media (max-width: ${ONE_LINE_BAR}) {
  .bar { position: relative; flex-wrap: nowrap; gap: 0.5rem; padding: 0.5rem 1rem; }
  .bar .logo, .bar .brand { flex: none; margin: 0; max-width: 35%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar .who, nav.sections { display: none; }
  details.menu { display: block; flex: 1 1 0; min-width: 0; max-width: 24rem; }
  details.menu summary { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-height: 2.75rem; padding: 0 0.7rem;
    border: 1px solid var(--input-border); border-radius: var(--radius-small); font: 600 1rem var(--font-heading); cursor: pointer; list-style: none; }
  details.menu summary::-webkit-details-marker { display: none; }
  details.menu summary:focus-visible { outline: 3px solid color-mix(in srgb, var(--link) 60%, transparent); outline-offset: 2px; }
  details.menu summary span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  details.menu summary::after { content: ""; flex: none; width: 0.5rem; height: 0.5rem; margin: -0.25rem 0.15rem 0; border: solid var(--link); border-width: 0 2px 2px 0; transform: rotate(45deg); }
  details.menu[open] summary::after { margin-top: 0.25rem; transform: rotate(-135deg); }
  details.menu nav { position: absolute; z-index: 1; top: 100%; left: 0; right: 0; background: var(--surface); border-top: 1px solid var(--border); box-shadow: 0 8px 12px rgb(0 0 0 / 18%); }
  details.menu nav a { display: flex; align-items: center; min-height: 3rem; padding: 0 1rem; border-bottom: 1px solid var(--border);
    color: var(--text); font: 600 1rem var(--font-heading); text-decoration: none; }
  details.menu nav a[aria-current="page"] { box-shadow: inset 3px 0 var(--link); color: var(--link); }
  details.menu nav p { margin: 0; padding: 0.75rem 1rem; font-size: 0.9rem; color: var(--muted); }
  details.menu nav form { padding: 0 1rem 1rem; }
  details.menu nav button { width: 100%; min-height: 2.75rem; box-shadow: inset 0 0 0 1px var(--input-border); }
}
/* The pages themselves are a phone's only on a phone: at the width of a tablet a table has room. */
@media (max-width: 40rem) {
  .page { margin-top: 1rem; }
  .page > h1 { margin-bottom: 1rem; font-size: 1.45rem; }
  .panel { padding: 1rem; }
  .form-head { margin-inline: -1rem; padding-inline: 1rem; }
  /* The claims: the box and the name in one line, the field below them at the full width. */
  table.claims, table.claims tbody, table.claims td, table.claims tbody th { display: block; }
  table.claims thead { display: none; }
  table.claims tbody tr { display: grid; grid-template-columns: 2.75rem minmax(0, 1fr); padding: 0.4rem 0; border-bottom: 1px solid var(--border); }
  table.claims tbody tr:last-child { border-bottom: 0; }
  table.claims tbody th, table.claims tbody td { padding: 0; border: 0; }
  table.claims tbody td:last-child { grid-column: 1 / -1; padding-bottom: 0.4rem; }
  table.claims label.include { justify-content: flex-start; }
  /* A list whose columns do not fit: the cells of a row are stacked, each named by the heading of its column. */
  table.stack, table.stack tbody, table.stack tr, table.stack td { display: block; }
  table.stack { border-radius: 0; box-shadow: none; }
  table.stack thead, table.stack td:empty { display: none; }
  table.stack tr { padding: 0.6rem 0; border-top: 1px solid var(--border); }
  table.stack td { padding: 0.2rem 0; border: 0; overflow-wrap: anywhere; }
  table.stack td[data-label] { display: grid; grid-template-columns: 7rem 1fr; gap: 0 0.75rem; }
  table.stack td[data-label]::before { content: attr(data-label); color: var(--muted); font-size: 0.9rem; line-height: 1.65; }
  table.stack td:not([data-label]) { padding-top: 0.5rem; }
  .page > .heading h1 { font-size: 1.45rem; }
  .results .filters, .results .filters .claim { grid-template-columns: minmax(0, 1fr); }
}
`
}

/**
 * Content-Security-Policy of the pages: no scripts, our own fonts, logo and icon, and only this exact stylesheet.
 * There is no `form-action`: browsers apply it to the redirects after a form too, and the sign-in ends with
 * one to the application.
 */
export const buildContentSecurityPolicy = (css: string, theme: Pick<Theme, 'fonts' | 'logoUrl' | 'iconUrl'>) =>
  [
    "default-src 'none'",
    `style-src 'sha256-${createHash('sha256').update(css).digest('base64')}'`,
    ...(Object.keys(theme.fonts).length > 0 ? ["font-src 'self'"] : []),
    ...(theme.logoUrl || theme.iconUrl ? ["img-src 'self'"] : []),
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ')
