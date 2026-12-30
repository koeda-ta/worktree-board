import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Snapshot, Worktree } from '../types'
import { fetchAppPorts } from './apps'
import { buildBoard, removableFinished } from './board'
import type { Card, Group } from './board'
import { createWorktree } from './create'
import { run } from './process'
import { fetchPullRequests } from './pull-requests'

const PANE = 'worktrees'
const TITLE = 'Worktree'
const DEFAULT_BRANCH = 'origin/HEAD'
// 文字列のまま比べても日時の順に並ぶ形式にする
const COMMIT_DATE_FORMAT = 'format-local:%Y/%m/%d %H:%M'
const NUMBER_COLUMN_WIDTH = 3
const TERMINAL_APP = 'Ghostty'
const EDITOR_APP = 'Visual Studio Code'
// 文字の行の高さを超えると、アイコン付きのボタンだけ高くなる
const ICON_SIZE = 14
const HOVER_STYLE = {
  borderColor: 'suggestion',
  backgroundColor: 'selectionBg',
}
// git status がインデックスを書き換えて、ほかの git 操作とロックを取り合わないようにする
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0' }

const snapshot = atom(
  { plugin: 'worktrees', key: 'snapshot' } as const,
  null as Snapshot | null,
  { shape: 'snapshot-8' },
)

const removing = atom(
  { plugin: 'worktrees', key: 'removing' } as const,
  null as string | null,
)

const isConfirmingRemoveAll = atom(
  { plugin: 'worktrees', key: 'isConfirmingRemoveAll' } as const,
  false as boolean,
)

const isFormOpen = atom(
  { plugin: 'worktrees', key: 'isFormOpen' } as const,
  false as boolean,
)

const REASON_COLORS: Record<Group, string | undefined> = {
  mine: 'warning',
  waiting: undefined,
  cleanup: 'success',
  idle: undefined,
}

const VSCODE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#007ACC" d="M23.15 2.587L18.21.21a1.494 1.494 0 0 0-1.705.29l-9.46 8.63-4.12-3.128a.999.999 0 0 0-1.276.057L.327 7.261A1 1 0 0 0 .326 8.74L3.899 12 .326 15.26a1 1 0 0 0 .001 1.479L1.65 17.94a.999.999 0 0 0 1.276.057l4.12-3.128 9.46 8.63a1.492 1.492 0 0 0 1.704.29l4.942-2.377A1.5 1.5 0 0 0 24 20.06V3.939a1.5 1.5 0 0 0-.85-1.352zm-5.146 14.861L10.826 12l7.178-5.448v10.896z"/></svg>'

const TERMINAL_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1" y="3" width="22" height="18" rx="3" fill="#2B2B2B" stroke="#8A8A8A" stroke-width="1.5"/><path d="M6 8.500l4 3.500-4 3.500M12.500 16h5.500" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'

// 応答の途中で移動すると、残りの作業が移動先のフォルダで実行されてしまう
let isTurnRunning = false
let isMoving = false
let latestRefresh = 0
let isCreating = false
let isRemovingAll = false
let typedBranch = ''

type Entry = Pick<Worktree, 'path' | 'name' | 'branch' | 'headCommit' | 'isMain'>

async function git($: EngineInterface, ...args: string[]) {
  const { exitCode, stdout, stderr } = await $.process.run(['git', ...args], {
    env: GIT_ENV,
  })
  if (exitCode !== 0) {
    throw new Error(stderr.trim())
  }

  return stdout
}

function parseEntries(porcelain: string): Entry[] {
  return porcelain
    .split('\0\0')
    .map(block => block.split('\0').filter(Boolean))
    .filter(fields => fields.some(field => field.startsWith('worktree ')))
    .map((fields, index) => ({ fields, isMain: index === 0 }))
    .filter(
      ({ fields }) =>
        !fields.some(field => field === 'bare' || /^prunable\b/.test(field)),
    )
    .map(({ fields, isMain }) => toEntry(fields, isMain))
}

function toEntry(fields: string[], isMain: boolean): Entry {
  const valueOf = (key: string) =>
    fields.find(field => field.startsWith(`${key} `))?.slice(key.length + 1)
  const path = valueOf('worktree') ?? ''

  return {
    path,
    name: path.split('/').pop() || path,
    branch: valueOf('branch')?.replace(/^refs\/heads\//, '') ?? null,
    headCommit: valueOf('HEAD') ?? '',
    isMain,
  }
}

async function countChanges($: EngineInterface, path: string) {
  try {
    const status = await git($, '-C', path, 'status', '--porcelain')

    return status.split('\n').filter(Boolean).length
  } catch {
    return null
  }
}

async function countUnpushed($: EngineInterface, path: string) {
  try {
    const count = await git(
      $,
      '-C',
      path,
      'rev-list',
      '--count',
      'HEAD',
      '--not',
      '--remotes=origin',
    )

    return Number(count)
  } catch {
    return null
  }
}

async function readDefaultBranch($: EngineInterface) {
  try {
    const name = await git($, 'rev-parse', '--abbrev-ref', DEFAULT_BRANCH)

    return name.trimEnd().replace(/^origin\//, '')
  } catch {
    return null
  }
}

async function readCommittedAt($: EngineInterface, path: string) {
  try {
    const committedAt = await git(
      $,
      '-C',
      path,
      'log',
      '-1',
      '--format=%cd',
      `--date=${COMMIT_DATE_FORMAT}`,
    )

    return committedAt.trimEnd() || null
  } catch {
    return null
  }
}

async function isMerged($: EngineInterface, path: string) {
  try {
    await git($, '-C', path, 'merge-base', '--is-ancestor', 'HEAD', DEFAULT_BRANCH)

    return !(await isOnDefaultBranch($, path))
  } catch {
    return false
  }
}

// 切ったばかりでコミットのないブランチも origin/HEAD に含まれるため、マージ済みと区別する
async function isOnDefaultBranch($: EngineInterface, path: string) {
  const [head, parents] = await Promise.all([
    git($, '-C', path, 'rev-parse', 'HEAD'),
    git(
      $,
      '-C',
      path,
      'log',
      '--first-parent',
      '--reverse',
      '--format=%P',
      `HEAD..${DEFAULT_BRANCH}`,
    ),
  ])
  const [oldestFirstParent] = parents.trimEnd().split(/\s/)

  return !oldestFirstParent || oldestFirstParent === head.trimEnd()
}

/** 日付（例: 2026/12/25）どうしの日数の差。時刻は見ない */
function daysBetween(from: string, to: string) {
  const dayOf = (date: string) => {
    const [year = 0, month = 1, day = 1] = date.slice(0, 10).split('/').map(Number)

    return Date.UTC(year, month - 1, day) / 86_400_000
  }

  return dayOf(to) - dayOf(from)
}

function committedLabel({ committedAt, committedDaysAgo }: Worktree) {
  if (committedDaysAgo === null) return `最終コミット ${committedAt}`

  const elapsed = committedDaysAgo <= 0 ? '今日' : `${committedDaysAgo} 日前`

  return `最終コミット ${committedAt}（${elapsed}）`
}

type LocalWorktree = Omit<Worktree, 'pullRequest'>

async function collectWorktrees($: EngineInterface): Promise<LocalWorktree[]> {
  const [list, top, defaultBranch, today, appPorts] = await Promise.all([
    git($, 'worktree', 'list', '--porcelain', '-z'),
    git($, 'rev-parse', '--show-toplevel'),
    readDefaultBranch($),
    run($, ['date', '+%Y/%m/%d']),
    fetchAppPorts($),
  ])

  return Promise.all(
    parseEntries(list).map(async entry => {
      const [changes, unpushed, committedAt, merged] = await Promise.all([
        countChanges($, entry.path),
        countUnpushed($, entry.path),
        readCommittedAt($, entry.path),
        isMerged($, entry.path),
      ])

      return {
        ...entry,
        isCurrent: entry.path === top.trimEnd(),
        isDefaultBranch: entry.branch !== null && entry.branch === defaultBranch,
        changes,
        unpushed,
        committedAt,
        committedDaysAgo: committedAt && today ? daysBetween(committedAt, today) : null,
        isMerged: merged,
        appPort: appPorts.get(entry.path) ?? null,
      }
    }),
  )
}

async function collect($: EngineInterface): Promise<Snapshot> {
  const worktrees = await collectWorktrees($)
  const branches = worktrees.flatMap(({ branch, isDefaultBranch }) =>
    branch === null || isDefaultBranch ? [] : [branch],
  )

  try {
    const pullRequests = await fetchPullRequests($, branches)

    return {
      worktrees: worktrees.map(tree => ({
        ...tree,
        pullRequest: pullRequests.get(tree.branch ?? '') ?? null,
      })),
      error: null,
      pullRequestError: null,
    }
  } catch (error) {
    return {
      worktrees: worktrees.map(tree => ({ ...tree, pullRequest: undefined })),
      error: null,
      pullRequestError: String(error),
    }
  }
}

/** 今回取得できなかった PR の状態を、前回の内容で補う */
function keepPreviousPullRequests(latest: Snapshot, previous: Snapshot | null) {
  if (latest.pullRequestError === null) return latest

  return {
    ...latest,
    worktrees: latest.worktrees.map(tree => ({
      ...tree,
      pullRequest: previous?.worktrees.find(
        ({ path, branch }) => path === tree.path && branch === tree.branch,
      )?.pullRequest,
    })),
  }
}

async function refresh($: EngineInterface) {
  const order = ++latestRefresh
  const outcome = await collect($).catch((error: unknown) => String(error))
  // 後から始めた更新があれば、古い結果で上書きしない
  if (order !== latestRefresh) return

  await update($, snapshot, previous =>
    typeof outcome === 'string'
      ? {
          worktrees: previous?.worktrees ?? [],
          error: outcome,
          pullRequestError: null,
        }
      : keepPreviousPullRequests(outcome, previous),
  )
}

async function isInRepository($: EngineInterface) {
  return git($, 'rev-parse', '--show-toplevel').then(
    () => true,
    () => false,
  )
}

async function openInRepository($: EngineInterface) {
  if (!(await isInRepository($))) return

  void $.ui.open({ id: PANE, title: TITLE })
  await refresh($)
}

async function enterWorktree($: EngineInterface, path: string) {
  const entered = await $.tool.call({ tool: 'EnterWorktree', path })

  return entered.deny ?? (entered.isError ? entered.text : undefined)
}

/** 元のフォルダに戻り、そのフォルダを返す。worktree に移動していなければ null */
async function returnToLaunchFolder($: EngineInterface) {
  const exited = await $.tool.call({ tool: 'ExitWorktree', action: 'keep' })
  if (exited.deny !== undefined || exited.isError) return null

  const { originalCwd } = exited.result as { originalCwd: string }

  return (await git($, '-C', originalCwd, 'rev-parse', '--show-toplevel')).trimEnd()
}

// worktree から別の worktree へは直接移れないため、一度元のフォルダに戻る
async function switchWorktree($: EngineInterface, path: string) {
  const previous = (await git($, 'rev-parse', '--show-toplevel')).trimEnd()
  const launchFolder = await returnToLaunchFolder($)
  if (launchFolder === path) return

  const failure = await enterWorktree($, path)
  if (failure === undefined) return

  if (launchFolder !== null) await enterWorktree($, previous)
  throw new Error(failure)
}

async function moveTo($: EngineInterface, tree: Worktree) {
  if (isTurnRunning || isMoving) {
    $.ui.toast('作業中は移動できません。終わってからもう一度押してください。')

    return
  }

  isMoving = true
  try {
    await switchWorktree($, tree.path)
    $.ui.toast(`${tree.name} に移動しました`)
  } catch (error) {
    $.ui.toast(`移動できませんでした: ${String(error)}`)
  } finally {
    isMoving = false
  }

  // 実行中のフックからは移動前のフォルダが見え続けるため、フックを抜けてから読み直す
  $.clock.after(100, () => refresh($))
}

async function openIn($: EngineInterface, app: string, path: string) {
  const { exitCode, stderr } = await $.process.run(['open', '-a', app, path])
  if (exitCode !== 0) {
    $.ui.toast(`${app} で開けませんでした: ${stderr.trim()}`)
  }
}

async function openUrl($: EngineInterface, url: string) {
  const { exitCode, stderr } = await $.process.run(['open', url])
  if (exitCode !== 0) {
    $.ui.toast(`${url} を開けませんでした: ${stderr.trim()}`)
  }
}

async function showForm($: EngineInterface, isOpen: boolean) {
  typedBranch = ''
  await update($, isFormOpen, () => isOpen)
}

async function submitForm($: EngineInterface, input: string) {
  const branch = input.trim()
  if (isCreating) return
  if (branch === '') {
    $.ui.toast('ブランチ名を入れてください。')

    return
  }

  isCreating = true
  $.ui.toast(`${branch} の worktree を作成しています`)
  try {
    const shown = await read($, snapshot)
    const name = await createWorktree($, branch, shown?.worktrees ?? [])
    await showForm($, false)
    $.ui.toast(`${name} を作成しました`)
  } catch (error) {
    $.ui.toast(`作成できませんでした: ${String(error)}`)
  } finally {
    isCreating = false
  }

  await refresh($)
}

/** ゴミ箱の中の移動先。前に捨てた同じ名前のフォルダと重ならないよう日時を付ける */
async function trashPathFor($: EngineInterface, tree: Worktree) {
  const home = await $.env.get('HOME')
  if (!home) throw new Error('ホームフォルダが分かりません')
  const removedAt = await run($, ['date', '+%Y%m%d-%H%M%S'])

  return `${home}/.Trash/${tree.name} ${removedAt}`
}

// ブランチがないと、worktree の登録を消した時点でコミットをたどれなくなる
async function assertCommitsRemain($: EngineInterface, tree: Worktree) {
  if (tree.branch !== null) return
  if ((await countUnpushed($, tree.path)) === 0) return

  throw new Error(
    'どのブランチにもないコミットがあります。先にブランチを作ってください。',
  )
}

async function moveToTrash($: EngineInterface, tree: Worktree) {
  await assertCommitsRemain($, tree)
  const trashPath = await trashPathFor($, tree)
  await run($, ['mv', tree.path, trashPath])

  try {
    await run($, ['git', 'worktree', 'remove', tree.path])
  } catch (error) {
    // ロック中などで登録を消せなかったときは、フォルダを元に戻す
    await run($, ['mv', trashPath, tree.path])
    throw error
  }
}

async function removeWorktree($: EngineInterface, tree: Worktree) {
  await update($, removing, () => null)
  $.ui.toast(`${tree.name} を削除しています`)

  try {
    await moveToTrash($, tree)
    $.ui.toast(`${tree.name} をゴミ箱に移しました`)
  } catch (error) {
    $.ui.toast(`削除できませんでした: ${String(error)}`)
  }

  await refresh($)
}

/** 確認した worktree のうち、今も片付けてよいもの。確認のあとに作業が始まったものを除く */
async function stillRemovable($: EngineInterface, confirmed: Worktree[]) {
  const latest = keepPreviousPullRequests(await collect($), await read($, snapshot))
  const confirmedPaths = new Set(confirmed.map(({ path }) => path))

  return removableFinished(latest.worktrees).filter(({ path }) =>
    confirmedPaths.has(path),
  )
}

/** １つずつゴミ箱に移し、移せなかったものの名前と理由を返す */
async function moveAllToTrash($: EngineInterface, trees: Worktree[]) {
  const failures: string[] = []
  for (const tree of trees) {
    try {
      await moveToTrash($, tree)
    } catch (error) {
      failures.push(`${tree.name}: ${String(error)}`)
    }
  }

  return failures
}

function removeAllResult(confirmed: number, attempted: number, failures: string[]) {
  const skipped = confirmed - attempted
  const messages = [`${attempted - failures.length} 件をゴミ箱に移しました。`]
  if (skipped > 0) messages.push(`状態が変わった ${skipped} 件は残しました。`)
  if (failures.length > 0) {
    messages.push(`${failures.length} 件は削除できませんでした: ${failures.join('、')}`)
  }

  return messages.join('')
}

async function removeAll($: EngineInterface, confirmed: Worktree[]) {
  if (isRemovingAll) return

  isRemovingAll = true
  try {
    await update($, isConfirmingRemoveAll, () => false)
    $.ui.toast(`${confirmed.length} 件を削除しています`)

    const trees = await stillRemovable($, confirmed)
    const failures = await moveAllToTrash($, trees)
    $.ui.toast(removeAllResult(confirmed.length, trees.length, failures))
  } catch (error) {
    $.ui.toast(`削除できませんでした: ${String(error)}`)
  } finally {
    isRemovingAll = false
  }

  await refresh($)
}

function removalNotice({ changes, branch }: Worktree) {
  const uncommitted = changes ? `未コミットの ${changes} 件ごと` : ''
  const kept = branch === null ? '' : 'ブランチは残ります。'

  return `フォルダを${uncommitted}ゴミ箱に移します。${kept}`
}

function branchLabel({ branch, headCommit }: Worktree) {
  return branch ?? `ブランチなし（${headCommit.slice(0, 10)}）`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'worktrees',
      description: 'worktree の一覧をパネルに表示する',
    })
    void openInRepository($)

    return next(e)
  })

  on('command.run', { command: 'worktrees' }, async $ => {
    if (!(await isInRepository($))) {
      return { text: 'このフォルダは git リポジトリではありません。' }
    }

    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($)

    return { text: 'worktree の一覧を開きました。' }
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) isTurnRunning = true

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) isTurnRunning = false
    const result = await next(e)
    void refresh($)

    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const shown = await read($, snapshot)
    const current = shown?.worktrees.find(tree => tree.isCurrent)
    if (e.props.hasSurvey || !current) {
      return next(e)
    }

    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box gap={1} flexWrap="wrap">
        <Text dimColor>作業場所</Text>
        <Text bold>{current.name}</Text>
        <Text dimColor>{branchLabel(current)}</Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Input } = table
    const shown = await read($, snapshot)
    const removingPath = await read($, removing)
    const isRemoveAllOpen = await read($, isConfirmingRemoveAll)
    const isCreateFormOpen = await read($, isFormOpen)
    const board = buildBoard(shown?.worktrees ?? [])
    const ordered = board.flatMap(({ cards }) => cards)
    const finishedTrees = removableFinished(shown?.worktrees ?? [])

    const summary = ({ tree, group, reasons }: Card) => (
      <Box flexDirection="column">
        {tree.pullRequest && (
          <Text bold>{`#${tree.pullRequest.number} ${tree.pullRequest.title}`}</Text>
        )}
        <Text bold={!tree.pullRequest} dimColor={!!tree.pullRequest}>
          {tree.name}
        </Text>
        <Text dimColor>{branchLabel(tree)}</Text>
        <Box columnGap={2} flexWrap="wrap">
          {reasons.map(reason => (
            <Text
              color={REASON_COLORS[group]}
              dimColor={REASON_COLORS[group] === undefined}
            >
              {reason}
            </Text>
          ))}
          {tree.committedAt !== null && (
            <Text dimColor>{committedLabel(tree)}</Text>
          )}
        </Box>
      </Box>
    )

    // アイコンの有無で高さが変わらないよう、同じ列のボタンはすべて同じ組み方にする
    const actionButton = (
      key: string,
      label: string,
      onPress: () => Promise<unknown>,
      icon?: string,
    ) => (
      <Button key={key} label={label} onPress={onPress}>
        <Box gap={1} alignItems="center">
          {icon !== undefined && 'Svg' in table && (
            <table.Svg
              source={icon}
              alt={label}
              width={ICON_SIZE}
              height={ICON_SIZE}
            />
          )}
          <Text>{label}</Text>
        </Box>
      </Button>
    )

    const currentCard = (card: Card) => (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="success"
        paddingX={1}
      >
        <Text bold color="success">
          今ここで作業中
        </Text>
        {summary(card)}
      </Box>
    )

    const moveCard = (card: Card) => (
      <Box key={`hover:move:${card.tree.path}`} flexDirection="column">
        <Button
          key={`move:${card.tree.path}`}
          label={`${card.tree.name} に移動`}
          plain
          onPress={() => moveTo($, card.tree)}
        >
          <Box
            flexDirection="column"
            borderStyle="round"
            borderColor="promptBorder"
            paddingX={1}
            hover={HOVER_STYLE}
          >
            {summary(card)}
          </Box>
        </Button>
      </Box>
    )

    const removeConfirmation = (tree: Worktree) => (
      <Box flexDirection="column">
        <Text color="warning">{removalNotice(tree)}</Text>
        <Box gap={1}>
          <Button
            key={`remove-confirm:${tree.path}`}
            label="削除する"
            onPress={() => removeWorktree($, tree)}
          />
          <Button
            key={`remove-cancel:${tree.path}`}
            label="やめる"
            onPress={() => update($, removing, () => null)}
          />
        </Box>
      </Box>
    )

    const actions = ({ tree, group }: Card) => {
      const { pullRequest } = tree
      const canRemove = !tree.isMain && !tree.isCurrent
      if (canRemove && removingPath === tree.path) return removeConfirmation(tree)

      return (
        <Box gap={1} flexWrap="wrap" alignItems="stretch">
          {group === 'mine' &&
            !tree.isCurrent &&
            actionButton(`continue:${tree.path}`, '続きをやる', () =>
              moveTo($, tree),
            )}
          {pullRequest &&
            actionButton(`pull-request:${tree.path}`, 'PR を開く', () =>
              openUrl($, pullRequest.url),
            )}
          {tree.appPort !== null &&
            actionButton(`app:${tree.path}`, '画面を開く', () =>
              openUrl($, `http://localhost:${tree.appPort}`),
            )}
          {actionButton(
            `terminal:${tree.path}`,
            'ターミナル',
            () => openIn($, TERMINAL_APP, tree.path),
            TERMINAL_ICON,
          )}
          {actionButton(
            `vscode:${tree.path}`,
            'VS Code',
            () => openIn($, EDITOR_APP, tree.path),
            VSCODE_ICON,
          )}
          {canRemove &&
            actionButton(`remove:${tree.path}`, '削除', () =>
              update($, removing, () => tree.path),
            )}
        </Box>
      )
    }

    const row = (card: Card) => (
      <Box gap={3} alignItems="flex-start">
        <Box width={NUMBER_COLUMN_WIDTH} flexShrink={0} justifyContent="flex-end">
          <Text
            bold={card.tree.isCurrent}
            dimColor={!card.tree.isCurrent}
            color={card.tree.isCurrent ? 'success' : undefined}
          >
            {String(ordered.indexOf(card) + 1)}
          </Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
          {card.tree.isCurrent ? currentCard(card) : moveCard(card)}
          {actions(card)}
        </Box>
      </Box>
    )

    const removeAllConfirmation = () => (
      <Box flexDirection="column">
        <Text color="warning">
          {`次の ${finishedTrees.length} 件のフォルダをゴミ箱に移します。ブランチは残ります。`}
        </Text>
        {finishedTrees.map(({ name }) => (
          <Text>{`- ${name}`}</Text>
        ))}
        <Box gap={1}>
          <Button
            key="remove-all-confirm"
            label="すべて削除する"
            onPress={() => removeAll($, finishedTrees)}
          />
          <Button
            key="remove-all-cancel"
            label="やめる"
            onPress={() => update($, isConfirmingRemoveAll, () => false)}
          />
        </Box>
      </Box>
    )

    const removeAllControl = () =>
      isRemoveAllOpen ? (
        removeAllConfirmation()
      ) : (
        <Box>
          <Button
            key="remove-all"
            label="すべて削除"
            onPress={() => update($, isConfirmingRemoveAll, () => true)}
          />
        </Box>
      )

    const createForm = () => (
      <Box flexDirection="column" gap={1}>
        <Input
          key="create-branch"
          label="ブランチ名"
          placeholder="fix/login-error"
          submitLabel="作成"
          autoFocus
          onInput={value => {
            typedBranch = value
          }}
          onSubmit={value => void submitForm($, value)}
        />
        <Box gap={1}>
          <Button
            key="create-submit"
            label="作成する"
            variant="primary"
            onPress={() => submitForm($, typedBranch)}
          />
          <Button
            key="create-cancel"
            label="やめる"
            onPress={() => showForm($, false)}
          />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        <Box justifyContent="flex-end" gap={1}>
          {!isCreateFormOpen && (
            <Button
              key="create"
              label="作成"
              onPress={() => showForm($, true)}
            />
          )}
          <Button key="refresh" label="更新" onPress={() => refresh($)} />
        </Box>
        {isCreateFormOpen && createForm()}
        {shown === null && <Text dimColor>読み込み中</Text>}
        {shown?.error && <Text color="error">{shown.error}</Text>}
        {shown?.pullRequestError && (
          <Text color="error">
            {`PR の状態を取得できませんでした: ${shown.pullRequestError}`}
          </Text>
        )}
        {board.map(({ group, title, cards }) => (
          <Box flexDirection="column" gap={1}>
            <Text bold>{`${title}（${cards.length}）`}</Text>
            {group === 'cleanup' && finishedTrees.length > 0 && removeAllControl()}
            {cards.map(row)}
          </Box>
        ))}
      </Box>
    )
  })
}
