/**
 * MV3 Service Worker for Export Tabs URLs Phoenix (v0.4.0 — Black Box mode).
 *
 * - Receives passively captured YouTube video metadata from `content/yt-capture.js`,
 *   deduplicates by `videoId`, and stores each complete video once in IndexedDB.
 * - Provides focus-independent clipboard writing via `chrome.offscreen` (reason: CLIPBOARD)
 *   so 1-by-1 `obsidian://new?...&clipboard=true` exports work even after Obsidian steals focus.
 *
 * Zero network fetch calls, zero rate-limit risk, zero telemetry.
 */
'use strict'

importScripts('/shared/export-utils.js', '/shared/yt-cache.js')

const BLACKBOX_STATS_KEY = 'ytBlackboxStats'
const OFFSCREEN_PATH = 'offscreen/offscreen.html'

let creatingOffscreenPromise = null

function ignoreRuntimeError () {
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

async function ensureOffscreenDocument () {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') {
    throw new Error('chrome.offscreen API unavailable')
  }

  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH)

  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    })
    if (contexts && contexts.length > 0) return
  } else if (typeof chrome.offscreen.hasDocument === 'function') {
    if (await chrome.offscreen.hasDocument()) return
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise
    return
  }

  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: [chrome.offscreen.Reason ? chrome.offscreen.Reason.CLIPBOARD : 'CLIPBOARD'],
    justification: 'Write full Obsidian Markdown note to clipboard without requiring tab focus'
  })

  try {
    await creatingOffscreenPromise
  } finally {
    creatingOffscreenPromise = null
  }
}

async function copyViaOffscreen (text) {
  await ensureOffscreenDocument()
  return new Promise(function (resolve) {
    chrome.runtime.sendMessage(
      { target: 'offscreen', type: 'OFFSCREEN_COPY', text: String(text ?? '') },
      function (res) {
        const err = ignoreRuntimeError()
        if (err) {
          resolve({ ok: false, error: err.message || 'Offscreen message error' })
          return
        }
        resolve(res && res.ok ? { ok: true } : { ok: false, error: (res && res.error) || 'execCommand copy returned false' })
      }
    )
  })
}

async function refreshAndPublishStats () {
  const all = await YtCache.readAllFromIdb()
  const rows = Object.values(all)
  let captured = 0
  let pending = 0
  let exported = 0
  let partial = 0

  for (const row of rows) {
    if (!row || !row.videoId) continue
    if (!ExportUtils.isBlackboxReady(row)) {
      partial += 1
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
    partial: partial,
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
  if (msg.target === 'offscreen') return false

  if (msg.type === 'YT_BLACKBOX_CAPTURE') {
    handleBlackboxCapture(msg.entry)
      .then(function (res) { sendResponse(res) })
      .catch(function () { sendResponse({ saved: false, reason: 'error' }) })
    return true
  }

  if (msg.type === 'YT_BLACKBOX_REFRESH_STATS') {
    refreshAndPublishStats()
      .then(function (stats) { sendResponse(stats) })
      .catch(function () { sendResponse({ captured: 0, pending: 0, exported: 0, partial: 0 }) })
    return true
  }

  if (msg.type === 'COPY_TO_CLIPBOARD') {
    copyViaOffscreen(msg.text)
      .then(function (res) { sendResponse(res) })
      .catch(function (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) })
      })
    return true
  }

  return false
})
