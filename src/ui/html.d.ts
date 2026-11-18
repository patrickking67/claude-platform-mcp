/** esbuild's text loader inlines .html files as strings (see scripts/build.mjs). */
declare module "*.html" {
  const content: string;
  export default content;
}
