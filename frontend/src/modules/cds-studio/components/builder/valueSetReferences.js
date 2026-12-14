/**
 * The "ValueSets used by this CQL" panel: parse the `valueset` declarations
 * out of a CQL buffer and match them against the Studio's ValueSet catalog.
 *
 * Pure functions so the wizard's effect stays a thin debounce + fetch and
 * the matching can be tested without a browser (issue #124: the panel never
 * appeared in create mode, see docs/ARCHITECTURE_DEBT.md B27).
 */

const DECLARATION = /^\s*valueset\s+"([^"]+)"\s*:\s*'([^']+)'\s*$/gm;

/** `valueset "Name": 'url'` lines → [{ name, canonical_url }], in order. */
export function parseValueSetDeclarations(cql) {
  const out = [];
  const re = new RegExp(DECLARATION.source, DECLARATION.flags);
  let match;
  while ((match = re.exec(cql || '')) !== null) {
    out.push({ name: match[1], canonical_url: match[2] });
  }
  return out;
}

const fromCatalog = (name, hit) => ({
  name,
  canonical_url: hit.hapi_canonical_url,
  vs_id: hit.vs_id,
  title: hit.title,
  description: hit.description,
  codes: hit.codes || [],
  unresolved: false,
});

/**
 * Match declarations against the catalog (the list endpoint's rows). A URL
 * the catalog does not hold (system terminology, a deleted ValueSet) becomes
 * a stub so the panel can still show the name and say it is external.
 */
export function resolveValueSetReferences(declarations, catalog) {
  const byUrl = new Map((catalog || []).map((vs) => [vs.hapi_canonical_url, vs]));
  return declarations.map(({ name, canonical_url }) => {
    const hit = byUrl.get(canonical_url);
    if (hit) return fromCatalog(name, hit);
    return { name, canonical_url, vs_id: null, title: null, description: null, codes: [], unresolved: true };
  });
}

/** Re-read codes/title for already-resolved rows after a composer save. */
export function refreshValueSetReferences(previous, catalog) {
  const byUrl = new Map((catalog || []).map((vs) => [vs.hapi_canonical_url, vs]));
  return previous.map((entry) => {
    const fresh = entry.canonical_url ? byUrl.get(entry.canonical_url) : null;
    return fresh ? fromCatalog(entry.name, fresh) : entry;
  });
}
