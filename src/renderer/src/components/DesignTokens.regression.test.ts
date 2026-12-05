import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

const tokens = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles/tokens.css'), 'utf8')
const mainEntry = readFileSync(resolve(process.cwd(), 'src/renderer/src/main.tsx'), 'utf8')
const tokenisedStyles: Record<string, string> = Object.fromEntries([
  'src/renderer/src/components/ChatPanel/ChatPanel.css',
  'src/renderer/src/components/Settings/Settings.css',
  'src/renderer/src/components/Settings/MemorySettingsTab.css',
  'src/renderer/src/components/ConversationSidebar/ConversationSidebar.css'
].map((path) => [path, readFileSync(resolve(process.cwd(), path), 'utf8')]))

const HARD_CODED = /(?:padding|margin|margin-top|margin-right|margin-bottom|margin-left|gap|row-gap|column-gap|border-radius)\s*:\s*[^;}]*-?\d+px[^;}]*;/g
// calc() legitimately mixes px with viewport units or negates tokens; clamp() is a
// fluid expression that cannot be expressed as a single token.
const countHardCoded = (stylesheet: string) =>
  (stylesheet.match(HARD_CODED) || []).filter((line) => !line.includes('calc(') && !line.includes('clamp(')).length

const STYLES_ROOT = 'src/renderer/src'
const allStylesheets = readdirSync(resolve(process.cwd(), STYLES_ROOT), { recursive: true })
  .map((entry) => String(entry).replace(/\\/g, '/'))
  .filter((entry) => entry.endsWith('.css'))

/*
 * Remaining hard-coded spacing/radius declarations per stylesheet after the
 * 2026-12-05 migration. Every value that maps exactly onto a token was replaced
 * (734 declarations across 34 stylesheets, verified lossless by resolving the
 * tokens back to pixels). What remains are values with no token — 10/14/18/22/24px
 * and friends — which were deliberately not snapped to the nearest step because
 * that would change rendering.
 *
 * These baselines only prevent drift; they are not a claim that these files are
 * tokenised. Lower a number only by tokenising more values, and extend the token
 * scale first if a value keeps recurring.
 */
const REMAINING_BASELINES: Record<string, number> = {
  'components/Tasks/Tasks.css': 166,
  'components/Journal/Journal.css': 87,
  'components/Contacts/ContactAgentPanel.css': 43,
  'components/Contacts/ContactTopics.css': 42,
  'components/Contacts/Contacts.css': 41,
  'components/Contacts/ContactSkills.css': 29,
  'components/WindowCapturePicker/WindowCapturePicker.css': 21,
  'components/Memory/MemoryCandidateCard.css': 20,
  'components/Settings/ToolsSettingsTab.css': 18,
  'components/Contacts/ContactAnalytics.css': 16,
  'components/Contacts/ContactDailyOverview.css': 14,
  'components/Settings/CapabilitySettingsTab.css': 14,
  'components/ChatPanel/NotificationCard.css': 13,
  'components/ModelPicker/ModelPicker.css': 13,
  'components/ChatPanel/ContactInteractionCard.css': 11,
  'components/ToolApproval/ToolApprovalDialog.css': 10,
  'components/ChatPanel/ContactWorkToolbar.css': 9,
  'components/common/DateTimePicker.css': 9,
  'components/Onboarding/OnboardingCard.css': 9,
  'components/Contacts/ContactWorkLog.css': 8,
  'components/Contacts/ContactHome.css': 7,
  'components/Workspace/Workspace.css': 7,
  'components/Contacts/ContactPortfolio.css': 6,
  'components/Contacts/ContactWorkSettings.css': 6,
  'components/Contacts/ResultA2uiReader.css': 5,
  'components/Contacts/WorkTimePicker.css': 4,
  'components/ChatPanel/AgentProgressCard.css': 2,
  'styles/index.css': 1,
  'styles/select.css': 1,
  'components/Contacts/ContactMarkdown.css': 1,
  'components/Contacts/ContactsActivityLog.css': 1,
  'components/Dashboard/DashboardView.css': 1,
  'components/Updates/UpdateStatus.css': 1
}

const journalStyles = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Journal/Journal.css'), 'utf8')
// Remaining hard-coded spacing/radius declarations in Journal.css after the
// 2026-12-05 token migration. Lower this only by tokenising more values.
const JOURNAL_TOKEN_BASELINE = 87

describe('design token guardrails', () => {
  it('defines the spacing, radius and typography token scales', () => {
    for (const token of ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6', '--space-7']) {
      expect(tokens).toContain(`${token}: `)
    }
    for (const token of ['--radius-sm', '--radius-md', '--radius-lg', '--radius-xl', '--radius-2xl', '--radius-pill', '--radius-round']) {
      expect(tokens).toContain(`${token}: `)
    }
    for (const token of ['--font-xs', '--font-sm', '--font-md', '--font-base', '--font-mono']) {
      expect(tokens).toContain(`${token}: `)
    }
  })

  it('loads tokens before the global stylesheet', () => {
    expect(mainEntry).toContain("import './styles/tokens.css'")
    expect(mainEntry.indexOf("import './styles/tokens.css'")).toBeLessThan(mainEntry.indexOf("import './styles/index.css'"))
  })

  it('keeps migrated stylesheets on the token scale', () => {
    for (const [path, stylesheet] of Object.entries(tokenisedStyles)) {
      const violations = stylesheet.match(/(?:padding|margin|margin-top|margin-right|margin-bottom|margin-left|gap|row-gap|column-gap|border-radius)\s*:\s*[^;}]*-?\d+px[^;}]*;/g) || []
      // calc() expressions legitimately mix px with viewport units or negate tokens; tokenise their inputs instead.
      const hardCoded = violations.filter((line) => !line.includes('calc('))
      expect(hardCoded, `${path} hard-coded spacing/radius values:\n${hardCoded.join('\n')}`).toEqual([])
    }
  })

  /*
   * Journal.css is only partially on the token scale. Its spacing/radius values
   * were migrated where an exact token exists, but values such as 10/14/18/22/24px
   * have no token and were deliberately left in place rather than snapped to the
   * nearest step, which would have changed rendering. This baseline pins the
   * remaining count so the file cannot drift further away from the scale; it is
   * not a claim that the file is fully tokenised.
   */
  it('keeps Journal.css from drifting further off the token scale', () => {
    const violations = journalStyles.match(HARD_CODED) || []
    const hardCoded = violations.filter((line) => !line.includes('calc(') && !line.includes('clamp('))
    expect(hardCoded.length, `Journal.css hard-coded spacing/radius values:\n${hardCoded.join('\n')}`).toBeLessThanOrEqual(JOURNAL_TOKEN_BASELINE)
  })

  it('keeps every stylesheet from drifting further off the token scale', () => {
    const drifted: string[] = []
    for (const [entry, baseline] of Object.entries(REMAINING_BASELINES)) {
      const remaining = countHardCoded(readFileSync(resolve(process.cwd(), STYLES_ROOT, entry), 'utf8'))
      if (remaining > baseline) drifted.push(`${entry}: ${remaining} > baseline ${baseline}`)
    }
    expect(drifted, `Stylesheets that gained hard-coded spacing/radius values:\n${drifted.join('\n')}`).toEqual([])
  })

  /*
   * tokens.css states that components must not hard-code spacing or corner radii.
   * Stylesheets with no baseline above are either already fully tokenised or new,
   * so they must carry zero hard-coded values — this is what stops the drift from
   * simply moving into the next component.
   */
  it('requires stylesheets without a baseline to be fully on the token scale', () => {
    const known = new Set([
      ...Object.keys(REMAINING_BASELINES),
      ...Object.keys(tokenisedStyles).map((path) => path.replace(`${STYLES_ROOT}/`, ''))
    ])
    const offenders: string[] = []
    for (const entry of allStylesheets) {
      if (known.has(entry)) continue
      const remaining = countHardCoded(readFileSync(resolve(process.cwd(), STYLES_ROOT, entry), 'utf8'))
      if (remaining > 0) offenders.push(`${entry}: ${remaining}`)
    }
    expect(offenders, `Stylesheets that must use tokens for spacing/radius:\n${offenders.join('\n')}`).toEqual([])
  })
})
