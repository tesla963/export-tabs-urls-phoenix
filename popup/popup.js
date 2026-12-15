var
  popupButtonSettings, popupThemeToggle, popupCounter, popupTextarea, popupTextareaContainer,
  popupFilterTabs, popupFilterTabsContainer, popupYtBar, popupYtStatus, popupYtFetchBtn,
  popupButtonCopy, popupButtonExport, popupButtonExportHtml,
  popupButtonExportCsv, popupButtonExportJson, popupButtonExportMd,
  popupCustomFileName,
  popupFormat, popupLabelFormatTitles, popupLabelFormatCustom, popupLimitWindow, popupYouTubeOnly,
  currentWindowId, os,
  optionsIgnoreNonHTTP, optionsIgnorePinned, optionsFormatCustom, optionsFilterTabs, optionsCustomHeader,
  optionsNotifications

var defaultPopupStates = {
  'states': {
    format: false,
    popupLimitWindow: false,
    youtubeOnly: false
  }
}

var YT_LEGACY_CACHE_KEY = 'ytPublishDateCache'
var YT_BLOCKED_UNTIL_KEY = 'ytBlockedUntil'
var THEME_KEY = 'theme'

var MAX_CONCURRENT_YT_FETCHES = 2
var YT_FETCH_DELAY_MS = 350
var YT_SAVE_BATCH_SIZE = 5
var YT_MAX_BATCH_PER_CLICK = 20
var YT_COOLDOWN_MS = 45 * 60 * 1000 // 45 minutes

// Map of videoId -> { videoId, published, channel, views, description, complete }
var ytMetadataCache = {}
var ytInFlightIds = new Set()
var ytFailedIds = new Set()
var ytBlockedUntil = 0
var ytFetchingActive = false
var ytFetchGeneration = 0
var pendingMissingVideoIds = []
var lastFilteredItems = []
var lastResolvedHeader = ''

function ignoreRuntimeError () {
  // Reading chrome.runtime.lastError prevents Chromium from logging "Unchecked runtime.lastError"
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

chrome.runtime.getPlatformInfo(function (info) {
  if (ignoreRuntimeError() || !info) return
  os = info.os
  if (os === 'android') {
    const meta = document.createElement('meta')
    meta.setAttribute('name', 'viewport')
    meta.setAttribute('content', 'width=device-width, initial-scale=0.9, user-scalable=no')
    document.head.append(meta)
    const settingsBtn = document.querySelector('.popup-button-settings')
    if (settingsBtn) settingsBtn.style.display = 'none'
  }
})

// browser.windows is undefined on android
chrome?.windows?.getLastFocused?.(function (currentWindow) {
  if (ignoreRuntimeError()) return
  if (currentWindow) currentWindowId = currentWindow.id
})

w.addEventListener('load', function () {
  popupCounter = d.getElementsByClassName('popup-counter')[0]
  popupThemeToggle = d.getElementById('popup-theme-toggle')
  popupFilterTabs = d.getElementsByClassName('popup-filter-tabs')[0]
  popupFilterTabsContainer = d.getElementsByClassName('popup-filter-tabs-container')[0]
  popupYtBar = d.getElementById('popup-yt-bar')
  popupYtStatus = d.getElementById('popup-yt-status')
  popupYtFetchBtn = d.getElementById('popup-yt-fetch-btn')
  popupTextarea = d.getElementsByClassName('popup-textarea')[0]
  popupTextareaContainer = d.getElementsByClassName('popup-textarea-container')[0]
  popupFormat = d.getElementById('popup-format')
  popupLabelFormatTitles = d.getElementsByClassName('popup-label-format-titles')[0]
  popupLabelFormatCustom = d.getElementsByClassName('popup-label-format-custom')[0]
  popupLimitWindow = d.getElementById('popup-limit-window')
  popupYouTubeOnly = d.getElementById('popup-youtube-only')
  popupCustomFileName = d.getElementById('popup-custom-file-name')
  popupButtonCopy = d.getElementsByClassName('popup-button-copy')[0]
  popupButtonExport = d.getElementsByClassName('popup-button-export')[0]
  popupButtonExportHtml = d.getElementsByClassName('popup-button-export-html')[0]
  popupButtonExportCsv = d.getElementsByClassName('popup-button-export-csv')[0]
  popupButtonExportJson = d.getElementsByClassName('popup-button-export-json')[0]
  popupButtonExportMd = d.getElementsByClassName('popup-button-export-md')[0]
  popupButtonSettings = d.getElementsByClassName('popup-button-settings')[0]

  popupCounter.addEventListener('click', function () {
    openUrlsInTabs()
  })

  popupThemeToggle.addEventListener('click', function () {
    toggleTheme()
  })

  popupButtonSettings.addEventListener('click', function () {
    chrome.runtime.openOptionsPage()
  })

  popupFormat.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupLimitWindow.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupYouTubeOnly.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupYtFetchBtn.addEventListener('click', function () {
    startManualYouTubeBatch()
  })

  popupFilterTabs.addEventListener('input', function () {
    updatePopup()
  })

  popupButtonCopy.addEventListener('click', function () {
    copyToClipboard()
  })

  popupButtonExport.addEventListener('click', function () {
    downloadTxt()
  })

  popupButtonExportHtml.addEventListener('click', function () {
    downloadHTML()
  })

  popupButtonExportCsv.addEventListener('click', function () {
    downloadCsv()
  })

  popupButtonExportJson.addEventListener('click', function () {
    downloadJson()
  })

  popupButtonExportMd.addEventListener('click', function () {
    downloadMarkdown()
  })

  localization()
  loadInitialState()
})

function getEffectiveTheme (savedTheme) {
  if (savedTheme === 'light' || savedTheme === 'dark') return savedTheme
  return w.matchMedia && w.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme (savedTheme) {
  var root = d.documentElement
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.dataset.theme = savedTheme
  } else {
    delete root.dataset.theme
  }
  var effective = getEffectiveTheme(savedTheme)
  if (popupThemeToggle) {
    popupThemeToggle.textContent = effective === 'dark' ? '☀️' : '🌙'
    popupThemeToggle.title = effective === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'
  }
}

function toggleTheme () {
  var current = d.documentElement.dataset.theme || getEffectiveTheme(null)
  var next = current === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  chrome.storage.local.set({ [THEME_KEY]: next }, ignoreRuntimeError)
}

function loadInitialState () {
  chrome.storage.local.get(
    {
      options: defaultOptions.options,
      states: defaultPopupStates.states,
      [THEME_KEY]: null,
      [YT_LEGACY_CACHE_KEY]: null,
      [YT_BLOCKED_UNTIL_KEY]: 0
    },
    function (items) {
      if (ignoreRuntimeError() || !items) {
        updatePopup()
        return
      }
      var opts = Object.assign({}, defaultOptions.options, items.options || {})
      optionsIgnoreNonHTTP = opts.ignoreNonHTTP
      optionsIgnorePinned = opts.ignorePinned
      optionsFormatCustom = opts.formatCustom
      optionsFilterTabs = opts.filterTabs
      optionsCustomHeader = opts.customHeader
      optionsNotifications = opts.enableNotifications

      var states = Object.assign({}, defaultPopupStates.states, items.states || {})
      popupLimitWindow.checked = Boolean(states.popupLimitWindow)
      popupFormat.checked = Boolean(states.format)
      popupYouTubeOnly.checked = Boolean(states.youtubeOnly)

      ytBlockedUntil = typeof items[YT_BLOCKED_UNTIL_KEY] === 'number' ? items[YT_BLOCKED_UNTIL_KEY] : 0

      applyTheme(items[THEME_KEY])

      var cachePromise = typeof YtCache !== 'undefined'
        ? YtCache.loadAndMigrate(items[YT_LEGACY_CACHE_KEY])
        : Promise.resolve({})

      cachePromise
        .then(function (loaded) {
          ytMetadataCache = loaded || {}
        })
        .catch(function () {
          ytMetadataCache = {}
        })
        .then(function () {
          updatePopup()
        })
    }
  )
}

function isYouTubeBlocked () {
  return ytBlockedUntil > Date.now()
}

function getBlockedRemainingMinutes () {
  return Math.max(1, Math.ceil((ytBlockedUntil - Date.now()) / 60000))
}

function tripYouTubeCircuitBreaker () {
  ytBlockedUntil = Date.now() + YT_COOLDOWN_MS
  chrome.storage.local.set({ [YT_BLOCKED_UNTIL_KEY]: ytBlockedUntil }, ignoreRuntimeError)
}

function renderYtBar () {
  if (!popupYtBar || !popupYtStatus || !popupYtFetchBtn) return

  if (!popupYouTubeOnly || !popupYouTubeOnly.checked) {
    popupYtBar.classList.add('hidden')
    popupYtBar.classList.remove('yt-bar-blocked')
    return
  }

  if (isYouTubeBlocked()) {
    var mins = getBlockedRemainingMinutes()
    popupYtBar.classList.remove('hidden')
    popupYtBar.classList.add('yt-bar-blocked')
    popupYtStatus.textContent = 'YouTube pidió verificación anti-bot; se detuvo la consulta (pausa ~' + mins + ' min).'
    popupYtFetchBtn.classList.add('hidden')
    popupYtFetchBtn.disabled = true
    return
  }

  popupYtBar.classList.remove('yt-bar-blocked')

  if (ytFetchingActive) {
    popupYtBar.classList.remove('hidden')
    popupYtFetchBtn.classList.add('hidden')
    popupYtFetchBtn.disabled = true
    return
  }

  var missingCount = pendingMissingVideoIds.length
  if (missingCount > 0) {
    var batchSize = Math.min(YT_MAX_BATCH_PER_CLICK, missingCount)
    popupYtBar.classList.remove('hidden')
    popupYtStatus.textContent = 'Sin datos completos: ' + missingCount + ' video(s).'
    popupYtFetchBtn.textContent = missingCount > YT_MAX_BATCH_PER_CLICK
      ? 'Obtener datos faltantes (' + batchSize + ' de ' + missingCount + ')'
      : 'Obtener datos faltantes (' + missingCount + ')'
    popupYtFetchBtn.classList.remove('hidden')
    popupYtFetchBtn.disabled = false
    return
  }

  popupYtBar.classList.add('hidden')
  popupYtFetchBtn.classList.add('hidden')
}

function buildFilterMatcher (needle) {
  if (!needle) {
    popupFilterTabs.classList.remove('invalid-regex')
    return null
  }
  try {
    var regex = new RegExp(needle, 'i')
    popupFilterTabs.classList.remove('invalid-regex')
    return function (haystack) {
      return haystack.some(function (element) {
        return regex.test(element || '')
      })
    }
  } catch (_) {
    // Invalid regex: mark input and fall back to plain case-insensitive substring match
    popupFilterTabs.classList.add('invalid-regex')
    var lower = needle.toLowerCase()
    return function (haystack) {
      return haystack.some(function (element) {
        return String(element || '').toLowerCase().includes(lower)
      })
    }
  }
}

function formatViewsPreview (views) {
  if (!views) return ''
  var num = Number(views)
  if (!Number.isNaN(num) && Number.isFinite(num)) {
    return num.toLocaleString('en-US') + ' views'
  }
  return String(views)
}

function updatePopup () {
  chrome.tabs.query({}, function (tabs) {
    if (ignoreRuntimeError() || !Array.isArray(tabs)) return

    var list = ''
    var header = ''
    var isYouTubeMode = popupYouTubeOnly.checked
    var format = '{url}\r\n'
    var actualNbTabs = 0
    var nbFilterMatch = 0
    var userInput = popupFilterTabs.value
    var matcher = buildFilterMatcher(userInput)
    var filteredItems = []
    var missingVideoIds = []

    if (popupFormat.checked) format = '{title}\r\n{url}\r\n\r\n'

    if (optionsFormatCustom) {
      popupLabelFormatTitles.classList.add('hidden')
      popupLabelFormatCustom.classList.remove('hidden')

      if (popupFormat.checked) {
        format = optionsFormatCustom.replace(/\\n/g, '\n').replace(/\\r/g, '\r')
      }
    } else {
      popupLabelFormatTitles.classList.remove('hidden')
      popupLabelFormatCustom.classList.add('hidden')
    }

    if (optionsFilterTabs) {
      popupFilterTabsContainer.classList.remove('hidden')
    } else {
      popupFilterTabsContainer.classList.add('hidden')
    }

    for (var i = 0; i < tabs.length; i++) {
      var tabWindowId = tabs[i].windowId
      var tabPinned = tabs[i].pinned
      var tabURL = tabs[i].url || ''
      var tabTitle = tabs[i].title || ''

      if (optionsIgnorePinned && tabPinned) continue
      if (popupLimitWindow.checked && currentWindowId !== undefined && tabWindowId !== currentWindowId) continue
      if (optionsIgnoreNonHTTP && !tabURL.startsWith('http')) continue

      var videoId = null
      if (isYouTubeMode) {
        videoId = ExportUtils.extractYouTubeVideoId(tabURL)
        if (!videoId) continue
      }

      actualNbTabs += 1

      if (!matcher || matcher([tabTitle, tabURL])) {
        nbFilterMatch += 1

        var published = ''
        var channel = ''
        var views = ''
        var description = ''
        var displayPublished = ''
        var displayChannel = ''
        var displayViews = ''

        if (isYouTubeMode) {
          var cached = ytMetadataCache[videoId]
          if (cached && cached.complete) {
            published = cached.published || ''
            channel = cached.channel || ''
            views = cached.views || ''
            description = typeof cached.description === 'string' ? cached.description : ''
            displayPublished = published || 'desconocida'
            displayChannel = channel || 'desconocida'
            displayViews = views ? formatViewsPreview(views) : 'desconocida'
          } else {
            // Preserve migrated publish date from v0.2.17 without auto-fetching
            published = (cached && cached.published) || ''
            if (ytInFlightIds.has(videoId)) {
              displayPublished = published || '…'
              displayChannel = '…'
              displayViews = '…'
            } else {
              displayPublished = published || 'desconocida'
              displayChannel = 'pendiente'
              displayViews = 'pendiente'
              if (!ytFailedIds.has(videoId) && missingVideoIds.indexOf(videoId) === -1) {
                missingVideoIds.push(videoId)
              }
            }
          }
        }

        filteredItems.push({
          title: tabTitle,
          url: tabURL,
          windowId: tabWindowId,
          videoId: videoId,
          published: published,
          channel: channel,
          views: views,
          description: description
        })

        var formattedTitle = tabTitle
        if (/<\/?[a-zA-Z]+\/?>/.test(format)) {
          formattedTitle = ExportUtils.escapeHtml(tabTitle)
        }

        if (isYouTubeMode && !(optionsFormatCustom && popupFormat.checked)) {
          list += '[' + displayPublished + '] ' + tabTitle + ' | ' + displayChannel + ' | ' + displayViews + '\r\n' + tabURL + '\r\n\r\n'
        } else {
          list += format
            .replace(/{title}/g, formattedTitle)
            .replace(/{url}/g, tabURL)
            .replace(/{window-id}/g, tabWindowId)
            .replace(/{published}/g, displayPublished)
            .replace(/{channel}/g, displayChannel)
            .replace(/{views}/g, displayViews)
            .replace(/{description}/g, description)
        }
      }
    }

    lastFilteredItems = filteredItems
    pendingMissingVideoIds = missingVideoIds
    popupTextarea.value = ''

    if (optionsCustomHeader) {
      var nbTabs = (userInput !== '') ? nbFilterMatch : actualNbTabs
      header = optionsCustomHeader
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/{num-tabs}/g, nbTabs)

      popupTextarea.value += header + '\r\n\r\n'
    }
    lastResolvedHeader = header

    popupTextarea.value += list
    popupCounter.textContent = (userInput !== '') ? nbFilterMatch + ' / ' + actualNbTabs : actualNbTabs

    setSeparatorStyle()
    renderYtBar()
  })
}

function sleep (ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

/**
 * Fetch a single YouTube watch page with redirect: 'manual' so Chromium NEVER follows
 * a 302 redirect to google.com/sorry (which would log CORS errors in brave://extensions).
 * Returns { status: 'ok', meta } | { status: 'blocked' } | { status: 'empty' }.
 */
async function fetchSingleYouTubeMetadata (videoId) {
  var watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId)
  var response
  try {
    response = await fetch(watchUrl, { credentials: 'omit', redirect: 'manual' })
  } catch (_) {
    return { status: 'empty' }
  }

  // Redirect to google.com/sorry or rate-limit/block HTTP statuses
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

  var html = ''
  try {
    html = await response.text()
  } catch (_) {
    return { status: 'empty' }
  }

  if (html.indexOf('/sorry/index') !== -1 && html.indexOf('ytInitialPlayerResponse') === -1) {
    return { status: 'blocked' }
  }

  var meta = ExportUtils.extractYouTubeMetadataFromHtml(html)
  return { status: 'ok', meta: meta }
}

function startManualYouTubeBatch () {
  if (ytFetchingActive || isYouTubeBlocked()) {
    renderYtBar()
    return
  }
  var batch = pendingMissingVideoIds.slice(0, YT_MAX_BATCH_PER_CLICK)
  if (batch.length === 0) {
    renderYtBar()
    return
  }
  fetchMissingYouTubeMetadata(batch)
}

function fetchMissingYouTubeMetadata (videoIds) {
  var queue = videoIds.filter(function (id) {
    return !ytInFlightIds.has(id) && !(ytMetadataCache[id] && ytMetadataCache[id].complete)
  })
  if (queue.length === 0 || isYouTubeBlocked()) {
    renderYtBar()
    return
  }

  ytFetchingActive = true
  queue.forEach(function (id) { ytInFlightIds.add(id) })

  var total = queue.length
  var completed = 0
  var generation = ++ytFetchGeneration
  var circuitTripped = false

  if (popupYtStatus) {
    popupYtStatus.textContent = 'Obteniendo metadata de YouTube… (0/' + total + ')'
  }
  renderYtBar()

  var cursor = 0
  var pendingSaveBatch = {}
  var pendingSaveCount = 0

  async function flushSaveBatch () {
    if (pendingSaveCount === 0 || typeof YtCache === 'undefined') return
    var toSave = pendingSaveBatch
    pendingSaveBatch = {}
    pendingSaveCount = 0
    try {
      await YtCache.putMany(toSave)
    } catch (_) {
      // Non-fatal storage error
    }
  }

  async function worker () {
    while (cursor < queue.length && !circuitTripped) {
      var id = queue[cursor++]
      try {
        var res = await fetchSingleYouTubeMetadata(id)
        if (res.status === 'blocked') {
          circuitTripped = true
          tripYouTubeCircuitBreaker()
          break
        }
        if (res.status === 'ok' && res.meta) {
          var meta = res.meta
          var prev = ytMetadataCache[id] || {}
          var hasAny = Boolean(meta.published || meta.channel || meta.views || meta.description)
          if (hasAny) {
            var entry = {
              videoId: id,
              published: meta.published || prev.published || null,
              channel: meta.channel || null,
              views: meta.views || null,
              description: typeof meta.description === 'string' ? meta.description : null,
              complete: true
            }
            ytMetadataCache[id] = entry
            pendingSaveBatch[id] = entry
            pendingSaveCount += 1
            ytFailedIds.delete(id)
            if (pendingSaveCount >= YT_SAVE_BATCH_SIZE) {
              await flushSaveBatch()
            }
          } else {
            ytFailedIds.add(id)
          }
        } else {
          ytFailedIds.add(id)
        }
      } catch (_) {
        ytFailedIds.add(id)
      } finally {
        ytInFlightIds.delete(id)
        completed += 1
        if (!circuitTripped && generation === ytFetchGeneration && popupYouTubeOnly.checked && popupYtStatus) {
          popupYtStatus.textContent = 'Obteniendo metadata de YouTube… (' + completed + '/' + total + ')'
        }
      }
      if (!circuitTripped && cursor < queue.length) {
        await sleep(YT_FETCH_DELAY_MS)
      }
    }
  }

  var workerCount = Math.min(MAX_CONCURRENT_YT_FETCHES, queue.length)
  var workers = []
  for (var i = 0; i < workerCount; i++) {
    workers.push(worker())
  }

  Promise.all(workers)
    .then(function () {
      // Release any unvisited IDs if circuit breaker tripped mid-queue
      queue.forEach(function (id) { ytInFlightIds.delete(id) })
      return flushSaveBatch()
    })
    .catch(function () {
      queue.forEach(function (id) { ytInFlightIds.delete(id) })
    })
    .then(function () {
      ytFetchingActive = false
      if (generation === ytFetchGeneration) {
        updatePopup()
      }
    })
}

function openUrlsInTabs () {
  var urlRegex = /(https?:\/\/[^\s]+)/g
  var matches = popupTextarea.value.match(urlRegex)
  if (!matches || matches.length === 0) return
  matches.forEach(function (url) {
    chrome.tabs.create({ url: url }, ignoreRuntimeError)
  })
}

function setSeparatorStyle () {
  if (hasScrollbar(popupTextarea)) {
    popupTextareaContainer.classList.add('has-scrollbar')
  } else {
    popupTextareaContainer.classList.remove('has-scrollbar')
  }
}

function copyToClipboard () {
  if (popupButtonCopy.classList.contains('disabled')) return

  popupTextarea.select()

  var message = d.execCommand('copy') ? 'copiedToClipboard' : 'notCopiedToClipboard'

  if (optionsNotifications) {
    chrome.notifications.create('ExportTabsURLsPhoenix', {
      'type': 'basic',
      'title': chrome.i18n.getMessage('appName'),
      'iconUrl': '../img/icon128.png',
      'message': chrome.i18n.getMessage(message)
    }, ignoreRuntimeError)
  }

  popupButtonCopy.classList.add('disabled')

  setTimeout(function () {
    if (optionsNotifications) {
      chrome.notifications.clear('ExportTabsURLsPhoenix', ignoreRuntimeError)
    }
    popupButtonCopy.classList.remove('disabled')
  }, 3000)
}

function sanitizeFileName (name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
}

function generateFileName (headerText) {
  if (popupCustomFileName.value && popupCustomFileName.value.trim()) {
    return sanitizeFileName(popupCustomFileName.value)
  }
  if (optionsCustomHeader && headerText) {
    var safeHeader = sanitizeFileName(headerText)
    if (safeHeader) return safeHeader + '_ExportTabsURLs'
  }
  return ExportUtils.generateIsoLikeDateString() + '_ExportTabsURLsPhoenix'
}

function triggerFileDownload (content, extension, mimeType) {
  var blob = new Blob([content], { type: mimeType + ';charset=utf-8' })
  var url = URL.createObjectURL(blob)
  var element = d.createElement('a')
  element.href = url
  element.download = generateFileName(lastResolvedHeader) + '.' + extension
  element.style.display = 'none'
  d.body.appendChild(element)
  element.click()
  d.body.removeChild(element)
  setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
}

function downloadTxt () {
  var list = popupTextarea.value
  // fix inconsistent behaviour on Windows, see https://github.com/alct/export-tabs-urls/issues/2
  if (os === 'win') list = list.replace(/\r?\n/g, '\r\n')
  triggerFileDownload(list, 'txt', 'text/plain')
}

function downloadHTML () {
  var html = ExportUtils.formatNetscapeHtml(lastFilteredItems, {
    headerText: optionsCustomHeader ? lastResolvedHeader : '',
    isYouTubeMode: popupYouTubeOnly.checked
  })
  triggerFileDownload(html, 'html', 'text/html')
}

function downloadCsv () {
  var csv = ExportUtils.formatCsv(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(csv, 'csv', 'text/csv')
}

function downloadJson () {
  var json = ExportUtils.formatJson(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(json, 'json', 'application/json')
}

function downloadMarkdown () {
  var md = ExportUtils.formatMarkdown(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(md, 'md', 'text/markdown')
}

function savePopupStates () {
  chrome.storage.local.set({
    'states': {
      format: popupFormat.checked,
      popupLimitWindow: popupLimitWindow.checked,
      youtubeOnly: popupYouTubeOnly.checked
    }
  }, ignoreRuntimeError)
}
