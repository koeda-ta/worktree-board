import { expect, test } from 'claude-code/testing'

import type { PullRequest, Worktree } from '../types'
import { toCard } from './board'

const PULL_REQUEST: PullRequest = {
  number: 1,
  title: 'PR',
  url: 'https://example.com/1',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: 'REVIEW_REQUIRED',
  hasConflict: false,
  headCommit: 'head',
  checks: 'SUCCESS',
  unansweredThreads: 0,
}

const TREE: Worktree = {
  path: '/w/a',
  name: 'a',
  branch: 'a',
  headCommit: 'head',
  isCurrent: false,
  isMain: false,
  isDefaultBranch: false,
  changes: 0,
  unpushed: 0,
  committedAt: null,
  committedDaysAgo: null,
  isMerged: false,
  appPort: null,
  pullRequest: PULL_REQUEST,
}

const withPullRequest = (change: Partial<PullRequest>): Partial<Worktree> => ({
  pullRequest: { ...PULL_REQUEST, ...change },
})

const CASES: [string, Partial<Worktree>, string, string[]][] = [
  ['レビュー待ち', {}, 'waiting', ['レビュー待ち']],
  ['CI 実行中', withPullRequest({ checks: 'PENDING' }), 'waiting', ['CI 実行中']],
  ['CI 失敗', withPullRequest({ checks: 'FAILURE' }), 'mine', ['CI 失敗']],
  ['コンフリクト', withPullRequest({ hasConflict: true }), 'mine', ['コンフリクトあり']],
  ['未対応の指摘', withPullRequest({ unansweredThreads: 2 }), 'mine', ['未対応の指摘 2 件']],
  ['修正依頼', withPullRequest({ reviewDecision: 'CHANGES_REQUESTED' }), 'mine', ['修正依頼あり']],
  ['下書き', withPullRequest({ isDraft: true }), 'mine', ['下書きの PR']],
  ['承認済み', withPullRequest({ reviewDecision: 'APPROVED' }), 'mine', ['マージできます']],
  ['未コミットあり', { changes: 3 }, 'mine', ['未コミット 3 件']],
  ['PR なし', { pullRequest: null }, 'mine', ['PR 未作成']],
  ['PR 不明', { pullRequest: undefined }, 'mine', ['PR の状態が不明']],
  ['マージ済み', withPullRequest({ state: 'MERGED' }), 'cleanup', ['マージ済み']],
  ['PR なしでマージ済み', { pullRequest: null, isMerged: true }, 'cleanup', ['マージ済み']],
  [
    'リモートのブランチが消えたクローズ済み',
    { ...withPullRequest({ state: 'CLOSED' }), unpushed: 1 },
    'cleanup',
    ['PR はクローズ済み'],
  ],
  [
    'マージ後に手元だけのコミットがある',
    { ...withPullRequest({ state: 'MERGED', headCommit: 'other' }), unpushed: 3 },
    'mine',
    ['マージ済み', '未プッシュ 3 コミット'],
  ],
  [
    'マージ済みでも状態を取得できない',
    { ...withPullRequest({ state: 'MERGED' }), changes: null },
    'mine',
    ['マージ済み', '状態を取得できません'],
  ],
  ['master', { branch: 'master', isDefaultBranch: true, pullRequest: null }, 'idle', ['変更なし']],
]

for (const [name, change, group, reasons] of CASES) {
  test(`分類: ${name}`, () => {
    const card = toCard({ ...TREE, ...change })

    expect(card.group).toBe(group)
    expect(card.reasons).toEqual(reasons)
  })
}
