/** esbuild's text loader inlines .md files as strings (see scripts/build.mjs). */
declare module "*.md" {
  const content: string;
  export default content;
}
