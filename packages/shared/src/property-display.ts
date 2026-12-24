// Property names are stored canonically (lowercase, hyphens for spaces) so
// they can be slugged into org property-drawer keys. For display we restore
// spaces and capitalize each word so they read naturally in the UI. The Mac
// applies this where it draws a name, and the graph snapshot carries the
// result, so the phone shows the same words (fixtures/property-display.json
// holds the cases both apps' tests read).
export function formatPropertyName(name: string): string {
  if (!name) return name
  return name
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
}
