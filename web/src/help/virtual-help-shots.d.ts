/** Made at build time by web/src/help/shotsPlugin.ts: the screenshots Help shows, file name → its address in the build. */
declare module 'virtual:help-shots' {
  const shots: Readonly<Record<string, string>>;
  export default shots;
}

/** Made by the same plugin: Help's topic files (path → text) and the glossary, for the edition being built (edition.ts). */
declare module 'virtual:help-texts' {
  export const topics: Readonly<Record<string, string>>;
  export const glossary: string | null;
}
