import type { EngineInterface } from 'claude-code'

import type { PullRequest } from '../types'

type Node = Omit<
  PullRequest,
  'hasConflict' | 'headCommit' | 'checks' | 'unansweredThreads'
> & {
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  headRefOid: string
  commits: {
    nodes: { commit: { statusCheckRollup: { state: PullRequest['checks'] } | null } }[]
  }
  reviewThreads: {
    nodes: {
      isResolved: boolean
      comments: { nodes: { author: { login: string } | null }[] }
    }[]
  }
}

type Response = {
  data: {
    viewer: { login: string }
    repository: Record<string, { nodes: Node[] }>
  }
}

const FIELDS = `fragment fields on PullRequest {
  number title url state isDraft reviewDecision mergeable headRefOid
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewThreads(first: 100) {
    nodes { isResolved comments(last: 1) { nodes { author { login } } } }
  }
}`

function buildQuery(branches: string[]) {
  const variables = branches.map((_, index) => `, $b${index}: String!`).join('')
  const searches = branches
    .map(
      (_, index) =>
        `b${index}: pullRequests(headRefName: $b${index}, first: 1, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ...fields } }`,
    )
    .join('\n')

  return `query($owner: String!, $repo: String!${variables}) {
  viewer { login }
  repository(owner: $owner, name: $repo) { ${searches} }
}
${FIELDS}`
}

function toPullRequest(node: Node, viewer: string): PullRequest {
  const unanswered = node.reviewThreads.nodes.filter(
    thread =>
      !thread.isResolved && thread.comments.nodes[0]?.author?.login !== viewer,
  )

  return {
    number: node.number,
    title: node.title,
    url: node.url,
    state: node.state,
    isDraft: node.isDraft,
    reviewDecision: node.reviewDecision,
    hasConflict: node.mergeable === 'CONFLICTING',
    headCommit: node.headRefOid,
    checks: node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    unansweredThreads: unanswered.length,
  }
}

/** ブランチごとの最新の PR。PR のないブランチは含まない */
export async function fetchPullRequests($: EngineInterface, branches: string[]) {
  const found = new Map<string, PullRequest>()
  if (branches.length === 0) return found

  const { exitCode, stdout, stderr } = await $.process.run([
    'gh',
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'repo={repo}',
    ...branches.flatMap((branch, index) => ['-f', `b${index}=${branch}`]),
    '-f',
    `query=${buildQuery(branches)}`,
  ])
  if (exitCode !== 0) throw new Error(stderr.trim())

  const { viewer, repository } = (JSON.parse(stdout) as Response).data
  branches.forEach((branch, index) => {
    const node = repository[`b${index}`]?.nodes[0]
    if (node) found.set(branch, toPullRequest(node, viewer.login))
  })

  return found
}
