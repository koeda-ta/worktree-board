import type { EngineInterface } from 'claude-code'

// Docker が応答しないときに、一覧の表示まで待たせない
const TIMEOUT_MS = 5_000
const FORMAT =
  '{{.Label "com.docker.compose.project.working_dir"}}\t{{.Ports}}'

/** 起動中のアプリのポートを、worktree のパスごとに返す。Docker が使えなければ空 */
export async function fetchAppPorts($: EngineInterface) {
  const ports = new Map<string, number>()

  try {
    const { stdout } = await $.process.run(
      [
        'docker',
        'ps',
        '--filter',
        'label=com.docker.compose.service=app',
        '--format',
        FORMAT,
      ],
      { timeoutMs: TIMEOUT_MS },
    )
    for (const line of stdout.split('\n')) {
      const [path, published] = line.split('\t')
      const port = published?.match(/:(\d+)->3000\/tcp/)?.[1]
      if (path && port) ports.set(path, Number(port))
    }
  } catch {
    return ports
  }

  return ports
}
