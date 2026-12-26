// bootstrap-font.mjs - The Geist font of a new site, embedded rather than fetched from Google.
//
// The scaffold (create-t3-app) loads Geist through next/font/google: every build fetches it from
// Google. A host that builds the site could not reach Google once, and the build failed where the
// same code had passed a quarter of an hour earlier (3.5.0 beta, 30/11/2026); a European stack had
// no reason to call Google either. The `geist` package ships the same font as files, under the
// same CSS variable (--font-geist-sans): nothing else of the wiring changes, and the layout keeps
// its `geist` name, which other scripts read (setup-i18n).
//
//   embedGeistInLayout(text) -> the layout with the embedded font, or null when it does not load
//                               Geist from next/font/google the way the scaffold writes it

export function embedGeistInLayout(text) {
  const google = /^import \{ Geist \} from "next\/font\/google";\r?\n/m;
  const instance = /^const geist = Geist\(\{[\s\S]*?\}\);\r?\n/m;
  if (!text || !google.test(text) || !instance.test(text)) return null;
  return text
    .replace(google, 'import { GeistSans } from "geist/font/sans";\n')
    .replace(instance, "const geist = GeistSans;\n");
}
