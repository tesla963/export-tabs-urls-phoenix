/**
 * MV3 Service Worker for Export Tabs URLs Phoenix.
 *
 * Runs YouTube metadata batch fetches in the background so closing the popup
 * (loss of focus) never kills a batch mid-flight.
 * - Uses redirect: 'manual' to detect anti-bot redirects (google.com/sorry) without CORS errors.
 * - Trips a 45-minute circuit breaker (ytBlockedUntil in chrome.storage.local) on anti-bot / 429 / 403.
 * - Persists each completed video immediately to IndexedDB (ExportTabsYouTubeCache).
 * - Publishes live progress to chrome.storage.local.ytBatchState so popup UI stays in sync.
 */
'use strict'

importScripts('/shared/export-utils.js', '/shared/yt-cache.js')

const YT_BLOCKED_UNTIL_KEY = 'ytBlockedUntil'
const YT_BATCH_STATE_KEY = 'ytBatchState'
const MAX_CONCURRENT_YT_FETCHES = 2
const YT_FETCH_DELAY_MS = 350
const YT_MAX_BATCH_PER_CLICK = 20
const YT_COOLDOWN_MS = 45 * 60 * 1000 // 45 minutes

let activeRun = false

function ignoreRuntimeError () {
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

function sleep (ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

function storageGet (defaults) {
  return new Promise(function (resolve) {
    chrome.storage.local.get(defaults, function (items) {
      if (ignoreRuntimeError() || !items) {
        resolve(defaults)
        return
      }
      resolve(items)
    })
  })
}

function storageSet (obj) {
  return new Promise(function (resolve) {
    chrome.storage.local.set(obj, function () {
      ignoreRuntimeError()
      resolve()
    })
  })
}

async function fetchSingleYouTubeMetadata (videoId) {
  const watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId)
  let response
  try {
    response = await fetch(watchUrl, { credentials: 'omit', redirect: 'manual' })
  } catch (_) {
    return { status: 'empty' }
  }

  if (
    response.type === 'opaqueredirect' ||
    response.status === 429 ||
    response.status === 403 ||
    (response.status >= 300 && response.status < 400)
  ) {
    return { status: 'blocked' }
  }

  if (!response.ok) {
    return { status: 'empty' }
  }

  let html = ''
  try {
    html = await response.text()
  } catch (_) {
    return { status: 'empty' }
  }

  if (html.indexOf('/sorry/index') !== -1 && html.indexOf('ytInitialPlayerResponse') === -1) {
    return { status: 'blocked' }
  }

  const meta = ExportUtils.extractYouTubeMetadataFromHtml(html)
  return { status: 'ok', meta: meta }
}

async function runYouTubeBatch (requestedIds) {
  if (activeRun) return

  const stored = await storageGet({ [YT_BLOCKED_UNTIL_KEY]: 0 })
  if (typeof stored[YT_BLOCKED_UNTIL_KEY] === 'number' && stored[YT_BLOCKED_UNTIL_KEY] > Date.now()) {
    await storageSet({
      [YT_BATCH_STATE_KEY]: { active: false, completed: 0, total: 0, updatedAt: Date.now() }
    })
    return
  }

  // Load current IndexedDB cache so we skip anything already complete
  const cache = await YtCache.loadAndMigrate(null)
  const uniqueIds = []
  for (const id of (Array.isArray(requestedIds) ? requestedIds : [])) {
    if (typeof id !== 'string' || !id) continue
    if (cache[id] && cache[id].complete) continue
    if (uniqueIds.indexOf(id) === -1) {
      uniqueIds.push(id)
    }
    if (uniqueIds.length >= YT_MAX_BATCH_PER_CLICK) break
  }

  if (uniqueIds.length === 0) {
    await storageSet({
      [YT_BATCH_STATE_KEY]: { active: false, completed: 0, total: 0, updatedAt: Date.now() }
    })
    return
  }

  activeRun = true
  const total = uniqueIds.length
  let completed = 0
  let cursor = 0
  let circuitTripped = false

  await storageSet({
    [YT_BATCH_STATE_KEY]: { active: true, completed: 0, total: total, updatedAt: Date.now() }
  })

  async function worker () {
    while (cursor < uniqueIds.length && !circuitTripped) {
      const id = uniqueIds[cursor++]
      try {
        const res = await fetchSingleYouTubeMetadata(id)
        if (res.status === 'blocked') {
          circuitTripped = true
          await storageSet({ [YT_BLOCKED_UNTIL_KEY]: Date.now() + YT_COOLDOWN_MS })
          break
        }
        if (res.status === 'ok' && res.meta) {
          const meta = res.meta
          const prev = cache[id] || {}
          const hasAny = Boolean(meta.published || meta.channel || meta.views || meta.description)
          if (hasAny) {
            const entry = {
              videoId: id,
              published: meta.published || prev.published || null,
              channel: meta.channel || null,
              views: meta.views || null,
              description: typeof meta.description === 'string' ? meta.description : null,
              complete: true
            }
            cache[id] = entry
            // Persist immediately per video so closing popup or SW restart never loses progress
            await YtCache.putMany({ [id]: entry })
          }
        }
      } catch (_) {
        // Non-fatal per-video failure
      } finally {
        completed += 1
        if (!circuitTripped) {
          await storageSet({
            [YT_BATCH_STATE_KEY]: { active: true, completed: completed, total: total, updatedAt: Date.now() }
          })
        }
      }

      if (!circuitTripped && cursor < uniqueIds.length) {
        await sleep(YT_FETCH_DELAY_MS)
      }
    }
  }

  try {
    const workerCount = Math.min(MAX_CONCURRENT_YT_FETCHES, uniqueIds.length)
    const workers = []
    for (let i = 0; i < workerCount; i++) {
      workers.push(worker())
    }
    await Promise.all(workers)
  } catch (_) {
    // Prevent unhandled rejection
  } finally {
    activeRun = false
    await storageSet({
      [YT_BATCH_STATE_KEY]: { active: false, completed: completed, total: total, updatedAt: Date.now() }
    })
  }
}

chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  if (!msg || typeof msg !== 'object') return false

  if (msg.type === 'YT_START_BATCH') {
    runYouTubeBatch(msg.videoIds).catch(function () {
      activeRun = false
    })
    sendResponse({ started: true })
    return false
  }

  if (msg.type === 'YT_BATCH_STATUS') {
    sendResponse({ active: activeRun })
    return false
  }

  return false
})
