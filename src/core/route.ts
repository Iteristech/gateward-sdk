/** Tag for request paths: whatever is interpolated stays one path segment. */
export function route(strings: TemplateStringsArray, ...ids: string[]): string {
  return String.raw({ raw: strings }, ...ids.map((id) => encodeURIComponent(id)));
}
