/**
 * Offscreen document for focus-independent clipboard writes in MV3.
 * Allows writing full Obsidian Markdown notes (5,000+ chars) to the clipboard
 * even when Obsidian.app steals window focus during a 1-by-1 `obsidian://` batch.
 */
'use strict'

chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
  if (!msg || msg.target !== 'offscreen' || msg.type !== 'OFFSCREEN_COPY') {
    return false
  }

  try {
    const textarea = document.getElementById('clipboard-buffer')
    if (!textarea) {
      sendResponse({ ok: false, error: 'Missing clipboard-buffer textarea' })
      return false
    }
    const text = String(msg.text ?? '')
    textarea.value = text
    textarea.focus()
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    const copied = document.execCommand('copy')
    sendResponse({ ok: Boolean(copied), length: text.length })
  } catch (err) {
    sendResponse({ ok: false, error: err && err.message ? err.message : String(err) })
  }
  return false
})
