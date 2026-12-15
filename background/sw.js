/**
 * MV3 Service Worker for Export Tabs URLs Phoenix (v0.4.0 — Black Box mode).
 *
 * Receives passively captured YouTube video metadata from `content/yt-capture.js`,
 * deduplicates by `videoId`, and stores each video once in IndexedDB (`ExportTabsYouTubeCache`).
 *
 * Zero network fetch calls, zero rate-limit risk, zero telemetry.
 */
'use strict'

importScripts('/shared/export-utils.js', '/shared/yt-cache.js')

const BLACKBOX_STATS_KEY = 'ytBlackboxStats'

function ignoreRuntimeError () {
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

async function refreshAndPublishStats () {
  const all = await YtCache.readAllFromIdb()
  const rows = Object.values(all)
  let captured = 0
  let pending = 0
  let exported = 0
  let legacyNoTitle = 0

  for (const row of rows) {
    if (!row || !row.videoId) continue
    if (!ExportUtils.isBlackboxReady(row)) {
      legacyNoTitle += 1
      continue
    }
    captured += 1
    if (row.exportedAt) {
      exported += 1
    } else {
      pending += 1
    }
  }

  const stats = {
    captured: captured,
    pending: pending,
    exported: exported,
    legacyNoTitle: legacyNoTitle,
    updatedAt: Date.now()
  }

  chrome.storage.local.set({ [BLACKBOX_STATS_KEY]: stats }, ignoreRuntimeError)
  return stats
}

async function handleBlackboxCapture (entry) {
  if (!entry || !entry.videoId) return { saved: false, reason: 'invalid' }
  const res = await YtCache.saveCapturedIfNew(entry)
  if (res.saved) {
    await refreshAndPublishStats()
  }
  return res
}

chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  if (!msg || typeof msg !== 'object') return false

  if (msg.type === 'YT_BLACKBOX_CAPTURE') {
    handleBlackboxCapture(msg.entry)
      .then(function (res) { sendResponse(res) })
      .catch(function () { sendResponse({ saved: false, reason: 'error' }) })
    return true
  }

  if (msg.type === 'YT_BLACKBOX_REFRESH_STATS') {
    refreshAndPublishStats()
      .then(function (stats) { sendResponse(stats) })
      .catch(function () { sendResponse({ captured: 0, pending: 0, exported: 0 }) })
    return true
  }

  return false
})
