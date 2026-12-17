/**
 * MAIN-world bridge on YouTube pages (registered in manifest.json with world: "MAIN").
 *
 * Reads video metadata directly from the live page's player response
 * (`#movie_player.getPlayerResponse()`, `ytd-watch-flexy.playerData`,
 * `#shorts-player.getPlayerResponse()`, or `window.ytInitialPlayerResponse`)
 * with ZERO network fetch calls.
 *
 * Handles initial loads AND YouTube SPA navigations (`yt-navigate-finish`,
 * `yt-page-data-updated`, Shorts scrolling, popstate).
 */
(function () {
  'use strict'

  const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/
  const RETRY_DELAYS_MS = [0, 450, 1200, 2500, 4500]
  const emittedVideoIds = new Set()

  let lastHref = ''
  let activeTimer = null
  let activeRunToken = 0

  function getCurrentVideoId () {
    try {
      const u = new URL(window.location.href)
      const parts = u.pathname.split('/').filter(Boolean)
      let id = null
      if (u.pathname === '/watch') {
        id = u.searchParams.get('v')
      } else if ((parts[0] === 'shorts' || parts[0] === 'live') && parts[1]) {
        id = parts[1]
      }
      return id && VIDEO_ID_RE.test(id) ? id : null
    } catch (_) {
      return null
    }
  }

  function normalizeDate (raw) {
    if (!raw || typeof raw !== 'string') return null
    const m = raw.match(/(\d{4}-\d{2}-\d{2})/)
    return m ? m[1] : null
  }

  function getMatchingPlayerResponses (videoId) {
    const candidates = []

    try {
      const moviePlayer = document.getElementById('movie_player')
      if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
        candidates.push(moviePlayer.getPlayerResponse())
      }
    } catch (_) {}

    try {
      const shortsPlayer = document.getElementById('shorts-player')
      if (shortsPlayer && typeof shortsPlayer.getPlayerResponse === 'function') {
        candidates.push(shortsPlayer.getPlayerResponse())
      }
    } catch (_) {}

    try {
      const watchFlexy = document.querySelector('ytd-watch-flexy')
      if (watchFlexy) {
        if (watchFlexy.playerData) candidates.push(watchFlexy.playerData)
        if (watchFlexy.__data && watchFlexy.__data.playerResponse) {
          candidates.push(watchFlexy.__data.playerResponse)
        }
      }
    } catch (_) {}

    try {
      if (window.ytInitialPlayerResponse) {
        candidates.push(window.ytInitialPlayerResponse)
      }
    } catch (_) {}

    return candidates.filter(function (pr) {
      return Boolean(pr && pr.videoDetails && pr.videoDetails.videoId === videoId)
    })
  }

  function readMetaDateFromDom () {
    try {
      const el = document.querySelector('meta[itemprop="datePublished"]') ||
        document.querySelector('meta[itemprop="uploadDate"]')
      if (el && el.content) return normalizeDate(el.content)
    } catch (_) {}
    return null
  }

  function pickLongestDescription (matchingResponses) {
    let best = ''
    for (const pr of matchingResponses) {
      const vd = pr.videoDetails || {}
      const mf = (pr.microformat && pr.microformat.playerMicroformatRenderer) || {}
      if (typeof vd.shortDescription === 'string' && vd.shortDescription.length > best.length) {
        best = vd.shortDescription
      }
      if (mf.description && typeof mf.description.simpleText === 'string' && mf.description.simpleText.length > best.length) {
        best = mf.description.simpleText
      }
    }
    return best
  }

  function extractCurrentVideoPayload (videoId) {
    const matching = getMatchingPlayerResponses(videoId)
    if (matching.length === 0) return null

    const pr = matching[0]
    const vd = pr.videoDetails || {}
    const mf = (pr.microformat && pr.microformat.playerMicroformatRenderer) || {}

    const title = String(vd.title || document.title || '')
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .trim()
    const channel = vd.author || mf.ownerChannelName || ''
    const views = vd.viewCount !== undefined && vd.viewCount !== null
      ? String(vd.viewCount)
      : (mf.viewCount !== undefined && mf.viewCount !== null ? String(mf.viewCount) : '')
    const published = normalizeDate(mf.publishDate) ||
      normalizeDate(mf.uploadDate) ||
      readMetaDateFromDom() ||
      null
    const description = pickLongestDescription(matching)

    if (!title && !channel && !description) return null

    return {
      videoId: videoId,
      title: title,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      published: published,
      channel: channel || null,
      views: views || null,
      description: description
    }
  }

  function scheduleCapture () {
    const videoId = getCurrentVideoId()
    if (!videoId || emittedVideoIds.has(videoId)) return

    if (activeTimer) {
      clearTimeout(activeTimer)
      activeTimer = null
    }
    const token = ++activeRunToken

    function attempt (step) {
      if (token !== activeRunToken) return
      const currentId = getCurrentVideoId()
      if (!currentId || currentId !== videoId || emittedVideoIds.has(videoId)) return

      const payload = extractCurrentVideoPayload(videoId)
      if (payload) {
        emittedVideoIds.add(videoId)
        window.postMessage({ source: 'ETU_YT_BLACKBOX', payload: payload }, window.location.origin)
        return
      }

      if (step + 1 < RETRY_DELAYS_MS.length) {
        activeTimer = setTimeout(function () {
          attempt(step + 1)
        }, RETRY_DELAYS_MS[step + 1])
      }
    }

    activeTimer = setTimeout(function () {
      attempt(0)
    }, RETRY_DELAYS_MS[0])
  }

  function onPotentialNavigation () {
    const href = window.location.href
    if (href === lastHref) return
    lastHref = href
    scheduleCapture()
  }

  window.addEventListener('yt-navigate-finish', scheduleCapture, true)
  window.addEventListener('yt-page-data-updated', scheduleCapture, true)
  window.addEventListener('popstate', onPotentialNavigation, true)

  // Lightweight fallback for Shorts vertical scrolling / pushState updates
  setInterval(onPotentialNavigation, 1500)

  lastHref = window.location.href
  scheduleCapture()
})()
