export type PullRequest = {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  hasConflict: boolean
  headCommit: string
  /** チェックが１つもないときは null */
  checks: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null
  /** 未解決で、自分以外の返信で終わっているレビューの会話の数 */
  unansweredThreads: number
}

export type Worktree = {
  path: string
  name: string
  /** detached HEAD のときは null */
  branch: string | null
  headCommit: string
  isCurrent: boolean
  /** clone した元のフォルダか。git の仕様で削除できない */
  isMain: boolean
  isDefaultBranch: boolean
  /** 未コミットのファイル数。取得できなかったときは null */
  changes: number | null
  /** origin のどのブランチにもないコミットの数。取得できなかったときは null */
  unpushed: number | null
  /** 最終コミットの日時（例: 2026/12/25 09:05）。取得できなかったときは null */
  committedAt: string | null
  /** 最終コミットの日付が今日から何日前か。取得できなかったときは null */
  committedDaysAgo: number | null
  /** origin のデフォルトブランチにマージ済みか（git の履歴だけで判定） */
  isMerged: boolean
  /** Docker で起動中のアプリのポート。起動していなければ null */
  appPort: number | null
  /** PR がなければ null、PR の状態を取得できなかったときは undefined */
  pullRequest: PullRequest | null | undefined
}

export type Snapshot = {
  worktrees: Worktree[]
  error: string | null
  pullRequestError: string | null
}

declare module 'claude-code' {
  interface PluginState {
    worktrees: {
      snapshot: Shaped<Snapshot | null>
      /** 削除の確認を表示している worktree のパス */
      removing: string | null
      /** まとめて削除する確認を表示しているか */
      isConfirmingRemoveAll: boolean
      /** worktree の作成フォームを表示しているか */
      isFormOpen: boolean
    }
  }
}
