#!/usr/bin/env node
/**
 * Submit this plugin to the curated catalog that feeds dsh-market.
 *
 * dsh-market itself is only the market app. Its README says plugin entries go
 * to awesome-dsh-plugin/awesome-dsh-plugin instead, so this script opens the
 * PR there. It uses the existing GitHub credential from git's credential
 * helper; no token is stored in this repository.
 *
 * Usage:
 *   node scripts/submit-to-awesome-dsh-plugin.mjs --check
 *   node scripts/submit-to-awesome-dsh-plugin.mjs --prepare
 *   node scripts/submit-to-awesome-dsh-plugin.mjs
 *
 * --check   read-only prerequisite check; exits 2 while the repo is under 1 day old
 * --prepare create/sync the fork and branch entry without opening the PR
 * default   verify the 1-day minimum age, then open the catalog PR
 */
import { execFileSync } from 'node:child_process'

const OWNER = 'No-name0719'
const REPO = 'dsh-sidekey-navigation'
const UPSTREAM = 'awesome-dsh-plugin/awesome-dsh-plugin'
const FORK = `${OWNER}/awesome-dsh-plugin`
const BRANCH = 'add-dsh-sidekey-navigation'
const ENTRY_PATH = `data/plugins/${OWNER}__${REPO}.yml`
const MIN_AGE_MS = 24 * 60 * 60 * 1000
const CHECK_ONLY = process.argv.includes('--check')
const PREPARE_ONLY = process.argv.includes('--prepare')

const ENTRY_YAML = [
  `url: https://github.com/${OWNER}/${REPO}`,
  `name: ${OWNER}/${REPO}`,
  'category: ui',
  'description:',
  "  en: 'Mouse side-button Back and Forward navigation for DSH Desktop across panels, sessions, conversation views, and plugin tab rows; history stays in memory per window.'",
  "  zh: '为 DSH Desktop 提供鼠标侧键前进、后退导航，可在主面板、会话、会话视图和插件标签行之间移动，历史仅保存在当前窗口内存中。'",
  '',
].join('\n')

const PR_TITLE = `Add ${OWNER}/${REPO}`

function buildPrBody(createdAt) {
  return [
    `Adds [\`${OWNER}/${REPO}\`](https://github.com/${OWNER}/${REPO}) to UI Enhancements.`,
    '',
    'Mouse side-button Back and Forward navigation for DSH Desktop: moves across panels, sessions, conversation views, and plugin tab rows. History stays in memory per window; the plugin does not read or write files, connect to external services, or require configuration.',
    '',
    `- [x] I added **one file** at \`${ENTRY_PATH}\` — that single file is the whole submission. The generated READMEs are not edited.`,
    '- [x] My repo\'s `package.json` declares **`dsh.bundle`** (not just `dsh.client`).',
    `- [x] My repo was created at ${createdAt} and is at least **1 day old** when this PR is opened.`,
    '- [x] `category` is `ui`, one of the allowed values, and the description states what the plugin does without superlatives.',
    '- [x] My repo has the `dsh-plugin` topic.',
    '',
    `Plugin source: https://github.com/${OWNER}/${REPO}`,
  ].join('\n')
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function readGitHubCredential() {
  const output = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  const fields = Object.fromEntries(
    output
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        const separator = line.indexOf('=')
        return [line.slice(0, separator), line.slice(separator + 1)]
      }),
  )
  if (!fields.password) {
    throw new Error('No GitHub credential was returned by `git credential fill`.')
  }
  return fields
}

let token = ''

async function api(path, { method = 'GET', body, allow404 = false } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let response
    try {
      response = await fetch(`https://api.github.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'dsh-sidekey-navigation-market-submission',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch (error) {
      if (attempt >= 4) {
        throw new Error(`GitHub API network error on ${method} ${path}: ${error.message}`)
      }
      console.error(`GitHub API network error (attempt ${attempt}); retrying...`)
      await sleep(5000 * attempt)
      continue
    }

    if (allow404 && response.status === 404) return null
    const text = await response.text()
    if (response.ok) return text ? JSON.parse(text) : null

    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      console.error(`GitHub API HTTP ${response.status} (attempt ${attempt}); retrying...`)
      await sleep(5000 * attempt)
      continue
    }

    let detail = text
    try {
      const parsed = JSON.parse(text)
      const errors = Array.isArray(parsed.errors)
        ? parsed.errors.map(item => (typeof item === 'string' ? item : JSON.stringify(item)))
        : []
      detail = [parsed.message, ...errors].filter(Boolean).join('; ')
    } catch {
      // Keep the raw response text when it is not JSON.
    }
    const error = new Error(`GitHub API ${method} ${path} failed: HTTP ${response.status} ${detail}`)
    error.status = response.status
    throw error
  }
}

async function readFileFromRepo(repo, path, ref) {
  const response = await api(
    `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    { allow404: true },
  )
  if (!response) return null
  if (Array.isArray(response) || response.type !== 'file') {
    throw new Error(`${repo}:${path} is not a regular file.`)
  }
  if (response.encoding !== 'base64') {
    throw new Error(`${repo}:${path} did not come back as base64.`)
  }
  return {
    text: Buffer.from(response.content.replace(/\n/g, ''), 'base64').toString('utf8'),
    sha: response.sha,
  }
}

async function waitFor(check, { tries = 24, delayMs = 5000 } = {}) {
  for (let index = 0; index < tries; index += 1) {
    const value = await check()
    if (value) return value
    await sleep(delayMs)
  }
  return null
}

async function ensureForkAndBranch(upstreamMainSha) {
  let fork = await api(`/repos/${FORK}`, { allow404: true })
  if (!fork) {
    console.log(`Creating fork ${FORK} ...`)
    await api(`/repos/${UPSTREAM}/forks`, {
      method: 'POST',
      body: { name: 'awesome-dsh-plugin', default_branch_only: true },
    })
    fork = await waitFor(() => api(`/repos/${FORK}`, { allow404: true }))
    if (!fork) throw new Error(`Fork ${FORK} did not become available within 2 minutes.`)
  } else {
    console.log(`Using existing fork ${FORK}.`)
  }

  // Keep the fork's main close to upstream. A failed sync is not fatal: a new
  // branch created from a slightly older main still yields a clean PR diff.
  try {
    const result = await api(`/repos/${FORK}/merge-upstream`, {
      method: 'POST',
      body: { branch: 'main' },
    })
    if (result?.message) console.log(`Fork sync: ${result.message}`)
  } catch (error) {
    console.warn(`Fork sync skipped: ${error.message}`)
  }

  let forkMain = await waitFor(
    () => api(`/repos/${FORK}/git/ref/heads/main`, { allow404: true }),
    { tries: 24, delayMs: 5000 },
  )
  if (!forkMain) throw new Error(`Fork ${FORK} has no main branch yet.`)
  const baseSha = forkMain.object.sha || upstreamMainSha

  let branch = await api(`/repos/${FORK}/git/ref/heads/${BRANCH}`, { allow404: true })
  if (!branch) {
    console.log(`Creating branch ${BRANCH} from ${baseSha} ...`)
    await api(`/repos/${FORK}/git/refs`, {
      method: 'POST',
      body: { ref: `refs/heads/${BRANCH}`, sha: baseSha },
    })
  } else {
    console.log(`Use existing branch ${OWNER}:${BRANCH}.`)
  }
}

async function main() {
  const credential = readGitHubCredential()
  token = credential.password

  const account = await api('/user')
  if (account.login.toLowerCase() !== OWNER.toLowerCase()) {
    throw new Error(`GitHub credential belongs to ${account.login}, expected ${OWNER}.`)
  }

  const repo = await api(`/repos/${OWNER}/${REPO}`)
  const createdAt = Date.parse(repo.created_at)
  const eligibleAt = new Date(createdAt + MIN_AGE_MS)
  const ageDays = (Date.now() - createdAt) / (24 * 60 * 60 * 1000)

  console.log(`Repository: ${repo.html_url}`)
  console.log(`Created at: ${repo.created_at}`)
  console.log(`Age: ${ageDays.toFixed(2)} days (minimum ${MIN_AGE_MS / 86400000} day)`)
  console.log(`Eligible at: ${eligibleAt.toISOString()}`)

  if (repo.private !== false) throw new Error('The repository must be public for the catalog.')
  if (repo.archived) throw new Error('The repository is archived.')

  const packageText = await readFileFromRepo(`${OWNER}/${REPO}`, 'package.json', repo.default_branch)
  if (!packageText) throw new Error('package.json was not found on the default branch.')
  const packageJson = JSON.parse(packageText.text)
  if (!packageJson.dsh?.bundle) {
    throw new Error('package.json has no dsh.bundle manifest; the catalog will reject it.')
  }
  if (!Array.isArray(repo.topics) || !repo.topics.includes('dsh-plugin')) {
    throw new Error('The repository is missing the dsh-plugin topic.')
  }

  const alreadyListed = await readFileFromRepo(UPSTREAM, ENTRY_PATH, 'main')
  if (alreadyListed) {
    console.log(`Already listed at https://github.com/${UPSTREAM}/blob/main/${ENTRY_PATH}`)
    return
  }

  if (!PREPARE_ONLY && Date.now() < createdAt + MIN_AGE_MS) {
    console.error(
      `Not eligible yet. Wait until ${eligibleAt.toISOString()} (${eligibleAt.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}) and run again. No PR was opened.`,
    )
    process.exitCode = 2
    return
  }

  const existingPulls = await api(
    `/repos/${UPSTREAM}/pulls?state=all&head=${encodeURIComponent(`${OWNER}:${BRANCH}`)}&per_page=10`,
  )
  const openPull = existingPulls.find(pull => pull.state === 'open')
  if (openPull) {
    console.log(`PR already open: ${openPull.html_url}`)
    return
  }
  const mergedPull = existingPulls.find(pull => pull.merged_at)
  if (mergedPull) {
    console.log(`PR already merged: ${mergedPull.html_url}`)
    return
  }
  if (existingPulls.length > 0) {
    throw new Error(
      `A closed unmerged PR already exists for ${OWNER}:${BRANCH}: ${existingPulls[0].html_url}. Review it before opening another.`,
    )
  }

  console.log('All catalog prerequisites passed.')
  if (CHECK_ONLY) {
    console.log('Check-only mode: no fork, branch, or PR was changed.')
    return
  }

  const upstreamMain = await api(`/repos/${UPSTREAM}/git/ref/heads/main`)
  await ensureForkAndBranch(upstreamMain.object.sha)

  const existingEntry = await readFileFromRepo(FORK, ENTRY_PATH, BRANCH)
  if (existingEntry?.text === ENTRY_YAML) {
    console.log(`Entry already present on ${OWNER}:${BRANCH}.`)
  } else {
    const body = {
      message: `Add ${OWNER}/${REPO}`,
      content: Buffer.from(ENTRY_YAML, 'utf8').toString('base64'),
      branch: BRANCH,
    }
    if (existingEntry?.sha) body.sha = existingEntry.sha
    await api(`/repos/${FORK}/contents/${ENTRY_PATH}`, { method: 'PUT', body })
    console.log(`Wrote ${ENTRY_PATH} to ${OWNER}:${BRANCH}.`)
  }

  if (PREPARE_ONLY) {
    console.log('Prepare-only mode: branch is ready, PR is deliberately not opened yet.')
    return
  }

  const pull = await api(`/repos/${UPSTREAM}/pulls`, {
    method: 'POST',
    body: {
      title: PR_TITLE,
      head: `${OWNER}:${BRANCH}`,
      base: 'main',
      body: buildPrBody(repo.created_at),
      draft: false,
      maintainer_can_modify: true,
    },
  })
  console.log(`PR opened: ${pull.html_url}`)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
