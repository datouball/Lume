declare module "*.css" {
  const css: string;
  export default css;
}
declare module "*.json" {
  const data: [string, string][];
  export default data;
}
declare const __LUME_VERSION__: string;
