// A script file (no top-level import or export), so both declarations below are global.

// @types/react 19 removed the global JSX namespace; restore the alias used for component return types.
declare namespace JSX {
  type Element = import('react').JSX.Element
}

// Monaco's grammar modules are plain data without typings (Twig's is reused for Django templates)
declare module 'monaco-editor/languages/definitions/twig/twig.js' {
  export const conf: import('monaco-editor').languages.LanguageConfiguration
  export const language: import('monaco-editor').languages.IMonarchLanguage
}
