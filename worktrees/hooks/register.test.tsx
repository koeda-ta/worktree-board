import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'worktrees',
  component: 'Pane',
  requestId: 'worktrees',
  props: {
    title: 'Worktree',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const LIST = [
  'worktree /w/main\0HEAD aaaaaaaaaaaa\0branch refs/heads/master\0\0',
  'worktree /w/sub-🧹\0HEAD bbbbbbbbbbbb\0branch refs/heads/chore/x\0\0',
  'worktree /w/gone\0HEAD dddddddddddd\0detached\0prunable gone\0\0',
  'worktree /w/det\0HEAD cccccccccccc\0detached\0\0',
].join('')

const OUTPUTS: Record<string, string> = {
  'git worktree list --porcelain -z': LIST,
  'git rev-parse --show-toplevel': '/w/sub-🧹\n',
  'git -C /w/sub-🧹 status --porcelain': ' M a\n?? b\n',
}

test('今の worktree を先頭に、番号・名前・ブランチ・未コミット数を表示する', async ($, on) => {
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const stdout = OUTPUTS[e.argv.join(' ')] ?? ''

    return {
      value: {
        exitCode: 0,
        stdout,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  await $.session.start({ cwd: '/w/sub-🧹', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })

    for (const text of [/^今ここで作業中$/, /^1$/, /^sub-🧹$/, /^2$/, /^main$/, /^3$/, /^det$/, /^chore\/x$/, /^未コミット 2 件$/, /^ブランチなし（cccccccccc）$/]) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    expect(await ui.find({ type: 'Text', text: /gone|ほかの worktree/ })).toBeUndefined()
    await ui.unmount()

    const band = await $.ui.mount({
      plugin: 'worktrees',
      component: 'AbovePrompt',
      surface,
      props: { hasSurvey: false } as never,
    })
    for (const text of [/^作業場所$/, /^sub-🧹$/, /^chore\/x$/]) {
      expect(await band.find({ type: 'Text', text })).toBeDefined()
    }
    await band.unmount()
  }
})

test('git リポジトリでないフォルダではパネルを開かない', async ($, on) => {
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'worktrees' } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', () => ({
    value: {
      exitCode: 128,
      stdout: '',
      stderr: 'fatal: not a git repository',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))

  await $.session.start({ cwd: '/tmp', surface: 'desktop', isInteractive: true })
  const ran = await $.command.run({ command: 'worktrees', args: '' } as never)

  expect(JSON.stringify(ran)).toMatch(/git リポジトリではありません/)
  expect(opened.length).toBe(0)
})

function ran(stdout = '') {
  return {
    value: {
      exitCode: 0,
      stdout,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }
}

test('クリックした worktree へ、元のフォルダを経由して移動する', async ($, on) => {
  const calls: string[] = []
  const opened: string[] = []
  const toasts: string[] = []
  on('clock.after', () => ({ value: undefined }) as never)
  on('ui.toast', (_, e) => {
    toasts.push(JSON.stringify(e))

    return { value: undefined } as never
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (e.argv[0] === 'open') opened.push(argv)

    return argv.startsWith('git -C /w/main rev-parse')
      ? ran('/w/main\n')
      : ran(OUTPUTS[argv] ?? '')
  })
  on('tool.call', (_, e) => {
    const input = e as unknown as { tool: string; path?: string }
    calls.push([input.tool, input.path].filter(Boolean).join(' '))

    return { result: { originalCwd: '/w/main' } } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  await ui.press({ key: 'move:/w/det' })
  expect(calls).toEqual(['ExitWorktree', 'EnterWorktree /w/det'])

  calls.length = 0
  await ui.press({ key: 'move:/w/main' })
  expect(calls).toEqual(['ExitWorktree'])

  expect((await ui.findAll({ type: 'Svg' })).length).toBe(6)
  await ui.press({ key: 'vscode:/w/sub-🧹' })
  await ui.press({ key: 'terminal:/w/sub-🧹' })
  expect(opened).toEqual([
    'open -a Visual Studio Code /w/sub-🧹',
    'open -a Ghostty /w/sub-🧹',
  ])

  calls.length = 0
  await $.turn.start({ text: '', turnId: 't1' } as never)
  await ui.press({ key: 'move:/w/det' })
  expect(calls).toEqual([])
  expect(toasts.at(-1)).toMatch(/作業中は移動できません/)
  await ui.unmount()
})

test('最終コミットの新しい順に並べ、マージ済みのブランチだけに印を付ける', async ($, on) => {
  const commitDate = 'log -1 --format=%cd --date=format-local:%Y/%m/%d %H:%M'
  const parents = 'log --first-parent --reverse --format=%P HEAD..origin/HEAD'
  const outputs: Record<string, string> = {
    'git worktree list --porcelain -z': ['now', 'old', 'fresh', 'open']
      .map(name => `worktree /w/${name}\0HEAD ${name}\0branch refs/heads/b-${name}\0\0`)
      .join(''),
    'git rev-parse --show-toplevel': '/w/now\n',
    'date +%Y/%m/%d': '2026/12/25\n',
    [`git -C /w/now ${commitDate}`]: '2026/11/25 10:00\n',
    [`git -C /w/old ${commitDate}`]: '2026/12/17 18:30\n',
    [`git -C /w/fresh ${commitDate}`]: '2026/12/24 23:59\n',
    [`git -C /w/open ${commitDate}`]: '2026/12/25 12:00\n',
    'git -C /w/old rev-parse HEAD': 'old\n',
    [`git -C /w/old ${parents}`]: 'base old\nnext other\n',
    'git -C /w/fresh rev-parse HEAD': 'fresh\n',
    [`git -C /w/fresh ${parents}`]: 'fresh other\n',
    'git -C /w/open rev-parse HEAD': 'open\n',
    [`git -C /w/open ${parents}`]: 'base other\n',
  }
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const result = ran(outputs[argv] ?? '')
    const isUnmerged = argv === 'git -C /w/open merge-base --is-ancestor HEAD origin/HEAD'

    return isUnmerged ? { value: { ...result.value, exitCode: 1 } } : result
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const textsOf = async (text: RegExp) =>
    (await ui.findAll({ type: 'Text', text })).map(found => found.text)
  expect(await textsOf(/^(now|old|fresh|open)$/)).toEqual(['now', 'open', 'fresh', 'old'])
  expect(await textsOf(/^最終コミット/)).toEqual([
    '最終コミット 2026/11/25 10:00（30 日前）',
    '最終コミット 2026/12/25 12:00（今日）',
    '最終コミット 2026/12/24 23:59（1 日前）',
    '最終コミット 2026/12/17 18:30（8 日前）',
  ])
  expect(await textsOf(/^マージ済み$/)).toEqual(['マージ済み'])
  expect(await ui.find({ key: 'move:/w/old', text: /マージ済み/ })).toBeDefined()
  await ui.unmount()
})

test('確認してからゴミ箱に移し、登録を消せなければ元に戻す', async ($, on) => {
  const node = (number: number, state: string) => ({
    nodes: [
      {
        number,
        title: `PR ${number}`,
        url: `https://example.com/${number}`,
        state,
        isDraft: false,
        reviewDecision: 'REVIEW_REQUIRED',
        mergeable: 'MERGEABLE',
        headRefOid: 'x',
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
        reviewThreads: {
          nodes: [
            { isResolved: false, comments: { nodes: [{ author: { login: 'me' } }] } },
          ],
        },
      },
    ],
  })
  const response = JSON.stringify({
    data: {
      viewer: { login: 'me' },
      repository: { b0: node(10, 'MERGED'), b1: node(11, 'MERGED'), b2: node(12, 'OPEN') },
    },
  })
  const list = ['main', 'done', 'review']
    .map(name => `worktree /w/${name}\0HEAD ${name}\0branch refs/heads/b-${name}\0\0`)
    .join('')
  const removals: string[] = []
  const opened: string[] = []
  let isGhBroken = false
  let isLocked = false
  on('env.get', () => ({ value: '/home/me' }))
  on('ui.toast', () => ({ value: undefined }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (e.argv[0] === 'date') return ran('20261225-150000\n')
    if (e.argv[0] === 'mv') removals.push(argv)
    if (argv.startsWith('git worktree remove')) {
      removals.push(argv)
      if (isLocked) return { value: { ...ran().value, exitCode: 128 } }
    }
    if (e.argv[0] === 'open') opened.push(argv)
    if (e.argv[0] === 'gh') {
      return isGhBroken ? { value: { ...ran().value, exitCode: 1 } } : ran(response)
    }

    return argv === 'git worktree list --porcelain -z' ? ran(list) : ran()
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  for (const text of [/^待ち（1）$/, /^片付け（2）$/, /^#12 PR 12$/, /^レビュー待ち$/]) {
    expect(await ui.find({ type: 'Text', text })).toBeDefined()
  }
  expect(await ui.find({ key: 'remove:/w/main' })).toBeUndefined()

  await ui.press({ key: 'pull-request:/w/review' })
  expect(opened).toEqual(['open https://example.com/12'])

  await ui.press({ key: 'remove:/w/done' })
  await ui.press({ key: 'remove-cancel:/w/done' })
  expect(removals).toEqual([])

  await ui.press({ key: 'remove:/w/done' })
  await ui.press({ key: 'remove-confirm:/w/done' })
  expect(removals).toEqual([
    'mv /w/done /home/me/.Trash/done 20261225-150000',
    'git worktree remove /w/done',
  ])

  isLocked = true
  removals.length = 0
  await ui.press({ key: 'remove:/w/review' })
  await ui.press({ key: 'remove-confirm:/w/review' })
  expect(removals).toEqual([
    'mv /w/review /home/me/.Trash/review 20261225-150000',
    'git worktree remove /w/review',
    'mv /home/me/.Trash/review 20261225-150000 /w/review',
  ])

  isGhBroken = true
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^PR の状態を取得できませんでした/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^片付け（2）$/ })).toBeDefined()
  await ui.unmount()
})

test('片付けの worktree だけをまとめて削除し、変更が増えたものと失敗したものは残す', async ($, on) => {
  const names = ['main', 'now', 'done1', 'done2', 'dirty', 'locked', 'open']
  const list = names
    .map(name => `worktree /w/${name}\0HEAD ${name}\0branch refs/heads/b-${name}\0\0`)
    .join('')
  const existing = new Set(names)
  const removals: string[] = []
  const toasts: string[] = []
  let isDirty = false
  on('env.get', () => ({ value: '/home/me' }))
  on('ui.toast', (_, e) => {
    toasts.push(JSON.stringify(e))

    return { value: undefined } as never
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const name = argv.match(/\/w\/(\w+)/)?.[1] ?? ''
    if (e.argv[0] === 'date') return ran('20261225-150000\n')
    if (e.argv[0] === 'mv') removals.push(argv)
    if (argv.startsWith('git worktree remove')) {
      if (name === 'locked') return { value: { ...ran().value, exitCode: 128 } }
      existing.delete(name)
    }
    if (argv === 'git worktree list --porcelain -z') {
      return ran(
        list
          .split('\0\0')
          .filter(block => existing.has(block.match(/\/w\/(\w+)/)?.[1] ?? ''))
          .map(block => `${block}\0\0`)
          .join(''),
      )
    }
    if (argv === 'git rev-parse --show-toplevel') return ran('/w/now\n')
    if (argv === 'git -C /w/dirty status --porcelain') return ran(isDirty ? ' M a\n' : '')
    if (argv === 'git -C /w/open merge-base --is-ancestor HEAD origin/HEAD') {
      return { value: { ...ran().value, exitCode: 1 } }
    }
    if (argv.includes('rev-parse HEAD')) return ran(`${name}\n`)
    if (argv.includes('--first-parent')) return ran('base other\n')

    return ran()
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /^片付け（6）$/ })).toBeDefined()

  await ui.press({ key: 'remove-all' })
  expect(await ui.find({ type: 'Text', text: /^次の 4 件のフォルダ/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^- (main|now|open)$/ })).toBeUndefined()
  await ui.press({ key: 'remove-all-cancel' })
  expect(removals).toEqual([])

  await ui.press({ key: 'remove-all' })
  isDirty = true
  await ui.press({ key: 'remove-all-confirm' })
  expect(removals).toEqual([
    'mv /w/done1 /home/me/.Trash/done1 20261225-150000',
    'mv /w/done2 /home/me/.Trash/done2 20261225-150000',
    'mv /w/locked /home/me/.Trash/locked 20261225-150000',
    'mv /home/me/.Trash/locked 20261225-150000 /w/locked',
  ])
  expect(toasts.at(-1)).toMatch(/2 件をゴミ箱に移しました。状態が変わった 1 件は残しました。1 件は削除できませんでした: locked/)
  expect(await ui.find({ type: 'Text', text: /^done1$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^未コミット 1 件$/ })).toBeDefined()
  expect(await ui.find({ key: 'remove-all' })).toBeDefined()
  await ui.unmount()
})

test('ブランチのない worktree に未プッシュのコミットがあれば削除しない', async ($, on) => {
  const moved: string[] = []
  const toasts: string[] = []
  on('env.get', () => ({ value: '/home/me' }))
  on('ui.toast', (_, e) => {
    toasts.push(JSON.stringify(e))

    return { value: undefined } as never
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (e.argv[0] === 'mv') moved.push(argv)
    if (argv === 'git -C /w/det rev-list --count HEAD --not --remotes=origin') {
      return ran('2\n')
    }

    return ran(OUTPUTS[argv] ?? '')
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ key: 'remove:/w/sub-🧹' })).toBeUndefined()

  await ui.press({ key: 'remove:/w/det' })
  await ui.press({ key: 'remove-confirm:/w/det' })
  expect(moved).toEqual([])
  expect(toasts.at(-1)).toMatch(/先にブランチを作ってください/)
  await ui.unmount()
})

test('ブランチ名から worktree を作り、失敗したらフォームを残す', async ($, on) => {
  const added: string[] = []
  const toasts: string[] = []
  const missingRefs = ['refs/heads/fix/new', 'refs/remotes/origin/fix/new', 'refs/heads/fix/pushed']
  on('ui.toast', (_, e) => {
    toasts.push(JSON.stringify(e))

    return { value: undefined } as never
  })
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (argv.startsWith('git worktree add')) added.push(argv)
    const isFailing =
      argv === 'git check-ref-format --branch bad..name' ||
      missingRefs.some(ref => argv === `git show-ref --verify --quiet ${ref}`)

    return isFailing
      ? { value: { ...ran().value, exitCode: 1 } }
      : ran(OUTPUTS[argv] ?? '')
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  const create = async (branch: string) => {
    if (await ui.find({ key: 'create' })) await ui.press({ key: 'create' })
    await ui.input({ key: 'create-branch', kind: 'change', text: branch })
    await ui.press({ key: 'create-submit' })
  }

  await create('bad..name')
  expect(added).toEqual([])
  expect(toasts.at(-1)).toMatch(/ブランチ名に使えません/)
  expect(await ui.find({ key: 'create-branch' })).toBeDefined()

  await create('fix/new')
  expect(await ui.find({ key: 'create-branch' })).toBeUndefined()
  await create('fix/pushed')
  await create('fix/local')

  const folder = (slug: string) => `/w/main-${slug}-\\p{Extended_Pictographic}`
  expect(added[0]).toMatch(
    new RegExp(`^git worktree add --no-track -b fix/new ${folder('new')} origin/HEAD$`, 'u'),
  )
  expect(added[1]).toMatch(
    new RegExp(`^git worktree add --track -b fix/pushed ${folder('pushed')} origin/fix/pushed$`, 'u'),
  )
  expect(added[2]).toMatch(new RegExp(`^git worktree add ${folder('local')} fix/local$`, 'u'))
  await ui.unmount()
})

test('アプリが起動中の worktree だけに「画面を開く」を出す', async ($, on) => {
  const opened: string[] = []
  let isDockerBroken = false
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    if (e.argv[0] === 'open') opened.push(argv)
    if (e.argv[0] === 'docker') {
      if (isDockerBroken) throw new Error('docker: command not found')

      return ran(
        [
          '/w/sub-🧹\t0.0.0.0:3001->3000/tcp, [::]:3001->3000/tcp',
          '/w/main\t',
          '/other/app\t0.0.0.0:3000->3000/tcp',
        ].join('\n'),
      )
    }

    return ran(OUTPUTS[argv] ?? '')
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ key: 'app:/w/main' })).toBeUndefined()
  expect(await ui.find({ key: 'app:/w/det' })).toBeUndefined()
  await ui.press({ key: 'app:/w/sub-🧹' })
  expect(opened).toEqual(['open http://localhost:3001'])

  isDockerBroken = true
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ key: 'app:/w/sub-🧹' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^sub-🧹$/ })).toBeDefined()
  await ui.unmount()
})
