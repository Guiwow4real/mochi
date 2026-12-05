import type { CheckResult } from './checks'

declare global {
  interface Window {
    __fixtureResults?: { scheme: string; results: CheckResult[] }
    __fixtureRuns?: number
    __mochiSeed?: string
    __mochiLightPrimary?: string
    __mochiPalette?: { seed: string; roles: { light: Record<string, string>; dark: Record<string, string> } }
  }
}

declare global {
  const __APP_VERSION__: string
}

export {}
