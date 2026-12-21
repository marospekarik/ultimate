import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { decisionRoot, useProjectSetup } from './project-setup.ts'
import { projectHome } from './project-paths.ts'
import { isMissing } from './errors.shared.ts'

export function extensionSettingsFiles(projectRoot: string, userHome = homedir()) {
  return [
    join(userHome, '.ultimate/settings.json'),
    join(projectRoot, '.ultimate/settings.json'),
    join(projectHome(decisionRoot(projectRoot), userHome), 'settings.json'),
  ]
}

export function atLeast(version: string, minimum: string) {
  const parts = (text: string) => text.split(/[.-]/, 3).map(Number)
  const [have, want] = [parts(version), parts(minimum)]
  const step = have.findIndex((part, index) => part !== want[index])
  return step === -1 || have[step] > want[step]
}

const layerNames = ['user', 'project', 'personal'] as const

const validLayers = new Map<string, Map<string, boolean>>()

export async function extensionSettings(projectRoot: string, userHome?: string) {
  const overrides = new Map<string, boolean>()
  const layers = new Map<string, (typeof layerNames)[number]>()
  const contents: (string | null)[] = []
  const notices: string[] = []
  const requirements: Record<string, string> = {}
  for (const [index, path] of extensionSettingsFiles(projectRoot, userHome).entries()) {
    if (index === 1 && !useProjectSetup(projectRoot, userHome)) {
      contents.push(null)
      continue
    }
    let content: string | null = null
    try {
      content = await readFile(path, 'utf8')
      const settings = JSON.parse(content)
      if (!settings || typeof settings !== 'object' || Array.isArray(settings))
        throw new Error('Settings must be a JSON object')
      if (
        settings.extensions !== undefined &&
        (!settings.extensions ||
          typeof settings.extensions !== 'object' ||
          Array.isArray(settings.extensions))
      )
        throw new Error('extensions must be an object')
      const layer = new Map<string, boolean>()
      for (const [key, enabled] of [
        ['enable', true],
        ['disable', false],
      ] as const) {
        const names = settings.extensions?.[key]
        if (names === undefined) continue
        if (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))
          throw new Error(`extensions.${key} must be an array of names`)
        for (const name of names) layer.set(name, enabled)
      }
      for (const [name, range] of Object.entries(
        index === 1 ? (settings.extensions?.require ?? {}) : {},
      )) {
        const minimum = /^>=(\d+\.\d+\.\d+)$/.exec(String(range))?.[1]
        if (!minimum) throw new Error(`extensions.require.${name} must be ">=X.Y.Z"`)
        requirements[name] = minimum
      }
      validLayers.set(path, layer)
    } catch (error) {
      if (isMissing(error)) validLayers.delete(path)
      else notices.push(`${path}: ${String(error)}`)
    }
    for (const [name, enabled] of validLayers.get(path) ?? []) {
      overrides.set(name, enabled)
      layers.set(name, layerNames[index])
    }
    contents.push(content)
  }
  return { overrides, layers, contents, notices, requirements }
}
