/**
 * ISOLATED-world content script on YouTube pages.
 *
 * Receives passive video metadata messages from `content/yt-page-bridge.js`
 * and forwards them to `background/sw.js` for deduplicated IndexedDB persistence.
 * Makes ZERO network requests.
 */
(function () {
  'use strict'

  const forwardedIds = new Set()

  window.addEventListener('message', function (event) {
    if (event.source !== window) return
    const data = event.data
    if (!data || data.source !== 'ETU_YT_BLACKBOX' || !data.payload) return

    const payload = data.payload
    if (!payload.videoId || forwardedIds.has(payload.videoId)) return
    forwardedIds.add(payload.videoId)

    try {
      chrome.runtime.sendMessage(
        { type: 'YT_BLACKBOX_CAPTURE', entry: payload },
        function () {
          // Consume lastError silently if service worker was reloading
          void (chrome.runtime && chrome.runtime.lastError)
        }
      )
    } catch (_) {
      // Extension context invalidated during reload; ignore silently
    }
  })
})()
