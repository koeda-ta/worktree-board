import type { EngineInterface } from 'claude-code'

const TIMEOUT_MS = 5 * 60_000

/** 時間のかかるコマンドを実行し、失敗したらエラー出力を投げる */
export async function run($: EngineInterface, argv: string[]) {
  const { exitCode, stdout, stderr } = await $.process.run(argv, {
    timeoutMs: TIMEOUT_MS,
  })
  if (exitCode !== 0) throw new Error(stderr.trim())

  return stdout.trimEnd()
}
