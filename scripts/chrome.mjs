import { existsSync } from 'node:fs'

/** Where a Chromium binary probably lives, without hard-coding anyone's home directory. */
const CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  for (const candidate of CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  console.error('no Chromium found — set CHROME_PATH to a Chrome/Edge binary')
  process.exit(2)
}
