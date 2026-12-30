import type { PullRequest, Worktree } from '../types'

export type Group = 'mine' | 'waiting' | 'cleanup' | 'idle'
export type Card = { tree: Worktree; group: Group; reasons: string[] }

export const GROUPS: { group: Group; title: string }[] = [
  { group: 'mine', title: '自分の番' },
  { group: 'waiting', title: '待ち' },
  { group: 'cleanup', title: '片付け' },
  { group: 'idle', title: '作業なし' },
]

export function buildBoard(worktrees: Worktree[]) {
  const cards = worktrees.map(toCard).sort(compareForDisplay)

  return GROUPS.map(({ group, title }) => ({
    group,
    title,
    cards: cards.filter(card => card.group === group),
  })).filter(({ cards }) => cards.length > 0)
}

/** 「片付け」に並ぶもののうち、削除できる worktree */
export function removableFinished(worktrees: Worktree[]) {
  return buildBoard(worktrees)
    .filter(({ group }) => group === 'cleanup')
    .flatMap(({ cards }) => cards.map(({ tree }) => tree))
    .filter(({ isMain, isCurrent }) => !isMain && !isCurrent)
}

function compareForDisplay({ tree: a }: Card, { tree: b }: Card) {
  return (
    Number(b.isCurrent) - Number(a.isCurrent) ||
    (b.committedAt ?? '').localeCompare(a.committedAt ?? '')
  )
}

export function toCard(tree: Worktree): Card {
  const finished = finishedReason(tree)
  const local = localReasons(tree)
  if (local.length > 0) {
    return { tree, group: 'mine', reasons: finished ? [finished, ...local] : local }
  }
  if (finished) return { tree, group: 'cleanup', reasons: [finished] }
  if (tree.isDefaultBranch || tree.branch === null) {
    return { tree, group: 'idle', reasons: ['変更なし'] }
  }
  if (tree.pullRequest === undefined) {
    return { tree, group: 'mine', reasons: ['PR の状態が不明'] }
  }
  if (tree.pullRequest === null) {
    return { tree, group: 'mine', reasons: ['PR 未作成'] }
  }

  return openPullRequestCard(tree, tree.pullRequest)
}

function finishedReason({ pullRequest, isMerged }: Worktree) {
  if (pullRequest?.state === 'MERGED') return 'マージ済み'
  if (pullRequest?.state === 'CLOSED') return 'PR はクローズ済み'
  if (!pullRequest && isMerged) return 'マージ済み'

  return null
}

function localReasons(tree: Worktree) {
  const reasons: string[] = []
  if (tree.changes === null || tree.unpushed === null) {
    reasons.push('状態を取得できません')
  }
  if (tree.changes) reasons.push(`未コミット ${tree.changes} 件`)
  // マージやクローズでリモートのブランチが消えても、PR の先頭と同じなら GitHub に残っている
  if (tree.unpushed && tree.pullRequest?.headCommit !== tree.headCommit) {
    reasons.push(`未プッシュ ${tree.unpushed} コミット`)
  }

  return reasons
}

function openPullRequestCard(tree: Worktree, pullRequest: PullRequest): Card {
  const todo = pullRequestTodo(pullRequest)
  if (todo.length > 0) return { tree, group: 'mine', reasons: todo }

  const isChecking =
    pullRequest.checks === 'PENDING' || pullRequest.checks === 'EXPECTED'
  if (isChecking) return { tree, group: 'waiting', reasons: ['CI 実行中'] }
  if (pullRequest.reviewDecision === 'REVIEW_REQUIRED') {
    return { tree, group: 'waiting', reasons: ['レビュー待ち'] }
  }

  return { tree, group: 'mine', reasons: ['マージできます'] }
}

function pullRequestTodo(pullRequest: PullRequest) {
  const { checks, reviewDecision, unansweredThreads } = pullRequest
  const todo: string[] = []
  if (checks === 'FAILURE' || checks === 'ERROR') todo.push('CI 失敗')
  if (pullRequest.hasConflict) todo.push('コンフリクトあり')
  if (unansweredThreads > 0) {
    todo.push(`未対応の指摘 ${unansweredThreads} 件`)
  } else if (reviewDecision === 'CHANGES_REQUESTED') {
    todo.push('修正依頼あり')
  }
  if (pullRequest.isDraft) todo.push('下書きの PR')

  return todo
}
