interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void
}

declare module '@vite-pwa/assets-generator/api' {
  export type ImageAssetsInstructions = never
  export type IconAsset<T> = never
  export type FaviconLink = never
  export type HtmlLink = never
  export type AppleSplashScreenLink = never
  export type HtmlLinkPreset = never
}

declare module '@vite-pwa/assets-generator/config' {
  export type BuiltInPreset = never
  export type Preset = never
}
