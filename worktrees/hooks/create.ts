import type { EngineInterface } from 'claude-code'

import type { Worktree } from '../types'
import { run } from './process'

const EMOJIS = [
  '🐶', '🐱', '🦊', '🐻', '🐼', '🐨', '🦁', '🐸', '🐵', '🦉',
  '🦄', '🐝', '🦋', '🐢', '🐙', '🦀', '🐬', '🦭', '🦔', '🦩',
  '🌵', '🍀', '🍄', '🌻', '🍉', '🍋', '🍩', '🍙', '🧀', '🥨',
  '🚀', '🎈', '🎸', '🧩', '🪁', '🧭', '⛵', '🛸', '🪐', '🌈',
]

/** ブランチ名の最初の / より後ろを、フォルダ名に使う（fix/foo → foo） */
function slugOf(branch: string) {
  return branch.replace(/^[^/]+\//, '').replaceAll('/', '-')
}

function pickEmoji(worktrees: Worktree[]) {
  const unused = EMOJIS.filter(
    emoji => !worktrees.some(({ name }) => name.includes(emoji)),
  )
  const candidates = unused.length > 0 ? unused : EMOJIS

  return candidates[Math.floor(Math.random() * candidates.length)]
}

async function assertBranchName($: EngineInterface, branch: string) {
  try {
    await run($, ['git', 'check-ref-format', '--branch', branch])
  } catch {
    throw new Error(`「${branch}」はブランチ名に使えません`)
  }
}

async function hasRef($: EngineInterface, ref: string) {
  return run($, ['git', 'show-ref', '--verify', '--quiet', ref]).then(
    () => true,
    () => false,
  )
}

async function checkoutArguments($: EngineInterface, branch: string, path: string) {
  if (await hasRef($, `refs/heads/${branch}`)) return [path, branch]
  if (await hasRef($, `refs/remotes/origin/${branch}`)) {
    return ['--track', '-b', branch, path, `origin/${branch}`]
  }

  return ['--no-track', '-b', branch, path, 'origin/HEAD']
}

/** worktree を作り、そのフォルダ名を返す */
export async function createWorktree(
  $: EngineInterface,
  branch: string,
  worktrees: Worktree[],
) {
  const main = worktrees.find(({ isMain }) => isMain)
  if (!main) throw new Error('元のフォルダが見つかりません')
  await assertBranchName($, branch)

  await run($, ['git', 'fetch', 'origin'])
  const path = `${main.path}-${slugOf(branch)}-${pickEmoji(worktrees)}`
  const checkout = await checkoutArguments($, branch, path)
  await run($, ['git', 'worktree', 'add', ...checkout])

  return path.split('/').pop() ?? path
}
