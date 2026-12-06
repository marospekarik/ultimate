import { loadavg } from 'node:os'
import type { Reporter, TestModule } from 'vitest/node'

const thresholdMs = Number(process.env.SLOW_TEST_MS ?? 2000)
const shown = 25

export default class SlowTests implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const slow = modules
      .flatMap((module) =>
        [...module.children.allTests()].map((test) => ({
          ms: test.diagnostic()?.duration ?? 0,
          name: `${module.moduleId} > ${test.fullName}`,
        })),
      )
      .filter(({ ms }) => ms >= thresholdMs)
      .toSorted((a, b) => b.ms - a.ms)
    console.log(
      `\nSlow tests (>= ${thresholdMs} ms, load ${loadavg()[0].toFixed(1)}): ${slow.length}`,
    )
    for (const { ms, name } of slow.slice(0, shown))
      console.log(`${String(Math.round(ms)).padStart(7)} ms  ${name}`)
  }
}
