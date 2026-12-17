/** The repo's template/ folder, bundled at build time: repo path → text. */
declare const TEMPLATE: Record<string, string>;

declare module "*.md" {
  const text: string;
  export default text;
}
